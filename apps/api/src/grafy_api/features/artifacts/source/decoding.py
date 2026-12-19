"""Bounded raster and PDF decoding for source views."""

import asyncio
import math
from collections.abc import Callable
from functools import partial
from io import BytesIO
from typing import Final

import pypdfium2 as pdfium  # pyright: ignore[reportMissingTypeStubs]
from grafy_core.artifacts import ArtifactObject
from grafy_core.ports.storage import FileStoragePort
from PIL import Image, ImageOps, UnidentifiedImageError

from grafy_api.features.artifacts.pdfs.service import (
    MAX_PAGE_COUNT,
    MAX_RENDER_EDGE,
    PDF_MEDIA_TYPE,
    RENDER_SCALE,
    open_pdf,
    pdf_source,
    render_page_image,
)
from grafy_api.features.artifacts.source.contracts import SourceRegionResponse
from grafy_api.features.artifacts.source.views import (
    DecodedSourceView,
    SourcePage,
    SourcePicture,
    check_region_bounds,
    finish_image,
    region_box,
    source_media_type,
    whole_page,
)
from grafy_api.features.artifacts.thumbnails.service import (
    MAX_SOURCE_PIXELS,
    RASTER_MEDIA_TYPES,
    raster_source,
)
from grafy_api.ports.tiler import ImageProxyError

_EXIF_ORIENTATION: Final = 0x0112
_TRANSPOSED_ORIENTATIONS: Final = frozenset({5, 6, 7, 8})


class SourceDecoder:
    """Read and decode non-TIFF sources under the caller's concurrency budget."""

    def __init__(self, storage: FileStoragePort, *, concurrent_views: int) -> None:
        self._storage = storage
        self._decodes = asyncio.Semaphore(concurrent_views)

    async def describe(self, artifact: ArtifactObject, *, page: int) -> SourcePage:
        media_type = source_media_type(artifact)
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

    async def view(
        self,
        artifact: ArtifactObject,
        *,
        page: int,
        region: SourceRegionResponse | None,
        max_edge: int,
    ) -> DecodedSourceView:
        media_type = source_media_type(artifact)
        render: Callable[
            [bytes], tuple[SourcePage, SourceRegionResponse, SourcePicture]
        ]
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
        return DecodedSourceView(described, shown, picture)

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


def _describe_raster(content: bytes, *, media_type: str) -> SourcePage:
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
    return SourcePage("raster", media_type, 0, 1, width, height)


def _render_raster(
    content: bytes,
    *,
    media_type: str,
    region: SourceRegionResponse | None,
    max_edge: int,
) -> tuple[SourcePage, SourceRegionResponse, SourcePicture]:
    with _open_raster(content) as image:
        described = SourcePage("raster", media_type, 0, 1, image.width, image.height)
        shown = whole_page(described) if region is None else region
        check_region_bounds(shown, described)
        return (
            described,
            shown,
            finish_image(image.crop(region_box(shown)), shown, max_edge),
        )


def _pdf_size(width: float, height: float) -> tuple[int, int]:
    """Pixels of a page preview, as ``render_page_image`` rasterizes it."""
    scale = min(RENDER_SCALE, MAX_RENDER_EDGE / max(width, height))
    return math.ceil(width * scale), math.ceil(height * scale)


def _describe_pdf(content: bytes, *, media_type: str, page: int) -> SourcePage:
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
    return SourcePage("pdf", media_type, page, count, width, height)


def _render_pdf(
    content: bytes,
    *,
    media_type: str,
    page: int,
    region: SourceRegionResponse | None,
    max_edge: int,
) -> tuple[SourcePage, SourceRegionResponse, SourcePicture]:
    described = _describe_pdf(content, media_type=media_type, page=page)
    shown = whole_page(described) if region is None else region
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
        picture = image if region is None else image.crop(region_box(shown))
        return described, shown, finish_image(picture, shown, max_edge)
