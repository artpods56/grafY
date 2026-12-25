# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from typing import Literal
from uuid import UUID

from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class RendersEndpoints(BaseEndpoints):
    async def render_canvas(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        workspace_id: UUID | str,
        width: int | None = None,
        height: int | None = None,
        node_ids: list[str] | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "render_canvas",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/render",
            bytes,
            params={"width": width, "height": height, "node_ids": node_ids},
            headers=headers,
        )

    async def render_pane(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        view_id: str,
        pane_id: str,
        workspace_id: UUID | str,
        width: int | None = None,
        height: int | None = None,
        session_id: UUID | str | None = None,
        label_features: Literal["none", "index", "id"] | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "render_pane",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/views/{segment(view_id)}/panes/{segment(pane_id)}/render",
            bytes,
            params={
                "width": width,
                "height": height,
                "session_id": session_id,
                "label_features": label_features,
            },
            headers=headers,
        )

    async def render_view(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        view_id: str,
        workspace_id: UUID | str,
        width: int | None = None,
        height: int | None = None,
        session_id: UUID | str | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "render_view",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/views/{segment(view_id)}/render",
            bytes,
            params={"width": width, "height": height, "session_id": session_id},
            headers=headers,
        )
