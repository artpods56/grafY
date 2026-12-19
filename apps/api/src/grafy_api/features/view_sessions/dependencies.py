"""Access to the current Project and to Workspace-scoped artifact metadata."""

from typing import Annotated, Protocol, runtime_checkable
from uuid import UUID

from fastapi import Depends, Request

from grafy_core.application.collaboration import CollaborationService
from grafy_core.artifacts import ArtifactObject

from grafy_api.shared.app_state import get_resources, require_workbench


class ArtifactContent(Protocol):
    async def get(
        self, workspace_id: UUID, artifact_id: UUID
    ) -> ArtifactObject | None: ...


@runtime_checkable
class _Workbench(Protocol):
    @property
    def artifact_content(self) -> ArtifactContent: ...


def artifact_content_service(request: Request) -> ArtifactContent:
    return require_workbench(request.app, _Workbench).artifact_content


def collaboration_service(request: Request) -> CollaborationService:
    return get_resources(request.app).collaboration


ArtifactContentDependency = Annotated[
    ArtifactContent, Depends(artifact_content_service)
]
CollaborationDependency = Annotated[
    CollaborationService, Depends(collaboration_service)
]
