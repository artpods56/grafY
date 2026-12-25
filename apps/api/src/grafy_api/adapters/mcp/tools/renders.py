"""Headless renders: see the canvas, a saved View or one pane as a picture.

Each tool calls its ``/render`` route through ``grafy_client`` and returns the
PNG as MCP image content plus the parsed ``X-Grafy-Render`` description as text
and structured content, so the picture and the coordinates it lives in arrive
together (ADR 0023).
"""

import json
from typing import Annotated, Final, Literal
from uuid import UUID

from fastmcp.tools import ToolResult
from fastmcp.utilities.types import Image
from grafy_client import CanvasRender, PaneRender, ViewRender
from mcp.types import TextContent
from pydantic import Field

from grafy_api.adapters.mcp.context import READ, dump, grafy, tool

type RenderWidth = Annotated[
    int, Field(ge=256, le=1600, description="Picture width in pixels")
]
type RenderHeight = Annotated[
    int, Field(ge=256, le=1600, description="Picture height in pixels")
]
type NodeIds = Annotated[
    list[str] | None,
    Field(
        max_length=64, description="Draw only these nodes; omit for the whole canvas"
    ),
]


def _picture(rendered: CanvasRender | ViewRender | PaneRender) -> ToolResult:
    meta = dump(rendered.meta)
    return ToolResult(
        content=[
            Image(data=rendered.png, format="png").to_image_content(),
            TextContent(type="text", text=json.dumps(meta)),
        ],
        structured_content=meta,
    )


async def render_canvas(
    project_id: UUID,
    width: RenderWidth = 1280,
    height: RenderHeight = 800,
    graph_id: Annotated[
        str | None, Field(description="Draw only this Graph; not with node_ids")
    ] = None,
    node_ids: NodeIds = None,
) -> ToolResult:
    """See the canvas, or one Graph of it, as a picture, with no connected person.

    Returns the PNG and its description: the world rectangle it covers, node,
    card, edge and note counts, and the ids it drew. `world_bounds` maps
    picture pixels to canvas coordinates, so an item's position can be read off
    the picture and used with move_items. Pass `node_ids` to look at part of a
    large canvas; `truncated` says the drawing left something out.
    """
    async with grafy() as (client, workspace_id):
        rendered: CanvasRender = await client.renders.canvas(
            workspace_id,
            project_id,
            width=width,
            height=height,
            graph_id=graph_id,
            node_ids=node_ids,
        )
    return _picture(rendered)


async def render_view(
    project_id: UUID,
    view_id: str,
    width: RenderWidth = 1280,
    height: RenderHeight = 800,
    session_id: UUID | None = None,
) -> ToolResult:
    """See a saved View's split layout as a picture, panes described per rectangle.

    Each pane in the description names its id, title, content, `rect` in picture
    pixels and whether it is the active pane, with selection, filter and
    candidate counts. With `session_id` the picture and counts carry that open
    view session's selection, filters, viewport and temporary candidates;
    without it the saved layout's own state.
    """
    async with grafy() as (client, workspace_id):
        rendered: ViewRender = await client.renders.view(
            workspace_id,
            project_id,
            view_id,
            width=width,
            height=height,
            session_id=session_id,
        )
    return _picture(rendered)


async def render_pane(
    project_id: UUID,
    view_id: str,
    pane_id: str,
    width: RenderWidth = 1024,
    height: RenderHeight = 768,
    session_id: UUID | None = None,
    label_features: Annotated[
        Literal["none", "index", "id"],
        Field(
            description="Label map features: 'none' draws no labels, 'index' draws "
            "'#0, #1, ...' matching the feature indices patch_geo_features "
            "addresses, 'id' draws each feature's id"
        ),
    ] = "none",
) -> ToolResult:
    """See one pane of a saved View full-size, as a person reading it would.

    The description repeats the pane's title, source and content kind and its
    selection, filter and candidate counts, plus a short `summary` of what is
    shown. Use `session_id` for a session's state; read data exactly with
    read_table_page or view_source_region, not off the pixels.

    `label_features` draws labels on map panes. `"index"` marks each feature
    `#0, #1, ...` — the exact feature indices `patch_geo_features` addresses —
    so you can see a feature on the map and patch it by index. On multi-layer
    maps each label carries an `L{n}` prefix for its layer (for example
    `L1#3`), where `n` counts the rendered vector layers from 1: hidden, raster
    and unreadable layers are not counted. `"id"` draws the feature's own id
    instead. At most 200 labels are drawn; a footer note says when more were
    omitted.
    """
    async with grafy() as (client, workspace_id):
        rendered: PaneRender = await client.renders.pane(
            workspace_id,
            project_id,
            view_id,
            pane_id,
            width=width,
            height=height,
            session_id=session_id,
            label_features=label_features,
        )
    return _picture(rendered)


TOOLS: Final = (
    tool(render_canvas, READ, tags={"renders", "canvas"}),
    tool(render_view, READ, tags={"renders", "views"}),
    tool(render_pane, READ, tags={"renders", "views"}),
)
