"""Cyrillic place-name normalization shared by place matching and scoring."""

import re
import unicodedata

_HOMOGLYPHS = str.maketrans(
    {
        # Pre-1918 and dialect Cyrillic normalized for comparison.
        "ѣ": "е",
        "і": "и",
        "ї": "и",
        "ё": "е",
        "ѳ": "ф",
        "ѵ": "и",
        "ў": "у",
        "ъ": "",
        "ь": "",
        "й": "и",
        "ы": "и",
        # Latin homoglyphs emitted by Cyrillic OCR on cursive/engraved maps.
        "a": "а",
        "b": "в",
        "c": "с",
        "d": "д",
        "e": "е",
        "f": "ф",
        "g": "г",
        "h": "н",
        "i": "и",
        "j": "и",
        "k": "к",
        "l": "л",
        "m": "м",
        "n": "п",
        "o": "о",
        "p": "р",
        "r": "р",
        "s": "с",
        "t": "т",
        "u": "и",
        "v": "в",
        "w": "ш",
        "x": "х",
        "y": "у",
        "z": "з",
        # Digits frequently confused with Cyrillic glyphs.
        "0": "о",
        "1": "и",
        "3": "з",
        "4": "ч",
        "6": "б",
        "8": "в",
    }
)

_LEADING_TYPE_TOKEN = re.compile(
    r"^(?:г|м|с|д|дер|ус|сл|пос|т|кол|фольв|ф|сел|село|сельцо|местечко|деревня|слобода|город|хутор)\.?\s+",
    re.IGNORECASE,
)
_GLUED_PREFIXES = (
    "местечко",
    "местечно",
    "местеско",
    "месечко",
    "сиесмеко",
    "местек",
    "слобода",
    "деревня",
    "сельцо",
    "город",
    "село",
    "месм",
    "мес",
    "ссм",
    "дер",
    "се",
)
_NON_CYRILLIC = re.compile(r"[^а-я]+")
_SPLIT_TOKENS = re.compile(r"[\s,;:|/\\\-]+")


def normalize_place_tokens(text: str) -> list[str]:
    """Normalize a raw place label into Cyrillic-only tokens with homoglyphs folded."""
    cleaned = _LEADING_TYPE_TOKEN.sub("", unicodedata.normalize("NFC", text).strip())
    translated = cleaned.lower().translate(_HOMOGLYPHS)
    tokens: list[str] = []
    for raw_token in _SPLIT_TOKENS.split(translated):
        token = _NON_CYRILLIC.sub("", raw_token)
        if token:
            tokens.append(token)
    return tokens


def strip_glued_prefix(token: str) -> str:
    """Remove a settlement-type prefix glued onto the start of a place name."""
    for prefix in _GLUED_PREFIXES:
        if token.startswith(prefix) and len(token) - len(prefix) >= 4:
            return token[len(prefix) :]
    if len(token) >= 6 and token[0] in {"с", "м", "д", "г"}:
        return token[1:]
    return token
