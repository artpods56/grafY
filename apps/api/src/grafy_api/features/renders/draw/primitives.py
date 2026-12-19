"""Shared Pillow theme, font, image, text, and shape primitives."""

from dataclasses import dataclass
from io import BytesIO

from PIL import Image, ImageDraw, ImageFont
from PIL.Image import Image as PILImage

BG = "#F8FAFC"

SURFACE = "#FFFFFF"

BORDER = "#CBD5E1"

DIVIDER = "#E2E8F0"

TEXT = "#0F172A"

SUBTLE = "#64748B"

ACCENT = "#2563EB"

ACCENT_SOFT = "#DBEAFE"

GOOD = "#15803D"

WARN = "#B45309"

BAD = "#B91C1C"

MAP_BG = "#EAF0F6"

FONT_TITLE = 13

FONT_BODY = 11

FONT_SMALL = 10

FONT_HEADER = 12

type Font = ImageFont.FreeTypeFont | ImageFont.ImageFont


@dataclass(frozen=True, slots=True)
class Fonts:
    title: Font
    header: Font
    body: Font
    small: Font


_UNICODE_FONT_PATHS: tuple[str, ...] = (
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
)


def _font(size: int) -> Font:
    for path in _UNICODE_FONT_PATHS:
        try:
            return ImageFont.truetype(path, size=size)
        except OSError:
            continue
    return ImageFont.load_default(size=size)


def load_fonts() -> Fonts:
    return Fonts(
        title=_font(FONT_TITLE),
        header=_font(FONT_HEADER),
        body=_font(FONT_BODY),
        small=_font(FONT_SMALL),
    )


def encode_png(image: PILImage) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def decode_png(data: bytes) -> PILImage | None:
    try:
        with Image.open(BytesIO(data)) as opened:
            opened.load()  # pyright: ignore[reportUnknownMemberType]
            return opened.convert("RGBA")
    except Exception:
        return None


def clip_text(
    draw: ImageDraw.ImageDraw, text: str, font: Font, max_width: float
) -> str:
    if draw.textlength(text, font=font) <= max_width:
        return text
    ellipsis = "…"
    while text and draw.textlength(text + ellipsis, font=font) > max_width:
        text = text[:-1]
    return text + ellipsis


def wrap_text(
    draw: ImageDraw.ImageDraw, text: str, font: Font, max_width: float
) -> list[str]:
    lines: list[str] = []
    for raw_line in text.splitlines() or [""]:
        words = raw_line.split(" ")
        line = ""
        for word in words:
            candidate = word if not line else f"{line} {word}"
            if draw.textlength(candidate, font=font) <= max_width or not line:
                line = candidate
            else:
                lines.append(line)
                line = word
        lines.append(line)
    return lines


def rounded(
    draw: ImageDraw.ImageDraw,
    box: tuple[float, float, float, float],
    fill: str,
    outline: str | None = None,
    width: int = 1,
    radius: int = 6,
) -> None:
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


def _rgb(hex_color: str) -> tuple[int, int, int]:
    value = hex_color.lstrip("#")
    return int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16)


def blend(hex_color: str, alpha: int, base: str) -> tuple[int, int, int]:
    """``hex_color`` at ``alpha`` over ``base``, as an RGB tuple.

    The pictures are RGB, where Pillow ignores a fill's alpha channel, so
    translucency is blended here instead.
    """
    fg = _rgb(hex_color)
    bg = _rgb(base)
    amount = alpha / 255.0
    return tuple(round(fg[i] * amount + bg[i] * (1 - amount)) for i in range(3))  # type: ignore[return-value]


@dataclass(frozen=True, slots=True)
class CandidateSpec:
    label: str
    lon: float | None
    lat: float | None
    score: float | None


__all__ = [
    "ACCENT",
    "ACCENT_SOFT",
    "BAD",
    "BORDER",
    "DIVIDER",
    "Fonts",
    "GOOD",
    "MAP_BG",
    "SUBTLE",
    "SURFACE",
    "TEXT",
    "WARN",
    "BG",
    "CandidateSpec",
    "encode_png",
    "load_fonts",
]
