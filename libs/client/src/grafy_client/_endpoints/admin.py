# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class AdminEndpoints(BaseEndpoints):
    async def disable_user(
        self,
        *,
        user_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.AdminUserResponse]:
        return await self._request(
            "disable_user",
            "POST",
            f"/v1/admin/users/{segment(user_id)}/disable",
            wire.AdminUserResponse,
            headers=headers,
        )

    async def enable_user(
        self,
        *,
        user_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.AdminUserResponse]:
        return await self._request(
            "enable_user",
            "POST",
            f"/v1/admin/users/{segment(user_id)}/enable",
            wire.AdminUserResponse,
            headers=headers,
        )

    async def get_operator_status(
        self,
        *,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.AdminOperatorStatusResponse]:
        return await self._request(
            "get_operator_status",
            "GET",
            "/v1/admin/operator",
            wire.AdminOperatorStatusResponse,
            headers=headers,
        )

    async def get_user(
        self,
        *,
        user_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.AdminUserResponse]:
        return await self._request(
            "get_user",
            "GET",
            f"/v1/admin/users/{segment(user_id)}",
            wire.AdminUserResponse,
            headers=headers,
        )
