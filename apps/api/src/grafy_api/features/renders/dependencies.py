"""Local HTTP dependencies for the renders feature."""

from typing import Annotated, Protocol, runtime_checkable
from uuid import UUID

from fastapi import Depends, Request
from grafy_core.application.collaboration import CollaborationService

from grafy_api.features.view_sessions.contracts import ViewInspection
from grafy_api.shared.app_state import get_resources, require_workbench

from grafy_api.features.renders.resolution.common import InstanceResultReader
from grafy_api.features.renders.service import HeadlessRenderService


class ProjectRoomHubReader(Protocol):
    async def view_inspection(
        self,
        workspace_id: UUID,
        project_id: UUID,
        session_id: UUID,
        *,
        credential_reference: str | None,
    ) -> ViewInspection: ...


@runtime_checkable
class _Services(Protocol):
    renders: HeadlessRenderService


def collaboration_service(request: Request) -> CollaborationService:
    return get_resources(request.app).collaboration


def project_room_hub(request: Request) -> ProjectRoomHubReader:
    return get_resources(request.app).project_room_hub


def run_service(request: Request) -> InstanceResultReader:
    return get_resources(request.app).runs


def render_service(request: Request) -> HeadlessRenderService:
    return require_workbench(request.app, _Services).renders


CollaborationDependency = Annotated[
    CollaborationService,
    Depends(collaboration_service),
]

ProjectRoomHubDependency = Annotated[
    ProjectRoomHubReader,
    Depends(project_room_hub),
]

RunServiceDependency = Annotated[
    InstanceResultReader,
    Depends(run_service),
]

RenderServiceDependency = Annotated[
    HeadlessRenderService,
    Depends(render_service),
]


__all__ = [
    "CollaborationDependency",
    "ProjectRoomHubDependency",
    "ProjectRoomHubReader",
    "RenderServiceDependency",
    "RunServiceDependency",
    "collaboration_service",
    "project_room_hub",
    "render_service",
    "run_service",
]
