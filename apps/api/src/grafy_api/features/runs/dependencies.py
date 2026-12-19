"""Access the Run and preview runtimes built at startup."""

from collections.abc import Collection
from typing import Annotated, Protocol, runtime_checkable
from uuid import UUID

from fastapi import Depends, Request
from grafy_core.artifacts import ArtifactObject, ArtifactRef, JsonObject

from grafy_api.features.runs.service import RunService
from grafy_api.realtime.preview_stream import NodePreviewHub
from grafy_api.shared.app_state import (
    get_resources,
    require_resources,
    require_workbench,
)


class ArgumentArtifacts(Protocol):
    async def get_many(
        self, workspace_id: UUID, artifact_ids: Collection[UUID]
    ) -> dict[UUID, ArtifactObject]: ...


class ArgumentAuthoring(Protocol):
    async def tool_argument(
        self,
        workspace_id: UUID,
        *,
        artifact_type: str,
        schema_version: int,
        payload: JsonObject,
    ) -> ArtifactRef: ...


@runtime_checkable
class _Services(Protocol):
    runs: RunService


@runtime_checkable
class _Artifacts(Protocol):
    @property
    def artifact_content(self) -> ArgumentArtifacts: ...

    @property
    def artifact_authoring(self) -> ArgumentAuthoring: ...


def artifact_content_service(request: Request) -> ArgumentArtifacts:
    return require_workbench(request.app, _Artifacts).artifact_content


def artifact_authoring_service(request: Request) -> ArgumentAuthoring:
    return require_workbench(request.app, _Artifacts).artifact_authoring


ArtifactContentDependency = Annotated[
    ArgumentArtifacts, Depends(artifact_content_service)
]
ArtifactAuthoringDependency = Annotated[
    ArgumentAuthoring, Depends(artifact_authoring_service)
]


def run_service(request: Request) -> RunService:
    return require_resources(request.app, _Services).runs


def node_preview_hub(request: Request) -> NodePreviewHub:
    return get_resources(request.app).node_preview_hub


RunServiceDependency = Annotated[RunService, Depends(run_service)]
NodePreviewHubDependency = Annotated[NodePreviewHub, Depends(node_preview_hub)]
