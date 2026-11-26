from __future__ import annotations

import re
from functools import lru_cache
from typing import Dict, Tuple

# Custom AyatrisyaVoiceTransformer uses a UTF-8 byte vocabulary (0..255).
# It does NOT accept raw IPA phoneme tokens, so all normalization emits clean UTF-8 spoken text.
MODEL_ACCEPTS_IPA_PHONEMES = False

# Official Authoritative Brand Pronunciation Dictionary
# Ametesx: "Ah-meh-teks" (3 syllables, primary stress on first syllable)
# Ayatrisya: "Ah-yah-tris-yah" (4 syllables, primary stress on first syllable)
OFFICIAL_BRAND_READINGS: Dict[str, Tuple[str, str]] = {
    "ametesx": ("Ah-meh-teks", "Ah-meh-teks's"),
    "ayatrisya": ("Ah-yah-tris-yah", "Ah-yah-tris-yah's"),
}

_BRAND_PATTERN = re.compile(r"\b(ametesx|ayatrisya)('s|’s)?\b", re.IGNORECASE)

_ONES = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
    "seventeen", "eighteen", "nineteen",
]
_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]

_TECH_MAP: Dict[str, str] = {
    "api": "A P I",
    "ai": "A I",
    "tts": "T T S",
    "stt": "S T T",
    "sql": "S Q L",
    "jwt": "J W T",
    "http": "H T T P",
    "https": "H T T P S",
    "cli": "C L I",
    "sdk": "S D K",
    "json": "Jason",
    "oauth": "O Auth",
    "pytorch": "Pie Torch",
    "fastapi": "Fast A P I",
}


def apply_brand_pronunciation(text: str) -> str:
    """Applies authoritative brand pronunciation for Ametesx and Ayatrisya (case-insensitive, with possessives)."""
    def _replace(match: re.Match[str]) -> str:
        brand_lower = match.group(1).lower()
        possessive = match.group(2)
        base_reading, poss_reading = OFFICIAL_BRAND_READINGS[brand_lower]
        return poss_reading if possessive else base_reading

    return _BRAND_PATTERN.sub(_replace, text)


def number_to_words(n: int) -> str:
    if n < 0:
        return "minus " + number_to_words(-n)
    if n < 20:
        return _ONES[n]
    if n < 100:
        return _TENS[n // 10] + ("" if n % 10 == 0 else " " + _ONES[n % 10])
    if n < 1000:
        return _ONES[n // 100] + " hundred" + ("" if n % 100 == 0 else " " + number_to_words(n % 100))
    if n < 1_000_000:
        return number_to_words(n // 1000) + " thousand" + ("" if n % 1000 == 0 else " " + number_to_words(n % 1000))
    return str(n)


@lru_cache(maxsize=512)
def normalize_for_ayatrisya_tts(raw_text: str, language: str = "en") -> str:
    """Language-aware text normalization preserving UTF-8 compatibility for AyatrisyaVoiceTransformer."""
    text = (raw_text or "").strip()
    if not text:
        return ""

    # 1. Authoritative brand pronunciation (case-insensitive, inside sentences, with possessives)
    text = apply_brand_pronunciation(text)

    lang = (language or "en").lower().split("-")[0]
    if lang == "en":
        text = re.sub(r"₹\s*(\d[\d,]*)", r"\1 rupees", text)
        text = re.sub(r"\$\s*(\d[\d,]*)", r"\1 dollars", text)
        text = re.sub(r"(\d[\d,.]*)\s*%", r"\1 percent", text)
        text = re.sub(r"\bDr\.(?=\s|$)", "Doctor", text)
        text = re.sub(r"\bProf\.(?=\s|$)", "Professor", text)
        text = re.sub(r"\b(\d+)\b", lambda m: number_to_words(int(m.group(1))) if len(m.group(1)) <= 6 else m.group(1), text)

    words = text.split()
    out = []
    for w in words:
        clean = w.strip(".,;:!?\"'()[]")
        rep = _TECH_MAP.get(clean.lower())
        out.append(w.replace(clean, rep) if rep else w)
    return re.sub(r"\s+", " ", " ".join(out)).strip()
