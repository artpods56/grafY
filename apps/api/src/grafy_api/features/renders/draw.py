"""Pillow drawing for headless renders: canvas, panes and the View composite.

Pure and synchronous: everything here takes plain data (the service resolves
artifacts and loads bytes before calling in) and returns a ``PIL.Image``, so the
service can run it through ``asyncio.to_thread`` and keep the event loop free.
No FastAPI, no routes, no fonts on disk: ``ImageFont.load_default(size=...)`` is
the only font source, so no external font files are required.

The look follows the Workbench's light theme: ``#F8FAFC`` canvas with a dot
grid, white cards with ``#CBD5E1`` borders, ``#0F172A`` text, ``#64748B``
secondary text, ``#2563EB`` accent and ``#DBEAFE`` selection fill.
"""

import json
import math
from dataclasses import dataclass
from io import BytesIO
from typing import Literal

from grafy_core.domain.graph_documents import GraphPresentationViewSplitNode
from PIL import Image, ImageDraw, ImageFont
from PIL.Image import Image as PILImage

from .layout import layout_split_tree
from .models import RenderRect, WorldBoundsResponse

# --- theme -------------------------------------------------------------------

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

VIEW_BAR_HEIGHT = 44
_PANE_HEADER_HEIGHT = 30
_ACTIVE_BORDER = 2


#: ``load_default(size=...)`` returns a FreeTypeFont when a scalable face is
#: available and the bitmap ImageFont otherwise; both draw text.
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


def _decode_png(data: bytes) -> PILImage | None:
    try:
        with Image.open(BytesIO(data)) as opened:
            opened.load()  # pyright: ignore[reportUnknownMemberType]
            return opened.convert("RGBA")
    except Exception:
        return None


def _clip_text(
    draw: ImageDraw.ImageDraw, text: str, font: Font, max_width: float
) -> str:
    if draw.textlength(text, font=font) <= max_width:
        return text
    ellipsis = "…"
    while text and draw.textlength(text + ellipsis, font=font) > max_width:
        text = text[:-1]
    return text + ellipsis


def _wrap_text(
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


def _rounded(
    draw: ImageDraw.ImageDraw,
    box: tuple[float, float, float, float],
    fill: str,
    outline: str | None = None,
    width: int = 1,
    radius: int = 6,
) -> None:
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


# --- canvas ------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class CanvasNodeSpec:
    id: str
    operator_id: str
    operator_version: int
    x: float
    y: float
    width: float
    height: float
    input_ports: tuple[str, ...]
    output_ports: tuple[str, ...]
    focused: bool


@dataclass(frozen=True, slots=True)
class CanvasCardSpec:
    id: str
    title: str
    artifact_type: str | None
    x: float
    y: float
    width: float
    height: float
    thumbnail: bytes | None


@dataclass(frozen=True, slots=True)
class CanvasEdgeSpec:
    from_node: str
    from_port: str
    to_node: str
    to_port: str
    enabled: bool


@dataclass(frozen=True, slots=True)
class CanvasLinkSpec:
    source_node_id: str
    target_viewer_id: str


@dataclass(frozen=True, slots=True)
class CanvasAnnotationSpec:
    id: str
    kind: str
    title: str
    text: str
    color: str
    x: float
    y: float
    width: float
    height: float


@dataclass(frozen=True, slots=True)
class CanvasSpec:
    world_bounds: WorldBoundsResponse
    nodes: tuple[CanvasNodeSpec, ...]
    cards: tuple[CanvasCardSpec, ...]
    edges: tuple[CanvasEdgeSpec, ...]
    links: tuple[CanvasLinkSpec, ...]
    annotations: tuple[CanvasAnnotationSpec, ...]


def _world_transform(
    bounds: WorldBoundsResponse, width: int, height: int
) -> tuple[float, float, float]:
    """``(scale, offset_x, offset_y)`` mapping world points into the picture."""
    world_w = max(1.0, bounds.max_x - bounds.min_x)
    world_h = max(1.0, bounds.max_y - bounds.min_y)
    scale = min(width / world_w, height / world_h)
    offset_x = (width - world_w * scale) / 2 - bounds.min_x * scale
    offset_y = (height - world_h * scale) / 2 - bounds.min_y * scale
    return scale, offset_x, offset_y


def _bezier(
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    p3: tuple[float, float],
    steps: int = 24,
) -> list[tuple[float, float]]:
    points: list[tuple[float, float]] = []
    for index in range(steps + 1):
        t = index / steps
        u = 1 - t
        x = u**3 * p0[0] + 3 * u**2 * t * p1[0] + 3 * u * t**2 * p2[0] + t**3 * p3[0]
        y = u**3 * p0[1] + 3 * u**2 * t * p1[1] + 3 * u * t**2 * p2[1] + t**3 * p3[1]
        points.append((x, y))
    return points


def draw_canvas(
    spec: CanvasSpec, width: int, height: int, fonts: Fonts | None = None
) -> PILImage:
    """The whole canvas (or the focused subset) as one image."""
    fonts = fonts or load_fonts()
    image = Image.new("RGB", (width, height), BG)
    draw = ImageDraw.Draw(image)
    scale, offset_x, offset_y = _world_transform(spec.world_bounds, width, height)

    def to_screen(point: tuple[float, float]) -> tuple[float, float]:
        return point[0] * scale + offset_x, point[1] * scale + offset_y

    # Subtle dot grid in screen space.
    step = 24
    for gx in range(step // 2, width, step):
        for gy in range(step // 2, height, step):
            draw.point((gx, gy), fill=DIVIDER)

    node_rects = {
        node.id: (node.x, node.y, node.x + node.width, node.y + node.height)
        for node in spec.nodes
    }
    card_rects = {
        card.id: (card.x, card.y, card.x + card.width, card.y + card.height)
        for card in spec.cards
    }

    # Sections and notes first, so nodes and cards sit on top.
    for annotation in spec.annotations:
        box = (
            int(annotation.x * scale + offset_x),
            int(annotation.y * scale + offset_y),
            int((annotation.x + annotation.width) * scale + offset_x),
            int((annotation.y + annotation.height) * scale + offset_y),
        )
        if annotation.kind == "section":
            draw.rectangle(
                box,
                fill=_blend(annotation.color, 18, BG),
                outline=_blend(annotation.color, 200, BG),
                width=1,
            )
            if annotation.title:
                label = _clip_text(
                    draw, annotation.title, fonts.header, max(0.0, box[2] - box[0] - 12)
                )
                draw.text(
                    (box[0] + 6, box[1] + 4),
                    label,
                    font=fonts.header,
                    fill=annotation.color,
                )
        else:
            _rounded(draw, box, "#FFFEF5", outline=annotation.color, width=1, radius=4)
            if annotation.text:
                lines = _wrap_text(
                    draw, annotation.text, fonts.small, max(1.0, box[2] - box[0] - 10)
                )
                for line_index, line in enumerate(
                    lines[: max(1, (box[3] - box[1] - 8) // 13)]
                ):
                    draw.text(
                        (box[0] + 5, box[1] + 4 + line_index * 13),
                        line,
                        font=fonts.small,
                        fill=TEXT,
                    )

    # Edges between nodes: a horizontal bezier from source right edge to target
    # left edge, in world space projected to the screen.
    for edge in spec.edges:
        source = node_rects.get(edge.from_node)
        target = node_rects.get(edge.to_node)
        if source is None or target is None:
            continue
        p0 = to_screen((source[2], (source[1] + source[3]) / 2))
        p3 = to_screen((target[0], (target[1] + target[3]) / 2))
        reach = max(24.0, abs(p3[0] - p0[0]) / 2)
        points = _bezier(p0, (p0[0] + reach, p0[1]), (p3[0] - reach, p3[1]), p3)
        color = ACCENT if edge.enabled else "#94A3B8"
        if edge.enabled:
            draw.line(points, fill=color, width=2)
        else:
            for index in range(0, len(points) - 1, 2):
                draw.line(
                    [points[index], points[min(index + 1, len(points) - 1)]],
                    fill=color,
                    width=1,
                )
        if edge.from_port:
            draw.text(
                (p0[0] + 4, p0[1] - 14),
                _clip_text(draw, edge.from_port, fonts.small, 90),
                font=fonts.small,
                fill=SUBTLE,
            )
        if edge.to_port:
            draw.text(
                (
                    p3[0] - 4 - draw.textlength(edge.to_port, font=fonts.small),
                    p3[1] - 14,
                ),
                _clip_text(draw, edge.to_port, fonts.small, 90),
                font=fonts.small,
                fill=SUBTLE,
            )

    # Presentation links: node to card, thinner.
    for link in spec.links:
        source = node_rects.get(link.source_node_id)
        target = card_rects.get(link.target_viewer_id)
        if source is None or target is None:
            continue
        p0 = to_screen((source[2], (source[1] + source[3]) / 2))
        p3 = to_screen((target[0], (target[1] + target[3]) / 2))
        reach = max(16.0, abs(p3[0] - p0[0]) / 2)
        draw.line(
            _bezier(p0, (p0[0] + reach, p0[1]), (p3[0] - reach, p3[1]), p3),
            fill="#7C3AED",
            width=1,
        )

    # Artifact cards.
    for card in spec.cards:
        box = (
            int(card.x * scale + offset_x),
            int(card.y * scale + offset_y),
            int((card.x + card.width) * scale + offset_x),
            int((card.y + card.height) * scale + offset_y),
        )
        _rounded(draw, box, SURFACE, outline=BORDER, width=1, radius=8)
        # At overview scale even the header and padding may exceed the card.
        if box[2] - box[0] <= 12 or box[3] - box[1] <= 32:
            continue
        header_h = 22
        draw.rounded_rectangle(
            (box[0], box[1], box[2], box[1] + header_h), radius=8, fill="#F1F5F9"
        )
        draw.rectangle(
            (box[0], box[1] + header_h - 8, box[2], box[1] + header_h), fill="#F1F5F9"
        )
        title = _clip_text(
            draw, card.title or card.id, fonts.small, max(1.0, box[2] - box[0] - 12)
        )
        draw.text((box[0] + 6, box[1] + 5), title, font=fonts.small, fill=TEXT)
        if card.artifact_type:
            badge = _clip_text(draw, card.artifact_type, fonts.small, 90)
            badge_w = draw.textlength(badge, font=fonts.small) + 8
            _rounded(
                draw,
                (box[2] - badge_w - 4, box[1] + 3, box[2] - 4, box[1] + 17),
                ACCENT_SOFT,
                outline=None,
                radius=4,
            )
            draw.text(
                (box[2] - badge_w, box[1] + 5), badge, font=fonts.small, fill=ACCENT
            )
        body_box = (box[0] + 6, box[1] + header_h + 4, box[2] - 6, box[3] - 6)
        if card.thumbnail is not None:
            thumb = _decode_png(card.thumbnail)
            if thumb is not None:
                bw = max(1, body_box[2] - body_box[0])
                bh = max(1, body_box[3] - body_box[1])
                fit = min(bw / thumb.width, bh / thumb.height)
                tw, th = max(1, int(thumb.width * fit)), max(1, int(thumb.height * fit))
                resized = thumb.resize((tw, th), Image.Resampling.LANCZOS)
                image.paste(
                    resized,
                    (body_box[0] + (bw - tw) // 2, body_box[1] + (bh - th) // 2),
                )
                draw.rectangle(
                    (
                        body_box[0] + (bw - tw) // 2,
                        body_box[1] + (bh - th) // 2,
                        body_box[0] + (bw - tw) // 2 + tw,
                        body_box[1] + (bh - th) // 2 + th,
                    ),
                    outline=BORDER,
                )
        else:
            draw.rectangle(body_box, fill="#F8FAFC", outline=DIVIDER)
            draw.text(
                (body_box[0] + 6, body_box[1] + 6),
                "artifact preview",
                font=fonts.small,
                fill=SUBTLE,
            )

    # Nodes on top of everything else.
    for node in spec.nodes:
        box = (
            int(node.x * scale + offset_x),
            int(node.y * scale + offset_y),
            int((node.x + node.width) * scale + offset_x),
            int((node.y + node.height) * scale + offset_y),
        )
        outline = ACCENT if node.focused else BORDER
        _rounded(
            draw,
            box,
            SURFACE,
            outline=outline,
            width=2 if node.focused else 1,
            radius=8,
        )
        header_h = 26
        draw.rounded_rectangle(
            (box[0], box[1], box[2], box[1] + header_h), radius=8, fill="#E2E8F0"
        )
        draw.rectangle(
            (box[0], box[1] + header_h - 8, box[2], box[1] + header_h), fill="#E2E8F0"
        )
        title = _clip_text(draw, node.id, fonts.header, max(1.0, box[2] - box[0] - 12))
        draw.text((box[0] + 6, box[1] + 6), title, font=fonts.header, fill=TEXT)
        operator = f"{node.operator_id}@{node.operator_version}"
        draw.text(
            (box[0] + 6, box[1] + header_h + 4),
            _clip_text(draw, operator, fonts.small, max(1.0, box[2] - box[0] - 12)),
            font=fonts.small,
            fill=SUBTLE,
        )
        port_top = box[1] + header_h + 20
        for index, port in enumerate(node.input_ports[:8]):
            cy = port_top + index * 16
            draw.ellipse(
                (box[0] + 4, cy - 4, box[0] + 12, cy + 4),
                fill=SURFACE,
                outline=ACCENT,
                width=1,
            )
            draw.text(
                (box[0] + 16, cy - 6),
                _clip_text(
                    draw, port, fonts.small, max(1.0, (box[2] - box[0]) / 2 - 20)
                ),
                font=fonts.small,
                fill=SUBTLE,
            )
        for index, port in enumerate(node.output_ports[:8]):
            cy = port_top + index * 16
            draw.ellipse(
                (box[2] - 12, cy - 4, box[2] - 4, cy + 4),
                fill=ACCENT,
                outline=ACCENT,
                width=1,
            )
            label = _clip_text(
                draw, port, fonts.small, max(1.0, (box[2] - box[0]) / 2 - 20)
            )
            draw.text(
                (box[2] - 16 - draw.textlength(label, font=fonts.small), cy - 6),
                label,
                font=fonts.small,
                fill=SUBTLE,
            )
    return image


def _rgb(hex_color: str) -> tuple[int, int, int]:
    value = hex_color.lstrip("#")
    return int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16)


def _blend(hex_color: str, alpha: int, base: str) -> tuple[int, int, int]:
    """``hex_color`` at ``alpha`` over ``base``, as an RGB tuple.

    The pictures are RGB, where Pillow ignores a fill's alpha channel, so
    translucency is blended here instead.
    """
    fg = _rgb(hex_color)
    bg = _rgb(base)
    amount = alpha / 255.0
    return tuple(round(fg[i] * amount + bg[i] * (1 - amount)) for i in range(3))  # type: ignore[return-value]


# --- pane bodies ---------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class TableCellSpec:
    row_index: int
    values: tuple[str, ...]  # one formatted string per column


@dataclass(frozen=True, slots=True)
class TablePaneSpec:
    column_titles: tuple[str, ...]
    cells: tuple[TableCellSpec, ...]
    total_rows: int
    selected_indices: frozenset[int]
    focus_index: int | None
    filter_badges: tuple[str, ...]
    truncated: bool


@dataclass(frozen=True, slots=True)
class GeoFeatureSpec:
    index: int
    kind: Literal["point", "line", "polygon", "other"]
    points: tuple[tuple[float, float], ...]
    rings: tuple[tuple[tuple[float, float], ...], ...]


@dataclass(frozen=True, slots=True)
class GeoLayerSpec:
    title: str
    features: tuple[GeoFeatureSpec, ...]
    bounds: tuple[float, float, float, float] | None


@dataclass(frozen=True, slots=True)
class RasterSpec:
    png: bytes
    bounds: tuple[float, float, float, float]


@dataclass(frozen=True, slots=True)
class MapViewportSpec:
    center_lon: float
    center_lat: float
    zoom: float
    bearing: float


@dataclass(frozen=True, slots=True)
class CandidateSpec:
    label: str
    lon: float | None
    lat: float | None
    score: float | None


@dataclass(frozen=True, slots=True)
class GeoPaneSpec:
    layers: tuple[GeoLayerSpec, ...]
    raster: tuple[RasterSpec, ...]
    viewport: MapViewportSpec | None
    selected_indices: frozenset[int]
    candidates: tuple[CandidateSpec, ...]
    feature_count: int
    truncated: bool
    bounds_text: str


@dataclass(frozen=True, slots=True)
class ImagePaneSpec:
    png: bytes | None
    source_width: int
    source_height: int
    page: int
    page_count: int
    region_labels: tuple[str, ...]
    summary: str


@dataclass(frozen=True, slots=True)
class LiveToolPaneSpec:
    tool_title: str
    status: Literal["pending", "ready", "failed"] | None
    candidates: tuple[CandidateSpec, ...]
    error: str | None


@dataclass(frozen=True, slots=True)
class FallbackPaneSpec:
    title: str
    lines: tuple[str, ...]
    notice: str


type PaneBody = (
    TablePaneSpec | GeoPaneSpec | ImagePaneSpec | LiveToolPaneSpec | FallbackPaneSpec
)


def format_table_value(value: object) -> str:
    if value is None:
        return "—"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float, str)):
        return str(value)
    return json.dumps(value, ensure_ascii=False, default=str)[:120]


def draw_table_pane(
    spec: TablePaneSpec, width: int, height: int, fonts: Fonts
) -> PILImage:
    image = Image.new("RGB", (width, height), SURFACE)
    draw = ImageDraw.Draw(image)
    header_h = 26
    badge_h = 20 if spec.filter_badges else 0
    top = header_h + badge_h + (4 if spec.filter_badges else 0)
    footer_h = 22
    row_h = 22
    row_number_w = 44

    # Header.
    draw.rectangle((0, 0, width, header_h), fill="#F1F5F9")
    draw.line((0, header_h, width, header_h), fill=DIVIDER, width=1)
    draw.text((8, 7), "#", font=fonts.small, fill=SUBTLE)
    col_w = max(40, (width - row_number_w) // max(1, len(spec.column_titles)))
    for index, title in enumerate(spec.column_titles):
        x = row_number_w + index * col_w + 6
        draw.text(
            (x, 7),
            _clip_text(draw, title, fonts.small, col_w - 10),
            font=fonts.small,
            fill=TEXT,
        )

    # Filter badge strip.
    if spec.filter_badges:
        x = 8
        y = header_h + 3
        for badge in spec.filter_badges:
            text = _clip_text(draw, badge, fonts.small, 220)
            w = draw.textlength(text, font=fonts.small) + 12
            _rounded(
                draw,
                (x, y, x + w, y + badge_h - 4),
                ACCENT_SOFT,
                outline=None,
                radius=8,
            )
            draw.text((x + 6, y + 3), text, font=fonts.small, fill=ACCENT)
            x += w + 6

    # Rows.
    visible_h = height - top - footer_h
    max_rows = max(1, visible_h // row_h)
    for row_number, cell in enumerate(spec.cells[:max_rows]):
        y = top + row_number * row_h
        selected = cell.row_index in spec.selected_indices
        fill = ACCENT_SOFT if selected else (SURFACE if row_number % 2 == 0 else BG)
        draw.rectangle((0, y, width, y + row_h), fill=fill)
        if selected:
            draw.rectangle((0, y, 3, y + row_h), fill=ACCENT)
        if spec.focus_index is not None and cell.row_index == spec.focus_index:
            draw.rectangle(
                (4, y + 3, row_number_w - 6, y + row_h - 3), outline=ACCENT, width=1
            )
        draw.text((8, y + 5), str(cell.row_index), font=fonts.small, fill=SUBTLE)
        for index, value in enumerate(cell.values):
            x = row_number_w + index * col_w + 6
            draw.text(
                (x, y + 5),
                _clip_text(draw, value, fonts.small, col_w - 10),
                font=fonts.small,
                fill=TEXT,
            )
    draw.line((0, height - footer_h, width, height - footer_h), fill=DIVIDER, width=1)
    shown = min(len(spec.cells), max_rows)
    footer = f"{shown} of {spec.total_rows} rows"
    if spec.truncated:
        footer += " — truncated"
    draw.text((8, height - footer_h + 5), footer, font=fonts.small, fill=SUBTLE)
    return image


def _mercator(lon: float, lat: float, world_size: float) -> tuple[float, float]:
    x = (lon + 180.0) / 360.0 * world_size
    clamped = max(-85.0, min(85.0, lat))
    s = math.sin(math.radians(clamped))
    y = (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * world_size
    return x, y


def draw_geo_pane(spec: GeoPaneSpec, width: int, height: int, fonts: Fonts) -> PILImage:
    image = Image.new("RGB", (width, height), MAP_BG)
    draw = ImageDraw.Draw(image)
    footer_h = 22
    body_h = height - footer_h

    all_bounds: list[tuple[float, float, float, float]] = []
    for layer in spec.layers:
        if layer.bounds is not None:
            all_bounds.append(layer.bounds)
    for raster in spec.raster:
        all_bounds.append(raster.bounds)

    world_size: float
    center_world: tuple[float, float]
    scale = 1.0
    bearing = 0.0
    if spec.viewport is not None:
        world_size = 256.0 * (2.0**spec.viewport.zoom)
        center_world = _mercator(
            spec.viewport.center_lon, spec.viewport.center_lat, world_size
        )
        bearing = math.radians(spec.viewport.bearing)
    else:
        # Auto-fit the layer bounds, measured in Mercator space because y is
        # not linear in latitude.
        if all_bounds:
            min_lon = min(b[0] for b in all_bounds)
            min_lat = min(b[1] for b in all_bounds)
            max_lon = max(b[2] for b in all_bounds)
            max_lat = max(b[3] for b in all_bounds)
        else:
            min_lon, min_lat, max_lon, max_lat = -1.0, -1.0, 1.0, 1.0
        world_size = 256.0 * 64.0
        corners = [
            _mercator(lon, lat, world_size)
            for lon, lat in ((min_lon, min_lat), (max_lon, max_lat))
        ]
        span_wx = max(1e-9, corners[1][0] - corners[0][0])
        span_wy = max(1e-9, corners[1][1] - corners[0][1])
        pad = 28.0
        scale = min((width - 2 * pad) / span_wx, (body_h - 2 * pad) / span_wy)
        center_world = _mercator(
            (min_lon + max_lon) / 2, (min_lat + max_lat) / 2, world_size
        )
    cos_b, sin_b = math.cos(bearing), math.sin(bearing)

    def project(lon: float, lat: float) -> tuple[float, float]:
        wx, wy = _mercator(lon, lat, world_size)
        dx, dy = wx - center_world[0], wy - center_world[1]
        rx = dx * cos_b - dy * sin_b
        ry = (dx * sin_b + dy * cos_b) if bearing else dy
        return width / 2 + rx * scale, body_h / 2 + ry * scale

    # Raster layers underneath, stretched over their bounds.
    for raster in spec.raster:
        picture = _decode_png(raster.png)
        if picture is None:
            continue
        west, south, east, north = raster.bounds
        corners = [
            project(west, north),
            project(east, north),
            project(east, south),
            project(west, south),
        ]
        min_x = min(c[0] for c in corners)
        max_x = max(c[0] for c in corners)
        min_y = min(c[1] for c in corners)
        max_y = max(c[1] for c in corners)
        w = max(1, int(max_x - min_x))
        h = max(1, int(max_y - min_y))
        if w * h > 4_000_000:
            continue
        resized = picture.resize((w, h), Image.Resampling.BILINEAR).convert("RGB")
        image.paste(resized, (int(min_x), int(min_y)))

    # Vector features.
    for layer in spec.layers:
        for feature in layer.features:
            selected = feature.index in spec.selected_indices
            if feature.kind == "point" and feature.points:
                px, py = project(*feature.points[0])
                radius = 6 if selected else 4
                draw.ellipse(
                    (px - radius, py - radius, px + radius, py + radius),
                    fill="#F59E0B" if selected else ACCENT,
                    outline=SURFACE,
                    width=1,
                )
            elif feature.kind == "line" and len(feature.points) >= 2:
                points = [project(lon, lat) for lon, lat in feature.points]
                draw.line(
                    points,
                    fill="#F59E0B" if selected else ACCENT,
                    width=3 if selected else 2,
                )
            elif feature.kind == "polygon" and feature.rings:
                for ring in feature.rings:
                    if len(ring) < 3:
                        continue
                    points = [project(lon, lat) for lon, lat in ring]
                    fill_color = "#F59E0B" if selected else ACCENT
                    draw.polygon(
                        points,
                        fill=_blend(fill_color, 90, MAP_BG),
                        outline=fill_color,
                    )

    # Numbered candidate pins.
    for number, candidate in enumerate(spec.candidates, start=1):
        if candidate.lon is None or candidate.lat is None:
            continue
        px, py = project(candidate.lon, candidate.lat)
        radius = 9
        draw.ellipse(
            (px - radius, py - radius, px + radius, py + radius),
            fill=TEXT,
            outline=SURFACE,
            width=2,
        )
        label = str(number)
        lw = draw.textlength(label, font=fonts.body)
        draw.text((px - lw / 2, py - 6), label, font=fonts.body, fill=SURFACE)

    draw.rectangle((0, body_h, width, height), fill=SURFACE)
    draw.line((0, body_h, width, body_h), fill=DIVIDER, width=1)
    footer = f"{spec.feature_count} features"
    if spec.truncated:
        footer += " — truncated"
    footer = f"{footer}   {spec.bounds_text}"
    draw.text(
        (8, body_h + 5),
        _clip_text(draw, footer, fonts.small, width - 16),
        font=fonts.small,
        fill=SUBTLE,
    )
    return image


def draw_image_pane(
    spec: ImagePaneSpec, width: int, height: int, fonts: Fonts
) -> PILImage:
    image = Image.new("RGB", (width, height), "#F1F5F9")
    draw = ImageDraw.Draw(image)
    footer_h = 22
    body = (0, 0, width, height - footer_h)
    picture = _decode_png(spec.png) if spec.png is not None else None
    if picture is not None:
        bw = body[2] - body[0] - 16
        bh = body[3] - body[1] - 16
        fit = min(bw / picture.width, bh / picture.height)
        tw, th = max(1, int(picture.width * fit)), max(1, int(picture.height * fit))
        resized = picture.resize((tw, th), Image.Resampling.LANCZOS).convert("RGB")
        ox, oy = body[0] + 8 + (bw - tw) // 2, body[1] + 8 + (bh - th) // 2
        image.paste(resized, (ox, oy))
        draw.rectangle((ox, oy, ox + tw, oy + th), outline=BORDER, width=1)
    else:
        draw.rectangle(
            (body[0] + 8, body[1] + 8, body[2] - 8, body[3] - 8),
            fill=SURFACE,
            outline=DIVIDER,
        )
        draw.text(
            (body[0] + 16, body[1] + 16),
            "No preview available",
            font=fonts.body,
            fill=SUBTLE,
        )
    # Highlighted region chips for selected region items.
    x = width - 8
    for label in reversed(spec.region_labels[:6]):
        text = _clip_text(draw, label, fonts.small, 140)
        w = draw.textlength(text, font=fonts.small) + 14
        x -= w
        _rounded(
            draw, (x, 6, x + w, 22), ACCENT_SOFT, outline=ACCENT, width=1, radius=6
        )
        draw.text((x + 7, 9), text, font=fonts.small, fill=ACCENT)
        x -= 6
    draw.rectangle((0, height - footer_h, width, height), fill=SURFACE)
    draw.line((0, height - footer_h, width, height - footer_h), fill=DIVIDER, width=1)
    footer = f"page {spec.page + 1} of {spec.page_count}   {spec.source_width}×{spec.source_height} px"
    if spec.summary:
        footer = f"{spec.summary}   {footer}"
    draw.text(
        (8, height - footer_h + 5),
        _clip_text(draw, footer, fonts.small, width - 16),
        font=fonts.small,
        fill=SUBTLE,
    )
    return image


_STATUS_COLORS: dict[str, str] = {"pending": WARN, "ready": GOOD, "failed": BAD}


def draw_live_tool_pane(
    spec: LiveToolPaneSpec, width: int, height: int, fonts: Fonts
) -> PILImage:
    """A live-tool pane. It only ever draws what a session already holds."""
    image = Image.new("RGB", (width, height), SURFACE)
    draw = ImageDraw.Draw(image)
    draw.text(
        (12, 12),
        _clip_text(draw, spec.tool_title, fonts.header, width - 24),
        font=fonts.header,
        fill=TEXT,
    )
    status = spec.status or "idle"
    color = _STATUS_COLORS.get(status, SUBTLE)
    draw.text((12, 34), f"status: {status}", font=fonts.small, fill=color)
    y = 56
    if not spec.candidates and status == "idle":
        draw.text(
            (12, y),
            "Run the bound live tool to see its candidates here.",
            font=fonts.body,
            fill=SUBTLE,
        )
    for number, candidate in enumerate(spec.candidates[:24], start=1):
        if y > height - 24:
            draw.text((12, y), "…", font=fonts.small, fill=SUBTLE)
            break
        draw.ellipse((12, y, 26, y + 14), fill=TEXT)
        label = str(number)
        draw.text(
            (19 - draw.textlength(label, font=fonts.small) / 2, y + 2),
            label,
            font=fonts.small,
            fill=SURFACE,
        )
        text = candidate.label
        if candidate.score is not None:
            text = f"{text}  ({candidate.score:.3f})"
        if candidate.lon is not None and candidate.lat is not None:
            text = f"{text}  {candidate.lon:.5f}, {candidate.lat:.5f}"
        draw.text(
            (34, y + 2),
            _clip_text(draw, text, fonts.body, width - 46),
            font=fonts.body,
            fill=TEXT,
        )
        y += 20
    if spec.status == "failed" and spec.error:
        lines = _wrap_text(draw, spec.error, fonts.small, width - 24)[:3]
        for offset, line in enumerate(reversed(lines)):
            draw.text((12, height - 16 - offset * 13), line, font=fonts.small, fill=BAD)
    return image


def draw_fallback_pane(
    spec: FallbackPaneSpec, width: int, height: int, fonts: Fonts
) -> PILImage:
    image = Image.new("RGB", (width, height), SURFACE)
    draw = ImageDraw.Draw(image)
    card = (16, 16, width - 16, height - 16)
    _rounded(draw, card, BG, outline=BORDER, width=1, radius=8)
    draw.text(
        (28, 28),
        _clip_text(draw, spec.title, fonts.header, width - 56),
        font=fonts.header,
        fill=TEXT,
    )
    y = 52
    for line in spec.lines[: max(1, (height - 100) // 16)]:
        draw.text(
            (28, y),
            _clip_text(draw, line, fonts.body, width - 56),
            font=fonts.body,
            fill=SUBTLE,
        )
        y += 16
    if spec.notice:
        draw.text(
            (28, height - 36),
            _clip_text(draw, spec.notice, fonts.small, width - 56),
            font=fonts.small,
            fill=WARN,
        )
    return image


def draw_pane_body(
    body: PaneBody, width: int, height: int, fonts: Fonts | None = None
) -> PILImage:
    fonts = fonts or load_fonts()
    if isinstance(body, TablePaneSpec):
        return draw_table_pane(body, width, height, fonts)
    if isinstance(body, GeoPaneSpec):
        return draw_geo_pane(body, width, height, fonts)
    if isinstance(body, ImagePaneSpec):
        return draw_image_pane(body, width, height, fonts)
    if isinstance(body, LiveToolPaneSpec):
        return draw_live_tool_pane(body, width, height, fonts)
    return draw_fallback_pane(body, width, height, fonts)


# --- pane chrome and View composite --------------------------------------------


@dataclass(frozen=True, slots=True)
class PaneFrame:
    pane_id: str
    title: str
    content_kind: str
    active: bool
    rect: RenderRect
    body: PaneBody


def draw_pane(frame: PaneFrame, fonts: Fonts | None = None) -> PILImage:
    """One pane with its header strip; the View composite pastes these."""
    fonts = fonts or load_fonts()
    rect = frame.rect
    image = Image.new("RGB", (max(1, rect.width), max(1, rect.height)), SURFACE)
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, rect.width, _PANE_HEADER_HEIGHT), fill="#F1F5F9")
    draw.line(
        (0, _PANE_HEADER_HEIGHT, rect.width, _PANE_HEADER_HEIGHT), fill=DIVIDER, width=1
    )
    title = _clip_text(draw, frame.title, fonts.header, max(1.0, rect.width * 0.6))
    draw.text((8, 8), title, font=fonts.header, fill=TEXT)
    if frame.content_kind:
        badge = _clip_text(draw, frame.content_kind, fonts.small, 110)
        badge_w = draw.textlength(badge, font=fonts.small) + 10
        _rounded(
            draw,
            (rect.width - badge_w - 6, 7, rect.width - 6, 23),
            ACCENT_SOFT,
            outline=None,
            radius=6,
        )
        draw.text((rect.width - badge_w - 1, 9), badge, font=fonts.small, fill=ACCENT)
    body_image = draw_pane_body(
        frame.body, max(1, rect.width), max(1, rect.height - _PANE_HEADER_HEIGHT), fonts
    )
    image.paste(body_image, (0, _PANE_HEADER_HEIGHT))
    draw.rectangle((0, 0, rect.width - 1, rect.height - 1), outline=DIVIDER, width=1)
    if frame.active:
        # Same inset accent outline as the web's flow-highlighted pane cell.
        draw.rectangle(
            (
                _ACTIVE_BORDER - 1,
                _ACTIVE_BORDER - 1,
                rect.width - _ACTIVE_BORDER,
                rect.height - _ACTIVE_BORDER,
            ),
            outline=ACCENT,
            width=_ACTIVE_BORDER,
        )
    return image


@dataclass(frozen=True, slots=True)
class ViewCompositeSpec:
    view_title: str
    session_revision: int | None
    width: int
    height: int
    area: RenderRect  # where the split tree goes (below the view bar)
    root: GraphPresentationViewSplitNode
    frames: tuple[PaneFrame, ...]


def draw_view(spec: ViewCompositeSpec, fonts: Fonts | None = None) -> PILImage:
    """A whole View: top bar with title and session badge, panes in their rects."""
    fonts = fonts or load_fonts()
    image = Image.new("RGB", (spec.width, spec.height), BG)
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, spec.width, VIEW_BAR_HEIGHT), fill=SURFACE)
    draw.line((0, VIEW_BAR_HEIGHT, spec.width, VIEW_BAR_HEIGHT), fill=DIVIDER, width=1)
    draw.text(
        (12, 14),
        _clip_text(draw, spec.view_title, fonts.title, spec.width // 2),
        font=fonts.title,
        fill=TEXT,
    )
    if spec.session_revision is not None:
        badge = f"session rev {spec.session_revision}"
        w = draw.textlength(badge, font=fonts.small) + 12
        _rounded(
            draw,
            (spec.width - w - 10, 12, spec.width - 10, 32),
            ACCENT_SOFT,
            outline=None,
            radius=8,
        )
        draw.text((spec.width - w - 4, 16), badge, font=fonts.small, fill=ACCENT)
    rects = layout_split_tree(spec.root, spec.area)
    frames = {frame.pane_id: frame for frame in spec.frames}
    for pane_id, rect in rects.items():
        frame = frames.get(pane_id)
        if frame is None:
            continue
        pane_image = draw_pane(frame, fonts)
        image.paste(pane_image, (rect.x, rect.y))
    return image


__all__ = [
    "VIEW_BAR_HEIGHT",
    "Fonts",
    "load_fonts",
    "encode_png",
    "CanvasNodeSpec",
    "CanvasCardSpec",
    "CanvasEdgeSpec",
    "CanvasLinkSpec",
    "CanvasAnnotationSpec",
    "CanvasSpec",
    "draw_canvas",
    "TablePaneSpec",
    "TableCellSpec",
    "GeoFeatureSpec",
    "GeoLayerSpec",
    "RasterSpec",
    "MapViewportSpec",
    "CandidateSpec",
    "GeoPaneSpec",
    "ImagePaneSpec",
    "LiveToolPaneSpec",
    "FallbackPaneSpec",
    "PaneBody",
    "format_table_value",
    "draw_pane_body",
    "PaneFrame",
    "draw_pane",
    "ViewCompositeSpec",
    "draw_view",
]
