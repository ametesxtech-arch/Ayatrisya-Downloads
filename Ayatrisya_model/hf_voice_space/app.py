from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import re
import time
from collections import OrderedDict
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncGenerator, Dict, List, Optional

import torch
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from pronunciation import normalize_for_ayatrisya_tts
from voice_model import AyatrisyaVoiceTransformer, load_voice_model

CHECKPOINT_PATH = Path(os.environ.get("AYATRISYA_VOICE_CHECKPOINT", "checkpoints/ayatrisya-voice-v1.pt"))
API_KEY = os.environ.get("TTS_API_KEY", "").strip()
MAX_CACHE_ITEMS = 128
MAX_CONCURRENCY = int(os.environ.get("TTS_CONCURRENCY", "4"))


class TtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=4000)
    voice: str = Field(default="ayatrisya-neural")
    language: str = Field(default="en")
    style: str = Field(default="balanced")
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    pitch: float = Field(default=1.0, ge=0.7, le=1.5)


class SpaceState:
    def __init__(self) -> None:
        self.model: Optional[AyatrisyaVoiceTransformer] = None
        self.load_error: Optional[str] = None
        self.warmup_ms: float = 0.0
        self.cache: OrderedDict[str, bytes] = OrderedDict()
        self.semaphore = asyncio.Semaphore(MAX_CONCURRENCY)
        self.total_requests = 0
        self.ttfa_ms: List[float] = []

    def load(self) -> None:
        t0 = time.perf_counter()
        try:
            self.model, _ = load_voice_model(str(CHECKPOINT_PATH), device="cpu")
            self.load_error = None
        except Exception as exc:
            self.model = None
            self.load_error = f"{type(exc).__name__}: {exc}"
        self.warmup_ms = round((time.perf_counter() - t0) * 1000.0, 2)


state = SpaceState()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    state.load()
    yield


app = FastAPI(title="Ayatrisya Cloud Voice Engine", version="1.0.0", lifespan=lifespan)


def _check_auth(authorization: Optional[str], x_api_key: Optional[str]) -> None:
    if not API_KEY:
        return
    token = x_api_key or (authorization[7:].strip() if authorization and authorization.lower().startswith("bearer ") else "")
    if token != API_KEY:
        raise HTTPException(status_code=401, detail="Unauthorized")


@app.get("/")
def root() -> Dict[str, Any]:
    return {"service": "Ayatrisya Cloud Voice Engine", "status": "ready" if state.model else "not_ready"}


@app.get("/health")
def health() -> JSONResponse:
    ready = state.model is not None
    return JSONResponse(
        status_code=200 if ready else 503,
        content={
            "status": "ready" if ready else "degraded",
            "model": "AyatrisyaVoiceTransformer",
            "device": "cpu",
            "warmup_ms": state.warmup_ms,
            "load_error": state.load_error,
        },
    )


@app.get("/capabilities")
def capabilities() -> Dict[str, Any]:
    return {
        "model": "AyatrisyaVoiceTransformer",
        "loaded": state.model is not None,
        "capabilities": ["tts"],
        "device": "cpu",
        "sample_rate": 16000,
        "brand_pronunciation": {"ametesx": "Ah-meh-teks", "ayatrisya": "Ah-yah-tris-yah"},
    }


@app.post("/v1/tts")
async def synthesize(
    req: TtsRequest,
    authorization: Optional[str] = Header(default=None),
    x_api_key: Optional[str] = Header(default=None),
) -> Response:
    _check_auth(authorization, x_api_key)
    if state.model is None:
        raise HTTPException(status_code=503, detail=state.load_error or "Model not loaded")

    t0 = time.perf_counter()
    state.total_requests += 1
    spoken = normalize_for_ayatrisya_tts(req.text, req.language) or req.text
    cache_key = hashlib.sha256(f"{spoken}|{req.voice}|{req.speed}|{req.pitch}".encode("utf-8")).hexdigest()

    cached = state.cache.get(cache_key)
    if cached is not None:
        state.cache.move_to_end(cache_key)
        return Response(
            content=cached,
            media_type="audio/wav",
            headers={"X-Speech-Engine": "ayatrisya-voice-v1-cloud", "X-Cache": "hit"},
        )

    async with state.semaphore:
        wav_bytes = await asyncio.to_thread(
            state.model.synthesize_wav,
            spoken,
            req.voice,
            req.speed,
            req.pitch,
        )

    state.cache[cache_key] = wav_bytes
    state.cache.move_to_end(cache_key)
    while len(state.cache) > MAX_CACHE_ITEMS:
        state.cache.popitem(last=False)

    elapsed = round((time.perf_counter() - t0) * 1000.0, 2)
    state.ttfa_ms = (state.ttfa_ms + [elapsed])[-50:]
    return Response(
        content=wav_bytes,
        media_type="audio/wav",
        headers={
            "X-Speech-Engine": "ayatrisya-voice-v1-cloud",
            "X-TTFA-Ms": str(elapsed),
            "Cache-Control": "no-store",
        },
    )
