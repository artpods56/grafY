import logging
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Request, Response
from grafy_core.domain.identity import (
    WorkspaceAccess,
    WorkspaceCapability,
)

from grafy_api.shared.app_state import get_resources
from grafy_api.realtime.publish import rederive_instances
from grafy_api.shared.auth_dependencies import (
    require_workspace_capability_dependency,
)
from grafy_api.features.node_fields.contracts import NodeFieldOptionsResponse

from grafy_api.features.credentials.contracts import CredentialVerificationResponse
from grafy_api.features.credentials.dependencies import CredentialDependency
from grafy_api.features.credentials.schemas import (
    CreateCredentialRequest,
    CredentialListResponse,
    CredentialResponse,
    CredentialVerificationFailureResponse,
    UpdateCredentialRequest,
    VerifyCandidateCredentialRequest,
    VerifySavedCredentialRequest,
    verification_config,
)

# Keep the established logger name so moving the module does not change log routing.
logger = logging.getLogger(__name__)
router = APIRouter(tags=["credentials"])
_SHARED = "/workspaces/{workspace_id}/credentials"
_VERIFICATION_FAILURE: dict[int | str, dict[str, object]] = {
    422: {"model": CredentialVerificationFailureResponse}
}


async def _publish_shared_change(request: Request, workspace_id: UUID) -> None:
    resources = get_resources(request.app)
    try:
        projects = await resources.projects.list(workspace_id=workspace_id)
    except Exception:
        logger.exception(
            "credential_project_listing_failed workspace_id=%s", workspace_id
        )
        return
    for project in projects:
        await rederive_instances(
            resources.runs, workspace_id=workspace_id, project_id=project.id
        )


@router.get(_SHARED)
async def list_shared_credentials(
    service: CredentialDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_PROJECT),
    ],
    provider_kind: str | None = None,
) -> CredentialListResponse:
    rows = await service.list_shared(access.workspace_id, provider_kind)
    return CredentialListResponse(
        credentials=[CredentialResponse.model_validate(row) for row in rows]
    )


@router.post(_SHARED, status_code=201, responses=_VERIFICATION_FAILURE)
async def create_shared_credential(
    body: CreateCredentialRequest,
    service: CredentialDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.MANAGE_SECRETS),
    ],
) -> CredentialResponse:
    if body.verify:
        service.check_verify_rate(access.actor.user_id)
    row = await service.create_shared(
        workspace_id=access.workspace_id,
        created_by_user_id=access.actor.user_id,
        provider_kind=body.provider_kind,
        label=body.label,
        value=body.value,
        verify=body.verify,
        save_if_unverified=body.save_if_unverified,
        verify_config=verification_config(body.verify_config),
        field_option_filters=body.field_option_filters,
    )
    return CredentialResponse.model_validate(row)


@router.post(_SHARED + "/verify")
async def verify_shared_candidate(
    body: VerifyCandidateCredentialRequest,
    service: CredentialDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.MANAGE_SECRETS),
    ],
) -> CredentialVerificationResponse:
    service.check_verify_rate(access.actor.user_id)
    result = await service.verify_candidate(
        provider_kind=body.provider_kind,
        value=body.value,
        config=verification_config(body.config),
    )
    return CredentialVerificationResponse.model_validate(result)


@router.post(_SHARED + "/{credential_id}/verify")
async def verify_saved_shared_credential(
    credential_id: UUID,
    service: CredentialDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.MANAGE_SECRETS),
    ],
    body: VerifySavedCredentialRequest | None = None,
) -> CredentialResponse:
    service.check_verify_rate(access.actor.user_id)
    row = await service.verify_saved_shared(
        workspace_id=access.workspace_id,
        credential_id=credential_id,
        config=verification_config(body.config) if body else None,
    )
    return CredentialResponse.model_validate(row)


@router.post(_SHARED + "/field-options/{field_name}")
async def list_candidate_credential_field_options(
    field_name: str,
    body: VerifyCandidateCredentialRequest,
    service: CredentialDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.MANAGE_SECRETS),
    ],
) -> NodeFieldOptionsResponse:
    """List live options using an unsaved candidate credential."""
    result = await service.list_candidate_field_options(
        provider_kind=body.provider_kind,
        value=body.value,
        config=verification_config(body.config),
        field_name=field_name,
        actor_user_id=access.actor.user_id,
    )
    return NodeFieldOptionsResponse.from_result(result)


@router.get(_SHARED + "/{credential_id}/field-options/{field_name}")
async def list_saved_credential_field_options(
    credential_id: UUID,
    field_name: str,
    service: CredentialDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.MANAGE_SECRETS),
    ],
) -> NodeFieldOptionsResponse:
    """List live options using the credential's saved provider settings."""
    result = await service.list_saved_field_options(
        workspace_id=access.workspace_id,
        credential_id=credential_id,
        field_name=field_name,
        actor_user_id=access.actor.user_id,
    )
    return NodeFieldOptionsResponse.from_result(result)


@router.patch(_SHARED + "/{credential_id}", responses=_VERIFICATION_FAILURE)
async def update_shared_credential(
    request: Request,
    credential_id: UUID,
    body: UpdateCredentialRequest,
    service: CredentialDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.MANAGE_SECRETS),
    ],
) -> CredentialResponse:
    if body.verify and body.value is not None:
        service.check_verify_rate(access.actor.user_id)
    row = await service.update_shared(
        workspace_id=access.workspace_id,
        credential_id=credential_id,
        label=body.label,
        value=body.value,
        verify=body.verify,
        save_if_unverified=body.save_if_unverified,
        verify_config=verification_config(body.verify_config)
        if body.verify_config is not None
        else None,
        field_option_filters=body.field_option_filters,
    )
    if body.value is not None:
        await _publish_shared_change(request, access.workspace_id)
    return CredentialResponse.model_validate(row)


@router.delete(_SHARED + "/{credential_id}", status_code=204)
async def delete_shared_credential(
    request: Request,
    credential_id: UUID,
    service: CredentialDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.MANAGE_SECRETS),
    ],
) -> Response:
    await service.delete_shared(access.workspace_id, credential_id)
    await _publish_shared_change(request, access.workspace_id)
    return Response(status_code=204)
