"""Request access to services owned by the current FastAPI application."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING

from fastapi import FastAPI
from grafy_core.application.identity import IdentityService
from grafy_core.ports.identity import IdentityUnitOfWorkPort

if TYPE_CHECKING:
    from grafy_core.application.collaboration import CollaborationService
    from grafy_core.application.output_checks import OutputCheckService
    from grafy_core.application.projects import ProjectService
    from grafy_core.plugins import PluginRegistry
    from grafy_api.realtime.checkpointing import ProjectAutoCheckpointer
    from grafy_api.realtime.hub import ProjectRoomHub
    from grafy_api.realtime.preview_stream import NodePreviewHub
    from grafy_api.runs.service import RunService
    from grafy_api.auth import AuthService
    from grafy_api.catalog_packs import CatalogPolicy


@dataclass(slots=True)
class AppIdentity:
    """Auth and workspace-identity services attached for the app lifetime."""

    identity_uow_factory: Callable[[], IdentityUnitOfWorkPort]
    identity_service: IdentityService
    auth_service: AuthService
    catalog_policy: CatalogPolicy


class RequestResources(ABC):
    """The Project and realtime services used across HTTP and WS features."""

    __slots__ = ()
    projects: ProjectService
    collaboration: CollaborationService
    output_checks: OutputCheckService
    runs: RunService
    project_room_hub: ProjectRoomHub
    node_preview_hub: NodePreviewHub
    auto_checkpointer: ProjectAutoCheckpointer

    @property
    @abstractmethod
    def plugin_registry(self) -> PluginRegistry: ...

    @abstractmethod
    async def check_database(self) -> None: ...


def get_identity(app: FastAPI) -> AppIdentity:
    identity = getattr(app.state, "identity", None)
    if not isinstance(identity, AppIdentity):
        raise RuntimeError("Application identity services are not initialized")
    return identity


def require_resources[T](app: FastAPI, expected: type[T]) -> T:
    """Resolve the typed subset of lifespan resources used by a feature."""
    resources = getattr(app.state, "resources", None)
    if not isinstance(resources, expected):
        raise RuntimeError("Application resources are not initialized")
    return resources


def get_resources(app: FastAPI) -> RequestResources:
    return require_resources(app, RequestResources)


def require_workbench[T](app: FastAPI, expected: type[T]) -> T:
    workbench = getattr(get_resources(app), "workbench", None)
    if not isinstance(workbench, expected):
        raise RuntimeError("Workbench services are not initialized")
    return workbench
