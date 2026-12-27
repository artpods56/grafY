"""One async dispatch contract for the network client, test transports and decorators."""

import json
from collections.abc import Mapping
from typing import Protocol, cast

import httpx
from pydantic import SecretStr

from grafy_client.errors import (
    AuthenticationError,
    AuthorizationError,
    ConflictError,
    GrafyClientError,
    NotFoundError,
    RequestValidationError,
    ServerError,
    TransportError,
)


class Middleware(Protocol):
    async def send(self, request: httpx.Request) -> httpx.Response: ...


class BearerTokenMiddleware:
    def __init__(self, downstream: Middleware, token: SecretStr | None) -> None:
        self._next = downstream
        self._token = token

    async def send(self, request: httpx.Request) -> httpx.Response:
        if self._token is not None:
            request.headers.setdefault(
                "Authorization", f"Bearer {self._token.get_secret_value()}"
            )
        return await self._next.send(request)


def _detail(response: httpx.Response) -> str:
    try:
        value: object = response.json()
    except (ValueError, UnicodeDecodeError):
        return response.text.strip() or response.reason_phrase or "Request failed"
    if isinstance(value, dict) and "detail" in value:
        value = cast(Mapping[str, object], value)["detail"]
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


_ERRORS: dict[int, type[GrafyClientError]] = {
    401: AuthenticationError,
    403: AuthorizationError,
    404: NotFoundError,
    409: ConflictError,
    422: RequestValidationError,
}


class ExceptionMiddleware:
    """Apply HTTP error policy only on the checked branch of the chain."""

    def __init__(
        self, downstream: Middleware, operation: str, sensitive: tuple[str, ...]
    ) -> None:
        self._next = downstream
        self._operation = operation
        self._sensitive = sensitive

    def _redact(self, text: str) -> str:
        for value in self._sensitive:
            if value:
                text = text.replace(value, "<redacted>")
        return text

    async def send(self, request: httpx.Request) -> httpx.Response:
        try:
            response = await self._next.send(request)
        except httpx.RequestError as exc:
            raise TransportError(
                operation=self._operation, detail="HTTP transport failed"
            ) from exc
        if not response.is_error:
            return response
        request_id = response.headers.get("X-Request-ID")
        error = _ERRORS.get(
            response.status_code,
            ServerError if response.is_server_error else GrafyClientError,
        )
        failure = error(
            operation=self._operation,
            detail=self._redact(_detail(response))[:4000],
            status_code=response.status_code,
            request_id=self._redact(request_id) if request_id else request_id,
        )
        if isinstance(failure, RequestValidationError):
            failure.read_problem(response, self._redact)
        raise failure
