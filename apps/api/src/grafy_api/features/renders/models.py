"""Constants and metadata models of the headless render contract (issue #503).

The metadata of what a PNG shows travels in the ``X-Grafy-Render`` response
header as JSON (``model_dump_json(ensure_ascii=True)``), the same pattern as the
``X-Grafy-Source-View`` header. The models are frozen and forbid extra fields,
so a client can rely on exactly these names; ``grafy_client.renders`` parses them
back into its own mirror models. Their API home is
``grafy_api.features.renders.models``.
"""

from dataclasses import dataclass
from typing import ClassVar, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict

RENDER_HEADER = "X-Grafy-Render"

MIN_RENDER_EDGE = 256
MAX_RENDER_EDGE = 1600
MAX_RENDER_PIXELS = 1_600 * 1_200

DEFAULT_CANVAS_WIDTH = 1280
DEFAULT_CANVAS_HEIGHT = 800
DEFAULT_PANE_WIDTH = 1024
DEFAULT_PANE_HEIGHT = 768
DEFAULT_VIEW_WIDTH = 1280
DEFAULT_VIEW_HEIGHT = 800

MAX_CONCURRENT_RENDERS = 2
RENDER_TIMEOUT_SECONDS = 15.0

MAX_GEO_FEATURES_DRAWN = 5_000
MAX_TABLE_ROWS_DRAWN = 40

#: How many node ids one canvas render may focus on.
MAX_FOCUS_NODE_IDS = 64

#: ``Retry-After`` value sent with a 503 busy answer.
RETRY_AFTER_SECONDS = "2"


class RenderModel(BaseModel):
    """Every metadata model: frozen, no extra fields, no non-finite numbers."""

    model_config: ClassVar[ConfigDict] = ConfigDict(
        extra="forbid",
        frozen=True,
        allow_inf_nan=False,
    )


class RenderRect(RenderModel):
    """A pixel rectangle of the picture: origin top-left, x right, y down."""

    x: int
    y: int
    width: int
    height: int


class WorldBoundsResponse(RenderModel):
    """The canvas-world rectangle a canvas picture covers."""

    min_x: float
    min_y: float
    max_x: float
    max_y: float


class CanvasRenderMeta(RenderModel):
    """What a canvas picture shows: world bounds, counts and what made the cut."""

    kind: Literal["canvas"] = "canvas"
    project_id: UUID
    graph_id: str
    width: int
    height: int
    world_bounds: WorldBoundsResponse
    node_count: int
    card_count: int
    edge_count: int
    annotation_count: int
    visible_node_ids: tuple[str, ...]
    visible_card_ids: tuple[str, ...]
    truncated: bool = False


class RenderedPaneSummary(RenderModel):
    """One pane of a rendered View: where it sits and what fills it."""

    pane_id: str
    title: str
    source_kind: str
    content_kind: str
    rect: RenderRect
    active: bool = False
    selected_count: int = 0
    filter_count: int = 0
    candidate_count: int = 0
    summary: str = ""


class PaneRenderMeta(RenderModel):
    """What a pane picture shows: its content, session state and counts."""

    kind: Literal["pane"] = "pane"
    project_id: UUID
    graph_id: str
    view_id: str
    view_title: str
    pane_id: str
    title: str
    source_kind: str
    content_kind: str
    width: int
    height: int
    session_id: UUID | None = None
    session_revision: int | None = None
    selected_count: int = 0
    filter_count: int = 0
    candidate_count: int = 0
    truncated: bool = False
    summary: str = ""


class ViewRenderMeta(RenderModel):
    """What a View picture shows: its panes, laid out, plus session state."""

    kind: Literal["view"] = "view"
    project_id: UUID
    graph_id: str
    view_id: str
    view_title: str
    width: int
    height: int
    session_id: UUID | None = None
    session_revision: int | None = None
    active_pane_id: str | None = None
    panes: tuple[RenderedPaneSummary, ...]
    truncated: bool = False


type RenderMeta = CanvasRenderMeta | PaneRenderMeta | ViewRenderMeta


@dataclass(frozen=True, slots=True)
class HeadlessRender:
    """A PNG and the metadata that says what its pixels show."""

    png: bytes
    meta: RenderMeta


class RenderError(Exception):
    """A render failure the HTTP host maps to its status code.

    The renders package never imports FastAPI, so it raises this instead of
    ``HTTPException``; the route layer turns ``status_code``/``detail``/
    ``retry_after`` into the response.
    """

    def __init__(
        self,
        status_code: int,
        detail: str,
        *,
        retry_after: str | None = None,
    ) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail
        self.retry_after = retry_after


__all__ = [
    "RENDER_HEADER",
    "MIN_RENDER_EDGE",
    "MAX_RENDER_EDGE",
    "MAX_RENDER_PIXELS",
    "DEFAULT_CANVAS_WIDTH",
    "DEFAULT_CANVAS_HEIGHT",
    "DEFAULT_PANE_WIDTH",
    "DEFAULT_PANE_HEIGHT",
    "DEFAULT_VIEW_WIDTH",
    "DEFAULT_VIEW_HEIGHT",
    "MAX_CONCURRENT_RENDERS",
    "RENDER_TIMEOUT_SECONDS",
    "MAX_GEO_FEATURES_DRAWN",
    "MAX_TABLE_ROWS_DRAWN",
    "MAX_FOCUS_NODE_IDS",
    "RETRY_AFTER_SECONDS",
    "RenderModel",
    "RenderRect",
    "WorldBoundsResponse",
    "CanvasRenderMeta",
    "RenderedPaneSummary",
    "PaneRenderMeta",
    "ViewRenderMeta",
    "RenderMeta",
    "HeadlessRender",
    "RenderError",
]
