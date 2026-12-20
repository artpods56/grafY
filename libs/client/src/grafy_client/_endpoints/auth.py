# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class AuthEndpoints(BaseEndpoints):
    async def delete_session(
        self,
        *,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "delete_session",
            "DELETE",
            "/v1/auth/session",
            type(None),
            headers=headers,
        )

    async def get_session(
        self,
        *,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.SessionResponse]:
        return await self._request(
            "get_session",
            "GET",
            "/v1/auth/session",
            wire.SessionResponse,
            headers=headers,
        )

    async def list_sessions(
        self,
        *,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[list[wire.SessionResponse]]:
        return await self._request(
            "list_sessions",
            "GET",
            "/v1/auth/sessions",
            list[wire.SessionResponse],
            headers=headers,
        )

    async def oidc_callback(
        self,
        *,
        state: str | None = None,
        code: str | None = None,
        error: str | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "oidc_callback",
            "GET",
            "/v1/auth/oidc/callback",
            type(None),
            params={"state": state, "code": code, "error": error},
            headers=headers,
        )

    async def oidc_login(
        self,
        *,
        return_path: str | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "oidc_login",
            "GET",
            "/v1/auth/oidc/login",
            type(None),
            params={"return_path": return_path},
            headers=headers,
        )

    async def revoke_session(
        self,
        *,
        session_id: str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "revoke_session",
            "DELETE",
            f"/v1/auth/sessions/{segment(session_id)}",
            type(None),
            headers=headers,
        )
