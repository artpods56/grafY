"""Draw text regions and a native-pixel grid over a rendered TIFF crop.

Everything is drawn inside the picture, so a pixel ``u`` across always shows native
column ``crop.x + u / scale``.

The picture's sides are rounded separately, so shapes are placed with one scale per
axis: ``output_width / crop.width`` and ``output_height / crop.height``.
``crop.scale`` is the longer side's scale, the one a reader converts back with.
"""

from collections.abc import Sequence
from collections.abc import Set as AbstractSet
from io import BytesIO
from typing import Final, Literal

from PIL import Image, ImageDraw
from PIL.Image import Image as PILImage

from grafy_api.features.artifacts.regions.contracts import (
    TiffRegionCrop,
    VisibleTiffRegion,
)
from grafy_api.shared.fonts import Font, unicode_font

type Color = tuple[int, int, int]
type Point = tuple[float, float]

HIGHLIGHTED: Final[Color] = (245, 130, 10)
TRANSCRIBED: Final[Color] = (16, 150, 90)
UNTRANSCRIBED: Final[Color] = (37, 99, 235)

_GRID_COLOR: Final = (51, 65, 85, 80)
_TICK_BACKING: Final = (15, 23, 42, 170)
_WHITE: Final = (255, 255, 255, 255)
_FILL_ALPHA: Final = 45
_LABEL_ALPHA: Final = 235

_GRID_STEPS: Final = (25, 50, 100, 200, 250, 500)
_MIN_GRID_SPACING: Final = 80.0
_MAX_LABEL_CHARS: Final = 24
_LABEL_FONT_SIZE: Final = 13
_TICK_FONT_SIZE: Final = 11
_BADGE_PADDING: Final = 3


def draw_regions(
    png: bytes,
    crop: TiffRegionCrop,
    regions: Sequence[VisibleTiffRegion],
    *,
    highlights: AbstractSet[int] = frozenset(),
    show_grid: bool = True,
    grid_step_px: int | None = None,
    show_labels: Literal["index", "index_and_text", "none"] = "index",
) -> bytes:
    """Return ``png`` with its regions outlined, at the same size."""
    canvas = _flatten(png)
    if canvas.size != (crop.output_width, crop.output_height):
        raise ValueError(
            f"Picture is {canvas.size[0]}x{canvas.size[1]}, but the crop says "
            f"{crop.output_width}x{crop.output_height}"
        )
    # An "RGBA" draw on an RGB picture blends each shape over what is already there.
    draw = ImageDraw.Draw(canvas, "RGBA")

    step = grid_step_px or _auto_grid_step(crop.scale)
    if show_grid:
        _draw_grid_lines(draw, crop, step)

    # Highlighted regions go last so that no neighbour covers them.
    ordered = sorted(regions, key=lambda region: region.index in highlights)
    outlines = [_to_canvas(region, crop) for region in ordered]
    for region, points in zip(ordered, outlines, strict=True):
        draw.polygon(points, fill=(*_color(region, highlights), _FILL_ALPHA))
    for region, points in zip(ordered, outlines, strict=True):
        draw.line(
            [*points, *points[:2]],
            fill=(*_color(region, highlights), 255),
            width=3 if region.index in highlights else 2,
            joint="curve",
        )

    if show_grid:
        _draw_tick_labels(draw, crop, step)
    if show_labels != "none":
        font = unicode_font(_LABEL_FONT_SIZE)
        for region, points in zip(ordered, outlines, strict=True):
            left, top = min(points, key=lambda point: (point[1], point[0]))
            label = _label(region, with_text=show_labels == "index_and_text")
            _, height = _badge_size(draw, label, font)
            backing = (*_color(region, highlights), _LABEL_ALPHA)
            _draw_badge(draw, canvas.size, (left, top - height), label, font, backing)

    buffer = BytesIO()
    canvas.save(buffer, format="PNG")
    return buffer.getvalue()


def _flatten(png: bytes) -> PILImage:
    """Decode a picture onto white, because masked rasters are transparent."""
    with Image.open(BytesIO(png)) as opened:
        picture = opened.convert("RGBA")
    background = Image.new("RGB", picture.size, (255, 255, 255))
    background.paste(picture, mask=picture.getchannel("A"))
    return background


def _to_canvas(region: VisibleTiffRegion, crop: TiffRegionCrop) -> list[Point]:
    # ``crop.scale`` is one rounded number for both axes. The sizes are exact.
    scale_x = crop.output_width / crop.width
    scale_y = crop.output_height / crop.height
    return [((x - crop.x) * scale_x, (y - crop.y) * scale_y) for x, y in region.polygon]


def _transcription(region: VisibleTiffRegion) -> str | None:
    """The recognizer's reading, else the region's own text, on one line."""
    for text in (region.reading_text, region.text):
        if text is not None and text.strip():
            return " ".join(text.split())
    return None


def _color(region: VisibleTiffRegion, highlights: AbstractSet[int]) -> Color:
    if region.index in highlights:
        return HIGHLIGHTED
    if _transcription(region) is not None:
        return TRANSCRIBED
    return UNTRANSCRIBED


def _label(region: VisibleTiffRegion, *, with_text: bool) -> str:
    text = _transcription(region) if with_text else None
    if text is None:
        return f"#{region.index}"
    if len(text) > _MAX_LABEL_CHARS:
        text = text[:_MAX_LABEL_CHARS].rstrip() + "…"
    return f"#{region.index} {text}"


def _auto_grid_step(scale: float) -> int:
    for step in _GRID_STEPS:
        if step * scale >= _MIN_GRID_SPACING:
            return step
    return _GRID_STEPS[-1]


def _ticks(start: int, length: int, step: int) -> range:
    """Multiples of ``step`` in native page pixels, from ``start`` onward."""
    first = -(-start // step) * step
    return range(first, start + length, step)


def _draw_grid_lines(
    draw: ImageDraw.ImageDraw, crop: TiffRegionCrop, step: int
) -> None:
    for tick in _ticks(crop.x, crop.width, step):
        u = int((tick - crop.x) * crop.output_width / crop.width)
        draw.line([(u, 0), (u, crop.output_height - 1)], fill=_GRID_COLOR)
    for tick in _ticks(crop.y, crop.height, step):
        v = int((tick - crop.y) * crop.output_height / crop.height)
        draw.line([(0, v), (crop.output_width - 1, v)], fill=_GRID_COLOR)


def _draw_tick_labels(
    draw: ImageDraw.ImageDraw, crop: TiffRegionCrop, step: int
) -> None:
    """Number the lines along the top and left edges, skipping any that collide."""
    size = (crop.output_width, crop.output_height)
    font = unicode_font(_TICK_FONT_SIZE)
    _, row_height = _badge_size(draw, "0", font)

    free_from = 0.0
    for tick in _ticks(crop.x, crop.width, step):
        u = (tick - crop.x) * crop.output_width / crop.width + 1
        width, _ = _badge_size(draw, str(tick), font)
        if u < free_from or u + width > crop.output_width:
            continue
        _draw_badge(draw, size, (u, 0), str(tick), font, _TICK_BACKING)
        free_from = u + width + 2

    # The top row belongs to the column numbers, so a number that falls in it
    # moves just below.
    below_columns = row_height + 1.0
    free_from = below_columns
    for tick in _ticks(crop.y, crop.height, step):
        v = max((tick - crop.y) * crop.output_height / crop.height + 1, below_columns)
        if v < free_from or v + row_height > crop.output_height:
            continue
        _draw_badge(draw, size, (0, v), str(tick), font, _TICK_BACKING)
        free_from = v + row_height + 2


def _badge_size(
    draw: ImageDraw.ImageDraw, text: str, font: Font
) -> tuple[float, float]:
    # Digits and capitals with descenders give every badge of a font one height.
    _, top, _, bottom = draw.textbbox((0, 0), "0Йр", font=font)
    width = draw.textlength(text, font=font)
    return width + 2 * _BADGE_PADDING, bottom - top + 2 * _BADGE_PADDING


def _draw_badge(
    draw: ImageDraw.ImageDraw,
    canvas_size: tuple[int, int],
    position: Point,
    text: str,
    font: Font,
    backing: tuple[int, int, int, int],
) -> None:
    """Draw text on a rounded backing, moved inside the picture when it would spill."""
    width, height = _badge_size(draw, text, font)
    left = max(0.0, min(position[0], canvas_size[0] - 1 - width))
    top = max(0.0, min(position[1], canvas_size[1] - 1 - height))
    draw.rounded_rectangle(
        (left, top, left + width, top + height), radius=3, fill=backing
    )
    _, ink_top, _, _ = draw.textbbox((0, 0), "0Йр", font=font)
    draw.text(
        (left + _BADGE_PADDING, top + _BADGE_PADDING - ink_top),
        text,
        font=font,
        fill=_WHITE,
    )
