from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query

from grafy_core.application.project_creation import MAIN_GRAPH_ID
from grafy_core.domain.errors import (
    NotFoundError,
    CollaborationHeadConflictError,
)
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability

from grafy_api.realtime.publish import rederive_instances
from grafy_api.v1.routes.auth.dependencies import (
    require_workspace_capability_dependency,
)
from grafy_api.v1.routes.node_secrets.dependencies import (
    NodeSecretDependency,
    RunDependency,
)
from grafy_api.v1.routes.credentials.models import CredentialVerificationResponse
from grafy_api.v1.routes.node_secrets.models import (
    SharedCredentialBindingRequest,
    VerifyNodeSecretRequest,
    NodeSecretStatusResponse,
    ProjectNodeSecretsResponse,
    ProviderModelListResponse,
)


router = APIRouter(
    prefix="/workspaces/{workspace_id}/projects/{project_id}",
    tags=["node secrets"],
)


@router.get(
    "/node-secrets",
    response_model=ProjectNodeSecretsResponse,
)
async def get_node_secret_status(
    project_id: UUID,
    service: NodeSecretDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_PROJECT),
    ],
    graph_id: Annotated[str, Query()] = MAIN_GRAPH_ID,
) -> ProjectNodeSecretsResponse:
    """Secret status for one Graph of the Project's live head.

    A Project holds several Graphs and a secret belongs to a node of exactly one of
    them, so the listing stays per-Graph and defaults to the Graph a new Project
    opens on.
    """

    try:
        state = await service.status(
            access.workspace_id,
            project_id,
            graph_id,
        )
    except NotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return ProjectNodeSecretsResponse.from_state(state)


@router.put("/graphs/{graph_id}/nodes/{node_id}/secrets/{name}/shared-binding")
async def set_shared_binding(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    name: str,
    request: SharedCredentialBindingRequest,
    service: NodeSecretDependency,
    runs: RunDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.EDIT_PROJECT),
    ],
) -> NodeSecretStatusResponse:
    try:
        state = await service.set_shared_binding(
            workspace_id=access.workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            name=name,
            mode=request.mode,
            credential_id=request.credential_id,
            expected_head_sequence=request.expected_head_sequence,
            actor_user_id=access.actor.user_id,
        )
    except CollaborationHeadConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    await rederive_instances(
        runs, workspace_id=access.workspace_id, project_id=project_id
    )
    return NodeSecretStatusResponse.from_state(state)


@router.post("/graphs/{graph_id}/nodes/{node_id}/secrets/{name}/verify")
async def verify_node_secret(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    name: str,
    service: NodeSecretDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.START_RUN),
    ],
    request: VerifyNodeSecretRequest | None = None,
) -> CredentialVerificationResponse:
    result = await service.verify(
        workspace_id=access.workspace_id,
        project_id=project_id,
        graph_id=graph_id,
        node_id=node_id,
        name=name,
        actor_user_id=access.actor.user_id,
        value=request.value if request else None,
    )
    return CredentialVerificationResponse.model_validate(result)


@router.get("/graphs/{graph_id}/nodes/{node_id}/secrets/{name}/models")
async def list_node_secret_models(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    name: str,
    service: NodeSecretDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.EDIT_PROJECT),
    ],
) -> ProviderModelListResponse:
    result = await service.list_models(
        workspace_id=access.workspace_id,
        project_id=project_id,
        graph_id=graph_id,
        node_id=node_id,
        name=name,
        actor_user_id=access.actor.user_id,
    )
    return ProviderModelListResponse.model_validate(result)
