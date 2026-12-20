"""Source views: a bounded picture or an exact pixel crop of a stored page.

A person looks at a scan on the canvas and zooms; an MCP client has to ask for
the same thing in numbers. This answers two questions for every stored image
kind (TIFF/COG, PNG/JPEG/WebP/GIF/BMP, PDF): what does the whole page look like
within a small budget, and what does this exact pixel rectangle contain.

Each answer is a PNG plus a description of what it shows: the page's pixel
space, the rectangle, the output size and the scale between them. A client that
reads a coordinate off the picture can therefore name the source pixel it means.

Pixel space, one definition for all kinds: zero-based, origin at the top-left,
x to the right, y downward, a rectangle is half-open (``[x, x + width)``). A
raster image is measured upright (EXIF orientation applied, as in a browser). A
PDF page is measured in its page preview raster (``pdfs.RENDER_SCALE`` capped at
``pdfs.MAX_RENDER_EDGE``). A TIFF is measured in native pixels, and a crop is
read at native resolution by the tiler, which also bounds the decode.

Cost control: a crop holds at most ``MAX_REGION_PIXELS`` source pixels (the
tiler's own window limit, applied to every kind so the contract is one number),
a picture is at most ``MAX_OUTPUT_EDGE`` pixels on a side and is never enlarged,
and at most ``concurrent_views`` sources are decoded at once. Access is the
caller's VIEW_ARTIFACTS on the artifact's Workspace; nothing is cached across
callers.
"""

import asyncio
from typing import Final
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster.transforms import is_virtual_raster_artifact

from grafy_api.features.artifacts.images.service import ArtifactImageService
from grafy_api.features.artifacts.images.targeting import workspace_image
from grafy_api.features.artifacts.source.contracts import (
    MAX_OUTPUT_EDGE,
    MAX_REGION_PIXELS,
    MIN_OUTPUT_EDGE,
    SourceInfoResponse,
    SourceRegionResponse,
    SourceView,
)
from grafy_api.features.artifacts.source.decoding import SourceDecoder
from grafy_api.features.artifacts.source.views import (
    SourcePage,
    build_source_view,
    finish_tiler_image,
    source_media_type,
    source_placement,
    whole_page,
)
from grafy_api.features.artifacts.source.views import (
    check_region_bounds as check_source_region_bounds,
)
from grafy_api.features.artifacts.thumbnails.contracts import THUMBNAIL_EDGES
from grafy_api.ports.tiler import ImageInfoResponse, ImageProxyError

DEFAULT_CONCURRENT_VIEWS: Final = 2


class ArtifactSourceViewService:
    """Pictures and pixel crops of stored images and PDFs, as the caller."""

    def __init__(
        self,
        uow: UnitOfWorkPort,
        storage: FileStoragePort,
        images: ArtifactImageService,
        *,
        concurrent_views: int = DEFAULT_CONCURRENT_VIEWS,
    ) -> None:
        self._uow = uow
        self._storage = storage
        self._images = images
        self._decoder = SourceDecoder(storage, concurrent_views=concurrent_views)

    async def info(
        self, access: WorkspaceAccess, artifact_id: UUID | ArtifactObject, *, page: int
    ) -> SourceInfoResponse:
        artifact = await self._artifact(access, artifact_id)
        described = await self._describe(access, artifact, page=page)
        return SourceInfoResponse(
            source_kind=described.kind,
            media_type=described.media_type,
            page=described.page,
            page_count=described.page_count,
            width=described.width,
            height=described.height,
            georeferenced=described.georeferenced,
            bounds_wgs84=described.bounds_wgs84,
            max_region_pixels=MAX_REGION_PIXELS,
            max_output_edge=MAX_OUTPUT_EDGE,
        )

    async def overview(
        self,
        access: WorkspaceAccess,
        artifact_id: UUID | ArtifactObject,
        *,
        page: int,
        max_edge: int,
    ) -> SourceView:
        """The whole page, shrunk to fit ``max_edge`` pixels on its longer side."""
        check_output_edge(max_edge)
        artifact = await self._artifact(access, artifact_id)
        if source_media_type(
            artifact
        ) != "image/tiff" and not is_virtual_raster_artifact(artifact):
            return await self._decoded_view(artifact, page, None, max_edge)
        described = await self._describe(access, artifact, page=page)
        whole = whole_page(described)
        fitted = min(max_edge, max(described.width, described.height))
        edge = next(edge for edge in THUMBNAIL_EDGES if edge >= fitted)
        read = await self._images.thumbnail(
            access.workspace_id,
            artifact,
            edge=edge,
            page=page,
            if_none_match=None,
        )
        picture = await asyncio.to_thread(
            finish_tiler_image, read.body, whole, max_edge
        )
        return build_source_view(artifact.id, described, whole, picture, None)

    async def region(
        self,
        access: WorkspaceAccess,
        artifact_id: UUID | ArtifactObject,
        *,
        page: int,
        region: SourceRegionResponse,
        max_edge: int,
    ) -> SourceView:
        """The pixels of ``region``, at native size unless larger than ``max_edge``."""
        check_output_edge(max_edge)
        check_region_size(region)
        artifact = await self._artifact(access, artifact_id)
        if source_media_type(
            artifact
        ) != "image/tiff" and not is_virtual_raster_artifact(artifact):
            return await self._decoded_view(artifact, page, region, max_edge)
        described = await self._describe(access, artifact, page=page)
        check_source_region_bounds(region, described)
        window = await self._images.read_window(
            access,
            artifact,
            col=region.x,
            row=region.y,
            width=region.width,
            height=region.height,
            page=page,
        )
        picture = await asyncio.to_thread(
            finish_tiler_image, window.body, region, max_edge
        )
        return build_source_view(
            artifact.id, described, region, picture, source_placement(window.placement)
        )

    async def _artifact(
        self, access: WorkspaceAccess, artifact_id: UUID | ArtifactObject
    ) -> ArtifactObject:
        access.require(WorkspaceCapability.VIEW_ARTIFACTS)
        if isinstance(artifact_id, ArtifactObject):
            return workspace_image(access.workspace_id, artifact_id)
        async with self._uow as uow:
            artifact = await uow.artifacts.get(access.workspace_id, artifact_id)
        if artifact is None:
            raise ImageProxyError(404, "Artifact not found")
        return artifact

    async def _describe(
        self, access: WorkspaceAccess, artifact: ArtifactObject, *, page: int
    ) -> SourcePage:
        if source_media_type(artifact) == "image/tiff" or is_virtual_raster_artifact(
            artifact
        ):
            read = await self._images.info(
                access.workspace_id, artifact, page=page, if_none_match=None
            )
            info = ImageInfoResponse.model_validate_json(read.body)
            return SourcePage(
                "tiff",
                "image/tiff",
                page,
                info.page_count,
                info.width,
                info.height,
                georeferenced=info.georeferenced,
                bounds_wgs84=info.bounds_wgs84,
            )
        return await self._decoder.describe(artifact, page=page)

    async def _decoded_view(
        self,
        artifact: ArtifactObject,
        page: int,
        region: SourceRegionResponse | None,
        max_edge: int,
    ) -> SourceView:
        decoded = await self._decoder.view(
            artifact, page=page, region=region, max_edge=max_edge
        )
        return build_source_view(
            artifact.id, decoded.page, decoded.region, decoded.picture, None
        )


def check_output_edge(max_edge: int) -> None:
    if not MIN_OUTPUT_EDGE <= max_edge <= MAX_OUTPUT_EDGE:
        raise ImageProxyError(
            422,
            f"max_edge must be {MIN_OUTPUT_EDGE} to {MAX_OUTPUT_EDGE} pixels",
        )


def check_region_size(region: SourceRegionResponse) -> None:
    if region.width * region.height > MAX_REGION_PIXELS:
        raise ImageProxyError(
            413,
            f"A region holds at most {MAX_REGION_PIXELS} pixels "
            f"(for example 1000 x 1000); this one holds "
            f"{region.width * region.height}. Ask for a smaller rectangle.",
        )


__all__ = [
    "ArtifactSourceViewService",
    "DEFAULT_CONCURRENT_VIEWS",
    "check_output_edge",
]
