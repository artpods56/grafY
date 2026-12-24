"""TIFF windows, detected regions and recognized text shared by map operators."""

from typing import cast

from grafy_core.artifacts import (
    ArtifactPreviewKind,
    ArtifactReferenceContract,
    ArtifactTypeKey,
    ArtifactTypeSpec,
    JsonObject,
)
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.files import TIFF_FILE
from grafy_core.contracts.ocr import TextReading, TextRegion
from grafy_core.nodes.ports import Ref
from grafy_core.raster.transforms import VIRTUAL_RASTER, VirtualRaster
from grafy_core.runtime.artifact_values import inline_model_artifact
from pydantic import BaseModel, ConfigDict, Field


class TiffPixelWindow(BaseModel):
    page: int = Field(default=0, ge=0, title="TIFF page (zero-based)")
    col: int = Field(default=0, ge=0, title="Left pixel")
    row: int = Field(default=0, ge=0, title="Top pixel")
    width: int = Field(default=512, gt=0, title="Width in pixels")
    height: int = Field(default=512, gt=0, title="Height in pixels")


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
