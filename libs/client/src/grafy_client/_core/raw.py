"""Explicit, unchecked access to the same API origin and credentials."""

from collections.abc import AsyncIterable, Mapping
from typing import TypedDict, Unpack

import httpx

from grafy_client._core.middleware import Middleware
from grafy_client.errors import GrafyClientError


class Options(TypedDict, total=False):
    headers: Mapping[str, str] | None
    params: (
        httpx.QueryParams | Mapping[str, str | int | float | None | list[str]] | None
    )
    content: bytes | str | AsyncIterable[bytes]
    json: object
    files: Mapping[str, tuple[str, bytes, str]]
    data: Mapping[str, str]


def require_origin(base: httpx.URL, url: httpx.URL) -> None:
    if (url.scheme, url.host, url.port) != (
        base.scheme,
        base.host,
        base.port,
    ) or url.userinfo:
        raise GrafyClientError(
            operation="build API request",
            detail="Refusing credentials outside the API origin",
        )


class RawClient:
    def __init__(self, client: httpx.AsyncClient, sender: Middleware) -> None:
        self._client = client
        self._sender = sender

    @property
    def cookies(self) -> httpx.Cookies:
        return self._client.cookies

    async def request(
        self, method: str, path: str, **options: Unpack[Options]
    ) -> httpx.Response:
        request = self._client.build_request(method, path, **options)
        require_origin(self._client.base_url, request.url)
        return await self._sender.send(request)

    async def get(self, path: str, **options: Unpack[Options]) -> httpx.Response:
        return await self.request("GET", path, **options)

    async def post(self, path: str, **options: Unpack[Options]) -> httpx.Response:
        return await self.request("POST", path, **options)

    async def put(self, path: str, **options: Unpack[Options]) -> httpx.Response:
        return await self.request("PUT", path, **options)

    async def patch(self, path: str, **options: Unpack[Options]) -> httpx.Response:
        return await self.request("PATCH", path, **options)

    async def delete(self, path: str, **options: Unpack[Options]) -> httpx.Response:
        return await self.request("DELETE", path, **options)
