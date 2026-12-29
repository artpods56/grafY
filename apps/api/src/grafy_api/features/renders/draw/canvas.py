"""Canvas specifications and Pillow drawing."""

from dataclasses import dataclass

from PIL import Image, ImageDraw
from PIL.Image import Image as PILImage

from grafy_api.features.renders.models import WorldBoundsResponse
from grafy_api.features.renders.draw.primitives import (
    ACCENT,
    ACCENT_SOFT,
    BG,
    BORDER,
    DIVIDER,
    SUBTLE,
    SURFACE,
    TEXT,
    Fonts,
    blend,
    clip_text,
    decode_png,
    rounded,
    wrap_text,
    load_fonts,
)


_PORT_TOP = 46
_PORT_STEP = 16
_MAX_PORTS = 8


@dataclass(frozen=True, slots=True)
class CanvasInputSpec:
    name: str
    source_card_ids: tuple[str, ...]
    direct_label: str | None


@dataclass(frozen=True, slots=True)
class CanvasNodeSpec:
    id: str
    operator_id: str
    operator_version: int
    x: float
    y: float
    width: float
    height: float
    input_ports: tuple[CanvasInputSpec, ...]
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
    target_card_id: str


@dataclass(frozen=True, slots=True)
class CanvasFrameSpec:
    id: str
    name: str
    color: str
    x: float
    y: float
    width: float
    height: float


@dataclass(frozen=True, slots=True)
class CanvasNoteSpec:
    id: str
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
    frames: tuple[CanvasFrameSpec, ...]
    notes: tuple[CanvasNoteSpec, ...]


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

    # Frames and notes first, so nodes and cards sit on top.
    for frame in spec.frames:
        box = (
            int(frame.x * scale + offset_x),
            int(frame.y * scale + offset_y),
            int((frame.x + frame.width) * scale + offset_x),
            int((frame.y + frame.height) * scale + offset_y),
        )
        draw.rectangle(
            box,
            fill=blend(frame.color, 18, BG),
            outline=blend(frame.color, 200, BG),
            width=1,
        )
        draw.text(
            (box[0] + 6, box[1] + 4),
            clip_text(draw, frame.name, fonts.header, max(0.0, box[2] - box[0] - 12)),
            font=fonts.header,
            fill=frame.color,
        )
    for note in spec.notes:
        box = (
            int(note.x * scale + offset_x),
            int(note.y * scale + offset_y),
            int((note.x + note.width) * scale + offset_x),
            int((note.y + note.height) * scale + offset_y),
        )
        rounded(draw, box, "#FFFEF5", outline=note.color, width=1, radius=4)
        lines = wrap_text(draw, note.text, fonts.small, max(1.0, box[2] - box[0] - 10))
        for line_index, line in enumerate(lines[: max(1, (box[3] - box[1] - 8) // 13)]):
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
                clip_text(draw, edge.from_port, fonts.small, 90),
                font=fonts.small,
                fill=SUBTLE,
            )
        if edge.to_port:
            draw.text(
                (
                    p3[0] - 4 - draw.textlength(edge.to_port, font=fonts.small),
                    p3[1] - 14,
                ),
                clip_text(draw, edge.to_port, fonts.small, 90),
                font=fonts.small,
                fill=SUBTLE,
            )

    # From a node to the card that shows its output, thinner.
    for link in spec.links:
        source = node_rects.get(link.source_node_id)
        target = card_rects.get(link.target_card_id)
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

    # Draw behind the cards, ending at the same row as the input socket.
    for node in spec.nodes:
        x, y = to_screen((node.x, node.y))
        for index, port in enumerate(node.input_ports[:_MAX_PORTS]):
            p3 = (x, int(y) + _PORT_TOP + index * _PORT_STEP)
            for card_id in port.source_card_ids:
                rect = card_rects[card_id]
                p0 = to_screen((rect[2], (rect[1] + rect[3]) / 2))
                reach = max(16.0, abs(p3[0] - p0[0]) / 2)
                draw.line(
                    _bezier(p0, (p0[0] + reach, p0[1]), (p3[0] - reach, p3[1]), p3),
                    fill=ACCENT,
                    width=2,
                )

    # Artifact cards.
    for card in spec.cards:
        box = (
            int(card.x * scale + offset_x),
            int(card.y * scale + offset_y),
            int((card.x + card.width) * scale + offset_x),
            int((card.y + card.height) * scale + offset_y),
        )
        rounded(draw, box, SURFACE, outline=BORDER, width=1, radius=8)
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
        badge_w = 0.0
        if card.artifact_type and box[2] - box[0] > 140:
            badge = clip_text(draw, card.artifact_type, fonts.small, 90)
            badge_w = draw.textlength(badge, font=fonts.small) + 8
            rounded(
                draw,
                (box[2] - badge_w - 4, box[1] + 3, box[2] - 4, box[1] + 17),
                ACCENT_SOFT,
                outline=None,
                radius=4,
            )
            draw.text(
                (box[2] - badge_w, box[1] + 5), badge, font=fonts.small, fill=ACCENT
            )
        title = clip_text(
            draw,
            card.title or card.id,
            fonts.small,
            max(1.0, box[2] - box[0] - 12 - badge_w),
        )
        draw.text((box[0] + 6, box[1] + 5), title, font=fonts.small, fill=TEXT)
        body_box = (box[0] + 6, box[1] + header_h + 4, box[2] - 6, box[3] - 6)
        if card.thumbnail is not None:
            thumb = decode_png(card.thumbnail)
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
        rounded(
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
        title = clip_text(draw, node.id, fonts.header, max(1.0, box[2] - box[0] - 12))
        draw.text((box[0] + 6, box[1] + 6), title, font=fonts.header, fill=TEXT)
        operator = f"{node.operator_id}@{node.operator_version}"
        draw.text(
            (box[0] + 6, box[1] + header_h + 4),
            clip_text(draw, operator, fonts.small, max(1.0, box[2] - box[0] - 12)),
            font=fonts.small,
            fill=SUBTLE,
        )
        port_top = box[1] + _PORT_TOP
        inputs = node.input_ports[:_MAX_PORTS]
        full_width = any(port.direct_label for port in inputs)
        for index, port in enumerate(inputs):
            cy = port_top + index * _PORT_STEP
            connected = bool(port.source_card_ids or port.direct_label)
            if port.source_card_ids:
                draw.line((box[0], cy, box[0] + 8, cy), fill=ACCENT, width=2)
            draw.ellipse(
                (box[0] + 4, cy - 4, box[0] + 12, cy + 4),
                fill=ACCENT if connected else SURFACE,
                outline=ACCENT,
                width=1,
            )
            text = port.name
            if port.direct_label:
                text = f"{text} ← {port.direct_label}"
            available = (box[2] - box[0]) / (1 if full_width else 2) - 20
            draw.text(
                (box[0] + 16, cy - 6),
                clip_text(draw, text, fonts.small, max(1.0, available)),
                font=fonts.small,
                fill=TEXT if connected else SUBTLE,
            )
        if full_width:
            port_top += len(inputs) * _PORT_STEP
        for index, output in enumerate(node.output_ports[:_MAX_PORTS]):
            cy = port_top + index * _PORT_STEP
            draw.ellipse(
                (box[2] - 12, cy - 4, box[2] - 4, cy + 4),
                fill=ACCENT,
                outline=ACCENT,
                width=1,
            )
            label = clip_text(
                draw, output, fonts.small, max(1.0, (box[2] - box[0]) / 2 - 20)
            )
            draw.text(
                (box[2] - 16 - draw.textlength(label, font=fonts.small), cy - 6),
                label,
                font=fonts.small,
                fill=SUBTLE,
            )
    return image


__all__ = [
    "CanvasCardSpec",
    "CanvasEdgeSpec",
    "CanvasFrameSpec",
    "CanvasInputSpec",
    "CanvasLinkSpec",
    "CanvasNodeSpec",
    "CanvasNoteSpec",
    "CanvasSpec",
    "draw_canvas",
]
