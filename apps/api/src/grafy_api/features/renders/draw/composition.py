"""Pane chrome and explicit View composite drawing."""

from dataclasses import dataclass

from grafy_core.domain.graph_documents import GraphPresentationViewSplitNode
from PIL import Image, ImageDraw
from PIL.Image import Image as PILImage

from grafy_api.features.renders.layout import layout_split_tree
from grafy_api.features.renders.models import RenderRect
from grafy_api.features.renders.draw.geo import GeoPaneSpec, draw_geo_pane
from grafy_api.features.renders.draw.panes import (
    ImagePaneSpec,
    LiveToolPaneSpec,
    PaneBody,
    TablePaneSpec,
    draw_fallback_pane,
    draw_image_pane,
    draw_live_tool_pane,
    draw_table_pane,
)
from grafy_api.features.renders.draw.primitives import (
    ACCENT,
    ACCENT_SOFT,
    BG,
    DIVIDER,
    SURFACE,
    TEXT,
    Fonts,
    clip_text,
    rounded,
    load_fonts,
)

VIEW_BAR_HEIGHT = 44
_PANE_HEADER_HEIGHT = 30
_ACTIVE_BORDER = 2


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


@dataclass(frozen=True, slots=True)
class PaneFrame:
    pane_id: str
    title: str
    content_kind: str
    active: bool
    rect: RenderRect
    body: PaneBody


def pane_body_size(rect: RenderRect) -> tuple[int, int]:
    """The pixels a pane's body gets below its header strip."""
    return max(1, rect.width), max(1, rect.height - _PANE_HEADER_HEIGHT)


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
    title = clip_text(draw, frame.title, fonts.header, max(1.0, rect.width * 0.6))
    draw.text((8, 8), title, font=fonts.header, fill=TEXT)
    if frame.content_kind:
        badge = clip_text(draw, frame.content_kind, fonts.small, 110)
        badge_w = draw.textlength(badge, font=fonts.small) + 10
        rounded(
            draw,
            (rect.width - badge_w - 6, 7, rect.width - 6, 23),
            ACCENT_SOFT,
            outline=None,
            radius=6,
        )
        draw.text((rect.width - badge_w - 1, 9), badge, font=fonts.small, fill=ACCENT)
    body_image = draw_pane_body(frame.body, *pane_body_size(rect), fonts)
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
        clip_text(draw, spec.view_title, fonts.title, spec.width // 2),
        font=fonts.title,
        fill=TEXT,
    )
    if spec.session_revision is not None:
        badge = f"session rev {spec.session_revision}"
        w = draw.textlength(badge, font=fonts.small) + 12
        rounded(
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
    "PaneFrame",
    "ViewCompositeSpec",
    "draw_pane",
    "draw_pane_body",
    "draw_view",
    "pane_body_size",
]
