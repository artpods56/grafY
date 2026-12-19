"""PDF page previews: rasterize one page of a stored PDF for the canvas card.

The stored ``file.pdf@1`` row is read, never retyped (ADR 0024); these routes
are a read-only rendering, the document analog of the TIFF tile proxy.
"""

import asyncio
import hashlib
import json
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from io import BytesIO
from threading import Lock
from typing import Final
from uuid import UUID

import pypdfium2 as pdfium  # pyright: ignore[reportMissingTypeStubs]
from grafy_core.artifacts import ArtifactObject
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from PIL import Image

from grafy_api.features.artifacts.images.contracts import ImageRead
from grafy_api.features.artifacts.images.service import matches_current_etag
from grafy_api.ports.tiler import ImageProxyError

# Bump when the raster output changes for the same source. It is part of every
# ETag, so cached pages stop matching after a rendering change.
PDF_PREVIEW_RENDERER_VERSION: Final = "1"

# ImageInfoResponse caps TIFF page counts at 1024; a PDF preview refuses to
# paginate beyond the same bound rather than open-endedly rasterize.
MAX_PAGE_COUNT: Final = 1024

MAX_SOURCE_BYTES: Final = 64 * 1024 * 1024

# 2.0 scale renders a PDF point grid at 144 dpi, enough to read body text on a
# focused card; the edge cap bounds the bitmap for oversized pages.
RENDER_SCALE: Final = 2.0
MAX_RENDER_EDGE: Final = 2400

PDF_MEDIA_TYPE = "application/pdf"


@dataclass(frozen=True, slots=True)
class PdfSource:
    """One stored PDF the caller is already allowed to read."""

    sha256: str
    byte_size: int

    def get_etag(self, *, operation: str, page: int | None) -> str:
        fingerprint = json.dumps(
            [
                self.sha256,
                self.byte_size,
                page,
                operation,
                PDF_PREVIEW_RENDERER_VERSION,
            ],
            separators=(",", ":"),
        )
        return '"' + hashlib.sha256(fingerprint.encode()).hexdigest() + '"'


def pdf_source(artifact: ArtifactObject) -> PdfSource:
    if artifact.content_type.partition(";")[0].strip().lower() != PDF_MEDIA_TYPE:
        raise ImageProxyError(415, "PDF previews require a PDF artifact")
    if (
        not artifact.bucket
        or not artifact.object_key
        or not artifact.sha256
        or artifact.byte_size is None
        or artifact.byte_size < 1
    ):
        raise ImageProxyError(422, "PDF artifact has no stored source")
    if artifact.byte_size > MAX_SOURCE_BYTES:
        raise ImageProxyError(413, "Source exceeds PDF preview limits")
    return PdfSource(sha256=artifact.sha256, byte_size=artifact.byte_size)


# PDFium shares process-wide state across documents. Every preview and source
# view uses this lock from its worker thread, including document teardown.
_PDF_LOCK = Lock()


@contextmanager
def open_pdf(content: bytes) -> Iterator[pdfium.PdfDocument]:
    with _PDF_LOCK:
        document = pdfium.PdfDocument(content)
        try:
            yield document
        finally:
            document.close()


def _page_count(content: bytes) -> int:
    with open_pdf(content) as document:
        count = len(document)
    if count < 1:
        raise ImageProxyError(422, "PDF has no pages")
    if count > MAX_PAGE_COUNT:
        raise ImageProxyError(
            413,
            f"PDF has {count} pages, more than the preview limit of {MAX_PAGE_COUNT}",
        )
    return count


def render_page_image(content: bytes, page: int, *, max_edge: int) -> Image.Image:
    """Rasterize one page, at most ``RENDER_SCALE`` and no wider than ``max_edge``."""
    with open_pdf(content) as document:
        if page >= len(document):
            raise ImageProxyError(404, "PDF has no such page")
        pdf_page = document[page]
        width, height = pdf_page.get_size()
        scale = min(RENDER_SCALE, max_edge / max(width, height))
        bitmap = pdf_page.render(scale=scale)  # pyright: ignore[reportUnknownMemberType, reportArgumentType, reportUnknownVariableType]
        return bitmap.to_pil().copy()  # pyright: ignore[reportUnknownVariableType, reportUnknownMemberType]


def _render_page(content: bytes, page: int) -> bytes:
    image = render_page_image(content, page, max_edge=MAX_RENDER_EDGE)
    buffer = BytesIO()
    image.save(buffer, format="PNG")  # pyright: ignore[reportUnknownMemberType]
    return buffer.getvalue()


class ArtifactPdfService:
    """Renders stored PDF artifacts page by page for the workbench."""

    def __init__(self, uow: UnitOfWorkPort, storage: FileStoragePort) -> None:
        self._uow = uow
        self._storage = storage

    async def info(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        if_none_match: str | None,
    ) -> ImageRead:
        artifact = await self._artifact(workspace_id, artifact_id)
        etag = pdf_source(artifact).get_etag(operation="info", page=None)
        if matches_current_etag(if_none_match, etag):
            return ImageRead(b"", "", etag, not_modified=True)
        content = await self._read(artifact)
        try:
            count = await asyncio.to_thread(_page_count, content)
        except pdfium.PdfiumError as exc:
            raise ImageProxyError(422, f"PDF is unreadable: {exc}") from exc
        body = json.dumps({"page_count": count}).encode()
        return ImageRead(body, "application/json", etag)

    async def page(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        page: int,
        if_none_match: str | None,
    ) -> ImageRead:
        if page >= MAX_PAGE_COUNT:
            raise ImageProxyError(404, "PDF has no such page")
        artifact = await self._artifact(workspace_id, artifact_id)
        etag = pdf_source(artifact).get_etag(operation="page", page=page)
        if matches_current_etag(if_none_match, etag):
            return ImageRead(b"", "", etag, not_modified=True)
        content = await self._read(artifact)
        try:
            body = await asyncio.to_thread(_render_page, content, page)
        except pdfium.PdfiumError as exc:
            raise ImageProxyError(422, f"PDF is unreadable: {exc}") from exc
        return ImageRead(body, "image/png", etag)

    async def _artifact(self, workspace_id: UUID, artifact_id: UUID) -> ArtifactObject:
        async with self._uow as uow:
            artifact = await uow.artifacts.get(workspace_id, artifact_id)
        if artifact is None:
            raise ImageProxyError(404, "Artifact not found")
        return artifact

    async def _read(self, artifact: ArtifactObject) -> bytes:
        stream = await self._storage.load(
            bucket=artifact.bucket or "",
            path=artifact.object_key or "",
        )
        try:
            return await asyncio.to_thread(stream.read)
        finally:
            await asyncio.to_thread(stream.close)


__all__ = [
    "ArtifactPdfService",
    "PDF_PREVIEW_RENDERER_VERSION",
    "PdfSource",
    "open_pdf",
    "pdf_source",
    "render_page_image",
]
