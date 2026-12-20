# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from pydantic import TypeAdapter

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class UploadsEndpoints(BaseEndpoints):
    async def complete_upload(
        self,
        *,
        workspace_id: UUID | str,
        upload_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ImageUploadItemResponse]:
        return await self._request(
            "complete_upload",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/uploads/{segment(upload_id)}/complete",
            wire.ImageUploadItemResponse,
            headers=headers,
        )

    async def create_upload(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.CreateUploadRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.UploadTargetResponse]:
        return await self._request(
            "create_upload",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/uploads",
            TypeAdapter[wire.UploadTargetResponse](wire.UploadTargetResponse),
            body=body,
            headers=headers,
        )

    async def receive_upload_content(
        self,
        *,
        workspace_id: UUID | str,
        upload_id: UUID | str,
        content: bytes,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "receive_upload_content",
            "PUT",
            f"/v1/workspaces/{segment(workspace_id)}/uploads/{segment(upload_id)}/content",
            type(None),
            content=content,
            headers=headers,
        )
