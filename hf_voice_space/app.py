from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncGenerator, Dict, Optional

import av
import numpy as np
import soundfile as sf
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from pronunciation import normalize_tts_text
from voice_model import AyatrisyaVoiceTransformer, load_voice_model

CHECKPOINT_PATH = Path(__file__).resolve().parent / "ayatrisya-voice-v1.pt"
TTS_API_KEY = os.environ.get("TTS_API_KEY", "").strip()
MAX_CONCURRENT = int(os.environ.get("TTS_MAX_CONCURRENT", "4"))

VOICE_MAP = {
    "en": "en-US-BrianMultilingualNeural",
    "en-in": "en-IN-PrabhatNeural",
    "hi": "hi-IN-MadhurNeural",
    "or": "hi-IN-MadhurNeural",
}

STYLE_PRESETS = {
    "calm": {"rate": "-6%", "pitch": "-3Hz"},
    "empathetic": {"rate": "-4%", "pitch": "-2Hz"},
    "serious": {"rate": "-5%", "pitch": "-4Hz"},
    "professional": {"rate": "-3%", "pitch": "-3Hz"},
    "normal": {"rate": "+0%", "pitch": "-2Hz"},
    "balanced": {"rate": "+0%", "pitch": "-2Hz"},
    "friendly": {"rate": "+2%", "pitch": "+0Hz"},
    "warm": {"rate": "+2%", "pitch": "+0Hz"},
    "expressive": {"rate": "+6%", "pitch": "+2Hz"},
    "excited": {"rate": "+6%", "pitch": "+2Hz"},
}


class TtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=4000)
    voice: str = Field(default="ayatrisya-neural")
    voice_profile_id: Optional[str] = Field(default=None)
    engine: str = Field(default="auto")  # "ayatrisya-model" | "neural" | "auto"
    language: str = Field(default="en")
    style: str = Field(default="normal")
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    pitch: float = Field(default=1.0, ge=0.7, le=1.5)


class State:
    def __init__(self) -> None:
        self.model: Optional[AyatrisyaVoiceTransformer] = None
        self.load_error: Optional[str] = None
        self.warmup_ms: float = 0.0
        self.semaphore = asyncio.Semaphore(MAX_CONCURRENT)
        self.total_requests = 0

    def startup(self) -> None:
        t0 = time.perf_counter()
        try:
            self.model, _ = load_voice_model(str(CHECKPOINT_PATH), device="cpu")
            self.load_error = None
        except Exception as exc:
            self.model = None
            self.load_error = f"{type(exc).__name__}: {exc}"
        self.warmup_ms = round((time.perf_counter() - t0) * 1000.0, 2)


state = State()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    state.startup()
    yield


app = FastAPI(title="Ayatrisya Cloud TTS Service", version="1.0.0", lifespan=lifespan)


def _verify_key(x_api_key: Optional[str], authorization: Optional[str]) -> None:
    if not TTS_API_KEY:
        return
    bearer = authorization[7:].strip() if authorization and authorization.startswith("Bearer ") else ""
    if x_api_key == TTS_API_KEY or bearer == TTS_API_KEY:
        return
    raise HTTPException(status_code=401, detail="Invalid TTS API key")


async def _synthesize_edge_wav(text: str, language: str, style: str, speed: float) -> bytes:
    import edge_tts

    raw_lang = (language or "en").lower()
    lang_code = raw_lang.split("-")[0]
    voice = VOICE_MAP.get(raw_lang) or VOICE_MAP.get(lang_code, "en-US-BrianMultilingualNeural")
    preset = STYLE_PRESETS.get((style or "normal").lower(), STYLE_PRESETS["normal"])
    rate = preset["rate"]
    if abs(speed - 1.0) > 1e-2:
        diff = int(round((speed - 1.0) * 50))
        rate = f"{diff:+d}%"

    comm = edge_tts.Communicate(text, voice, rate=rate, pitch=preset["pitch"])
    mp3_chunks = []
    async for chunk in comm.stream():
        if chunk["type"] == "audio":
            mp3_chunks.append(chunk["data"])
    if not mp3_chunks:
        raise RuntimeError("Empty neural TTS stream")

    container = av.open(io.BytesIO(b"".join(mp3_chunks)))
    stream = container.streams.audio[0]
    resampler = av.AudioResampler(format="s16", layout="mono", rate=24000)
    frames = [r.to_ndarray() for p in container.demux(stream) for f in p.decode() for r in resampler.resample(f)]
    if not frames:
        raise RuntimeError("Audio decode produced 0 frames")
    pcm = np.concatenate(frames, axis=1).squeeze()
    buf = io.BytesIO()
    sf.write(buf, pcm, 24000, format="WAV", subtype="PCM_16")
    return buf.getvalue()


async def _synthesize_internal(req: TtsRequest) -> tuple[bytes, str, str]:
    spoken_text = normalize_tts_text(req.text, req.language) or req.text

    if req.engine == "ayatrisya-model":
        if state.model is None:
            raise HTTPException(status_code=503, detail=state.load_error or "AyatrisyaVoiceTransformer unavailable")
        wav = await asyncio.to_thread(state.model.synthesize_wav, spoken_text, req.voice, req.speed, req.pitch)
        return wav, "ayatrisya-voice-v1", spoken_text

    # Default cloud neural TTS, with explicit AyatrisyaVoiceTransformer fallback if offline
    try:
        wav = await asyncio.wait_for(_synthesize_edge_wav(spoken_text, req.language, req.style, req.speed), timeout=15.0)
        return wav, "ayatrisya-cloud-neural", spoken_text
    except Exception:
        if req.engine == "neural":
            raise HTTPException(status_code=502, detail="Neural cloud synthesis failed")
        if state.model is None:
            raise HTTPException(status_code=503, detail="No TTS engine ready")
        wav = await asyncio.to_thread(state.model.synthesize_wav, spoken_text, req.voice, req.speed, req.pitch)
        return wav, "ayatrisya-voice-v1-fallback", spoken_text


@app.get("/health")
def health() -> JSONResponse:
    ready = state.model is not None
    return JSONResponse(
        status_code=200 if ready else 503,
        content={
            "status": "ready" if ready else "degraded",
            "model": "AyatrisyaVoiceTransformer",
            "device": "cpu",
            "cloud": True,
            "warmup_ms": state.warmup_ms,
            "total_requests": state.total_requests,
            "load_error": state.load_error,
        },
    )


@app.post("/v1/pronunciation/preview")
def preview_pronunciation(req: TtsRequest) -> Dict[str, str]:
    return {
        "original": req.text,
        "spoken": normalize_tts_text(req.text, req.language),
        "language": req.language,
    }


@app.post("/v1/tts/generate")
async def generate(
    req: TtsRequest,
    x_api_key: Optional[str] = Header(default=None),
    authorization: Optional[str] = Header(default=None),
) -> Response:
    _verify_key(x_api_key, authorization)
    t0 = time.perf_counter()
    state.total_requests += 1
    async with state.semaphore:
        wav_bytes, engine_used, _ = await _synthesize_internal(req)
        ttfa_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return Response(
            content=wav_bytes,
            media_type="audio/wav",
            headers={
                "X-Speech-Engine": engine_used,
                "X-TTFA-Ms": str(ttfa_ms),
                "Cache-Control": "no-store",
            },
        )


@app.post("/v1/tts/stream-chunks")
async def stream_chunks(
    req: TtsRequest,
    request: Request,
    x_api_key: Optional[str] = Header(default=None),
    authorization: Optional[str] = Header(default=None),
) -> StreamingResponse:
    _verify_key(x_api_key, authorization)
    clean = re.sub(r"\s+", " ", req.text.strip())
    parts = [p.strip() for p in re.split(r"(?<=[.!?।])\s+", clean) if p.strip()] or [clean]

    async def gen() -> AsyncGenerator[bytes, None]:
        async with state.semaphore:
            for idx, seg in enumerate(parts):
                if await request.is_disconnected():
                    break
                seg_req = req.model_copy(update={"text": seg})
                wav_bytes, engine_used, _ = await _synthesize_internal(seg_req)
                yield (
                    json.dumps(
                        {
                            "index": idx,
                            "total": len(parts),
                            "text": seg,
                            "mimeType": "audio/wav",
                            "engine": engine_used,
                            "audioBase64": base64.b64encode(wav_bytes).decode("ascii"),
                        }
                    )
                    + "\n"
                ).encode("utf-8")

    return StreamingResponse(gen(), media_type="application/x-ndjson")
