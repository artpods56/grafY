"""One token's temporary View state and the browser read used by Follow."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from grafy_core.domain.errors import MissingProjectHeadError, NotFoundError
from grafy_core.domain.graph_documents import GraphPresentationView
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability

from grafy_api.features.view_sessions.contracts import (
    InvalidInspection,
    SessionConflict,
    SessionMissing,
    ViewInspection,
    ViewSessionCreateRequest,
    ViewSessionPatchRequest,
    ViewSessionResponse,
)
from grafy_api.features.view_sessions.dependencies import (
    ArtifactContentDependency,
    CollaborationDependency,
)
from grafy_api.features.view_sessions.rules import open_inspection, update_inspection
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.pat_presence import AgentActivity
from grafy_api.realtime.publish import actor_presentation_for
from grafy_api.shared.app_state import get_resources
from grafy_api.shared.auth_dependencies import (
    IdentityUnitOfWorkFactoryDependency,
    require_workspace_capability_dependency,
)

router = APIRouter(
    prefix="/workspaces/{workspace_id}/projects/{project_id}/view-sessions",
    tags=["projects"],
    dependencies=[
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_ARTIFACTS)
    ],
)
Access = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.VIEW_PROJECT),
]


def _hub(request: Request, response: Response) -> ProjectRoomHub:
    response.headers["Cache-Control"] = "private, no-store"
    return get_resources(request.app).project_room_hub


Hub = Annotated[ProjectRoomHub, Depends(_hub)]


def _owner(access: WorkspaceAccess) -> str:
    actor = access.actor
    if actor.personal_access_token_id is None or actor.credential_reference is None:
        raise HTTPException(403, "Only the agent's token may manage a View session")
    return actor.credential_reference


async def _view(
    collaboration: CollaborationDependency,
    access: WorkspaceAccess,
    project_id: UUID,
    graph_id: str,
    view_id: str,
) -> GraphPresentationView | None:
    try:
        head = await collaboration.get_head(
            actor=access.actor, workspace_id=access.workspace_id, project_id=project_id
        )
    except (NotFoundError, MissingProjectHeadError) as exc:
        raise HTTPException(404, "Project not found") from exc
    for graph in head.document.graphs:
        if graph.id == graph_id:
            for view in graph.document.presentation.views:
                if view.id == view_id:
                    return view
    return None


async def _current(
    hub: ProjectRoomHub,
    access: WorkspaceAccess,
    project_id: UUID,
    session_id: UUID,
    collaboration: CollaborationDependency,
) -> ViewInspection:
    reference = (
        _owner(access) if access.actor.personal_access_token_id is not None else None
    )
    try:
        inspection = await hub.view_inspection(
            access.workspace_id, project_id, session_id, credential_reference=reference
        )
    except SessionMissing as exc:
        raise HTTPException(404, "View session not found") from exc
    state = inspection.state
    view = await _view(collaboration, access, project_id, state.graph_id, state.view_id)
    if view != inspection.view:
        raise HTTPException(409, "View changed or was removed. Open a new session")
    return inspection


async def _publish(
    hub: ProjectRoomHub,
    access: WorkspaceAccess,
    project_id: UUID,
    inspection: ViewInspection,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
) -> ViewSessionResponse:
    presentation = await actor_presentation_for(uow_factory, access.actor)
    try:
        _ = await hub.apply_agent_activity(
            workspace_id=access.workspace_id,
            project_id=project_id,
            actor=presentation,
            user_id=access.actor.user_id,
            credential_reference=_owner(access),
            activity=AgentActivity(graph_id=inspection.state.graph_id),
            inspection=inspection,
        )
    except SessionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except SessionMissing as exc:
        raise HTTPException(404, "View session not found") from exc
    return inspection.state


@router.post("", status_code=201)
async def open_view_session(
    project_id: UUID,
    request: ViewSessionCreateRequest,
    access: Access,
    hub: Hub,
    collaboration: CollaborationDependency,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
) -> ViewSessionResponse:
    _ = _owner(access)
    view = await _view(
        collaboration, access, project_id, request.graph_id, request.view_id
    )
    if view is None:
        raise HTTPException(404, "View not found")
    try:
        inspection = open_inspection(view, request)
    except InvalidInspection as exc:
        raise HTTPException(422, str(exc)) from exc
    return await _publish(hub, access, project_id, inspection, uow_factory)


@router.get("/{session_id}")
async def get_view_session(
    project_id: UUID,
    session_id: UUID,
    access: Access,
    hub: Hub,
    collaboration: CollaborationDependency,
) -> ViewSessionResponse:
    """Read the session as its owner or as an authorized browser following it."""
    inspection = await _current(hub, access, project_id, session_id, collaboration)
    return inspection.state


@router.patch("/{session_id}")
async def update_view_session(
    project_id: UUID,
    session_id: UUID,
    request: ViewSessionPatchRequest,
    access: Access,
    hub: Hub,
    collaboration: CollaborationDependency,
    artifacts: ArtifactContentDependency,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
) -> ViewSessionResponse:
    _ = _owner(access)
    current = await _current(hub, access, project_id, session_id, collaboration)
    try:
        inspection = update_inspection(current, request)
    except InvalidInspection as exc:
        raise HTTPException(422, str(exc)) from exc
    except SessionConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    for artifact_id in request.artifact_ids():
        if await artifacts.get(access.workspace_id, artifact_id) is None:
            raise HTTPException(404, "Artifact not found")
    return await _publish(hub, access, project_id, inspection, uow_factory)


@router.delete("/{session_id}", status_code=204)
async def close_view_session(
    project_id: UUID,
    session_id: UUID,
    access: Access,
    hub: Hub,
) -> Response:
    """Closing is still possible after someone edits or removes the saved View."""
    try:
        await hub.close_view_inspection(
            access.workspace_id,
            project_id,
            session_id,
            credential_reference=_owner(access),
        )
    except SessionMissing as exc:
        raise HTTPException(404, "View session not found") from exc
    return Response(status_code=204)
