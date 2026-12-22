import hashlib
import json
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal, Protocol, Self

from grafy_core.spatial.contracts import GeoBounds
from pydantic import BaseModel, ConfigDict, Field, model_validator

TileExtension = Literal["png", "jpg"]


class ImageProxyError(Exception):
    def __init__(
        self, status: int, detail: str, retry_after: str | None = None
    ) -> None:
        super().__init__(detail)
        self.status = status
        self.retry_after = retry_after


@dataclass(frozen=True, slots=True)
class TiffSource:
    """One page of one stored TIFF the caller is already allowed to read."""

    bucket: str
    key: str
    sha256: str
    byte_size: int
    page: int

    def get_etag(
        self,
        *,
        operation: str,
        edge: int | None,
        tiler_renderer_version: str,
        digest_override: str | None = None,
    ) -> str:
        fingerprint = json.dumps(
            [
                digest_override if digest_override is not None else self.sha256,
                self.byte_size,
                self.page,
                operation,
                edge,
                tiler_renderer_version,
            ],
            separators=(",", ":"),
        )
        return '"' + hashlib.sha256(fingerprint.encode()).hexdigest() + '"'


@dataclass(frozen=True, slots=True)
class TilerImage:
    body: bytes
    content_type: str


class WindowCoordinates(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)

    col: int = Field(ge=0)
    row: int = Field(ge=0)
    width: int = Field(gt=0)
    height: int = Field(gt=0)


class WindowPlacement(WindowCoordinates):
    """Source window and optional crop-local pixel-corner to CRS affine."""

    model_config = ConfigDict(allow_inf_nan=False)

    affine: tuple[float, float, float, float, float, float] | None
    crs: str | None = Field(min_length=1)

    @model_validator(mode="after")
    def _check_georeference(self) -> Self:
        if (self.affine is None) != (self.crs is None):
            raise ValueError("affine and CRS must be present together")
        return self


@dataclass(frozen=True, slots=True)
class TilerWindow:
    body: bytes  # image/png
    placement: WindowPlacement


class ImageFrame(WindowCoordinates):
    """A visible rectangle of one TIFF page, in native page pixels."""


class ImageInfoResponse(BaseModel):
    width: int = Field(gt=0)
    height: int = Field(gt=0)
    page_count: int = Field(ge=1, le=1024)
    has_alpha: bool
    tile_size: Literal[256, 512]
    min_level: int = Field(ge=0)
    max_level: int = Field(ge=0, le=31)
    tile_format: Literal["jpg", "png"]
    georeferenced: bool = False
    bounds_wgs84: GeoBounds | None = None
    frame: ImageFrame | None = None
    extent: ImageFrame | None = None


class TilerPort(Protocol):
    """Renders stored TIFFs. Failures are raised as ImageProxyError."""

    async def info(self, source: TiffSource) -> ImageInfoResponse: ...

    async def tile(
        self, source: TiffSource, *, z: int, x: int, y: int, extension: TileExtension
    ) -> TilerImage: ...

    async def geo_tile(
        self, source: TiffSource, *, z: int, x: int, y: int, extension: TileExtension
    ) -> TilerImage: ...

    async def geo_mosaic_tile(
        self,
        sources: Sequence[TiffSource],
        *,
        z: int,
        x: int,
        y: int,
        extension: TileExtension,
    ) -> TilerImage:
        """Composite overlapping sources, given bottom to top, into one tile."""
        ...

    async def thumbnail(self, source: TiffSource, *, edge: int) -> TilerImage: ...

    async def read_window(
        self, source: TiffSource, *, col: int, row: int, width: int, height: int
    ) -> TilerWindow: ...

    async def close(self) -> None: ...
