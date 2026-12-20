# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class NodeSecretsEndpoints(BaseEndpoints):
    async def get_node_secret_status(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        graph_id: str | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProjectNodeSecretsResponse]:
        return await self._request(
            "get_node_secret_status",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/node-secrets",
            wire.ProjectNodeSecretsResponse,
            params={"graph_id": graph_id},
            headers=headers,
        )

    async def set_shared_binding(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        node_id: str,
        name: str,
        workspace_id: UUID | str,
        body: wire.SharedCredentialBindingRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.NodeSecretStatusResponse]:
        return await self._request(
            "set_shared_binding",
            "PUT",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/nodes/{segment(node_id)}/secrets/{segment(name)}/shared-binding",
            wire.NodeSecretStatusResponse,
            body=body,
            headers=headers,
        )

    async def verify_node_secret(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        node_id: str,
        name: str,
        workspace_id: UUID | str,
        body: wire.VerifyNodeSecretRequest | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.CredentialVerificationResponse]:
        return await self._request(
            "verify_node_secret",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/nodes/{segment(node_id)}/secrets/{segment(name)}/verify",
            wire.CredentialVerificationResponse,
            body=body,
            headers=headers,
        )
