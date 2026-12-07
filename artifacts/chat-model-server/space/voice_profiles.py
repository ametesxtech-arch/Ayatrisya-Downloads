"""
Ayatrisya 4 Custom Calibrated Voice Profiles & Studio Acoustic Mastering
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Dict
import numpy as np
from scipy import signal


@dataclass(frozen=True)
class AyatrisyaVoiceProfile:
    id: str
    name: str
    gender: str
    pitch_hz: int
    style: str
    description: str
    backbone_en: str
    backbone_en_in: str
    backbone_hi: str
    pitch_offset_hz: int
    rate_offset_pct: int
    low_gain_db: float
    low_freq_hz: float
    presence_gain_db: float
    presence_freq_hz: float


AYATRISYA_VOICES: Dict[str, AyatrisyaVoiceProfile] = {
    "ayatrisya-aura": AyatrisyaVoiceProfile(
        id="ayatrisya-aura",
        name="Ayatrisya Aura",
        gender="female",
        pitch_hz=180,
        style="warm",
        description="Warm, natural conversational female voice with studio presence and smooth prosody.",
        backbone_en="en-US-AvaMultilingualNeural",
        backbone_en_in="en-IN-NeerjaExpressiveNeural",
        backbone_hi="hi-IN-SwaraNeural",
        pitch_offset_hz=0,
        rate_offset_pct=0,
        low_gain_db=1.8,
        low_freq_hz=220.0,
        presence_gain_db=1.5,
        presence_freq_hz=3200.0,
    ),
    "ayatrisya-orion": AyatrisyaVoiceProfile(
        id="ayatrisya-orion",
        name="Ayatrisya Orion",
        gender="male",
        pitch_hz=110,
        style="professional",
        description="Deep, authoritative studio baritone calibrated for executive briefs and technical clarity.",
        backbone_en="en-US-BrianMultilingualNeural",
        backbone_en_in="en-IN-PrabhatNeural",
        backbone_hi="hi-IN-MadhurNeural",
        pitch_offset_hz=-3,
        rate_offset_pct=-3,
        low_gain_db=3.0,
        low_freq_hz=120.0,
        presence_gain_db=1.2,
        presence_freq_hz=2800.0,
    ),
    "ayatrisya-aria": AyatrisyaVoiceProfile(
        id="ayatrisya-aria",
        name="Ayatrisya Aria",
        gender="female",
        pitch_hz=195,
        style="expressive",
        description="Bright, articulate, expressive voice crafted for interactive learning and storytelling.",
        backbone_en="en-US-EmmaMultilingualNeural",
        backbone_en_in="en-IN-NeerjaNeural",
        backbone_hi="hi-IN-SwaraNeural",
        pitch_offset_hz=2,
        rate_offset_pct=4,
        low_gain_db=0.8,
        low_freq_hz=240.0,
        presence_gain_db=2.2,
        presence_freq_hz=4000.0,
    ),
    "ayatrisya-vega": AyatrisyaVoiceProfile(
        id="ayatrisya-vega",
        name="Ayatrisya Vega",
        gender="male",
        pitch_hz=128,
        style="calm",
        description="Calm, balanced studio male voice tuned for coding walkthroughs and multilingual speech.",
        backbone_en="en-US-AndrewMultilingualNeural",
        backbone_en_in="en-IN-PrabhatNeural",
        backbone_hi="hi-IN-MadhurNeural",
        pitch_offset_hz=-1,
        rate_offset_pct=-2,
        low_gain_db=1.6,
        low_freq_hz=160.0,
        presence_gain_db=1.6,
        presence_freq_hz=3000.0,
    ),
}

LEGACY_VOICE_ALIASES: Dict[str, str] = {
    "ayatrisya-neural": "ayatrisya-aura",
    "ayatrisya-professional": "ayatrisya-orion",
    "ayatrisya-expressive": "ayatrisya-aria",
    "balanced": "ayatrisya-aura",
    "warm": "ayatrisya-aura",
    "female": "ayatrisya-aria",
    "expressive": "ayatrisya-aria",
    "male": "ayatrisya-orion",
    "professional": "ayatrisya-orion",
    "calm": "ayatrisya-vega",
}


def resolve_voice_profile(voice_id: str | None) -> AyatrisyaVoiceProfile:
    key = (voice_id or "ayatrisya-aura").strip().lower()
    canonical = LEGACY_VOICE_ALIASES.get(key, key)
    return AYATRISYA_VOICES.get(canonical, AYATRISYA_VOICES["ayatrisya-aura"])


def select_neural_backbone(profile: AyatrisyaVoiceProfile, language: str | None) -> str:
    lang = (language or "en").strip().lower()
    if lang.startswith("hi") or lang.startswith("or"):
        return profile.backbone_hi
    if lang == "en-in":
        return profile.backbone_en_in
    return profile.backbone_en


def _peaking_eq(audio: np.ndarray, sr: int, freq_hz: float, gain_db: float, q: float = 1.1) -> np.ndarray:
    if abs(gain_db) < 0.05 or freq_hz <= 0 or freq_hz >= sr * 0.48:
        return audio
    a = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * np.pi * freq_hz / sr
    alpha = np.sin(w0) / (2.0 * q)
    cos_w0 = np.cos(w0)

    b0 = 1.0 + alpha * a
    b1 = -2.0 * cos_w0
    b2 = 1.0 - alpha * a
    a0 = 1.0 + alpha / a
    a1 = -2.0 * cos_w0
    a2 = 1.0 - alpha / a

    b = np.array([b0 / a0, b1 / a0, b2 / a0], dtype=np.float64)
    a_coef = np.array([1.0, a1 / a0, a2 / a0], dtype=np.float64)
    return signal.lfilter(b, a_coef, audio)


def apply_voice_mastering(pcm_int16: np.ndarray, sr: int, profile: AyatrisyaVoiceProfile) -> np.ndarray:
    """Applies custom Ayatrisya studio EQ, warmth, soft limiting, and -18 dBFS normalization."""
    if pcm_int16.size == 0:
        return pcm_int16

    audio = pcm_int16.astype(np.float64) / 32768.0
    # Gentle sub-rumble high-pass at 70 Hz
    sos_hp = signal.butter(2, 70.0 / (0.5 * sr), btype="highpass", output="sos")
    audio = signal.sosfilt(sos_hp, audio)

    # Profile-specific acoustic signature (warmth + vocal presence)
    audio = _peaking_eq(audio, sr, profile.low_freq_hz, profile.low_gain_db, q=0.9)
    audio = _peaking_eq(audio, sr, profile.presence_freq_hz, profile.presence_gain_db, q=1.2)

    # Soft studio compression / saturation curve for smooth broadcast feel
    audio = np.tanh(audio * 1.15) / np.tanh(1.15)

    # RMS normalization to -18 dBFS
    rms = float(np.sqrt(np.mean(audio ** 2)))
    if rms > 1e-6:
        target_rms = 10.0 ** (-18.0 / 20.0)
        gain = min(3.0, target_rms / rms)
        audio = audio * gain

    audio = np.clip(audio, -0.97, 0.97)
    return (audio * 32767.0).astype(np.int16)
