"""Server-side pictures of a canvas, a saved View and one pane, with no browser.

The description of what a picture shows travels in the ``X-Grafy-Render`` response
header as JSON (the media type is ``image/png``), exactly like the source-view
header, because it is not an OpenAPI component. It is parsed here into the typed
``*RenderMeta`` models below; a missing or malformed description is a client error,
never a silent picture with unknown pixels.
"""

from collections.abc import Mapping, Sequence
from typing import Generic, Literal, TypeVar
from uuid import UUID

from pydantic import ValidationError

from grafy_client.errors import GrafyClientError
from grafy_client.models import ClientModel
from grafy_client.transport import HttpTransport

_RENDER_HEADER = "X-Grafy-Render"


class RenderRect(ClientModel):
    """A pixel rectangle of the picture: origin top-left, x right, y down."""

    x: int
    y: int
    width: int
    height: int


class WorldBounds(ClientModel):
    """The canvas-world rectangle a canvas picture covers."""

    min_x: float
    min_y: float
    max_x: float
    max_y: float


class RenderedPaneSummary(ClientModel):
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


class CanvasRenderMeta(ClientModel):
    """What a canvas picture shows: world bounds, counts and what made the cut."""

    kind: Literal["canvas"] = "canvas"
    project_id: UUID
    graph_id: str
    width: int
    height: int
    world_bounds: WorldBounds
    node_count: int
    card_count: int
    edge_count: int
    annotation_count: int
    visible_node_ids: tuple[str, ...]
    visible_card_ids: tuple[str, ...]
    truncated: bool = False


class ViewRenderMeta(ClientModel):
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


class PaneRenderMeta(ClientModel):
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


MetaT = TypeVar("MetaT", bound=ClientModel)


class RenderedImage(ClientModel, Generic[MetaT]):
    """A PNG of server-rendered pixels, with the description of what they show."""

    png: bytes
    meta: MetaT


class CanvasRender(RenderedImage[CanvasRenderMeta]):
    pass


class ViewRender(RenderedImage[ViewRenderMeta]):
    pass


class PaneRender(RenderedImage[PaneRenderMeta]):
    pass


class RendersClient:
    """Draw a Graph's canvas, a saved View or one pane the way the Workbench does.

    Every call answers ``image/png`` plus an ``X-Grafy-Render`` description; a
    missing, malformed or non-PNG answer is a ``GrafyClientError``, never a
    picture whose pixels nobody can name.
    """

    def __init__(self, transport: HttpTransport) -> None:
        self._transport = transport

    def _path(
        self,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        suffix: str = "",
    ) -> str:
        return (
            f"/v1/workspaces/{workspace_id}/projects/{project_id}"
            f"/graphs/{graph_id}{suffix}"
        )

    async def canvas(
        self,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        *,
        width: int = 1280,
        height: int = 800,
        node_ids: Sequence[str] | None = None,
    ) -> CanvasRender:
        """The whole canvas (or the named nodes and their cards) as one PNG.

        ``node_ids`` restricts the picture to those nodes; without it every node,
        card, edge and annotation of the Graph is drawn.
        """
        params: dict[str, str | int | list[str]] = {"width": width, "height": height}
        if node_ids is not None:
            params["node_ids"] = list(node_ids)
        png, meta = await self._render(
            "render canvas",
            self._path(workspace_id, project_id, graph_id, "/render"),
            params,
            CanvasRenderMeta,
        )
        return CanvasRender(png=png, meta=meta)

    async def view(
        self,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        view_id: str,
        *,
        width: int = 1280,
        height: int = 800,
        session_id: UUID | None = None,
    ) -> ViewRender:
        """A saved View's split layout as one PNG.

        With ``session_id`` the picture carries that session's selection,
        filters, viewport and temporary candidates; without it the layout's own
        state.
        """
        params: dict[str, str | int | list[str]] = {"width": width, "height": height}
        if session_id is not None:
            params["session_id"] = str(session_id)
        png, meta = await self._render(
            "render view",
            self._path(workspace_id, project_id, graph_id, f"/views/{view_id}/render"),
            params,
            ViewRenderMeta,
        )
        return ViewRender(png=png, meta=meta)

    async def pane(
        self,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        view_id: str,
        pane_id: str,
        *,
        width: int = 1024,
        height: int = 768,
        session_id: UUID | None = None,
        label_features: Literal["none", "index", "id"] = "none",
    ) -> PaneRender:
        """One pane of a saved View as one PNG, session state included.

        ``label_features`` draws labels on map panes: ``"index"`` marks each
        feature ``#0, #1, ...`` (the indices ``patch_geo_features`` addresses),
        ``"id"`` its feature id. The parameter is sent only when it is not
        ``"none"``, so default requests stay unchanged.
        """
        params: dict[str, str | int | list[str]] = {"width": width, "height": height}
        if session_id is not None:
            params["session_id"] = str(session_id)
        if label_features != "none":
            params["label_features"] = label_features
        png, meta = await self._render(
            "render pane",
            self._path(
                workspace_id,
                project_id,
                graph_id,
                f"/views/{view_id}/panes/{pane_id}/render",
            ),
            params,
            PaneRenderMeta,
        )
        return PaneRender(png=png, meta=meta)

    async def _render(
        self,
        operation: str,
        path: str,
        params: Mapping[str, str | int | list[str]],
        meta_model: type[MetaT],
    ) -> tuple[bytes, MetaT]:
        response = await self._transport.send(
            operation=operation,
            method="GET",
            path=path,
            params=params,
        )
        content_type = response.headers.get("Content-Type", "").split(";", 1)[0]
        if content_type.strip().lower() != "image/png":
            raise GrafyClientError(
                operation=operation,
                detail="Server returned a picture that is not a PNG",
                status_code=response.status_code,
                request_id=response.headers.get("X-Request-ID"),
            )
        try:
            meta = meta_model.model_validate_json(
                response.headers.get(_RENDER_HEADER, "")
            )
        except ValidationError as exc:
            raise GrafyClientError(
                operation=operation,
                detail="Server returned a picture without a valid description",
                status_code=response.status_code,
                request_id=response.headers.get("X-Request-ID"),
            ) from exc
        return response.content, meta


__all__ = [
    "CanvasRender",
    "CanvasRenderMeta",
    "PaneRender",
    "PaneRenderMeta",
    "RenderedImage",
    "RenderRect",
    "RenderedPaneSummary",
    "RendersClient",
    "ViewRender",
    "ViewRenderMeta",
    "WorldBounds",
]
