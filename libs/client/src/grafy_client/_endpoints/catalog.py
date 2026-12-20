# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class CatalogEndpoints(BaseEndpoints):
    async def list_node_field_options(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        node_id: str,
        field_name: str,
        workspace_id: UUID | str,
        include_all: bool | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.NodeFieldOptionsResponse]:
        return await self._request(
            "list_node_field_options",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/nodes/{segment(node_id)}/fields/{segment(field_name)}/options",
            wire.NodeFieldOptionsResponse,
            params={"include_all": include_all},
            headers=headers,
        )

    async def list_nodes(
        self,
        *,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.NodeRegistryResponse]:
        return await self._request(
            "list_nodes",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/nodes",
            wire.NodeRegistryResponse,
            headers=headers,
        )

    async def list_packs(
        self,
        *,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[list[wire.CatalogPackResponse]]:
        return await self._request(
            "list_packs",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/packs",
            list[wire.CatalogPackResponse],
            headers=headers,
        )

    async def set_pack_subscription(
        self,
        *,
        pack_slug: str,
        workspace_id: UUID | str,
        body: wire.SetPackSubscriptionRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.CatalogPackResponse]:
        return await self._request(
            "set_pack_subscription",
            "PUT",
            f"/v1/workspaces/{segment(workspace_id)}/packs/{segment(pack_slug)}",
            wire.CatalogPackResponse,
            body=body,
            headers=headers,
        )
