from pathlib import Path
import shutil
from huggingface_hub import HfApi, hf_hub_download

patch_dir = Path("hf_voice_space/chat_space_patch")
patch_dir.mkdir(parents=True, exist_ok=True)

app_src = Path(hf_hub_download("grpAX/ayatrisya-chat-model-server", "app.py", repo_type="space")).read_text(encoding="utf-8")
req_src = Path(hf_hub_download("grpAX/ayatrisya-chat-model-server", "requirements.txt", repo_type="space")).read_text(encoding="utf-8")

if "edge-tts" not in req_src:
    req_src = req_src.rstrip() + "\nedge-tts>=7.0.0\nav>=12.0.0\n"

helper_block = '''
from pronunciation import normalize_tts_text
from voice_model import load_voice_model

_voice_model = None
try:
    _voice_model, _ = load_voice_model(str(Path(__file__).resolve().parent / "ayatrisya-voice-v1.pt"), device="cpu")
    logger.info("Loaded AyatrisyaVoiceTransformer checkpoint on CPU.")
except Exception as _vm_err:
    logger.warning(f"AyatrisyaVoiceTransformer load skipped: {_vm_err}")

async def _edge_tts_wav_async(spoken_text: str, voice_style: str = "balanced", speed: float = 1.0, language: str = "en") -> bytes:
    import edge_tts, av, soundfile as sf
    raw_lang = (language or "en").lower()
    if raw_lang.startswith("hi"):
        voice_name = "hi-IN-MadhurNeural"
    elif raw_lang == "en-in":
        voice_name = "en-IN-PrabhatNeural"
    elif "female" in (voice_style or "").lower() or "expressive" in (voice_style or "").lower():
        voice_name = "en-US-AriaNeural"
    else:
        voice_name = "en-US-BrianMultilingualNeural"
    diff = int(round((max(0.5, min(2.0, speed)) - 1.0) * 50))
    rate_str = f"{diff:+d}%"
    comm = edge_tts.Communicate(spoken_text, voice_name, rate=rate_str)
    chunks = []
    async for c in comm.stream():
        if c["type"] == "audio":
            chunks.append(c["data"])
    if not chunks:
        raise RuntimeError("Empty edge-tts stream")
    container = av.open(io.BytesIO(b"".join(chunks)))
    stream = container.streams.audio[0]
    resampler = av.AudioResampler(format="s16", layout="mono", rate=24000)
    frames = [r.to_ndarray() for p in container.demux(stream) for f in p.decode() for r in resampler.resample(f)]
    pcm = np.concatenate(frames, axis=1).squeeze()
    buf = io.BytesIO()
    sf.write(buf, pcm, 24000, format="WAV", subtype="PCM_16")
    return buf.getvalue()
'''

if "from pathlib import Path" not in app_src:
    app_src = app_src.replace("import wave\n", "import asyncio\nimport wave\nfrom pathlib import Path\n")

if "normalize_tts_text" not in app_src:
    app_src = app_src.replace("def synthesize_neural_voice(", helper_block + "\ndef synthesize_neural_voice(")

old_fn_start = app_src.index("def synthesize_neural_voice(")
old_fn_end = app_src.index("# ---------------------------------------------------------------------------\n# Speech-To-Text Transcription Engine")
new_fn = '''def synthesize_neural_voice(text: str, voice_style: str = "balanced", speed: float = 1.0, language: str = "en", engine: str = "auto") -> str:
    """Synthesizes text into PCM WAV audio file using Official Pronunciation + Cloud TTS."""
    path, _ = synthesize_neural_voice_with_meta(text, voice_style=voice_style, speed=speed, language=language, engine=engine)
    return path


def synthesize_neural_voice_with_meta(text: str, voice_style: str = "balanced", speed: float = 1.0, language: str = "en", engine: str = "auto") -> tuple[str, str]:
    """Synthesizes text into PCM WAV audio file and returns (path, actual_engine_name)."""
    clean_text = (text or "").strip() or "Ayatrisya voice synthesis active."
    spoken_text = normalize_tts_text(clean_text, language) or clean_text
    if engine == "ayatrisya-model":
        if _voice_model is None:
            raise RuntimeError("AyatrisyaVoiceTransformer checkpoint is not loaded.")
        wav_bytes = _voice_model.synthesize_wav(spoken_text, voice_style=voice_style, speed=speed)
        actual_engine = "ayatrisya-voice-v1"
    else:
        try:
            wav_bytes = asyncio.run(_edge_tts_wav_async(spoken_text, voice_style, speed, language))
            actual_engine = "edge-tts"
        except Exception:
            if _voice_model is not None and engine != "neural":
                wav_bytes = _voice_model.synthesize_wav(spoken_text, voice_style=voice_style, speed=speed)
                actual_engine = "ayatrisya-voice-v1-fallback"
            else:
                raise
    temp_file = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
    temp_file.write(wav_bytes)
    temp_file.close()
    return temp_file.name, actual_engine


'''
import re
app_src = app_src[:old_fn_start] + new_fn + app_src[old_fn_end:]
app_src = re.sub(
    r'speed\s*=\s*float\(data\.get\("speed",\s*1\.0\)\)\s*if\s*isinstance\(data,\s*dict\)\s*else\s*1\.0\s+wav_path\s*=\s*synthesize_neural_voice\(text,\s*voice_style=voice,\s*speed=speed\)',
    'speed = float(data.get("speed", 1.0)) if isinstance(data, dict) else 1.0\n        language = data.get("language", "en") if isinstance(data, dict) else "en"\n        engine = data.get("engine", "auto") if isinstance(data, dict) else "auto"\n\n        wav_path, actual_engine = synthesize_neural_voice_with_meta(text, voice_style=voice, speed=speed, language=language, engine=engine)',
    app_src,
)
app_src = re.sub(
    r'"sampleRate":\s*16000,\s*"bytes":\s*len\(wav_bytes\),',
    '"sampleRate": 16000 if actual_engine.startswith("ayatrisya-voice-v1") else 24000,\n            "engine": actual_engine,\n            "bytes": len(wav_bytes),',
    app_src,
)

(patch_dir / "app.py").write_text(app_src, encoding="utf-8")
(patch_dir / "requirements.txt").write_text(req_src, encoding="utf-8")
shutil.copy("hf_voice_space/pronunciation.py", patch_dir / "pronunciation.py")
shutil.copy("Ayatrisya_model/voice/voice_model.py", patch_dir / "voice_model.py")
shutil.copy("Ayatrisya_model/checkpoints/ayatrisya-voice-v1.pt", patch_dir / "ayatrisya-voice-v1.pt")

api = HfApi()
api.upload_folder(
    folder_path=str(patch_dir),
    repo_id="grpAX/ayatrisya-chat-model-server",
    repo_type="space",
    commit_message="Upgrade TTS to AyatrisyaVoiceTransformer + EdgeTTS + Official Brand Pronunciation",
)
print("Successfully updated grpAX/ayatrisya-chat-model-server!")
