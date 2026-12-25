"""Headless render routes: canvas, View and pane PNGs without a connected human.

Stage 5 of issue #503. Every route answers ``image/png`` with a
``X-Grafy-Render`` header holding the JSON metadata of what the pixels show —
the same pattern as the artifact source-view header.
Both ``VIEW_PROJECT`` and ``VIEW_ARTIFACTS`` are required, because a render
reads the Project's document and its artifacts; a token scoped narrower is
refused at the capability intersection, and a Project of another Workspace is
a 404, never a 403 with a hint.

With ``session_id`` a View or pane render carries that session's selection,
filters, viewport and candidates, read through the room hub under the same
PAT/browser ownership rules as ``view_sessions.py``: a PAT reads only its own
session (a foreign one is a 404), and a session whose saved View changed or
was removed is a 409.
"""

from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response
from grafy_core.domain.collaboration import ProjectHead
from grafy_core.domain.errors import MissingProjectHeadError, NotFoundError
from grafy_core.domain.graph_documents import (
    GraphPresentationView,
    GraphPresentationViewPane,
)
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability
from grafy_core.kernel.project import GraphDefinition, UnknownGraphError

from grafy_api.features.view_sessions.contracts import SessionMissing, ViewInspection
from grafy_api.shared.auth_dependencies import require_workspace_capability_dependency

from grafy_api.features.renders.dependencies import (
    CollaborationDependency,
    ProjectRoomHubDependency,
    ProjectRoomHubReader,
    RenderServiceDependency,
    RunServiceDependency,
)
from grafy_api.features.renders.models import (
    DEFAULT_CANVAS_HEIGHT,
    DEFAULT_CANVAS_WIDTH,
    DEFAULT_PANE_HEIGHT,
    DEFAULT_PANE_WIDTH,
    DEFAULT_VIEW_HEIGHT,
    DEFAULT_VIEW_WIDTH,
    MAX_FOCUS_NODE_IDS,
    MAX_RENDER_EDGE,
    MIN_RENDER_EDGE,
    RENDER_HEADER,
    HeadlessRender,
    RenderError,
)

router = APIRouter(
    prefix="/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}",
    tags=["projects"],
)

Access = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.VIEW_PROJECT),
]
ArtifactsAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.VIEW_ARTIFACTS),
]

Edge = Annotated[int, Query(ge=MIN_RENDER_EDGE, le=MAX_RENDER_EDGE)]

#: The OpenAPI face of a render answer: a PNG body whose pixels are described by
#: the ``X-Grafy-Render`` header, the same shape as the source-view routes.
PNG_RESPONSES: dict[int | str, dict[str, Any]] = {
    200: {
        "description": "A PNG; the header describes the pixels it shows",
        "content": {"image/png": {}},
        "headers": {
            RENDER_HEADER: {
                "description": "JSON: the CanvasRenderMeta, ViewRenderMeta or "
                "PaneRenderMeta of what the PNG shows",
                "schema": {"type": "string"},
            }
        },
    },
    401: {"description": "Authentication required"},
    403: {"description": "View project and view artifacts capabilities required"},
    404: {"description": "Project, graph, view, pane or session not found"},
    409: {"description": "The session's saved View changed or was removed"},
    413: {"description": "Render pixel budget exceeded"},
    422: {"description": "Invalid query parameters"},
    503: {"description": "Render busy; retry later"},
    504: {"description": "Render timed out"},
}


def _png_response(render: HeadlessRender) -> Response:
    return Response(
        render.png,
        media_type="image/png",
        headers={
            RENDER_HEADER: render.meta.model_dump_json(ensure_ascii=True),
            "Cache-Control": "private, no-store",
        },
    )


def _http_error(exc: RenderError) -> HTTPException:
    return HTTPException(
        exc.status_code,
        exc.detail,
        headers={"Retry-After": exc.retry_after} if exc.retry_after else None,
    )


async def _graph(
    collaboration: CollaborationDependency,
    access: WorkspaceAccess,
    project_id: UUID,
    graph_id: str,
) -> tuple[ProjectHead, GraphDefinition]:
    """The head and one Graph of it; anything missing is a plain 404."""
    try:
        head = await collaboration.get_head(
            actor=access.actor,
            workspace_id=access.workspace_id,
            project_id=project_id,
        )
    except (NotFoundError, MissingProjectHeadError) as exc:
        raise HTTPException(404, "Project not found") from exc
    try:
        return head, head.document.get_graph(graph_id)
    except UnknownGraphError as exc:
        raise HTTPException(404, "Graph not found") from exc


def _view(graph: GraphDefinition, view_id: str) -> GraphPresentationView:
    for view in graph.document.presentation.views:
        if view.id == view_id:
            return view
    raise HTTPException(404, "View not found")


def _pane(view: GraphPresentationView, pane_id: str) -> GraphPresentationViewPane:
    for pane in view.panes:
        if pane.id == pane_id:
            return pane
    raise HTTPException(404, "Pane not found")


def _owner_reference(access: WorkspaceAccess) -> str | None:
    """A PAT session owner key; a browser session follows with ``None``."""
    actor = access.actor
    if actor.personal_access_token_id is None:
        return None
    if actor.credential_reference is None:
        raise HTTPException(403, "Only the agent's token may read its session")
    return actor.credential_reference


async def _inspection(
    hub: ProjectRoomHubReader,
    access: WorkspaceAccess,
    project_id: UUID,
    session_id: UUID,
    graph_id: str,
    view: GraphPresentationView,
) -> ViewInspection:
    reference = _owner_reference(access)
    try:
        inspection = await hub.view_inspection(
            access.workspace_id, project_id, session_id, credential_reference=reference
        )
    except SessionMissing as exc:
        raise HTTPException(404, "View session not found") from exc
    if inspection.state.graph_id != graph_id or inspection.view != view:
        raise HTTPException(409, "View changed or was removed. Open a new session")
    return inspection


@router.get("/render", response_class=Response, responses=PNG_RESPONSES)
async def render_canvas(
    project_id: UUID,
    graph_id: str,
    access: Access,
    artifacts_access: ArtifactsAccess,
    collaboration: CollaborationDependency,
    renders: RenderServiceDependency,
    width: Edge = DEFAULT_CANVAS_WIDTH,
    height: Edge = DEFAULT_CANVAS_HEIGHT,
    node_ids: Annotated[list[str] | None, Query(max_length=MAX_FOCUS_NODE_IDS)] = None,
) -> Response:
    """The canvas as one PNG; ``node_ids`` focuses the named nodes and their cards."""
    del artifacts_access
    _, graph = await _graph(collaboration, access, project_id, graph_id)
    try:
        render = await renders.render_canvas(
            access=access,
            project_id=project_id,
            graph_id=graph_id,
            document=graph.document,
            width=width,
            height=height,
            node_ids=node_ids,
        )
    except RenderError as exc:
        raise _http_error(exc) from exc
    return _png_response(render)


@router.get("/views/{view_id}/render", response_class=Response, responses=PNG_RESPONSES)
async def render_view(
    project_id: UUID,
    graph_id: str,
    view_id: str,
    access: Access,
    artifacts_access: ArtifactsAccess,
    collaboration: CollaborationDependency,
    hub: ProjectRoomHubDependency,
    runs: RunServiceDependency,
    renders: RenderServiceDependency,
    width: Edge = DEFAULT_VIEW_WIDTH,
    height: Edge = DEFAULT_VIEW_HEIGHT,
    session_id: Annotated[UUID | None, Query()] = None,
) -> Response:
    """A saved View's split layout as one PNG, optionally with a session's state."""
    del artifacts_access
    _, graph = await _graph(collaboration, access, project_id, graph_id)
    view = _view(graph, view_id)
    inspection = (
        await _inspection(hub, access, project_id, session_id, graph_id, view)
        if session_id is not None
        else None
    )
    try:
        render = await renders.render_view(
            access=access,
            project_id=project_id,
            graph_id=graph_id,
            document=graph.document,
            view=view,
            width=width,
            height=height,
            inspection=inspection,
            instance_results=runs,
        )
    except RenderError as exc:
        raise _http_error(exc) from exc
    return _png_response(render)


@router.get(
    "/views/{view_id}/panes/{pane_id}/render",
    response_class=Response,
    responses=PNG_RESPONSES,
)
async def render_pane(
    project_id: UUID,
    graph_id: str,
    view_id: str,
    pane_id: str,
    access: Access,
    artifacts_access: ArtifactsAccess,
    collaboration: CollaborationDependency,
    hub: ProjectRoomHubDependency,
    runs: RunServiceDependency,
    renders: RenderServiceDependency,
    width: Edge = DEFAULT_PANE_WIDTH,
    height: Edge = DEFAULT_PANE_HEIGHT,
    session_id: Annotated[UUID | None, Query()] = None,
    label_features: Annotated[Literal["none", "index", "id"], Query()] = "none",
) -> Response:
    """One pane of a saved View as one PNG, session state included."""
    del artifacts_access
    _, graph = await _graph(collaboration, access, project_id, graph_id)
    view = _view(graph, view_id)
    pane = _pane(view, pane_id)
    inspection = (
        await _inspection(hub, access, project_id, session_id, graph_id, view)
        if session_id is not None
        else None
    )
    try:
        render = await renders.render_pane(
            access=access,
            project_id=project_id,
            graph_id=graph_id,
            document=graph.document,
            view=view,
            pane=pane,
            width=width,
            height=height,
            inspection=inspection,
            instance_results=runs,
            label_features=label_features,
        )
    except RenderError as exc:
        raise _http_error(exc) from exc
    return _png_response(render)
