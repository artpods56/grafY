"""OCR service contracts, results, and pixel-space geometry."""

import re
from collections.abc import Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import Annotated, ClassVar, Protocol, cast, runtime_checkable
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
)

from grafy_core.artifacts import (
    ArtifactPreviewKind,
    ArtifactRef,
    ArtifactReferenceContract,
    ArtifactTypeKey,
    ArtifactTypeSpec,
    JsonObject,
)
from grafy_core.artifacts.declared_values import note_declaration
from grafy_core.artifacts.documents import PdfFile, RasterImage, TiffFile
from grafy_core.contracts.artifacts import ImageRegionSet, MarkdownValue
from grafy_core.contracts.files import TIFF_FILE
from grafy_core.contracts.services import (
    FrozenJson as FrozenJson,
)
from grafy_core.contracts.services import (
    ServiceCacheIdentity as ServiceCacheIdentity,
)
from grafy_core.contracts.services import (
    service_contract,
)
from grafy_core.contracts.table import Table
from grafy_core.nodes.ports import Ref
from grafy_core.raster.transforms import VIRTUAL_RASTER, VirtualRaster
from grafy_core.raster.windows import TiffPixelWindow
from grafy_core.runtime.artifact_values import inline_model_artifact


class DocumentOcrFeature(StrEnum):
    BLOCKS = "blocks"
    REGIONS = "regions"


class DocumentOcrResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    markdown: MarkdownValue
    blocks: Table | None = None
    regions: ImageRegionSet | None = None


@service_contract("ocr.document", version=1, title="Document OCR")
@runtime_checkable
class DocumentOcr(Protocol):
    features: ClassVar[frozenset[DocumentOcrFeature]]

    async def read(self, document: RasterImage | PdfFile) -> DocumentOcrResult: ...


type PixelCoordinate = Annotated[float, Field(ge=0, allow_inf_nan=False, strict=True)]
type PixelPoint = tuple[PixelCoordinate, PixelCoordinate]
type PixelPolygon = Annotated[list[PixelPoint], Field(min_length=3)]
type PixelPolyline = Annotated[list[PixelPoint], Field(min_length=2, max_length=512)]


class TextRegion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    polygon: PixelPolygon
    centerline: PixelPolyline | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    text: str | None = None
    score: float | None = Field(default=None, allow_inf_nan=False)


@service_contract("ocr.box_detector", version=1, title="Text box detector")
class TextBoxDetector(Protocol):
    def cache_identity(self) -> ServiceCacheIdentity: ...

    async def detect(
        self, png: bytes, *, width: int, height: int
    ) -> list[TextRegion]: ...


class TextReading(BaseModel):
    """A recognizer's raw transcription of a single crop."""

    model_config = ConfigDict(extra="forbid", strict=True)

    text: str
    confidence: float | None = Field(default=None, ge=0, le=1)
    model: str = Field(min_length=1)


class TiffTextRegions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: Ref[TiffFile]
    window: TiffPixelWindow
    regions: list[TextRegion]
    raster: Ref[VirtualRaster] | None = None


class TiffRecognizedRegion(TextRegion):
    reading: TextReading | None


class TiffRecognizedText(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: Ref[TiffFile]
    raster: Ref[VirtualRaster] | None = None
    window: TiffPixelWindow
    regions: list[TiffRecognizedRegion]


TIFF_TEXT_REGIONS = inline_model_artifact(
    ArtifactTypeSpec(
        key=ArtifactTypeKey("ocr.tiff_text_regions", 1),
        title="TIFF text regions",
        payload_schema=cast(JsonObject, TiffTextRegions.model_json_schema()),
        references=(
            ArtifactReferenceContract(
                path=("source",), target=TIFF_FILE.key, shape="one"
            ),
            ArtifactReferenceContract(
                path=("raster",), target=VIRTUAL_RASTER.key, shape="one"
            ),
        ),
        preview_kind=ArtifactPreviewKind.TIFF_TEXT,
    ),
    TiffTextRegions,
)
note_declaration(TiffTextRegions, TIFF_TEXT_REGIONS.spec.key)

TIFF_RECOGNIZED_TEXT = inline_model_artifact(
    ArtifactTypeSpec(
        key=ArtifactTypeKey("ocr.tiff_recognized_text", 1),
        title="Recognized TIFF text",
        payload_schema=cast(JsonObject, TiffRecognizedText.model_json_schema()),
        references=(
            ArtifactReferenceContract(
                path=("source",), target=TIFF_FILE.key, shape="one"
            ),
            ArtifactReferenceContract(
                path=("raster",), target=VIRTUAL_RASTER.key, shape="one"
            ),
        ),
        preview_kind=ArtifactPreviewKind.TIFF_TEXT,
    ),
    TiffRecognizedText,
)
note_declaration(TiffRecognizedText, TIFF_RECOGNIZED_TEXT.spec.key)


@service_contract("ocr.crop_reader", version=1, title="Crop text reader")
class CropTextReader(Protocol):
    def cache_identity(self) -> ServiceCacheIdentity: ...

    async def recognize(self, crops: Sequence[bytes]) -> list[TextReading]:
        """Return one reading per crop in input order."""
        ...


class TiffWindowReader(Protocol):
    async def __call__(
        self, *, col: int, row: int, width: int, height: int
    ) -> bytes: ...


class TiffThumbnailReader(Protocol):
    async def __call__(self, *, edge: int) -> bytes: ...


class TiffWindowEmptyChecker(Protocol):
    def __call__(self, *, col: int, row: int, width: int, height: int) -> bool: ...


_SHA256 = re.compile(r"[0-9a-f]{64}")

type PixelAffine = tuple[float, float, float, float, float, float]
"""GDAL/rasterio ``(a, b, c, d, e, f)``: ``x = a*col + b*row + c`` and
``y = d*col + e*row + f``, where ``(col, row)`` is a pixel corner of the page."""


def shifted_pixel_affine(
    affine: PixelAffine, *, col_offset: float, row_offset: float
) -> PixelAffine:
    """The same georeference with ``(col_offset, row_offset)`` as the new origin."""
    a, b, c, d, e, f = affine
    return (
        a,
        b,
        a * col_offset + b * row_offset + c,
        d,
        e,
        d * col_offset + e * row_offset + f,
    )


@dataclass(frozen=True, slots=True)
class TiffPage:
    width: int
    height: int
    read: TiffWindowReader
    source_sha256: str
    page: int
    # Both are set for a georeferenced page and both are None otherwise.
    affine: PixelAffine | None = None
    crs: str | None = None
    read_thumbnail: TiffThumbnailReader | None = None
    source_ref: ArtifactRef | None = None
    # True when a window is guaranteed completely masked out (skip without reading).
    window_is_empty: TiffWindowEmptyChecker | None = None

    def __post_init__(self) -> None:
        if _SHA256.fullmatch(self.source_sha256) is None:
            raise ValueError(
                "TIFF page source_sha256 must be a 64-character lowercase hex digest"
            )
        if self.page < 0:
            raise ValueError("TIFF page index must not be negative")
        if (self.affine is None) != (self.crs is None):
            raise ValueError("TIFF page affine and CRS must be present together")


class TiffPageOpener(Protocol):
    async def __call__(
        self, workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage: ...
