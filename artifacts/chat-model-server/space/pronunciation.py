from __future__ import annotations

import re
from functools import lru_cache
from typing import Dict

# Official Brand Pronunciation Dictionary (Authoritative)
# Ametesx: "Ah-meh-teks" (3 syllables, primary stress: first syllable)
# Ayatrisya: "Ah-yah-tris-yah" (4 syllables, primary stress: first syllable)
BRAND_PRONUNCIATION_RULES = [
    # Possessives first, then standalone (case-insensitive, word-boundary safe)
    (re.compile(r"\bAmetesx['’]s\b", re.IGNORECASE), "Ah-meh-teks's"),
    (re.compile(r"\bAmetesx\b", re.IGNORECASE), "Ah-meh-teks"),
    (re.compile(r"\bAyatrisya['’]s\b", re.IGNORECASE), "Ah-yah-tris-yah's"),
    (re.compile(r"\bAyatrisya\b", re.IGNORECASE), "Ah-yah-tris-yah"),
    (re.compile(r"\bAaruex['’]s\b", re.IGNORECASE), "Ah-roo-eks's"),
    (re.compile(r"\bAaruex\b", re.IGNORECASE), "Ah-roo-eks"),
    (re.compile(r"\bAprisX['’]s\b", re.IGNORECASE), "Ap-ris-eks's"),
    (re.compile(r"\bAprisX\b", re.IGNORECASE), "Ap-ris-eks"),
]

HINDI_BRAND_RULES = [
    (re.compile(r"\bAmetesx\b", re.IGNORECASE), "अमेतेक्स"),
    (re.compile(r"\bAyatrisya\b", re.IGNORECASE), "अयात्रिश्या"),
    (re.compile(r"\bAI\b"), "ए आई"),
]

ODIA_BRAND_RULES = [
    (re.compile(r"\bAmetesx\b", re.IGNORECASE), "ଆମେଟେକ୍ସ"),
    (re.compile(r"\bAyatrisya\b", re.IGNORECASE), "ଆୟାତ୍ରିଶ୍ୟା"),
    (re.compile(r"\bAI\b"), "ଏ ଆଇ"),
]

_TECH_VOCAB: Dict[str, str] = {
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
    "url": "U R L",
    "cpu": "C P U",
    "gpu": "G P U",
    "json": "Jason",
    "oauth": "O Auth",
    "pytorch": "Pie Torch",
    "fastapi": "Fast A P I",
    "websocket": "Web Socket",
}

_ABBREV_RULES = [
    (re.compile(r"\bDr\.(?=\s|$)"), "Doctor"),
    (re.compile(r"\bMr\.(?=\s|$)"), "Mister"),
    (re.compile(r"\bMrs\.(?=\s|$)"), "Missus"),
    (re.compile(r"\bMs\.(?=\s|$)"), "Miss"),
    (re.compile(r"\bProf\.(?=\s|$)"), "Professor"),
    (re.compile(r"\bSt\.(?=\s|$)"), "Saint"),
    (re.compile(r"\bvs\.(?=\s|$)", re.IGNORECASE), "versus"),
    (re.compile(r"\betc\.(?=\s|$)", re.IGNORECASE), "etcetera"),
    (re.compile(r"\bapprox\.(?=\s|$)", re.IGNORECASE), "approximately"),
    (re.compile(r"\be\.g\.(?=\s|$)", re.IGNORECASE), "for example"),
    (re.compile(r"\bi\.e\.(?=\s|$)", re.IGNORECASE), "that is"),
]

_MONTHS = {
    "01": "January", "02": "February", "03": "March", "04": "April",
    "05": "May", "06": "June", "07": "July", "08": "August",
    "09": "September", "10": "October", "11": "November", "12": "December",
}


def _normalize_dates(text: str) -> str:
    def _rep(m: re.Match) -> str:
        y, mo, d = m.group(1), m.group(2), m.group(3)
        day_int = int(d)
        suffix = "th" if 11 <= day_int <= 13 else {1: "st", 2: "nd", 3: "rd"}.get(day_int % 10, "th")
        return f"{_MONTHS.get(mo, mo)} {day_int}{suffix}, {y}"
    return re.sub(r"\b(\d{4})-(\d{2})-(\d{2})\b", _rep, text)


def _normalize_times(text: str) -> str:
    def _rep(m: re.Match) -> str:
        hour = int(m.group(1))
        minute = int(m.group(2))
        ampm = (m.group(3) or "").strip().upper()
        if not ampm:
            if hour == 0:
                hour, ampm = 12, "AM"
            elif hour == 12:
                ampm = "PM"
            elif hour > 12:
                hour, ampm = hour - 12, "PM"
            else:
                ampm = "AM"
        min_str = "o'clock" if minute == 0 else (f"oh {minute}" if minute < 10 else str(minute))
        return f"{hour} {min_str} {ampm[0]} {ampm[1]}"
    return re.sub(r"\b(\d{1,2}):(\d{2})(?:\s*(AM|PM|am|pm))?\b", _rep, text)


@lru_cache(maxsize=512)
def normalize_tts_text(raw_text: str, language: str = "en") -> str:
    """Normalizes text for TTS without mutating original display/transcript text."""
    text = (raw_text or "").strip()
    if not text:
        return ""

    raw_lang = (language or "en").lower()
    lang = raw_lang.split("-")[0]

    if lang == "hi":
        for pat, rep in HINDI_BRAND_RULES:
            text = pat.sub(rep, text)
        text = re.sub(r"₹\s*(\d[\d,]*(?:\.\d{1,2})?)", r"\1 रुपये", text)
        text = re.sub(r"(\d[\d,.]*)\s*%", r"\1 प्रतिशत", text)
        return re.sub(r"\s+", " ", text).strip()

    if lang == "or":
        for pat, rep in ODIA_BRAND_RULES:
            text = pat.sub(rep, text)
        text = re.sub(r"₹\s*(\d[\d,]*(?:\.\d{1,2})?)", r"\1 ଟଙ୍କା", text)
        text = re.sub(r"(\d[\d,.]*)\s*%", r"\1 ପ୍ରତିଶତ", text)
        return re.sub(r"\s+", " ", text).strip()

    # English (Standard & Indian English)
    text = re.sub(r"\$(\d[\d,]*(?:\.\d{1,2})?)", r"\1 dollars", text)
    text = re.sub(r"£(\d[\d,]*(?:\.\d{1,2})?)", r"\1 pounds", text)
    text = re.sub(r"€(\d[\d,]*(?:\.\d{1,2})?)", r"\1 euros", text)
    text = re.sub(r"₹(\d[\d,]*(?:\.\d{1,2})?)", r"\1 rupees", text)
    text = re.sub(r"(\d[\d,.]*)\s*%", r"\1 percent", text)
    text = re.sub(r"\b(\d+(?:\.\d+)?)\s*ms\b", r"\1 milliseconds", text, flags=re.IGNORECASE)
    text = re.sub(r"\b(\d+(?:\.\d+)?)\s*gb\b", r"\1 gigabytes", text, flags=re.IGNORECASE)
    text = re.sub(r"\b(\d+(?:\.\d+)?)\s*mb\b", r"\1 megabytes", text, flags=re.IGNORECASE)
    text = _normalize_dates(text)
    text = _normalize_times(text)
    for pat, rep in _ABBREV_RULES:
        text = pat.sub(rep, text)
    if "in" in raw_lang:
        text = re.sub(r"\b(\d+)\s*cr\b", r"\1 crore", text, flags=re.IGNORECASE)

    # Technical vocab (word-boundary safe)
    words = text.split()
    out = []
    for w in words:
        clean = w.strip(".,;:!?\"'()[]")
        rep = _TECH_VOCAB.get(clean.lower())
        out.append(w.replace(clean, rep) if rep else w)
    text = " ".join(out)

    # Official Brand Pronunciation Rules (last, so possessives & punctuation stay intact)
    for pat, rep in BRAND_PRONUNCIATION_RULES:
        text = pat.sub(rep, text)

    # Punctuation pause smoothing
    text = text.replace("—", ", ").replace("–", ", ").replace(";", ", ")
    text = re.sub(r"\.\.\.+", ", ", text)
    return re.sub(r"\s+", " ", text).strip()
