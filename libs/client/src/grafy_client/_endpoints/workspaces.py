# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class WorkspacesEndpoints(BaseEndpoints):
    async def accept_workspace_invitation(
        self,
        *,
        invitation_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.WorkspaceResponse]:
        return await self._request(
            "accept_workspace_invitation",
            "POST",
            f"/v1/me/invitations/{segment(invitation_id)}/accept",
            wire.WorkspaceResponse,
            headers=headers,
        )

    async def cancel_workspace_invitation(
        self,
        *,
        workspace_id: UUID | str,
        invitation_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "cancel_workspace_invitation",
            "DELETE",
            f"/v1/workspaces/{segment(workspace_id)}/invitations/{segment(invitation_id)}",
            type(None),
            headers=headers,
        )

    async def change_member_role(
        self,
        *,
        workspace_id: UUID | str,
        user_id: UUID | str,
        body: wire.WorkspaceMemberRoleRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.WorkspaceMemberResponse]:
        return await self._request(
            "change_member_role",
            "PATCH",
            f"/v1/workspaces/{segment(workspace_id)}/members/{segment(user_id)}",
            wire.WorkspaceMemberResponse,
            body=body,
            headers=headers,
        )

    async def create_personal_access_token(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.PersonalAccessTokenCreateRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.PersonalAccessTokenCreatedResponse]:
        return await self._request(
            "create_personal_access_token",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/personal-access-tokens",
            wire.PersonalAccessTokenCreatedResponse,
            body=body,
            headers=headers,
        )

    async def create_workspace(
        self,
        *,
        body: wire.WorkspaceCreateRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.WorkspaceResponse]:
        return await self._request(
            "create_workspace",
            "POST",
            "/v1/workspaces",
            wire.WorkspaceResponse,
            body=body,
            headers=headers,
        )

    async def create_workspace_invitation(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.WorkspaceInvitationCreateRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.WorkspaceInvitationOwnerResponse]:
        return await self._request(
            "create_workspace_invitation",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/invitations",
            wire.WorkspaceInvitationOwnerResponse,
            body=body,
            headers=headers,
        )

    async def decline_workspace_invitation(
        self,
        *,
        invitation_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "decline_workspace_invitation",
            "POST",
            f"/v1/me/invitations/{segment(invitation_id)}/decline",
            type(None),
            headers=headers,
        )

    async def list_members(
        self,
        *,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[list[wire.WorkspaceMemberResponse]]:
        return await self._request(
            "list_members",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/members",
            list[wire.WorkspaceMemberResponse],
            headers=headers,
        )

    async def list_my_workspace_invitations(
        self,
        *,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[list[wire.WorkspaceInvitationRecipientResponse]]:
        return await self._request(
            "list_my_workspace_invitations",
            "GET",
            "/v1/me/invitations",
            list[wire.WorkspaceInvitationRecipientResponse],
            headers=headers,
        )

    async def list_personal_access_tokens(
        self,
        *,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[list[wire.PersonalAccessTokenResponse]]:
        return await self._request(
            "list_personal_access_tokens",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/personal-access-tokens",
            list[wire.PersonalAccessTokenResponse],
            headers=headers,
        )

    async def list_workspace_invitations(
        self,
        *,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[list[wire.WorkspaceInvitationOwnerResponse]]:
        return await self._request(
            "list_workspace_invitations",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/invitations",
            list[wire.WorkspaceInvitationOwnerResponse],
            headers=headers,
        )

    async def list_workspaces(
        self,
        *,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[list[wire.WorkspaceResponse]]:
        return await self._request(
            "list_workspaces",
            "GET",
            "/v1/workspaces",
            list[wire.WorkspaceResponse],
            headers=headers,
        )

    async def remove_member(
        self,
        *,
        workspace_id: UUID | str,
        user_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "remove_member",
            "DELETE",
            f"/v1/workspaces/{segment(workspace_id)}/members/{segment(user_id)}",
            type(None),
            headers=headers,
        )

    async def resolve_invitation_candidate(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.WorkspaceInvitationCandidateRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.WorkspaceInvitationCandidateResponse]:
        return await self._request(
            "resolve_invitation_candidate",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/invitation-candidates/resolve",
            wire.WorkspaceInvitationCandidateResponse,
            body=body,
            headers=headers,
        )

    async def revoke_personal_access_token(
        self,
        *,
        workspace_id: UUID | str,
        token_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "revoke_personal_access_token",
            "DELETE",
            f"/v1/workspaces/{segment(workspace_id)}/personal-access-tokens/{segment(token_id)}",
            type(None),
            headers=headers,
        )
