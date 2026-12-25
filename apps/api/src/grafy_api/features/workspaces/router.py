from datetime import UTC, datetime, timedelta
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from grafy_core.domain.identity import (
    PAT_ALLOWED_CAPABILITIES,
    ActorContext,
    PersonalAccessToken,
    User,
    WorkspaceCapability,
    WorkspacePatPrincipal,
    WorkspaceRole,
)
from pydantic import SecretStr

from grafy_api.shared.app_state import get_resources
from grafy_api.shared.audit import audited
from grafy_api.realtime.publish import (
    close_user_rooms_for_permission_change,
    drop_token_presence,
)
from grafy_api.shared.auth_dependencies import (
    AuthServiceDependency,
    IdentityServiceDependency,
    browser_actor,
    listing_principal,
)
from grafy_api.features.workspaces.schemas import (
    PersonalAccessTokenCreatedResponse,
    PersonalAccessTokenCreateRequest,
    PersonalAccessTokenResponse,
    WorkspaceCreateRequest,
    WorkspaceInvitationCandidatePersonResponse,
    WorkspaceInvitationCandidateRequest,
    WorkspaceInvitationCandidateResponse,
    WorkspaceInvitationCreateRequest,
    WorkspaceInvitationOwnerResponse,
    WorkspaceInvitationPersonResponse,
    WorkspaceInvitationRecipientResponse,
    WorkspaceInvitationWorkspaceResponse,
    WorkspaceMemberResponse,
    WorkspaceMemberRoleRequest,
    WorkspaceResponse,
)

router = APIRouter(prefix="/workspaces", tags=["workspaces"])
me_router = APIRouter(prefix="/me", tags=["workspaces"])


@router.get("", response_model=list[WorkspaceResponse])
@audited("workspace.list", resource_type="workspace")
async def list_workspaces(
    principal: Annotated[
        ActorContext | WorkspacePatPrincipal, Depends(listing_principal)
    ],
    identity: IdentityServiceDependency,
) -> list[WorkspaceResponse]:
    """The caller's Workspaces: every active membership, or a token's one Workspace.

    A personal access token is bound to one Workspace, so it lists that one and only
    that one, with the capabilities it actually carries there: its scopes intersected
    with the member's current role.
    """

    if isinstance(principal, ActorContext):
        rows = await identity.list_workspaces(actor=principal)
        return [
            WorkspaceResponse.from_membership(workspace, membership)
            for workspace, membership in rows
        ]
    rows = await identity.list_workspaces(actor=principal.actor)
    listed: list[WorkspaceResponse] = []
    for workspace, membership in rows:
        if workspace.id != principal.workspace_id:
            continue
        response = WorkspaceResponse.from_membership(workspace, membership)
        effective = tuple(
            capability
            for capability in response.capabilities
            if capability in principal.capabilities
        )
        listed.append(response.model_copy(update={"capabilities": effective}))
    return listed


@router.post("", response_model=WorkspaceResponse, status_code=status.HTTP_201_CREATED)
@audited("workspace.create", resource_type="workspace")
async def create_workspace(
    payload: WorkspaceCreateRequest,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    identity: IdentityServiceDependency,
) -> WorkspaceResponse:
    workspace = await identity.create_shared_workspace(
        actor=actor,
        slug=payload.slug,
        name=payload.name,
    )
    return WorkspaceResponse(
        id=workspace.id,
        slug=workspace.slug,
        name=workspace.name,
        kind=workspace.kind,
        role=WorkspaceRole.OWNER,
        capabilities=tuple(WorkspaceCapability),
    )


@router.get("/{workspace_id}/members", response_model=list[WorkspaceMemberResponse])
@audited("workspace.membership.list", resource_type="workspace_membership")
async def list_members(
    workspace_id: UUID,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    identity: IdentityServiceDependency,
) -> list[WorkspaceMemberResponse]:
    rows = await identity.list_members(
        actor=actor,
        workspace_id=workspace_id,
    )
    return [
        WorkspaceMemberResponse.from_membership(user, membership)
        for user, membership in rows
    ]


@router.post(
    "/{workspace_id}/invitation-candidates/resolve",
    response_model=WorkspaceInvitationCandidateResponse,
)
@audited("workspace.invitation.candidate.resolve", resource_type="user")
async def resolve_invitation_candidate(
    workspace_id: UUID,
    payload: WorkspaceInvitationCandidateRequest,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    identity: IdentityServiceDependency,
) -> WorkspaceInvitationCandidateResponse:
    recipient = await identity.resolve_workspace_invitation_candidate(
        actor=actor,
        workspace_id=workspace_id,
        email=payload.email,
    )
    return WorkspaceInvitationCandidateResponse(
        recipient=WorkspaceInvitationCandidatePersonResponse(
            user_id=recipient.id,
            email=recipient.email,
            display_name=recipient.display_name,
        )
    )


@router.post(
    "/{workspace_id}/invitations",
    response_model=WorkspaceInvitationOwnerResponse,
    status_code=status.HTTP_201_CREATED,
)
@audited("workspace.invitation.create", resource_type="workspace_invitation")
async def create_workspace_invitation(
    workspace_id: UUID,
    payload: WorkspaceInvitationCreateRequest,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    identity: IdentityServiceDependency,
) -> WorkspaceInvitationOwnerResponse:
    invitation, recipient = await identity.create_workspace_invitation(
        actor=actor,
        workspace_id=workspace_id,
        email=payload.email,
        role=payload.role,
        expected_user_id=payload.expected_user_id,
    )
    return WorkspaceInvitationOwnerResponse(
        id=invitation.id,
        recipient=_invitation_person_response(recipient),
        role=invitation.role,
        status=invitation.status,
        expires_at=invitation.expires_at,
        created_at=invitation.created_at,
    )


@router.get(
    "/{workspace_id}/invitations",
    response_model=list[WorkspaceInvitationOwnerResponse],
)
@audited("workspace.invitation.list", resource_type="workspace_invitation")
async def list_workspace_invitations(
    workspace_id: UUID,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    identity: IdentityServiceDependency,
) -> list[WorkspaceInvitationOwnerResponse]:
    rows = await identity.list_workspace_invitations(
        actor=actor,
        workspace_id=workspace_id,
    )
    return [
        WorkspaceInvitationOwnerResponse(
            id=invitation.id,
            recipient=_invitation_person_response(recipient),
            role=invitation.role,
            status=invitation.status,
            expires_at=invitation.expires_at,
            created_at=invitation.created_at,
        )
        for invitation, recipient in rows
    ]


@router.delete(
    "/{workspace_id}/invitations/{invitation_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
@audited(
    "workspace.invitation.cancel",
    resource_type="workspace_invitation",
    resource_path_param="invitation_id",
)
async def cancel_workspace_invitation(
    workspace_id: UUID,
    invitation_id: UUID,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    identity: IdentityServiceDependency,
) -> Response:
    await identity.cancel_workspace_invitation(
        actor=actor,
        workspace_id=workspace_id,
        invitation_id=invitation_id,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch(
    "/{workspace_id}/members/{user_id}", response_model=WorkspaceMemberResponse
)
@audited(
    "workspace.membership.role_change",
    resource_type="user",
    resource_path_param="user_id",
)
async def change_member_role(
    workspace_id: UUID,
    user_id: UUID,
    payload: WorkspaceMemberRoleRequest,
    request: Request,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    identity: IdentityServiceDependency,
) -> WorkspaceMemberResponse:
    result = await identity.change_member_role(
        actor=actor,
        workspace_id=workspace_id,
        user_id=user_id,
        role=payload.role,
        can_submit_decisions=payload.can_submit_decisions,
    )
    await close_user_rooms_for_permission_change(
        get_resources(request.app).project_room_hub,
        workspace_id=workspace_id,
        user_id=user_id,
        access_revoked=False,
    )
    return WorkspaceMemberResponse.from_membership(result.user, result.membership)


@router.delete("/{workspace_id}/members/{user_id}", status_code=204)
@audited(
    "workspace.membership.remove",
    resource_type="user",
    resource_path_param="user_id",
)
async def remove_member(
    workspace_id: UUID,
    user_id: UUID,
    request: Request,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    identity: IdentityServiceDependency,
) -> Response:
    await identity.remove_member(
        actor=actor,
        workspace_id=workspace_id,
        user_id=user_id,
    )
    await close_user_rooms_for_permission_change(
        get_resources(request.app).project_room_hub,
        workspace_id=workspace_id,
        user_id=user_id,
        access_revoked=True,
    )
    return Response(status_code=204)


@me_router.get(
    "/invitations",
    response_model=list[WorkspaceInvitationRecipientResponse],
)
async def list_my_workspace_invitations(
    actor: Annotated[ActorContext, Depends(browser_actor)],
    identity: IdentityServiceDependency,
) -> list[WorkspaceInvitationRecipientResponse]:
    rows = await identity.list_my_workspace_invitations(actor=actor)
    return [
        WorkspaceInvitationRecipientResponse(
            id=invitation.id,
            workspace=WorkspaceInvitationWorkspaceResponse(
                id=workspace.id,
                slug=workspace.slug,
                name=workspace.name,
            ),
            invited_by=_invitation_person_response(inviter),
            role=invitation.role,
            status=invitation.status,
            expires_at=invitation.expires_at,
            created_at=invitation.created_at,
        )
        for invitation, workspace, inviter in rows
    ]


@me_router.post(
    "/invitations/{invitation_id}/accept",
    response_model=WorkspaceResponse,
)
async def accept_workspace_invitation(
    invitation_id: UUID,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    identity: IdentityServiceDependency,
) -> WorkspaceResponse:
    result = await identity.accept_workspace_invitation(
        actor=actor,
        invitation_id=invitation_id,
    )
    return WorkspaceResponse.from_membership(result.workspace, result.membership)


@me_router.post(
    "/invitations/{invitation_id}/decline",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def decline_workspace_invitation(
    invitation_id: UUID,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    identity: IdentityServiceDependency,
) -> Response:
    await identity.decline_workspace_invitation(
        actor=actor,
        invitation_id=invitation_id,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/{workspace_id}/personal-access-tokens",
    response_model=list[PersonalAccessTokenResponse],
)
@audited("credential.pat.list", resource_type="personal_access_token")
async def list_personal_access_tokens(
    workspace_id: UUID,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    identity: IdentityServiceDependency,
) -> list[PersonalAccessTokenResponse]:
    tokens = await identity.list_personal_access_tokens(
        actor=actor,
        workspace_id=workspace_id,
    )
    return [_pat_response(token) for token in tokens]


@router.post(
    "/{workspace_id}/personal-access-tokens",
    response_model=PersonalAccessTokenCreatedResponse,
    status_code=status.HTTP_201_CREATED,
)
@audited("credential.pat.create", resource_type="personal_access_token")
async def create_personal_access_token(
    workspace_id: UUID,
    payload: PersonalAccessTokenCreateRequest,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    identity: IdentityServiceDependency,
    auth: AuthServiceDependency,
) -> JSONResponse:
    now = datetime.now(UTC)
    if payload.expires_at.tzinfo is None or payload.expires_at <= now:
        raise HTTPException(status_code=422, detail="PAT expiry must be in the future")
    maximum_expiry = now + timedelta(seconds=auth.pat_max_lifetime_seconds)
    if payload.expires_at > maximum_expiry:
        raise HTTPException(
            status_code=422, detail="PAT expiry exceeds configured lifetime"
        )
    scopes = tuple(WorkspaceCapability(scope.value) for scope in payload.scopes)
    if not set(scopes).issubset(PAT_ALLOWED_CAPABILITIES):
        raise HTTPException(
            status_code=422,
            detail="Personal access token scope is not available",
        )
    if not await auth.abuse.allow_pat_creation(str(actor.user_id)):
        raise HTTPException(status_code=429, detail="Too many token creation attempts")
    token, raw_token = auth.issue_personal_access_token(
        user_id=actor.user_id,
        workspace_id=workspace_id,
        label=payload.label,
        scopes=scopes,
        expires_at=payload.expires_at,
    )
    created = await identity.create_personal_access_token(
        actor=actor,
        token=token,
    )
    response = PersonalAccessTokenCreatedResponse(
        **_pat_response(created).model_dump(),
        token=SecretStr(raw_token),
    )
    # FastAPI's response-model serialization is intentionally bypassed here:
    # this is the sole opt-in boundary that may deliver the raw PAT once.
    return JSONResponse(
        status_code=status.HTTP_201_CREATED,
        content={
            **response.model_dump(mode="json"),
            "token": response.token.get_secret_value(),
        },
    )


@router.delete(
    "/{workspace_id}/personal-access-tokens/{token_id}",
    status_code=204,
)
@audited(
    "credential.pat.revoke",
    resource_type="personal_access_token",
    resource_path_param="token_id",
)
async def revoke_personal_access_token(
    workspace_id: UUID,
    token_id: UUID,
    http_request: Request,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    identity: IdentityServiceDependency,
) -> Response:
    await identity.revoke_personal_access_token(
        actor=actor,
        workspace_id=workspace_id,
        token_id=token_id,
    )
    await drop_token_presence(
        get_resources(http_request.app).project_room_hub,
        workspace_id=workspace_id,
        token_id=token_id,
    )
    return Response(status_code=204)


def _invitation_person_response(user: User) -> WorkspaceInvitationPersonResponse:
    return WorkspaceInvitationPersonResponse(
        email=user.email,
        display_name=user.display_name,
    )


def _pat_response(token: PersonalAccessToken) -> PersonalAccessTokenResponse:
    return PersonalAccessTokenResponse(
        id=token.id,
        public_prefix=token.public_prefix,
        workspace_id=token.workspace_id,
        label=token.label,
        scopes=token.scopes,
        created_at=token.created_at,
        last_used_at=token.last_used_at,
        expires_at=token.expires_at,
        revoked_at=token.revoked_at,
    )


__all__ = ["me_router", "router"]
