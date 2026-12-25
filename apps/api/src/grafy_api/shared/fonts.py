"""Pillow fonts that cover Cyrillic and other non-Latin labels."""

from PIL import ImageFont

type Font = ImageFont.FreeTypeFont | ImageFont.ImageFont

_UNICODE_FONT_PATHS: tuple[str, ...] = (
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
)


def unicode_font(size: int) -> Font:
    """The first installed Unicode font, or Pillow's bundled one."""
    for path in _UNICODE_FONT_PATHS:
        try:
            return ImageFont.truetype(path, size=size)
        except OSError:
            continue
    return ImageFont.load_default(size=size)
