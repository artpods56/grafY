"""Table, image, live-tool, and fallback pane body drawing."""

import json
from dataclasses import dataclass
from typing import Literal

from PIL import Image, ImageDraw
from PIL.Image import Image as PILImage

from grafy_api.features.renders.draw.geo import GeoPaneSpec
from grafy_api.features.renders.draw.primitives import (
    ACCENT,
    ACCENT_SOFT,
    BAD,
    BG,
    BORDER,
    DIVIDER,
    GOOD,
    SUBTLE,
    SURFACE,
    TEXT,
    WARN,
    CandidateSpec,
    Fonts,
    clip_text,
    decode_png,
    rounded,
    wrap_text,
)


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
            clip_text(draw, title, fonts.small, col_w - 10),
            font=fonts.small,
            fill=TEXT,
        )

    # Filter badge strip.
    if spec.filter_badges:
        x = 8
        y = header_h + 3
        for badge in spec.filter_badges:
            text = clip_text(draw, badge, fonts.small, 220)
            w = draw.textlength(text, font=fonts.small) + 12
            rounded(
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
                clip_text(draw, value, fonts.small, col_w - 10),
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


def draw_image_pane(
    spec: ImagePaneSpec, width: int, height: int, fonts: Fonts
) -> PILImage:
    image = Image.new("RGB", (width, height), "#F1F5F9")
    draw = ImageDraw.Draw(image)
    footer_h = 22
    body = (0, 0, width, height - footer_h)
    picture = decode_png(spec.png) if spec.png is not None else None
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
        text = clip_text(draw, label, fonts.small, 140)
        w = draw.textlength(text, font=fonts.small) + 14
        x -= w
        rounded(draw, (x, 6, x + w, 22), ACCENT_SOFT, outline=ACCENT, width=1, radius=6)
        draw.text((x + 7, 9), text, font=fonts.small, fill=ACCENT)
        x -= 6
    draw.rectangle((0, height - footer_h, width, height), fill=SURFACE)
    draw.line((0, height - footer_h, width, height - footer_h), fill=DIVIDER, width=1)
    footer = f"page {spec.page + 1} of {spec.page_count}   {spec.source_width}×{spec.source_height} px"
    if spec.summary:
        footer = f"{spec.summary}   {footer}"
    draw.text(
        (8, height - footer_h + 5),
        clip_text(draw, footer, fonts.small, width - 16),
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
        clip_text(draw, spec.tool_title, fonts.header, width - 24),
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
            clip_text(draw, text, fonts.body, width - 46),
            font=fonts.body,
            fill=TEXT,
        )
        y += 20
    if spec.status == "failed" and spec.error:
        lines = wrap_text(draw, spec.error, fonts.small, width - 24)[:3]
        for offset, line in enumerate(reversed(lines)):
            draw.text((12, height - 16 - offset * 13), line, font=fonts.small, fill=BAD)
    return image


def draw_fallback_pane(
    spec: FallbackPaneSpec, width: int, height: int, fonts: Fonts
) -> PILImage:
    image = Image.new("RGB", (width, height), SURFACE)
    draw = ImageDraw.Draw(image)
    card = (16, 16, width - 16, height - 16)
    rounded(draw, card, BG, outline=BORDER, width=1, radius=8)
    draw.text(
        (28, 28),
        clip_text(draw, spec.title, fonts.header, width - 56),
        font=fonts.header,
        fill=TEXT,
    )
    y = 52
    for line in spec.lines[: max(1, (height - 100) // 16)]:
        draw.text(
            (28, y),
            clip_text(draw, line, fonts.body, width - 56),
            font=fonts.body,
            fill=SUBTLE,
        )
        y += 16
    if spec.notice:
        draw.text(
            (28, height - 36),
            clip_text(draw, spec.notice, fonts.small, width - 56),
            font=fonts.small,
            fill=WARN,
        )
    return image


__all__ = [
    "FallbackPaneSpec",
    "ImagePaneSpec",
    "LiveToolPaneSpec",
    "PaneBody",
    "TableCellSpec",
    "TablePaneSpec",
    "draw_fallback_pane",
    "draw_image_pane",
    "draw_live_tool_pane",
    "draw_table_pane",
    "format_table_value",
]
