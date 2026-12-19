from io import BytesIO
from typing import cast
from uuid import UUID, uuid4

import pytest
from grafy_api.features.artifacts.images.contracts import ImageRead
from grafy_api.features.artifacts.pdfs.contracts import PdfInfoResponse
from grafy_api.features.artifacts.pdfs.service import (
    MAX_SOURCE_BYTES,
    ArtifactPdfService,
)
from grafy_api.ports.tiler import ImageProxyError
from grafy_core.artifacts import ArtifactObject
from grafy_core.ports.storage import FileStoragePort
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from PIL import Image

WS = UUID(int=1)


def pdf_bytes(*page_colors: tuple[int, int, int]) -> bytes:
    pages = [Image.new("RGB", (72, 96), color) for color in page_colors]
    buffer = BytesIO()
    pages[0].save(buffer, format="PDF", save_all=True, append_images=pages[1:])
    return buffer.getvalue()


class FakeStorage:
    def __init__(self, content: bytes) -> None:
        self._content = content
        self.load_calls = 0

    async def load(self, bucket: str, path: str) -> BytesIO:
        self.load_calls += 1
        return BytesIO(self._content)


class Harness:
    def __init__(
        self,
        service: ArtifactPdfService,
        storage: FakeStorage,
        artifact: ArtifactObject,
    ) -> None:
        self.service = service
        self.storage = storage
        self.artifact = artifact


async def make_harness(
    content: bytes = pdf_bytes((255, 0, 0), (0, 0, 255)),
    *,
    content_type: str = "application/pdf",
    stored: bool = True,
    byte_size: int | None = None,
) -> Harness:
    uow = InMemoryUnitOfWork()
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="file.pdf",
        schema_version=1,
        content_type=content_type,
        bucket="bucket" if stored else None,
        object_key="workspace/doc.pdf" if stored else None,
        sha256="a" * 64 if stored else None,
        byte_size=byte_size
        if byte_size is not None
        else (len(content) if stored else None),
    )
    async with uow:
        await uow.artifacts.add(artifact)
        await uow.commit()
    storage = FakeStorage(content)
    service = ArtifactPdfService(uow, cast(FileStoragePort, storage))
    return Harness(service, storage, artifact)


async def test_info_reports_the_page_count() -> None:
    harness = await make_harness()
    result = await harness.service.info(WS, harness.artifact.id, if_none_match=None)
    assert isinstance(result, ImageRead)
    assert result.content_type == "application/json"
    info = PdfInfoResponse.model_validate_json(result.body)
    assert info.page_count == 2


async def test_page_renders_a_png_of_that_page() -> None:
    harness = await make_harness()
    first = await harness.service.page(
        WS, harness.artifact.id, page=0, if_none_match=None
    )
    second = await harness.service.page(
        WS, harness.artifact.id, page=1, if_none_match=None
    )
    assert first.content_type == "image/png"
    assert first.body.startswith(b"\x89PNG\r\n\x1a\n")
    assert first.body != second.body
    assert first.etag != second.etag


async def test_matching_etag_skips_the_source_read() -> None:
    harness = await make_harness()
    first = await harness.service.page(
        WS, harness.artifact.id, page=1, if_none_match=None
    )
    assert harness.storage.load_calls == 1
    second = await harness.service.page(
        WS, harness.artifact.id, page=1, if_none_match=first.etag
    )
    assert second.not_modified is True
    assert second.body == b""
    assert second.etag == first.etag
    assert harness.storage.load_calls == 1


async def test_missing_artifact_is_404() -> None:
    harness = await make_harness()
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.service.info(WS, uuid4(), if_none_match=None)
    assert exc_info.value.status == 404
    assert harness.storage.load_calls == 0


async def test_non_pdf_artifact_is_415() -> None:
    harness = await make_harness(content_type="image/png")
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.service.page(WS, harness.artifact.id, page=0, if_none_match=None)
    assert exc_info.value.status == 415


async def test_artifact_without_stored_source_is_422() -> None:
    harness = await make_harness(stored=False)
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.service.info(WS, harness.artifact.id, if_none_match=None)
    assert exc_info.value.status == 422


async def test_oversized_artifact_is_413() -> None:
    harness = await make_harness(byte_size=MAX_SOURCE_BYTES + 1)
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.service.page(WS, harness.artifact.id, page=0, if_none_match=None)
    assert exc_info.value.status == 413
    assert harness.storage.load_calls == 0


async def test_missing_page_is_404() -> None:
    harness = await make_harness()
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.service.page(WS, harness.artifact.id, page=2, if_none_match=None)
    assert exc_info.value.status == 404


async def test_unreadable_pdf_is_422() -> None:
    harness = await make_harness(content=b"not a pdf at all")
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.service.info(WS, harness.artifact.id, if_none_match=None)
    assert exc_info.value.status == 422
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.service.page(WS, harness.artifact.id, page=0, if_none_match=None)
    assert exc_info.value.status == 422


async def test_document_over_the_page_limit_is_413() -> None:
    harness = await make_harness(
        pdf_bytes(*((64, 64, 64),) * 1025), byte_size=1024 * 1024
    )
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.service.info(WS, harness.artifact.id, if_none_match=None)
    assert exc_info.value.status == 413
