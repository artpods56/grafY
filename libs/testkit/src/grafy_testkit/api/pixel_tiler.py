"""A tiler stand-in that serves real pixels of a real picture.

``apps/tiler`` needs rasterio and its own Python, so the API's suites cannot run it.
This answers the three calls the source views make (info, thumbnail, native window)
from a Pillow image, in the shapes the tiler returns: JSON info, PNG thumbnails and
PNG windows with a placement. A suite that decodes the result is therefore checking
pixels, not a canned byte string.
"""

from io import BytesIO
from uuid import UUID

from PIL import Image

from grafy_api.ports.tiler import (
    ImageInfoResponse,
    ImageProxyError,
    TilerWindow,
    WindowPlacement,
)
from grafy_api.features.artifacts.images.contracts import ImageRead
from grafy_core.domain.identity import WorkspaceAccess

GEO_AFFINE = (2.0, 0.0, 500000.0, 0.0, -2.0, 6000000.0)
GEO_CRS = "EPSG:2180"
GEO_BOUNDS = (10.0, 40.0, 11.0, 41.0)


def png_bytes(image: Image.Image) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


class PixelTiler:
    """Stands in for ``ArtifactImageService`` on the calls source views make."""

    def __init__(
        self,
        picture: Image.Image,
        *,
        georeferenced: bool = False,
        page_count: int = 2,
    ) -> None:
        self.picture = picture
        self.georeferenced = georeferenced
        self.page_count = page_count
        self.windows: list[tuple[int, int, int, int]] = []
        self.thumbnails: list[int] = []
        self.failure: ImageProxyError | None = None

    async def info(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        page: int,
        if_none_match: str | None,
    ) -> ImageRead:
        if page >= self.page_count:
            raise ImageProxyError(404, "TIFF has no such page")
        info = ImageInfoResponse(
            width=self.picture.width,
            height=self.picture.height,
            page_count=self.page_count,
            has_alpha=False,
            tile_size=256,
            min_level=0,
            max_level=4,
            tile_format="jpg",
            georeferenced=self.georeferenced,
            bounds_wgs84=GEO_BOUNDS if self.georeferenced else None,
        )
        return ImageRead(info.model_dump_json().encode(), "application/json", '"i"')

    async def thumbnail(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        edge: int,
        page: int,
        if_none_match: str | None,
    ) -> ImageRead:
        if self.failure is not None:
            raise self.failure
        self.thumbnails.append(edge)
        small = self.picture.copy()
        small.thumbnail((edge, edge), Image.Resampling.LANCZOS)
        return ImageRead(png_bytes(small), "image/png", '"t"')

    async def read_window(
        self,
        access: WorkspaceAccess,
        artifact_id: UUID,
        *,
        col: int,
        row: int,
        width: int,
        height: int,
        page: int = 0,
    ) -> TilerWindow:
        if self.failure is not None:
            raise self.failure
        self.windows.append((col, row, width, height))
        crop = self.picture.crop((col, row, col + width, row + height))
        return TilerWindow(
            png_bytes(crop),
            WindowPlacement(
                col=col,
                row=row,
                width=width,
                height=height,
                affine=GEO_AFFINE if self.georeferenced else None,
                crs=GEO_CRS if self.georeferenced else None,
            ),
        )
