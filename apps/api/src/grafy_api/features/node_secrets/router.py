from typing import Annotated
from uuid import UUID

from fastapi import APIRouter

from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability

from grafy_api.realtime.publish import rederive_instances
from grafy_api.shared.auth_dependencies import (
    require_workspace_capability_dependency,
)
from grafy_api.features.credentials.contracts import CredentialVerificationResponse

from grafy_api.features.node_secrets.dependencies import (
    NodeSecretDependency,
    RunDependency,
)
from grafy_api.features.node_secrets.schemas import (
    SharedCredentialBindingRequest,
    VerifyNodeSecretRequest,
    NodeSecretStatusResponse,
    ProjectNodeSecretsResponse,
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
) -> ProjectNodeSecretsResponse:
    """Secret status of every node on the Project's live canvas."""

    state = await service.status(
        access.workspace_id,
        project_id,
    )
    return ProjectNodeSecretsResponse.from_state(state)


@router.put("/nodes/{node_id}/secrets/{name}/shared-binding")
async def set_shared_binding(
    project_id: UUID,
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
    state = await service.set_shared_binding(
        workspace_id=access.workspace_id,
        project_id=project_id,
        node_id=node_id,
        name=name,
        mode=request.mode,
        credential_id=request.credential_id,
        expected_head_sequence=request.expected_head_sequence,
        actor_user_id=access.actor.user_id,
    )
    await rederive_instances(
        runs, workspace_id=access.workspace_id, project_id=project_id
    )
    return NodeSecretStatusResponse.from_state(state)


@router.post("/nodes/{node_id}/secrets/{name}/verify")
async def verify_node_secret(
    project_id: UUID,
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
        node_id=node_id,
        name=name,
        actor_user_id=access.actor.user_id,
        value=request.value if request else None,
    )
    return CredentialVerificationResponse.model_validate(result)
