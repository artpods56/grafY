"""Project room dependencies for the WebSocket handshake."""

from collections.abc import Callable
from typing import Annotated

from fastapi import Depends, Request, WebSocket
from grafy_core.application.collaboration import CollaborationService
from grafy_core.application.identity import IdentityService
from grafy_core.ports.identity import IdentityUnitOfWorkPort

from grafy_api.features.runs.contracts import RunAccess
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.shared.app_state import get_identity, get_resources
from grafy_api.shared.auth_boundary import AuthBoundary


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
    "RunServiceWsDependency",
    "auth_service_ws",
    "collaboration_service",
    "collaboration_service_ws",
    "identity_service_ws",
    "identity_uow_factory_ws",
    "project_room_hub_ws",
    "run_service_ws",
]
