from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import os
import re
import sys
import time
from collections import OrderedDict
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncGenerator, Dict, List, Optional

import torch
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from voice.pronunciation import normalize_for_ayatrisya_tts
from voice.voice_model import AyatrisyaVoiceTransformer, load_voice_model

DEFAULT_CHECKPOINT = ROOT / "checkpoints" / "ayatrisya-voice-v1.pt"
MAX_CACHE_ITEMS = 128
MAX_CONCURRENT_JOBS = int(os.environ.get("AYATRISYA_VOICE_CONCURRENCY", "6"))


def _split_sentences(text: str) -> List[str]:
    clean = re.sub(r"\s+", " ", (text or "").strip())
    if not clean:
        return []
    parts = [p.strip() for p in re.split(r"(?<=[.!?।])\s+", clean) if p.strip()]
    chunks: List[str] = []
    buf = ""
    for part in parts:
        if buf and len(buf) < 20:
            buf = f"{buf} {part}".strip()
        else:
            if buf:
                chunks.append(buf)
            buf = part
    if buf:
        chunks.append(buf)
    return chunks or [clean]


class TtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=4000)
    voice: str = Field(default="ayatrisya-neural")
    engine: str = Field(default="auto")  # "ayatrisya-model" | "neural-hd" | "auto"
    language: str = Field(default="en")
    style: str = Field(default="balanced")
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    pitch: float = Field(default=1.0, ge=0.7, le=1.5)


class SttRequest(BaseModel):
    audioBase64: str = Field(..., min_length=16)
    mimeType: str = Field(default="audio/wav")
    language: Optional[str] = Field(default=None)


class VoiceWorkerState:
    def __init__(self) -> None:
        self.model: Optional[AyatrisyaVoiceTransformer] = None
        self.checkpoint_meta: Dict[str, Any] = {}
        self.load_error: Optional[str] = None
        self.device: str = "cuda" if torch.cuda.is_available() else "cpu"
        self.loaded_at: Optional[float] = None
        self.warmup_ms: float = 0.0
        self.cache: OrderedDict[str, tuple[bytes, str]] = OrderedDict()
        self.semaphore = asyncio.Semaphore(MAX_CONCURRENT_JOBS)
        self.active_requests = 0
        self.total_requests = 0
        self.failed_requests = 0
        self.cache_hits = 0
        self.ttfa_samples_ms: List[float] = []
        self.edge_tts_available = False

    def load(self) -> None:
        t0 = time.perf_counter()
        ckpt = Path(os.environ.get("AYATRISYA_VOICE_CHECKPOINT", str(DEFAULT_CHECKPOINT)))
        try:
            self.model, payload = load_voice_model(ckpt, device=self.device)
            self.checkpoint_meta = {
                "checkpoint": str(ckpt),
                "config": payload.get("config", {}),
                "training_metrics": payload.get("training_metrics", {}),
            }
            self.load_error = None
            self.loaded_at = time.time()
        except Exception as exc:
            self.model = None
            self.load_error = f"{type(exc).__name__}: {exc}"
        self.warmup_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        try:
            import edge_tts  # noqa: F401
            self.edge_tts_available = True
        except Exception:
            self.edge_tts_available = False

    def cache_get(self, key: str) -> Optional[tuple[bytes, str]]:
        val = self.cache.get(key)
        if val is not None:
            self.cache.move_to_end(key)
            self.cache_hits += 1
        return val

    def cache_put(self, key: str, value: tuple[bytes, str]) -> None:
        self.cache[key] = value
        self.cache.move_to_end(key)
        while len(self.cache) > MAX_CACHE_ITEMS:
            self.cache.popitem(last=False)


state = VoiceWorkerState()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    state.load()
    yield


app = FastAPI(title="Ayatrisya Voice Inference Worker", version="2.0.0", lifespan=lifespan)


def _select_edge_voice(voice: str, language: str) -> str:
    lang = (language or "en").lower()
    v = (voice or "").lower()
    if lang.startswith("hi"):
        return "hi-IN-MadhurNeural" if "professional" in v or "male" in v else "hi-IN-SwaraNeural"
    if lang.startswith("or") or "odia" in lang:
        return "hi-IN-SwaraNeural"
    if "professional" in v or "male" in v:
        return "en-IN-PrabhatNeural" if "in" in lang else "en-US-GuyNeural"
    if "expressive" in v:
        return "en-US-AriaNeural"
    return "en-IN-NeerjaNeural" if "in" in lang else "en-US-JennyNeural"


async def _synthesize_edge_tts(text: str, voice: str, language: str, speed: float) -> bytes:
    import edge_tts

    rate_pct = int(round((speed - 1.0) * 100))
    rate_str = f"{rate_pct:+d}%"
    edge_voice = _select_edge_voice(voice, language)
    comm = edge_tts.Communicate(text, edge_voice, rate=rate_str)
    buf = io.BytesIO()
    async for chunk in comm.stream():
        if chunk["type"] == "audio":
            buf.write(chunk["data"])
    data = buf.getvalue()
    if len(data) < 128:
        raise RuntimeError("edge-tts returned empty audio stream")
    return data


async def synthesize_segment(req: TtsRequest) -> tuple[bytes, str, str]:
    cache_key = hashlib.sha256(
        f"{req.text}|{req.voice}|{req.engine}|{req.language}|{req.style}|{req.speed}|{req.pitch}".encode("utf-8")
    ).hexdigest()
    cached = state.cache_get(cache_key)
    if cached is not None:
        return cached[0], cached[1], "cache"

    # Primary custom AyatrisyaVoiceTransformer engine (never silently bypassed when explicitly requested)
    spoken_text = normalize_for_ayatrisya_tts(req.text, req.language) or req.text
    if req.engine in ("ayatrisya-model", "custom-model"):
        if state.model is None:
            raise HTTPException(status_code=503, detail=state.load_error or "AyatrisyaVoiceTransformer not loaded")
        wav_bytes = await asyncio.to_thread(
            state.model.synthesize_wav,
            spoken_text,
            req.voice,
            req.speed,
            req.pitch,
        )
        state.cache_put(cache_key, (wav_bytes, "audio/wav"))
        return wav_bytes, "audio/wav", "ayatrisya-voice-v1"

    # Natural multilingual HD speech if available, otherwise primary AyatrisyaVoiceTransformer
    if req.engine in ("neural-hd", "auto") and state.edge_tts_available:
        try:
            mp3_bytes = await asyncio.wait_for(
                _synthesize_edge_tts(req.text, req.voice, req.language, req.speed),
                timeout=12.0,
            )
            state.cache_put(cache_key, (mp3_bytes, "audio/mpeg"))
            return mp3_bytes, "audio/mpeg", "ayatrisya-hd-neural"
        except Exception:
            if req.engine == "neural-hd":
                raise HTTPException(status_code=502, detail="HD neural voice synthesis unavailable")

    if state.model is not None:
        wav_bytes = await asyncio.to_thread(
            state.model.synthesize_wav,
            req.text,
            req.voice,
            req.speed,
            req.pitch,
        )
        state.cache_put(cache_key, (wav_bytes, "audio/wav"))
        return wav_bytes, "audio/wav", "ayatrisya-voice-v1"

    raise HTTPException(status_code=503, detail=state.load_error or "No voice synthesis model ready")


@app.get("/health")
def health() -> JSONResponse:
    ready = state.model is not None
    return JSONResponse(
        status_code=200 if ready else 503,
        content={
            "status": "ready" if ready else "degraded",
            "model": "AyatrisyaVoiceTransformer",
            "device": state.device,
            "warmup_ms": state.warmup_ms,
            "edge_tts_available": state.edge_tts_available,
            "load_error": state.load_error,
        },
    )


@app.get("/capabilities")
def capabilities() -> Dict[str, Any]:
    return {
        "custom_model": {
            "name": "AyatrisyaVoiceTransformer",
            "checkpoint": "ayatrisya-voice-v1.pt",
            "loaded": state.model is not None,
            "capabilities": ["tts"],
            "unsupported_capabilities": ["stt", "sts", "zero-shot-cloning"],
            "sample_rate": 16000,
            "framework": "pytorch",
            "architecture": "TextPhonemeEncoder + AcousticDurationPredictor + MelSpectrogramDecoder (80-mel)",
            "languages": ["en"],
            "streaming": True,
        },
        "hd_neural_tts": {
            "available": state.edge_tts_available,
            "languages": ["en", "en-IN", "hi-IN", "or-IN"],
        },
        "server_stt": {
            "available": False,
            "reason": "No local Whisper/ASR model loaded in Python worker; use browser Web Speech or configure HF Whisper endpoint.",
        },
    }


@app.get("/metrics")
def metrics() -> Dict[str, Any]:
    avg_ttfa = round(sum(state.ttfa_samples_ms) / len(state.ttfa_samples_ms), 2) if state.ttfa_samples_ms else 0.0
    return {
        "active_requests": state.active_requests,
        "total_requests": state.total_requests,
        "failed_requests": state.failed_requests,
        "cache_hits": state.cache_hits,
        "cache_size": len(state.cache),
        "avg_ttfa_ms": avg_ttfa,
        "warmup_ms": state.warmup_ms,
        "device": state.device,
    }


@app.post("/v1/tts")
async def tts(req: TtsRequest) -> Response:
    t0 = time.perf_counter()
    state.total_requests += 1
    async with state.semaphore:
        state.active_requests += 1
        try:
            audio_bytes, mime, engine_used = await synthesize_segment(req)
            elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            state.ttfa_samples_ms = (state.ttfa_samples_ms + [elapsed_ms])[-50:]
            return Response(
                content=audio_bytes,
                media_type=mime,
                headers={
                    "X-Speech-Engine": engine_used,
                    "X-TTFA-Ms": str(elapsed_ms),
                    "Cache-Control": "no-store",
                },
            )
        except Exception:
            state.failed_requests += 1
            raise
        finally:
            state.active_requests -= 1


@app.post("/v1/tts/stream")
async def tts_stream(req: TtsRequest, request: Request) -> StreamingResponse:
    segments = _split_sentences(req.text)
    state.total_requests += 1

    async def event_generator() -> AsyncGenerator[bytes, None]:
        t0 = time.perf_counter()
        async with state.semaphore:
            state.active_requests += 1
            try:
                for idx, seg in enumerate(segments):
                    if await request.is_disconnected():
                        break
                    seg_req = req.model_copy(update={"text": seg})
                    audio_bytes, mime, engine_used = await synthesize_segment(seg_req)
                    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
                    if idx == 0:
                        state.ttfa_samples_ms = (state.ttfa_samples_ms + [elapsed_ms])[-50:]
                    payload = {
                        "index": idx,
                        "total": len(segments),
                        "text": seg,
                        "mimeType": mime,
                        "engine": engine_used,
                        "elapsedMs": elapsed_ms,
                        "audioBase64": base64.b64encode(audio_bytes).decode("ascii"),
                    }
                    yield (json.dumps(payload) + "\n").encode("utf-8")
            except Exception:
                state.failed_requests += 1
                raise
            finally:
                state.active_requests -= 1

    return StreamingResponse(event_generator(), media_type="application/x-ndjson")


@app.post("/v1/stt")
async def stt(_req: SttRequest) -> JSONResponse:
    # Honest capability reporting: never return fabricated transcription text.
    return JSONResponse(
        status_code=503,
        content={
            "error": "server_stt_unavailable",
            "message": "No server-side STT model is loaded in this worker. Configure HF Whisper or use browser Web Speech recognition.",
        },
    )


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("AYATRISYA_VOICE_WORKER_PORT", "8001"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
