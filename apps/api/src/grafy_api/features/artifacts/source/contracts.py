from dataclasses import dataclass
from typing import Final, Literal
from uuid import UUID

from grafy_core.spatial_contracts import GeoBounds
from pydantic import BaseModel, Field

type SourceKind = Literal["tiff", "raster", "pdf"]


class SourceInfoResponse(BaseModel):
    """The pixel space of one page of a stored image or PDF.

    Pixels are zero-based from the top-left corner. A raster image is measured
    upright (EXIF orientation applied); a PDF page is measured in the pixels of
    its page preview.
    """

    source_kind: SourceKind
    media_type: str
    page: int = Field(ge=0)
    page_count: int = Field(ge=1, le=1024)
    width: int = Field(gt=0)
    height: int = Field(gt=0)
    georeferenced: bool = False
    bounds_wgs84: GeoBounds | None = None
    max_region_pixels: int = Field(gt=0)
    max_output_edge: int = Field(gt=0)


class SourceRegionResponse(BaseModel):
    """A half-open pixel rectangle ``[x, x + width) x [y, y + height)`` of a page."""

    x: int = Field(ge=0)
    y: int = Field(ge=0)
    width: int = Field(gt=0)
    height: int = Field(gt=0)


class SourcePlacementResponse(BaseModel):
    """Georeference of a TIFF crop at native resolution.

    ``affine`` is ``(a, b, c, d, e, f)`` mapping crop-local pixel corners to
    ``crs`` coordinates: ``X = a*col + b*row + c`` and ``Y = d*col + e*row + f``.
    """

    affine: tuple[float, float, float, float, float, float]
    crs: str


class SourceViewResponse(BaseModel):
    """What a returned source picture shows; sent in ``X-Grafy-Source-View``.

    ``scale`` is output pixels per source pixel (at most 1; a view is never
    enlarged), so output pixel ``(u, v)`` is source pixel
    ``(region.x + u / scale, region.y + v / scale)``.
    """

    artifact_id: UUID
    source_kind: SourceKind
    media_type: str
    page: int = Field(ge=0)
    page_count: int = Field(ge=1, le=1024)
    source_width: int = Field(gt=0)
    source_height: int = Field(gt=0)
    region: SourceRegionResponse
    output_width: int = Field(gt=0)
    output_height: int = Field(gt=0)
    scale: float = Field(gt=0, le=1)
    georeferenced: bool = False
    bounds_wgs84: GeoBounds | None = None
    placement: SourcePlacementResponse | None = None


# The tiler's native window limit (apps/tiler window.py WINDOW_MAX_PIXELS).
MAX_REGION_PIXELS: Final = 1_000_000


MIN_OUTPUT_EDGE: Final = 64


MAX_OUTPUT_EDGE: Final = 1024


@dataclass(frozen=True, slots=True)
class SourceView:
    """A PNG and the description of what it shows."""

    png: bytes
    meta: SourceViewResponse
