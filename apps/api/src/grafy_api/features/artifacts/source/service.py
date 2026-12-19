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
import math
from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
from io import BytesIO
from typing import Final
from uuid import UUID

import pypdfium2 as pdfium  # pyright: ignore[reportMissingTypeStubs]
from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster_transforms import is_virtual_raster_artifact
from PIL import Image, ImageOps, UnidentifiedImageError

from grafy_api.features.artifacts.images.service import ArtifactImageService
from grafy_api.features.artifacts.pdfs.service import (
    MAX_PAGE_COUNT,
    MAX_RENDER_EDGE,
    PDF_MEDIA_TYPE,
    RENDER_SCALE,
    open_pdf,
    pdf_source,
    render_page_image,
)
from grafy_api.features.artifacts.source.contracts import (
    SourceInfoResponse,
    SourceKind,
    SourcePlacementResponse,
    SourceRegionResponse,
    SourceViewResponse,
)
from grafy_api.features.artifacts.thumbnails.service import (
    MAX_SOURCE_PIXELS,
    RASTER_MEDIA_TYPES,
    THUMBNAIL_EDGES,
    WIDE_INTEGER_MODES,
    raster_source,
)
from grafy_api.ports.tiler import ImageInfoResponse, ImageProxyError, WindowPlacement

# The tiler's native window limit (apps/tiler window.py WINDOW_MAX_PIXELS).
MAX_REGION_PIXELS: Final = 1_000_000
MIN_OUTPUT_EDGE: Final = 64
MAX_OUTPUT_EDGE: Final = 1024
DEFAULT_CONCURRENT_VIEWS: Final = 2

_EXIF_ORIENTATION: Final = 0x0112
_TRANSPOSED_ORIENTATIONS: Final = frozenset({5, 6, 7, 8})
_PNG_MODES: Final = frozenset({"L", "LA", "RGB", "RGBA"})


@dataclass(frozen=True, slots=True)
class SourceView:
    """A PNG and the description of what it shows."""

    png: bytes
    meta: SourceViewResponse


@dataclass(frozen=True, slots=True)
class _Page:
    """What is known about one page before any pixels are read."""

    kind: SourceKind
    media_type: str
    page: int
    page_count: int
    width: int
    height: int
    georeferenced: bool = False
    bounds_wgs84: tuple[float, float, float, float] | None = None


@dataclass(frozen=True, slots=True)
class _Picture:
    """A finished PNG at its output size, from a source rectangle."""

    png: bytes
    width: int
    height: int
    scale: float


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
        self._decodes = asyncio.Semaphore(concurrent_views)

    async def info(
        self, access: WorkspaceAccess, artifact_id: UUID, *, page: int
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
        artifact_id: UUID,
        *,
        page: int,
        max_edge: int,
    ) -> SourceView:
        """The whole page, shrunk to fit ``max_edge`` pixels on its longer side."""
        check_output_edge(max_edge)
        artifact = await self._artifact(access, artifact_id)
        if _media_type(artifact) != "image/tiff" and not is_virtual_raster_artifact(
            artifact
        ):
            return await self._decoded_view(artifact, page, None, max_edge)
        described = await self._describe(access, artifact, page=page)
        whole = _whole(described)
        fitted = min(max_edge, max(described.width, described.height))
        edge = next(edge for edge in THUMBNAIL_EDGES if edge >= fitted)
        read = await self._images.thumbnail(
            access.workspace_id,
            artifact.id,
            edge=edge,
            page=page,
            if_none_match=None,
        )
        picture = await asyncio.to_thread(
            _finish_tiler_image, read.body, whole, max_edge
        )
        return _view(artifact.id, described, whole, picture, None)

    async def region(
        self,
        access: WorkspaceAccess,
        artifact_id: UUID,
        *,
        page: int,
        region: SourceRegionResponse,
        max_edge: int,
    ) -> SourceView:
        """The pixels of ``region``, at native size unless larger than ``max_edge``."""
        check_output_edge(max_edge)
        check_region_size(region)
        artifact = await self._artifact(access, artifact_id)
        if _media_type(artifact) != "image/tiff" and not is_virtual_raster_artifact(
            artifact
        ):
            return await self._decoded_view(artifact, page, region, max_edge)
        described = await self._describe(access, artifact, page=page)
        check_region_bounds(region, described)
        window = await self._images.read_window(
            access,
            artifact.id,
            col=region.x,
            row=region.y,
            width=region.width,
            height=region.height,
            page=page,
        )
        picture = await asyncio.to_thread(
            _finish_tiler_image, window.body, region, max_edge
        )
        return _view(
            artifact.id, described, region, picture, _placement(window.placement)
        )

    async def _artifact(
        self, access: WorkspaceAccess, artifact_id: UUID
    ) -> ArtifactObject:
        access.require(WorkspaceCapability.VIEW_ARTIFACTS)
        async with self._uow as uow:
            artifact = await uow.artifacts.get(access.workspace_id, artifact_id)
        if artifact is None:
            raise ImageProxyError(404, "Artifact not found")
        return artifact

    async def _describe(
        self, access: WorkspaceAccess, artifact: ArtifactObject, *, page: int
    ) -> _Page:
        media_type = _media_type(artifact)
        if media_type == "image/tiff" or is_virtual_raster_artifact(artifact):
            read = await self._images.info(
                access.workspace_id, artifact.id, page=page, if_none_match=None
            )
            info = ImageInfoResponse.model_validate_json(read.body)
            return _Page(
                "tiff",
                "image/tiff",
                page,
                info.page_count,
                info.width,
                info.height,
                georeferenced=info.georeferenced,
                bounds_wgs84=info.bounds_wgs84,
            )
        if media_type == PDF_MEDIA_TYPE:
            pdf_source(artifact)
            return await self._read_and_decode(
                artifact, partial(_describe_pdf, media_type=media_type, page=page)
            )
        if media_type in RASTER_MEDIA_TYPES:
            _check_raster(artifact, page)
            return await self._read_and_decode(
                artifact, partial(_describe_raster, media_type=media_type)
            )
        raise ImageProxyError(415, "Source views need an image or PDF artifact")

    async def _decoded_view(
        self,
        artifact: ArtifactObject,
        page: int,
        region: SourceRegionResponse | None,
        max_edge: int,
    ) -> SourceView:
        media_type = _media_type(artifact)
        render: Callable[[bytes], tuple[_Page, SourceRegionResponse, _Picture]]
        if media_type == PDF_MEDIA_TYPE:
            pdf_source(artifact)
            render = partial(
                _render_pdf,
                media_type=media_type,
                page=page,
                region=region,
                max_edge=max_edge,
            )
        elif media_type in RASTER_MEDIA_TYPES:
            _check_raster(artifact, page)
            render = partial(
                _render_raster,
                media_type=media_type,
                region=region,
                max_edge=max_edge,
            )
        else:
            raise ImageProxyError(415, "Source views need an image or PDF artifact")
        described, shown, picture = await self._read_and_decode(artifact, render)
        return _view(artifact.id, described, shown, picture, None)

    async def _read_and_decode[Result](
        self, artifact: ArtifactObject, decode: Callable[[bytes], Result]
    ) -> Result:
        """Read the stored bytes and decode them, one source at a time per slot."""
        async with self._decodes:
            stream = await self._storage.load(
                bucket=artifact.bucket or "", path=artifact.object_key or ""
            )
            try:
                limit = artifact.byte_size or 0
                content = await asyncio.to_thread(stream.read, limit + 1)
                if len(content) != limit:
                    raise ImageProxyError(409, "Stored source size changed")
            finally:
                await asyncio.to_thread(stream.close)
            return await asyncio.to_thread(decode, content)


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


def check_region_bounds(region: SourceRegionResponse, page: _Page) -> None:
    if region.x + region.width > page.width or region.y + region.height > page.height:
        raise ImageProxyError(
            422,
            f"Region x={region.x} y={region.y} width={region.width} "
            f"height={region.height} is outside the page, which is "
            f"{page.width} x {page.height} pixels",
        )


def _media_type(artifact: ArtifactObject) -> str:
    return artifact.content_type.partition(";")[0].strip().lower()


def _whole(page: _Page) -> SourceRegionResponse:
    return SourceRegionResponse(x=0, y=0, width=page.width, height=page.height)


def _box(region: SourceRegionResponse) -> tuple[int, int, int, int]:
    return region.x, region.y, region.x + region.width, region.y + region.height


def _scale(width: int, height: int, max_edge: int) -> float:
    """Output pixels per source pixel: shrink to ``max_edge``, never enlarge."""
    return min(1.0, max_edge / max(width, height))


def _view(
    artifact_id: UUID,
    page: _Page,
    region: SourceRegionResponse,
    picture: _Picture,
    placement: SourcePlacementResponse | None,
) -> SourceView:
    return SourceView(
        picture.png,
        SourceViewResponse(
            artifact_id=artifact_id,
            source_kind=page.kind,
            media_type=page.media_type,
            page=page.page,
            page_count=page.page_count,
            source_width=page.width,
            source_height=page.height,
            region=region,
            output_width=picture.width,
            output_height=picture.height,
            scale=picture.scale,
            georeferenced=page.georeferenced,
            bounds_wgs84=page.bounds_wgs84,
            placement=placement,
        ),
    )


def _placement(placement: WindowPlacement) -> SourcePlacementResponse | None:
    if placement.affine is None or placement.crs is None:
        return None
    return SourcePlacementResponse(affine=placement.affine, crs=placement.crs)


def _png_ready(image: Image.Image) -> Image.Image:
    """Grayscale or RGB(A) that PNG carries without a palette or a clipped range."""
    if image.mode in WIDE_INTEGER_MODES:
        # Pillow clips 16-bit samples to 255 on conversion; bring them into
        # range first or a 16-bit scan comes out white.
        return image.point(lambda value: value * (1 / 256)).convert("L")  # pyright: ignore[reportUnknownLambdaType, reportUnknownMemberType, reportUnknownVariableType]
    if image.mode in _PNG_MODES:
        return image
    return image.convert("RGBA" if image.has_transparency_data else "RGB")


def _finish(
    image: Image.Image, region: SourceRegionResponse, max_edge: int
) -> _Picture:
    """Shrink a source-resolution crop to the output budget and encode it."""
    scale = _scale(region.width, region.height, max_edge)
    target = (max(1, round(region.width * scale)), max(1, round(region.height * scale)))
    ready = _png_ready(image)
    if ready.size != target:
        ready = ready.resize(target, Image.Resampling.LANCZOS)
    buffer = BytesIO()
    ready.save(buffer, format="PNG")
    return _Picture(buffer.getvalue(), target[0], target[1], scale)


def _finish_tiler_image(
    body: bytes, region: SourceRegionResponse, max_edge: int
) -> _Picture:
    try:
        with Image.open(BytesIO(body)) as image:
            image.load()  # pyright: ignore[reportUnknownMemberType]
            return _finish(image, region, max_edge)
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError) as exc:
        raise ImageProxyError(502, "Tiler returned an unreadable image") from exc


def _check_raster(artifact: ArtifactObject, page: int) -> None:
    if page != 0:
        raise ImageProxyError(404, "Image has no such page")
    raster_source(artifact)


def _open_raster(content: bytes) -> Image.Image:
    """The stored image, decoded and upright, within the decode limit."""
    try:
        with Image.open(BytesIO(content)) as source:
            if source.width * source.height > MAX_SOURCE_PIXELS:
                raise ImageProxyError(413, "Image exceeds source view limits")
            return ImageOps.exif_transpose(source)
    except Image.DecompressionBombError as exc:
        raise ImageProxyError(413, "Image exceeds source view limits") from exc
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError) as exc:
        raise ImageProxyError(422, f"Image is unreadable: {exc}") from exc


def _describe_raster(content: bytes, *, media_type: str) -> _Page:
    try:
        with Image.open(BytesIO(content)) as image:
            width, height = image.size
            if width * height > MAX_SOURCE_PIXELS:
                raise ImageProxyError(413, "Image exceeds source view limits")
            if image.getexif().get(_EXIF_ORIENTATION) in _TRANSPOSED_ORIENTATIONS:
                width, height = height, width
    except Image.DecompressionBombError as exc:
        raise ImageProxyError(413, "Image exceeds source view limits") from exc
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError) as exc:
        raise ImageProxyError(422, f"Image is unreadable: {exc}") from exc
    return _Page("raster", media_type, 0, 1, width, height)


def _render_raster(
    content: bytes,
    *,
    media_type: str,
    region: SourceRegionResponse | None,
    max_edge: int,
) -> tuple[_Page, SourceRegionResponse, _Picture]:
    with _open_raster(content) as image:
        described = _Page("raster", media_type, 0, 1, image.width, image.height)
        shown = _whole(described) if region is None else region
        check_region_bounds(shown, described)
        return described, shown, _finish(image.crop(_box(shown)), shown, max_edge)


def _pdf_size(width: float, height: float) -> tuple[int, int]:
    """Pixels of a page preview, as ``render_page_image`` rasterizes it."""
    scale = min(RENDER_SCALE, MAX_RENDER_EDGE / max(width, height))
    return math.ceil(width * scale), math.ceil(height * scale)


def _describe_pdf(content: bytes, *, media_type: str, page: int) -> _Page:
    try:
        with open_pdf(content) as document:
            count = len(document)
            if count < 1:
                raise ImageProxyError(422, "PDF has no pages")
            if count > MAX_PAGE_COUNT:
                raise ImageProxyError(
                    413,
                    f"PDF has {count} pages, more than the limit of {MAX_PAGE_COUNT}",
                )
            if page >= count:
                raise ImageProxyError(404, "PDF has no such page")
            width, height = _pdf_size(*document[page].get_size())
    except pdfium.PdfiumError as exc:
        raise ImageProxyError(422, f"PDF is unreadable: {exc}") from exc
    return _Page("pdf", media_type, page, count, width, height)


def _render_pdf(
    content: bytes,
    *,
    media_type: str,
    page: int,
    region: SourceRegionResponse | None,
    max_edge: int,
) -> tuple[_Page, SourceRegionResponse, _Picture]:
    described = _describe_pdf(content, media_type=media_type, page=page)
    shown = _whole(described) if region is None else region
    check_region_bounds(shown, described)
    # The whole page only needs the output budget; a crop needs the page at the
    # resolution its coordinates are measured in.
    edge = MAX_RENDER_EDGE if region is not None else max_edge
    try:
        image = render_page_image(content, page, max_edge=edge)
    except pdfium.PdfiumError as exc:
        raise ImageProxyError(422, f"PDF is unreadable: {exc}") from exc
    with image:
        if region is not None and image.size != (described.width, described.height):
            raise ImageProxyError(502, "PDF page rendered at an unexpected size")
        # An overview was rendered at the output size already: it is the whole page.
        picture = image if region is None else image.crop(_box(shown))
        return described, shown, _finish(picture, shown, max_edge)


__all__ = [
    "ArtifactSourceViewService",
    "DEFAULT_CONCURRENT_VIEWS",
    "MAX_OUTPUT_EDGE",
    "MAX_REGION_PIXELS",
    "MIN_OUTPUT_EDGE",
    "SourceView",
    "check_output_edge",
]
