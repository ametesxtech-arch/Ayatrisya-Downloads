from __future__ import annotations

import asyncio
import io
import json
import sys
import wave
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from voice.voice_worker import app, state


async def _run_worker_checks():
    state.load()
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        health = await client.get("/health")
        assert health.status_code == 200
        hdata = health.json()
        assert hdata["status"] == "ready"
        assert hdata["model"] == "AyatrisyaVoiceTransformer"

        caps = (await client.get("/capabilities")).json()
        assert caps["custom_model"]["loaded"] is True
        assert caps["custom_model"]["capabilities"] == ["tts"]
        assert "stt" in caps["custom_model"]["unsupported_capabilities"]

        # Primary custom model TTS must not be silently routed elsewhere
        tts_res = await client.post(
            "/v1/tts",
            json={
                "text": "Ayatrisya custom voice test.",
                "voice": "ayatrisya-neural",
                "engine": "ayatrisya-model",
                "speed": 1.1,
                "pitch": 1.0,
            },
        )
        assert tts_res.status_code == 200
        assert tts_res.headers["content-type"] == "audio/wav"
        assert tts_res.headers["x-speech-engine"] == "ayatrisya-voice-v1"
        with wave.open(io.BytesIO(tts_res.content), "rb") as wf:
            assert wf.getnchannels() == 1
            assert wf.getframerate() == 16000
            assert wf.getnframes() > 0

        # Streaming TTS chunks
        stream_res = await client.post(
            "/v1/tts/stream",
            json={
                "text": "First sentence here. Second sentence follows immediately!",
                "engine": "ayatrisya-model",
            },
        )
        assert stream_res.status_code == 200
        lines = [json.loads(line) for line in stream_res.text.strip().splitlines() if line.strip()]
        assert len(lines) == 2
        assert lines[0]["index"] == 0
        assert lines[1]["index"] == 1
        assert lines[0]["mimeType"] == "audio/wav"

        # Honest STT unavailability
        stt_res = await client.post("/v1/stt", json={"audioBase64": "UklGRiQAAABXQVZFZm10IBAAAAABAAEA"})
        assert stt_res.status_code == 503
        assert stt_res.json()["error"] == "server_stt_unavailable"

        # Metrics recorded
        m = (await client.get("/metrics")).json()
        assert m["total_requests"] >= 2
        assert m["avg_ttfa_ms"] >= 0

        # Long response streaming + concurrent users benchmark
        long_text = " ".join(
            [f"Sentence number {i} validates Ayatrisya streaming audio synthesis." for i in range(1, 6)]
        )
        long_res = await client.post("/v1/tts/stream", json={"text": long_text, "engine": "ayatrisya-model"})
        assert long_res.status_code == 200
        long_chunks = [json.loads(l) for l in long_res.text.strip().splitlines() if l.strip()]
        assert len(long_chunks) == 5
        assert [c["index"] for c in long_chunks] == [0, 1, 2, 3, 4]

        # Concurrent users (4 parallel requests)
        concurrent = await asyncio.gather(
            *[
                client.post(
                    "/v1/tts",
                    json={"text": f"Concurrent user {i} request.", "engine": "ayatrisya-model"},
                )
                for i in range(4)
            ]
        )
        assert all(r.status_code == 200 for r in concurrent)
        final_metrics = (await client.get("/metrics")).json()
        print(
            f"BENCHMARK warmup_ms={final_metrics['warmup_ms']} "
            f"avg_ttfa_ms={final_metrics['avg_ttfa_ms']} "
            f"total_requests={final_metrics['total_requests']}"
        )


def test_voice_worker_lifecycle_and_endpoints():
    asyncio.run(_run_worker_checks())
