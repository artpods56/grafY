"""Inputs and outputs of a single WMS tile request."""

from dataclasses import dataclass
from typing import Protocol

from pydantic import AnyHttpUrl


@dataclass(frozen=True, slots=True)
class GeoTileRead:
    content: bytes
    content_type: str
    etag: str | None


class WmsSource(Protocol):
    @property
    def url(self) -> AnyHttpUrl: ...

    @property
    def layer(self) -> str: ...

    @property
    def version(self) -> str: ...

    @property
    def format(self) -> str: ...

    @property
    def style_name(self) -> str | None: ...


class WmsPort(Protocol):
    async def fetch_tile(
        self, source: WmsSource, *, z: int, x: int, y: int
    ) -> GeoTileRead: ...

    async def close(self) -> None: ...
