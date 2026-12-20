# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class RunsEndpoints(BaseEndpoints):
    async def call_graph_tool(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        workspace_id: UUID | str,
        body: wire.CallGraphToolRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.CallNodeToolResponse]:
        return await self._request(
            "call_graph_tool",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/call",
            wire.CallNodeToolResponse,
            body=body,
            headers=headers,
        )

    async def call_node_tool(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        node_id: str,
        workspace_id: UUID | str,
        body: wire.CallNodeToolRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.CallNodeToolResponse]:
        return await self._request(
            "call_node_tool",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/nodes/{segment(node_id)}/call",
            wire.CallNodeToolResponse,
            body=body,
            headers=headers,
        )

    async def cancel_run(
        self,
        *,
        project_id: UUID | str,
        run_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.RunResponse]:
        return await self._request(
            "cancel_run",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/runs/{segment(run_id)}/cancel",
            wire.RunResponse,
            headers=headers,
        )

    async def get_instance_history(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        graph_id: str,
        node_id: str,
        call_path: list[str] | None = None,
        limit: int | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.InstanceHistoryResponse]:
        return await self._request(
            "get_instance_history",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/instance-history",
            wire.InstanceHistoryResponse,
            params={
                "graph_id": graph_id,
                "node_id": node_id,
                "call_path": call_path,
                "limit": limit,
            },
            headers=headers,
        )

    async def get_instance_result(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        graph_id: str,
        node_id: str,
        call_path: list[str] | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.InstanceResultResponse]:
        return await self._request(
            "get_instance_result",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/instance-result",
            wire.InstanceResultResponse,
            params={"graph_id": graph_id, "node_id": node_id, "call_path": call_path},
            headers=headers,
        )

    async def get_instance_results(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.InstanceResultsRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[list[wire.InstanceResultResponse]]:
        return await self._request(
            "get_instance_results",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/instance-results",
            list[wire.InstanceResultResponse],
            body=body,
            headers=headers,
        )

    async def get_run(
        self,
        *,
        project_id: UUID | str,
        run_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.RunResponse]:
        return await self._request(
            "get_run",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/runs/{segment(run_id)}",
            wire.RunResponse,
            headers=headers,
        )

    async def list_graph_instances(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.InstanceStateListResponse]:
        return await self._request(
            "list_graph_instances",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/instances",
            wire.InstanceStateListResponse,
            headers=headers,
        )

    async def list_runs(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        active: bool | None = None,
        graph_id: str | None = None,
        before: UUID | str | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.RunListResponse]:
        return await self._request(
            "list_runs",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/runs",
            wire.RunListResponse,
            params={"active": active, "graph_id": graph_id, "before": before},
            headers=headers,
        )

    async def start_run(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.StartRunRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.RunResponse]:
        return await self._request(
            "start_run",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/runs",
            wire.RunResponse,
            body=body,
            headers=headers,
        )

    async def stream_node_preview(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        node_id: str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "stream_node_preview",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/nodes/{segment(node_id)}/preview-stream",
            bytes,
            headers=headers,
        )
