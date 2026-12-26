# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class CatalogEndpoints(BaseEndpoints):
    async def add_python_input(
        self,
        *,
        workspace_id: UUID | str,
        project_id: UUID | str,
        node_id: str,
        body: wire.PythonAddInputRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.PythonAddInputResponse]:
        return await self._request(
            "add_python_input",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/nodes/{segment(node_id)}/python/add-input",
            wire.PythonAddInputResponse,
            body=body,
            headers=headers,
        )

    async def apply_python_code(
        self,
        *,
        workspace_id: UUID | str,
        project_id: UUID | str,
        node_id: str,
        body: wire.PythonApplyRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.PythonApplyResponse]:
        return await self._request(
            "apply_python_code",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/nodes/{segment(node_id)}/python/apply",
            wire.PythonApplyResponse,
            body=body,
            headers=headers,
        )

    async def list_node_field_options(
        self,
        *,
        project_id: UUID | str,
        node_id: str,
        field_name: str,
        workspace_id: UUID | str,
        include_all: bool | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.NodeFieldOptionsResponse]:
        return await self._request(
            "list_node_field_options",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/nodes/{segment(node_id)}/fields/{segment(field_name)}/options",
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

    async def preview_python_code(
        self,
        *,
        project_id: UUID | str,
        node_id: str,
        workspace_id: UUID | str,
        body: wire.PythonPreviewRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.PythonPreview]:
        return await self._request(
            "preview_python_code",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/nodes/{segment(node_id)}/python/preview",
            wire.PythonPreview,
            body=body,
            headers=headers,
        )

    async def rename_python_port(
        self,
        *,
        workspace_id: UUID | str,
        project_id: UUID | str,
        node_id: str,
        body: wire.PythonRenamePortRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.PythonRenamePortResponse]:
        return await self._request(
            "rename_python_port",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/nodes/{segment(node_id)}/python/rename-port",
            wire.PythonRenamePortResponse,
            body=body,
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
