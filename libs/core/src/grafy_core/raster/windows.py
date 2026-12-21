"""A native pixel rectangle on a stored TIFF, optionally viewed through a raster."""

from typing import Self, cast

from pydantic import BaseModel, ConfigDict, Field, StrictInt, model_validator

from grafy_core.artifacts import (
    ArtifactObject,
    ArtifactPreviewKind,
    ArtifactRef,
    ArtifactReferenceContract,
    ArtifactTypeKey,
    ArtifactTypeSpec,
    JsonObject,
)
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.files import TIFF_FILE
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.nodes.declared_values import note_declaration
from grafy_core.nodes.ports import Ref
from grafy_core.raster.transforms import VIRTUAL_RASTER, VirtualRaster
from grafy_core.runtime.artifact_values import inline_model_artifact


class TiffPixelWindow(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    page: StrictInt = Field(ge=0)
    col: StrictInt = Field(ge=0)
    row: StrictInt = Field(ge=0)
    width: StrictInt = Field(gt=0)
    height: StrictInt = Field(gt=0)


class TiffWindow(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    source: Ref[TiffFile]
    raster: Ref[VirtualRaster] | None = None
    window: TiffPixelWindow

    @model_validator(mode="after")
    def _check_types(self) -> Self:
        if self.source.key() != TIFF_FILE.key:
            raise ValueError("Window source must reference a TIFF file")
        if self.raster is not None and self.raster.key() != VIRTUAL_RASTER.key:
            raise ValueError("Window raster must reference a virtual raster")
        return self

    def validate_source(self, source_ref: ArtifactRef | None) -> None:
        if self.raster is None:
            return
        if (
            source_ref is None
            or self.source.artifact_id != source_ref.artifact_id
            or self.source.key() != source_ref.key()
            or self.source.content_hash not in (None, source_ref.content_hash)
        ):
            raise UserFacingNodeError(
                "Virtual raster source does not match the window TIFF"
            )

    def validate_page(
        self, *, width: int, height: int, source_ref: ArtifactRef | None
    ) -> None:
        self.validate_source(source_ref)
        area = self.window
        if area.col + area.width > width or area.row + area.height > height:
            raise UserFacingNodeError("The selection extends beyond the TIFF page")


TIFF_WINDOW = ArtifactTypeSpec(
    key=ArtifactTypeKey("image.tiff_window", 1),
    title="TIFF window",
    payload_schema=cast(JsonObject, TiffWindow.model_json_schema()),
    references=(
        ArtifactReferenceContract(path=("source",), target=TIFF_FILE.key, shape="one"),
        ArtifactReferenceContract(
            path=("raster",), target=VIRTUAL_RASTER.key, shape="one"
        ),
    ),
    preview_kind=ArtifactPreviewKind.TIFF_WINDOW,
)
TIFF_WINDOW_ARTIFACT = inline_model_artifact(TIFF_WINDOW, TiffWindow)
note_declaration(TiffWindow, TIFF_WINDOW.key)


def is_tiff_window(artifact: ArtifactObject) -> bool:
    return artifact.ref().key() == TIFF_WINDOW.key
