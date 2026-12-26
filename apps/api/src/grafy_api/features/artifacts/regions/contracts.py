"""Wire models for inspecting and patching the text regions of a TIFF page.

Coordinates are native page pixels: x grows right and y grows down.
"""

from datetime import datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from grafy_core.contracts.ocr import PixelPolygon, PixelPolyline
from grafy_core.raster.windows import TiffPixelWindow
from pydantic import BaseModel, ConfigDict, Field, model_validator

from grafy_api.features.artifacts.source.contracts import MAX_OUTPUT_EDGE

RegionIndex = Annotated[int, Field(ge=0)]
RegionText = Annotated[str, Field(max_length=1024)]
FiniteFloat = Annotated[float, Field(allow_inf_nan=False)]


class InspectTiffRegionsRequest(BaseModel):
    """Pick a rectangle, some regions to focus on, or neither for the whole window."""

    model_config = ConfigDict(extra="forbid")

    x: int | None = Field(default=None, ge=0)
    y: int | None = Field(default=None, ge=0)
    width: int | None = Field(default=None, ge=1)
    height: int | None = Field(default=None, ge=1)
    focus_region_indices: list[RegionIndex] | None = Field(
        default=None, min_length=1, max_length=20
    )
    focus_padding_px: int = Field(default=120, ge=16, le=512)
    max_edge: int = Field(default=MAX_OUTPUT_EDGE, ge=256, le=MAX_OUTPUT_EDGE)
    show_grid: bool = True
    grid_step_px: int | None = Field(default=None, ge=25, le=500)
    show_labels: Literal["index", "index_and_text", "none"] = "index"
    use_preprocessed_raster: bool = False
    highlight_indices: list[RegionIndex] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def _one_way_to_choose_the_crop(self) -> Self:
        rectangle = (self.x, self.y, self.width, self.height)
        missing = rectangle.count(None)
        if missing not in (0, len(rectangle)):
            raise ValueError("Send x, y, width and height together, or none of them")
        if missing == 0 and self.focus_region_indices is not None:
            raise ValueError(
                "Send either a rectangle or focus_region_indices, not both"
            )
        return self


class VisibleTiffRegion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    index: int
    bbox: tuple[float, float, float, float]
    polygon: PixelPolygon
    centerline: PixelPolyline | None = None
    text: str | None
    score: float | None
    reading_text: str | None
    reading_confidence: float | None
    reading_model: str | None
    clipped: bool


class TiffRegionCrop(BaseModel):
    """The native rectangle a picture shows, and the size it was drawn at."""

    model_config = ConfigDict(extra="forbid")

    x: int
    y: int
    width: int = Field(ge=1)
    height: int = Field(ge=1)
    output_width: int = Field(ge=1)
    output_height: int = Field(ge=1)
    scale: float


class TiffRegionTile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    x: int
    y: int
    width: int
    height: int
    region_count: int


class TiffRegionInspection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    artifact_id: UUID
    artifact_type: str
    content_hash: str | None
    total_regions: int
    window: TiffPixelWindow
    crop: TiffRegionCrop
    drawn_on: Literal["source", "raster"]
    # "native": read from the page's own pixels, then shrunk to fit ``max_edge``.
    # "overview": cut from the page overview and usually enlarged, too soft to read.
    detail: Literal["native", "overview"]
    visible_regions: list[VisibleTiffRegion]
    visible_truncated: bool
    suggested_tiles: list[TiffRegionTile]
    tiles_truncated: bool


class InspectTiffRegionsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    png_base64: str
    inspection: TiffRegionInspection


# ``op`` has no default on any operation, so the OpenAPI schema and the SDK keep the
# discriminator required.
class DeleteRegionOp(BaseModel):
    model_config = ConfigDict(extra="forbid")

    op: Literal["delete"]
    index: int = Field(ge=0)
    reason: str | None = Field(default=None, max_length=255)


class SetRegionTextOp(BaseModel):
    """Replace a region's text, or send null to clear it."""

    model_config = ConfigDict(extra="forbid")

    op: Literal["set_text"]
    index: int = Field(ge=0)
    text: str | None = Field(max_length=1024)


class AdjustRegionBoxOp(BaseModel):
    """Resize, rotate and move a region in its own reading frame.

    Left and right follow the reading direction, top and bottom are perpendicular
    to it. Positive ``rotate_deg`` turns clockwise on screen.
    """

    model_config = ConfigDict(extra="forbid")

    op: Literal["adjust"]
    index: int = Field(ge=0)
    dx: float = Field(default=0.0, ge=-500, le=500, allow_inf_nan=False)
    dy: float = Field(default=0.0, ge=-500, le=500, allow_inf_nan=False)
    expand_left: float = Field(default=0.0, ge=-200, le=500, allow_inf_nan=False)
    expand_right: float = Field(default=0.0, ge=-200, le=500, allow_inf_nan=False)
    expand_top: float = Field(default=0.0, ge=-200, le=500, allow_inf_nan=False)
    expand_bottom: float = Field(default=0.0, ge=-200, le=500, allow_inf_nan=False)
    rotate_deg: float = Field(default=0.0, ge=-45, le=45, allow_inf_nan=False)


class SetRegionPolygonOp(BaseModel):
    model_config = ConfigDict(extra="forbid")

    op: Literal["set_polygon"]
    index: int = Field(ge=0)
    polygon: PixelPolygon


class MergeRegionsOp(BaseModel):
    model_config = ConfigDict(extra="forbid")

    op: Literal["merge"]
    indices: list[RegionIndex] = Field(min_length=2, max_length=8)
    text: str | None = Field(default=None, max_length=1024)

    @model_validator(mode="after")
    def _indices_are_distinct(self) -> Self:
        if len(set(self.indices)) != len(self.indices):
            raise ValueError("Merge indices must not repeat")
        return self


class SplitRegionOp(BaseModel):
    """Cut a region in two across its reading axis (major) or along it (minor)."""

    model_config = ConfigDict(extra="forbid")

    op: Literal["split"]
    index: int = Field(ge=0)
    axis: Literal["major", "minor"] = "major"
    ratio: float = Field(default=0.5, gt=0.1, lt=0.9)
    texts: tuple[RegionText | None, RegionText | None] | None = None


class AddRegionOp(BaseModel):
    """Add a region from a polygon, or from an ``(x1, y1, x2, y2)`` box.

    ``angle_deg`` turns the box clockwise on screen about its center.
    """

    model_config = ConfigDict(extra="forbid")

    op: Literal["add"]
    polygon: PixelPolygon | None = None
    box: tuple[FiniteFloat, FiniteFloat, FiniteFloat, FiniteFloat] | None = None
    angle_deg: float = Field(default=0.0, ge=-90, le=90, allow_inf_nan=False)
    text: str | None = Field(default=None, max_length=1024)

    @model_validator(mode="after")
    def _one_shape(self) -> Self:
        if (self.polygon is None) == (self.box is None):
            raise ValueError("Send exactly one of polygon or box")
        if self.polygon is not None and self.angle_deg != 0.0:
            raise ValueError("angle_deg applies only to box")
        if self.box is not None:
            x1, y1, x2, y2 = self.box
            if x2 <= x1 or y2 <= y1:
                raise ValueError("box must be (x1, y1, x2, y2) with x2 > x1, y2 > y1")
        return self


RegionPatchOp = Annotated[
    DeleteRegionOp
    | SetRegionTextOp
    | AdjustRegionBoxOp
    | SetRegionPolygonOp
    | MergeRegionsOp
    | SplitRegionOp
    | AddRegionOp,
    Field(discriminator="op"),
]


class PatchTiffRegionsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_content_hash: str | None = None
    ops: list[RegionPatchOp] = Field(min_length=1, max_length=100)
    note: str | None = Field(default=None, max_length=1000)
    title: str | None = Field(default=None, max_length=255)
    preview_crop: InspectTiffRegionsRequest | None = None


class TiffRegionPatchReceipt(BaseModel):
    """What a patch produced. ``index_map[i]`` is where base region ``i`` went."""

    model_config = ConfigDict(extra="forbid")

    artifact_id: UUID
    artifact_type: str
    content_hash: str | None
    derived_from_artifact_id: UUID
    total_regions: int
    index_map: list[int | None]
    added_indices: list[int]
    modified_indices: list[int]
    deleted_base_indices: list[int]
    op_counts: dict[str, int]
    created_at: datetime


class PatchTiffRegionsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    receipt: TiffRegionPatchReceipt
    preview: InspectTiffRegionsResponse | None = None
    preview_error: str | None = None


class TiffRegionDiffSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    added: int
    deleted: int
    modified: int
    unchanged: int
    base_total: int
    target_total: int


class DiffAddedRegion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    index: int
    polygon: PixelPolygon
    text: str | None
    reading_text: str | None


class DiffDeletedRegion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    index: int
    polygon: PixelPolygon
    text: str | None
    reading_text: str | None
    reason: str | None
    merged_into: int | None


class DiffModifiedRegion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_index: int
    target_index: int
    geometry_changed: bool
    text_changed: bool
    base_polygon: PixelPolygon
    target_polygon: PixelPolygon
    base_centerline: PixelPolyline | None = None
    target_centerline: PixelPolyline | None = None
    base_text: str | None
    target_text: str | None
    base_reading_text: str | None
    target_reading_text: str | None


class TiffRegionDiffResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_artifact_id: UUID
    target_artifact_id: UUID
    base_artifact_type: str
    target_artifact_type: str
    method: Literal["patch_metadata", "matched"]
    summary: TiffRegionDiffSummary
    added: list[DiffAddedRegion]
    deleted: list[DiffDeletedRegion]
    modified: list[DiffModifiedRegion]
