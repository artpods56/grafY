# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class ViewSessionsEndpoints(BaseEndpoints):
    async def close_view_session(
        self,
        *,
        project_id: UUID | str,
        session_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "close_view_session",
            "DELETE",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/view-sessions/{segment(session_id)}",
            type(None),
            headers=headers,
        )

    async def get_view_session(
        self,
        *,
        project_id: UUID | str,
        session_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ViewSessionResponse]:
        return await self._request(
            "get_view_session",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/view-sessions/{segment(session_id)}",
            wire.ViewSessionResponse,
            headers=headers,
        )

    async def open_view_session(
        self,
        *,
        project_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.ViewSessionCreateRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ViewSessionResponse]:
        return await self._request(
            "open_view_session",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/view-sessions",
            wire.ViewSessionResponse,
            body=body,
            headers=headers,
        )

    async def update_view_session(
        self,
        *,
        project_id: UUID | str,
        session_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.ViewSessionPatchRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ViewSessionResponse]:
        return await self._request(
            "update_view_session",
            "PATCH",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/view-sessions/{segment(session_id)}",
            wire.ViewSessionResponse,
            body=body,
            headers=headers,
        )
