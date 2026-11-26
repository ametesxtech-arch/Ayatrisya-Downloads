---
title: Ayatrisya Voice TTS
emoji: 🎙️
colorFrom: purple
colorTo: cyan
sdk: docker
app_port: 7860
pinned: false
---

# Ayatrisya Cloud TTS Inference Service

CPU-based FastAPI inference service hosting:
- `AyatrisyaVoiceTransformer` (`ayatrisya-voice-v1.pt`, 16kHz 80-mel PyTorch Transformer)
- Neural TTS (`edge-tts`, 24kHz mono PCM WAV)
- Official Ametesx & Ayatrisya Brand Pronunciation Dictionary
