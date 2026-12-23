"""Thumbnails: one small WebP for a stored raster image or PDF page.

Pictures on the canvas, in the Library and in stack backs are a few hundred
pixels wide; the stored file can be tens of megabytes. This renders the small
picture on demand in the API process, the way PDF previews do
(``docs/design/pdf-page-previews.md``). TIFFs keep their own renderer: the
tiler reads them window by window, so the route hands them to it.

Cost control has three layers. The ETag derives from the stored digest, so a
revalidating browser gets 304 without the source being read. A bounded
process-local cache holds recent renders, and concurrent requests for the same
picture share one render. A semaphore limits how many sources are decoded at
once.
"""

import asyncio
import hashlib
import json
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from functools import partial
from io import BytesIO
from typing import Final
from uuid import UUID

import pypdfium2 as pdfium  # pyright: ignore[reportMissingTypeStubs]
from grafy_core.artifacts import ArtifactObject
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster.transforms import VirtualRaster, is_virtual_raster_artifact
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import ValidationError

from grafy_api.shared.http_cache import matches_current_etag
from grafy_api.features.artifacts.images.contracts import ImageRead
from grafy_api.features.artifacts.images.service import ArtifactImageService
from grafy_api.features.artifacts.images.targeting import workspace_image
from grafy_api.features.artifacts.pdfs.service import (
    PDF_MEDIA_TYPE,
    pdf_source,
    render_page_image,
)
from grafy_api.ports.tiler import ImageProxyError

# Bump when the output changes for the same source. It is part of every ETag
# and cache key, so earlier thumbnails stop matching after a rendering change.
THUMBNAIL_RENDERER_VERSION: Final = "1"


THUMBNAIL_MEDIA_TYPE: Final = "image/webp"
WEBP_QUALITY: Final = 80

# Formats Pillow decodes that every browser also paints. SVG is left out on
# purpose: the browser already scales it, and rasterizing it needs another
# engine. AVIF and JPEG 2000 depend on optional Pillow plugins.
RASTER_MEDIA_TYPES: Final = frozenset(
    {"image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp"}
)

MAX_SOURCE_BYTES: Final = 64 * 1024 * 1024

# Below Pillow's own decompression-bomb warning threshold (89,478,485 pixels),
# so an oversized image is refused here with a status rather than warned about.
MAX_SOURCE_PIXELS: Final = 89_000_000

DEFAULT_CACHE_BYTES: Final = 64 * 1024 * 1024
DEFAULT_CONCURRENT_RENDERS: Final = 2

WIDE_INTEGER_MODES: Final = frozenset({"I", "I;16", "I;16L", "I;16B"})


@dataclass(frozen=True, slots=True)
class ThumbnailSource:
    """One stored source the caller is already allowed to read."""

    sha256: str
    byte_size: int

    def get_etag(self, *, edge: int, page: int) -> str:
        fingerprint = json.dumps(
            [
                self.sha256,
                self.byte_size,
                page,
                "thumbnail",
                edge,
                THUMBNAIL_RENDERER_VERSION,
            ],
            separators=(",", ":"),
        )
        return '"' + hashlib.sha256(fingerprint.encode()).hexdigest() + '"'


class ThumbnailCache:
    """Recently rendered thumbnails, least recently used first out.

    Keys are ETags, which derive from the source digest and not from a
    workspace: two workspaces holding the same bytes share an entry. That leaks
    nothing, because the service looks the artifact up in the caller's own
    workspace before it consults the cache. Only the event loop touches it.
    """

    def __init__(self, max_bytes: int = DEFAULT_CACHE_BYTES) -> None:
        self._max_bytes = max_bytes
        self._bytes = 0
        self._entries: OrderedDict[str, bytes] = OrderedDict()

    def get(self, key: str) -> bytes | None:
        body = self._entries.get(key)
        if body is not None:
            self._entries.move_to_end(key)
        return body

    def put(self, key: str, body: bytes) -> None:
        if len(body) > self._max_bytes:
            return
        previous = self._entries.pop(key, None)
        if previous is not None:
            self._bytes -= len(previous)
        self._entries[key] = body
        self._bytes += len(body)
        while self._bytes > self._max_bytes:
            _, evicted = self._entries.popitem(last=False)
            self._bytes -= len(evicted)


def _encode(image: Image.Image, edge: int) -> bytes:
    image.thumbnail((edge, edge), Image.Resampling.LANCZOS, reducing_gap=2.0)
    if image.mode in WIDE_INTEGER_MODES:
        # Pillow clips 16-bit samples to 255 on conversion; bring them into
        # range first or a 16-bit scan comes out white.
        image = image.point(lambda value: value * (1 / 256)).convert("L")  # pyright: ignore[reportUnknownLambdaType, reportUnknownMemberType, reportUnknownVariableType]
    buffer = BytesIO()
    image.save(buffer, format="WEBP", quality=WEBP_QUALITY, method=4)
    return buffer.getvalue()


def _render_raster(content: bytes, *, edge: int) -> bytes:
    try:
        with Image.open(BytesIO(content)) as source:
            if source.width * source.height > MAX_SOURCE_PIXELS:
                raise ImageProxyError(413, "Image exceeds thumbnail limits")
            # A JPEG decodes at a fraction of its size when only a small
            # picture is wanted; other formats ignore the request.
            source.draft("RGB", (edge, edge))
            # Browsers apply EXIF orientation to an <img>; the thumbnail has
            # to be upright because it carries no EXIF of its own.
            image = ImageOps.exif_transpose(source)
        return _encode(image, edge)
    except Image.DecompressionBombError as exc:
        raise ImageProxyError(413, "Image exceeds thumbnail limits") from exc
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError) as exc:
        raise ImageProxyError(422, f"Image is unreadable: {exc}") from exc


def _render_pdf(content: bytes, *, page: int, edge: int) -> bytes:
    try:
        image = render_page_image(content, page, max_edge=edge)
        return _encode(image, edge)
    except pdfium.PdfiumError as exc:
        raise ImageProxyError(422, f"PDF is unreadable: {exc}") from exc


class ArtifactThumbnailService:
    """Small pictures of stored images and PDFs for the workbench."""

    def __init__(
        self,
        uow: UnitOfWorkPort,
        storage: FileStoragePort,
        images: ArtifactImageService,
        *,
        cache: ThumbnailCache | None = None,
        concurrent_renders: int = DEFAULT_CONCURRENT_RENDERS,
    ) -> None:
        self._uow = uow
        self._storage = storage
        self._images = images
        self._cache = cache if cache is not None else ThumbnailCache()
        self._renders = asyncio.Semaphore(concurrent_renders)
        self._in_flight: dict[str, asyncio.Task[bytes]] = {}

    async def thumbnail(
        self,
        workspace_id: UUID,
        artifact_id: UUID | ArtifactObject,
        *,
        edge: int,
        page: int,
        if_none_match: str | None,
    ) -> ImageRead:
        if isinstance(artifact_id, ArtifactObject):
            artifact = workspace_image(workspace_id, artifact_id)
        else:
            async with self._uow as uow:
                artifact = await uow.artifacts.get(workspace_id, artifact_id)
            if artifact is None:
                raise ImageProxyError(404, "Artifact not found")

        media_type = artifact.content_type.partition(";")[0].strip().lower()
        if is_virtual_raster_artifact(artifact):
            try:
                window = VirtualRaster.model_validate(artifact.inline_payload).window
            except ValidationError as exc:
                raise ImageProxyError(422, "Invalid virtual raster payload") from exc
            if window is not None:
                if page != 0:
                    raise ImageProxyError(404, "TIFF window has no such page")
                page = window.page
            return await self._images.thumbnail(
                workspace_id,
                artifact,
                edge=edge,
                page=page,
                if_none_match=if_none_match,
                cache_card=self._rendered,
            )
        if media_type == "image/tiff":
            return await self._images.thumbnail(
                workspace_id,
                artifact,
                edge=edge,
                page=page,
                if_none_match=if_none_match,
            )
        if media_type == PDF_MEDIA_TYPE:
            pdf = pdf_source(artifact)
            source = ThumbnailSource(pdf.sha256, pdf.byte_size)
            render = partial(_render_pdf, page=page, edge=edge)
        elif media_type in RASTER_MEDIA_TYPES:
            if page != 0:
                raise ImageProxyError(404, "Image has no such page")
            source = raster_source(artifact)
            render = partial(_render_raster, edge=edge)
        else:
            raise ImageProxyError(415, "Thumbnails need an image or PDF artifact")

        etag = source.get_etag(edge=edge, page=page)
        if matches_current_etag(if_none_match, etag):
            return ImageRead(b"", "", etag, not_modified=True)
        body = await self._rendered(
            etag, partial(self._render_stored, artifact, render)
        )
        return ImageRead(body, THUMBNAIL_MEDIA_TYPE, etag)

    async def _rendered(
        self,
        key: str,
        render: Callable[[], Awaitable[bytes]],
    ) -> bytes:
        cached = self._cache.get(key)
        if cached is not None:
            return cached
        task = self._in_flight.get(key)
        if task is None:
            task = asyncio.create_task(self._render_and_cache(key, render))
            self._in_flight[key] = task
            task.add_done_callback(partial(self._forget, key))
        # The render outlives a request that disconnects, so the next one
        # finds it cached instead of starting over.
        return await asyncio.shield(task)

    def _forget(self, key: str, task: asyncio.Task[bytes]) -> None:
        self._in_flight.pop(key, None)
        if not task.cancelled():
            # Waiters re-raise a failure themselves; this only marks it
            # retrieved for a render nobody was left waiting on.
            task.exception()

    async def _render_and_cache(
        self,
        key: str,
        render: Callable[[], Awaitable[bytes]],
    ) -> bytes:
        async with self._renders:
            body = await render()
        self._cache.put(key, body)
        return body

    async def _render_stored(
        self, artifact: ArtifactObject, render: partial[bytes]
    ) -> bytes:
        stream = await self._storage.load(
            bucket=artifact.bucket or "",
            path=artifact.object_key or "",
        )
        try:
            content = await asyncio.to_thread(stream.read)
        finally:
            await asyncio.to_thread(stream.close)
        return await asyncio.to_thread(render, content)


def raster_source(artifact: ArtifactObject) -> ThumbnailSource:
    if (
        not artifact.bucket
        or not artifact.object_key
        or not artifact.sha256
        or artifact.byte_size is None
        or artifact.byte_size < 1
    ):
        raise ImageProxyError(422, "Image artifact has no stored source")
    if artifact.byte_size > MAX_SOURCE_BYTES:
        raise ImageProxyError(413, "Source exceeds thumbnail limits")
    return ThumbnailSource(sha256=artifact.sha256, byte_size=artifact.byte_size)


__all__ = [
    "ArtifactThumbnailService",
    "MAX_SOURCE_PIXELS",
    "RASTER_MEDIA_TYPES",
    "THUMBNAIL_MEDIA_TYPE",
    "THUMBNAIL_RENDERER_VERSION",
    "ThumbnailCache",
    "ThumbnailSource",
    "WIDE_INTEGER_MODES",
    "raster_source",
]
