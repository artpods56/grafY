"""Headless rendering: server-side PNG pictures of canvas, Views and panes.

Stage 5 of issue #503. The package is pure Python plus Pillow: it never imports
``fastapi`` or ``grafy_api.v1.routes``, so the drawing core stays testable and
reusable outside the HTTP host. Routes translate :class:`RenderError` into HTTP
answers; the metadata of what a picture shows travels in the ``X-Grafy-Render``
header as JSON, exactly like the source-view header.
"""

from grafy_api.renders.models import (
    RENDER_HEADER,
    MAX_CONCURRENT_RENDERS,
    MAX_GEO_FEATURES_DRAWN,
    MAX_RENDER_EDGE,
    MAX_RENDER_PIXELS,
    MAX_TABLE_ROWS_DRAWN,
    MIN_RENDER_EDGE,
    RENDER_TIMEOUT_SECONDS,
    DEFAULT_CANVAS_HEIGHT,
    DEFAULT_CANVAS_WIDTH,
    DEFAULT_PANE_HEIGHT,
    DEFAULT_PANE_WIDTH,
    DEFAULT_VIEW_HEIGHT,
    DEFAULT_VIEW_WIDTH,
    CanvasRenderMeta,
    HeadlessRender,
    PaneRenderMeta,
    RenderError,
    RenderRect,
    RenderedPaneSummary,
    ViewRenderMeta,
    WorldBoundsResponse,
)

__all__ = [
    "RENDER_HEADER",
    "MAX_CONCURRENT_RENDERS",
    "MAX_GEO_FEATURES_DRAWN",
    "MAX_RENDER_EDGE",
    "MAX_RENDER_PIXELS",
    "MAX_TABLE_ROWS_DRAWN",
    "MIN_RENDER_EDGE",
    "RENDER_TIMEOUT_SECONDS",
    "DEFAULT_CANVAS_HEIGHT",
    "DEFAULT_CANVAS_WIDTH",
    "DEFAULT_PANE_HEIGHT",
    "DEFAULT_PANE_WIDTH",
    "DEFAULT_VIEW_HEIGHT",
    "DEFAULT_VIEW_WIDTH",
    "CanvasRenderMeta",
    "HeadlessRender",
    "PaneRenderMeta",
    "RenderError",
    "RenderRect",
    "RenderedPaneSummary",
    "ViewRenderMeta",
    "WorldBoundsResponse",
]
