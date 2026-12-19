import asyncio
from io import BytesIO
from typing import cast
from uuid import UUID, uuid4

import pytest
from grafy_api.features.artifacts.images.contracts import ImageRead
from grafy_api.features.artifacts.images.service import ArtifactImageService
from grafy_api.features.artifacts.thumbnails import service as thumbnails
from grafy_api.features.artifacts.thumbnails.service import (
    MAX_SOURCE_BYTES,
    ArtifactThumbnailService,
    ThumbnailCache,
)
from grafy_api.ports.tiler import ImageProxyError
from grafy_core.artifacts import ArtifactObject
from grafy_core.ports.storage import FileStoragePort
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from PIL import Image

WS = UUID(int=1)


def encoded(image: Image.Image, format: str, **options: object) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format=format, **options)
    return buffer.getvalue()


def png(width: int = 1000, height: int = 500) -> bytes:
    return encoded(Image.new("RGB", (width, height), (200, 30, 30)), "PNG")


def pdf(*page_colors: tuple[int, int, int]) -> bytes:
    pages = [Image.new("RGB", (72, 96), color) for color in page_colors]
    return encoded(pages[0], "PDF", save_all=True, append_images=pages[1:])


def decoded(body: bytes) -> Image.Image:
    image = Image.open(BytesIO(body))
    image.load()  # pyright: ignore[reportUnknownMemberType]
    return image


class FakeStorage:
    def __init__(self, content: bytes) -> None:
        self._content = content
        self.load_calls = 0
        self.entered = asyncio.Event()
        self.gate: asyncio.Event | None = None

    async def load(self, bucket: str, path: str) -> BytesIO:
        self.load_calls += 1
        self.entered.set()
        if self.gate is not None:
            await self.gate.wait()
        return BytesIO(self._content)


class StubImages:
    """Stands in for the tiler-backed TIFF renderer."""

    def __init__(self) -> None:
        self.calls: list[tuple[int, int]] = []

    async def thumbnail(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        edge: int,
        page: int,
        if_none_match: str | None,
    ) -> ImageRead:
        self.calls.append((edge, page))
        return ImageRead(b"tiff", "image/png", '"tiff"')


class Harness:
    def __init__(
        self,
        service: ArtifactThumbnailService,
        storage: FakeStorage,
        images: StubImages,
        artifact: ArtifactObject,
    ) -> None:
        self.service = service
        self.storage = storage
        self.images = images
        self.artifact = artifact

    async def thumbnail(
        self, *, edge: int = 256, page: int = 0, if_none_match: str | None = None
    ) -> ImageRead:
        return await self.service.thumbnail(
            WS,
            self.artifact.id,
            edge=edge,
            page=page,
            if_none_match=if_none_match,
        )


async def make_harness(
    content: bytes | None = None,
    *,
    content_type: str = "image/png",
    stored: bool = True,
    byte_size: int | None = None,
) -> Harness:
    body = content if content is not None else png()
    uow = InMemoryUnitOfWork()
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="file.png",
        schema_version=1,
        content_type=content_type,
        bucket="bucket" if stored else None,
        object_key="workspace/file" if stored else None,
        sha256="b" * 64 if stored else None,
        byte_size=byte_size
        if byte_size is not None
        else (len(body) if stored else None),
    )
    async with uow:
        await uow.artifacts.add(artifact)
        await uow.commit()
    storage = FakeStorage(body)
    images = StubImages()
    service = ArtifactThumbnailService(
        uow,
        cast(FileStoragePort, storage),
        cast(ArtifactImageService, images),
    )
    return Harness(service, storage, images, artifact)


async def test_raster_is_resized_to_fit_the_edge() -> None:
    harness = await make_harness(png(1000, 500))
    result = await harness.thumbnail(edge=256)
    assert result.content_type == "image/webp"
    image = decoded(result.body)
    assert image.size == (256, 128)
    assert len(result.body) < len(harness.storage._content)  # pyright: ignore[reportPrivateUsage]


async def test_small_source_is_not_enlarged() -> None:
    harness = await make_harness(png(100, 50))
    image = decoded((await harness.thumbnail(edge=512)).body)
    assert image.size == (100, 50)


async def test_each_edge_has_its_own_etag() -> None:
    harness = await make_harness()
    small = await harness.thumbnail(edge=128)
    large = await harness.thumbnail(edge=256)
    assert small.etag != large.etag
    assert decoded(small.body).width == 128
    assert decoded(large.body).width == 256


async def test_exif_orientation_is_applied() -> None:
    source = Image.new("RGB", (400, 200), (10, 120, 10))
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90 degrees clockwise to display
    harness = await make_harness(
        encoded(source, "JPEG", exif=exif), content_type="image/jpeg"
    )
    image = decoded((await harness.thumbnail(edge=256)).body)
    assert image.size == (128, 256)


async def test_transparency_survives() -> None:
    harness = await make_harness(
        encoded(Image.new("RGBA", (64, 64), (255, 0, 0, 0)), "PNG")
    )
    image = decoded((await harness.thumbnail()).body)
    assert image.mode == "RGBA"
    assert image.getpixel((10, 10))[3] == 0  # pyright: ignore[reportIndexIssue, reportOptionalSubscript]


async def test_sixteen_bit_source_is_not_clipped_to_white() -> None:
    harness = await make_harness(encoded(Image.new("I;16", (64, 64), 16_384), "PNG"))
    image = decoded((await harness.thumbnail()).body).convert("L")
    assert 40 < image.getpixel((10, 10)) < 90  # pyright: ignore[reportOperatorIssue]


async def test_matching_etag_skips_the_source_read() -> None:
    harness = await make_harness()
    first = await harness.thumbnail()
    assert harness.storage.load_calls == 1
    second = await harness.thumbnail(if_none_match=first.etag)
    assert second.not_modified is True
    assert second.body == b""
    assert second.etag == first.etag
    assert harness.storage.load_calls == 1


async def test_a_repeat_render_is_served_from_the_cache() -> None:
    harness = await make_harness()
    first = await harness.thumbnail()
    second = await harness.thumbnail()
    assert second.body == first.body
    assert harness.storage.load_calls == 1


async def test_concurrent_requests_share_one_render() -> None:
    harness = await make_harness()
    harness.storage.gate = asyncio.Event()
    requests = [asyncio.create_task(harness.thumbnail()) for _ in range(3)]
    await harness.storage.entered.wait()
    harness.storage.gate.set()
    results = await asyncio.gather(*requests)
    assert harness.storage.load_calls == 1
    assert len({result.body for result in results}) == 1


async def test_a_failed_render_is_not_cached() -> None:
    harness = await make_harness(b"not an image at all")
    for expected_loads in (1, 2):
        with pytest.raises(ImageProxyError) as exc_info:
            await harness.thumbnail()
        assert exc_info.value.status == 422
        assert harness.storage.load_calls == expected_loads


async def test_pixel_limit_is_413(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(thumbnails, "MAX_SOURCE_PIXELS", 100)
    harness = await make_harness(png(20, 20))
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.thumbnail()
    assert exc_info.value.status == 413


async def test_oversized_source_is_413_without_a_read() -> None:
    harness = await make_harness(byte_size=MAX_SOURCE_BYTES + 1)
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.thumbnail()
    assert exc_info.value.status == 413
    assert harness.storage.load_calls == 0


async def test_missing_artifact_is_404() -> None:
    harness = await make_harness()
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.service.thumbnail(
            WS, uuid4(), edge=256, page=0, if_none_match=None
        )
    assert exc_info.value.status == 404


async def test_artifact_without_stored_source_is_422() -> None:
    harness = await make_harness(stored=False)
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.thumbnail()
    assert exc_info.value.status == 422


@pytest.mark.parametrize("content_type", ["image/svg+xml", "text/csv"])
async def test_unsupported_type_is_415(content_type: str) -> None:
    harness = await make_harness(content_type=content_type)
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.thumbnail()
    assert exc_info.value.status == 415


async def test_a_raster_has_only_page_zero() -> None:
    harness = await make_harness()
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.thumbnail(page=1)
    assert exc_info.value.status == 404


async def test_pdf_page_is_rendered_within_the_edge() -> None:
    harness = await make_harness(
        pdf((255, 0, 0), (0, 0, 255)), content_type="application/pdf"
    )
    first = await harness.thumbnail(edge=128, page=0)
    second = await harness.thumbnail(edge=128, page=1)
    assert first.content_type == "image/webp"
    assert max(decoded(first.body).size) <= 128
    assert first.body != second.body
    assert first.etag != second.etag


async def test_pdf_without_the_page_is_404() -> None:
    harness = await make_harness(pdf((255, 0, 0)), content_type="application/pdf")
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.thumbnail(page=3)
    assert exc_info.value.status == 404


async def test_unreadable_pdf_is_422() -> None:
    harness = await make_harness(b"not a pdf", content_type="application/pdf")
    with pytest.raises(ImageProxyError) as exc_info:
        await harness.thumbnail()
    assert exc_info.value.status == 422


async def test_tiff_goes_to_the_tiler() -> None:
    harness = await make_harness(content_type="image/tiff")
    result = await harness.thumbnail(edge=512, page=2)
    assert result.body == b"tiff"
    assert harness.images.calls == [(512, 2)]
    assert harness.storage.load_calls == 0


def test_cache_drops_the_least_recently_used_entry() -> None:
    cache = ThumbnailCache(max_bytes=10)
    cache.put("a", b"1234")
    cache.put("b", b"1234")
    assert cache.get("a") == b"1234"  # a is now newer than b
    cache.put("c", b"1234")
    assert cache.get("b") is None
    assert cache.get("a") == b"1234"
    assert cache.get("c") == b"1234"


def test_cache_ignores_an_entry_larger_than_itself() -> None:
    cache = ThumbnailCache(max_bytes=4)
    cache.put("big", b"12345")
    assert cache.get("big") is None
