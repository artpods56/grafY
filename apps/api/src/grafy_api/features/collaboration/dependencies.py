"""Project room dependencies for the WebSocket handshake."""

from collections.abc import AsyncIterator, Callable
from contextlib import ExitStack
from typing import Annotated
from uuid import UUID

from fastapi import Depends, Request, WebSocket
from grafy_core.application.collaboration import CollaborationService
from grafy_core.application.identity import IdentityService
from grafy_core.ports.identity import IdentityUnitOfWorkPort
from opentelemetry.trace import SpanKind

from grafy_api.features.runs.contracts import RunAccess
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.shared.app_state import get_identity, get_resources
from grafy_api.shared.auth_boundary import AuthBoundary
from grafy_api.shared.tracing import tracer


def run_service_ws(websocket: WebSocket) -> RunAccess:
    return get_resources(websocket.app).runs


RunServiceWsDependency = Annotated[RunAccess, Depends(run_service_ws)]


def project_room_hub_ws(websocket: WebSocket) -> ProjectRoomHub:
    return get_resources(websocket.app).project_room_hub


def collaboration_service(request: Request) -> CollaborationService:
    return get_resources(request.app).collaboration


def collaboration_service_ws(websocket: WebSocket) -> CollaborationService:
    return get_resources(websocket.app).collaboration


def identity_service_ws(websocket: WebSocket) -> IdentityService:
    return get_identity(websocket.app).identity_service


def auth_service_ws(websocket: WebSocket) -> AuthBoundary:
    return get_identity(websocket.app).auth_service


def identity_uow_factory_ws(
    websocket: WebSocket,
) -> Callable[[], IdentityUnitOfWorkPort]:
    return get_identity(websocket.app).identity_uow_factory


async def room_opening(
    workspace_id: UUID, project_id: UUID
) -> AsyncIterator[ExitStack]:
    """The ``room.open`` span. The route closes it once the room is active.

    A room lasts for hours. A span held for all of it would be exported only when
    the participant leaves, and every heartbeat's queries would hang from it.
    """

    with ExitStack() as opening:
        opening.enter_context(
            tracer().start_as_current_span(
                "room.open",
                kind=SpanKind.SERVER,
                attributes={
                    "grafy.workspace_id": str(workspace_id),
                    "grafy.project_id": str(project_id),
                },
            )
        )
        yield opening


RoomOpening = Annotated[ExitStack, Depends(room_opening)]
ProjectRoomHubWsDependency = Annotated[
    ProjectRoomHub,
    Depends(project_room_hub_ws),
]
CollaborationDependency = Annotated[
    CollaborationService,
    Depends(collaboration_service),
]
CollaborationWsDependency = Annotated[
    CollaborationService,
    Depends(collaboration_service_ws),
]
IdentityServiceWsDependency = Annotated[
    IdentityService,
    Depends(identity_service_ws),
]
AuthServiceWsDependency = Annotated[AuthBoundary, Depends(auth_service_ws)]
IdentityUnitOfWorkFactoryWsDependency = Annotated[
    Callable[[], IdentityUnitOfWorkPort],
    Depends(identity_uow_factory_ws),
]


__all__ = [
    "AuthServiceWsDependency",
    "CollaborationDependency",
    "CollaborationWsDependency",
    "IdentityServiceWsDependency",
    "IdentityUnitOfWorkFactoryWsDependency",
    "ProjectRoomHubWsDependency",
    "RoomOpening",
    "RunServiceWsDependency",
    "auth_service_ws",
    "collaboration_service",
    "collaboration_service_ws",
    "identity_service_ws",
    "identity_uow_factory_ws",
    "project_room_hub_ws",
    "run_service_ws",
]
