# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class CredentialsEndpoints(BaseEndpoints):
    async def create_shared_credential(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.CreateCredentialRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.CredentialResponse]:
        return await self._request(
            "create_shared_credential",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/credentials",
            wire.CredentialResponse,
            body=body,
            headers=headers,
        )

    async def delete_shared_credential(
        self,
        *,
        credential_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "delete_shared_credential",
            "DELETE",
            f"/v1/workspaces/{segment(workspace_id)}/credentials/{segment(credential_id)}",
            type(None),
            headers=headers,
        )

    async def list_candidate_credential_field_options(
        self,
        *,
        field_name: str,
        workspace_id: UUID | str,
        body: wire.VerifyCandidateCredentialRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.NodeFieldOptionsResponse]:
        return await self._request(
            "list_candidate_credential_field_options",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/credentials/field-options/{segment(field_name)}",
            wire.NodeFieldOptionsResponse,
            body=body,
            headers=headers,
        )

    async def list_saved_credential_field_options(
        self,
        *,
        credential_id: UUID | str,
        field_name: str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.NodeFieldOptionsResponse]:
        return await self._request(
            "list_saved_credential_field_options",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/credentials/{segment(credential_id)}/field-options/{segment(field_name)}",
            wire.NodeFieldOptionsResponse,
            headers=headers,
        )

    async def list_shared_credentials(
        self,
        *,
        workspace_id: UUID | str,
        provider_kind: str | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.CredentialListResponse]:
        return await self._request(
            "list_shared_credentials",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/credentials",
            wire.CredentialListResponse,
            params={"provider_kind": provider_kind},
            headers=headers,
        )

    async def update_shared_credential(
        self,
        *,
        credential_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.UpdateCredentialRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.CredentialResponse]:
        return await self._request(
            "update_shared_credential",
            "PATCH",
            f"/v1/workspaces/{segment(workspace_id)}/credentials/{segment(credential_id)}",
            wire.CredentialResponse,
            body=body,
            headers=headers,
        )

    async def verify_saved_shared_credential(
        self,
        *,
        credential_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.VerifySavedCredentialRequest | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.CredentialResponse]:
        return await self._request(
            "verify_saved_shared_credential",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/credentials/{segment(credential_id)}/verify",
            wire.CredentialResponse,
            body=body,
            headers=headers,
        )

    async def verify_shared_candidate(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.VerifyCandidateCredentialRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.CredentialVerificationResponse]:
        return await self._request(
            "verify_shared_candidate",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/credentials/verify",
            wire.CredentialVerificationResponse,
            body=body,
            headers=headers,
        )
