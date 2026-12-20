"""The wire protocol common to every generated operation."""

from collections.abc import Mapping
from dataclasses import dataclass, field
from functools import lru_cache
from typing import cast, TypeGuard
from urllib.parse import quote

import httpx
from pydantic import BaseModel, TypeAdapter, ValidationError

from grafy_client.errors import InvalidResponseError
from grafy_client.transport import HttpTransport


@dataclass(frozen=True, slots=True)
class ApiResponse[T]:
    data: T
    response: httpx.Response = field(repr=False)

    @property
    def headers(self) -> httpx.Headers:
        return self.response.headers

    @property
    def status_code(self) -> int:
        return self.response.status_code

    @property
    def content(self) -> bytes:
        return self.response.content

    @property
    def text(self) -> str:
        return self.response.text


def segment(value: object) -> str:
    text = str(value)
    if text in {".", "..", ""}:
        raise ValueError("Expected a non-empty path segment")
    return quote(text, safe="")


def _query(params: Mapping[str, object] | None) -> httpx.QueryParams:
    items: list[tuple[str, str]] = []
    for name, value in (params or {}).items():
        if value is None:
            continue
        if isinstance(value, (list, tuple)):
            items.extend(
                (name, str(item))
                for item in cast(list[object] | tuple[object, ...], value)
            )
        else:
            items.append(
                (name, str(value).lower() if isinstance(value, bool) else str(value))
            )
    return httpx.QueryParams(tuple(items))


def _parse[T: BaseModel](response: httpx.Response, model: type[T]) -> T:
    return model.model_validate_json(response.content)


@lru_cache(maxsize=128)
def _adapter(model: type[object]) -> TypeAdapter[object]:
    return TypeAdapter(model)


def _is_model(model: object) -> TypeGuard[type[BaseModel]]:
    return isinstance(model, type) and issubclass(model, BaseModel)


def _decode[T](response: httpx.Response, model: type[T] | TypeAdapter[T]) -> T:
    if isinstance(model, TypeAdapter):
        return model.validate_json(response.content)
    if model is bytes:
        return cast(T, response.content)
    if model is type(None) and not response.content:
        return cast(T, None)
    if _is_model(model):
        return cast(T, _parse(response, model))
    return cast(T, _adapter(model).validate_json(response.content))


class BaseEndpoints:
    def __init__(self, transport: HttpTransport) -> None:
        self._transport = transport

    async def _request[T](
        self,
        operation: str,
        method: str,
        path: str,
        model: type[T] | TypeAdapter[T],
        *,
        body: BaseModel | None = None,
        params: Mapping[str, object] | None = None,
        headers: Mapping[str, str] | None = None,
        files: Mapping[str, tuple[str, bytes, str]] | None = None,
        data: Mapping[str, str] | None = None,
        content: bytes | None = None,
    ) -> ApiResponse[T]:
        # A missing property, an explicit null and the schema default can all
        # have different meanings in a patch or a collaboration command.
        payload = (
            body.model_dump(mode="json", by_alias=True, exclude_unset=True)
            if body is not None
            else None
        )
        protected: tuple[str, ...] = ()
        if body is not None:
            protected = tuple(
                value
                for key, info in type(body).model_fields.items()
                if not info.repr and isinstance(value := getattr(body, key), str)
            )
        response = await self._transport.send(
            operation=operation,
            method=method,
            path=path,
            headers=headers,
            params=_query(params),
            json_payload=payload,
            files=files,
            data=data,
            content=content,
            sensitive_values=protected,
        )
        try:
            return ApiResponse(_decode(response, model), response)
        except ValidationError:
            raise InvalidResponseError(
                operation=operation,
                status_code=response.status_code,
                request_id=response.headers.get("X-Request-ID"),
                detail="Response does not match the OpenAPI contract",
            ) from None
