import json
from base64 import b64decode
from collections.abc import Sequence
from io import BytesIO
from uuid import UUID, uuid4

import httpx
import pytest
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.ocr import (
    CropTextReader,
    PixelPoint,
    ServiceCacheIdentity,
    TextReading,
    TextRegion,
    TiffPage,
    TiffTextRegions,
)
from grafy_core.nodes.context import NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.ports import Ref
from grafy_core.providers.cache import InMemoryCacheStore, ProviderCache
from grafy_core.providers.clients import serve_client
from grafy_plugin_ai.litellm_ocr.paddle_recognizer import (
    PADDLE_MODEL,
    PADDLE_URL,
    PaddleCyrillicRecognizer,
)
from grafy_core.raster.windows import TiffPixelWindow
from grafy_plugin_map_toponyms.recognition.label_crop import NATIVE_CROP_PIXEL_LIMIT
from grafy_plugin_map_toponyms.recognition.recognize import (
    ReadTiffTextNode,
    RecognizeConfig,
    RecognizeInput,
    RecognizeOutput,
)
from PIL import Image, ImageDraw
from pydantic import SecretStr


class ReadProgress:
    def __init__(self) -> None:
        self.updates: list[tuple[str, int | None, int | None]] = []

    async def report_progress(
        self,
        context: NodeExecutionContext,
        message: str,
        *,
        current: int | None,
        total: int | None,
        unit: str | None = None,
    ) -> None:
        self.updates.append((message, current, total))


async def test_reads_rotated_polygons_without_losing_their_source_coordinates():
    workspace_id, artifact_id = uuid4(), uuid4()
    polygon: list[PixelPoint] = [(10, 20), (86, 60), (80, 72), (4, 32)]
    scan = Image.new("RGB", (100, 100), "blue")
    ImageDraw.Draw(scan).polygon(polygon, fill="black")
    reads: list[tuple[int, int, int, int]] = []

    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        reads.append((col, row, width, height))
        buf = BytesIO()
        scan.crop((col, row, col + width, row + height)).save(buf, format="PNG")
        return buf.getvalue()

    async def open_page(workspace: UUID, artifact: UUID, *, page: int) -> TiffPage:
        assert (workspace, artifact, page) == (workspace_id, artifact_id, 2)
        return TiffPage(100, 100, read, source_sha256="0" * 64, page=page)

    async def open_page_for_node(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        return await open_page(workspace_id, artifact_id, page=page)

    class Recognizer(CropTextReader):
        def cache_identity(self):
            return ServiceCacheIdentity("test", "1")

        async def recognize(self, crops: Sequence[bytes]) -> list[TextReading]:
            assert len(crops) == 1
            with Image.open(BytesIO(crops[0])) as crop:
                assert crop.width > crop.height * 2
                assert crop.getpixel((0, 0)) == (255, 255, 255)
                assert crop.getpixel((crop.width // 2, crop.height // 2)) == (0, 0, 0)
            return [TextReading(text="Бѣлыничи", confidence=0.81, model="test")]

    source = Ref[TiffFile](
        artifact_id=artifact_id, artifact_type="file.tiff", schema_version=1
    )
    window = TiffPixelWindow(page=2, col=0, row=0, width=100, height=100)
    regions = [
        TextRegion(polygon=polygon, score=0.62),
        TextRegion(polygon=[(5, 5), (6, 6), (7, 7)]),
    ]
    result = await ReadTiffTextNode(open_page_for_node).run(
        NodeExecutionContext(workspace_id=workspace_id),
        RecognizeConfig(),
        RecognizeInput(
            regions=TiffTextRegions(source=source, window=window, regions=regions),
            recognizer=Recognizer(),
        ),
    )

    assert reads == [(0, 16, 90, 60)]
    assert result.text.source == source
    assert result.text.window == window
    assert [region.polygon for region in result.text.regions] == [
        region.polygon for region in regions
    ]
    assert result.text.regions[0].score == 0.62
    assert result.text.regions[0].reading == TextReading(
        text="Бѣлыничи", confidence=0.81, model="test"
    )
    assert result.text.regions[1].reading is None


async def test_a_repeated_crop_does_not_call_the_recognizer_again():
    workspace_id, artifact_id = uuid4(), uuid4()
    polygon: list[PixelPoint] = [(10, 20), (86, 60), (80, 72), (4, 32)]
    scan = Image.new("RGB", (100, 100), "white")
    ImageDraw.Draw(scan).polygon(polygon, fill="black")
    calls = 0

    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        buf = BytesIO()
        scan.crop((col, row, col + width, row + height)).save(buf, format="PNG")
        return buf.getvalue()

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id, artifact_id
        return TiffPage(100, 100, read, source_sha256="ab" * 32, page=page)

    class Recognizer(CropTextReader):
        def cache_identity(self):
            return ServiceCacheIdentity("test", "1")

        async def recognize(self, crops: Sequence[bytes]) -> list[TextReading]:
            nonlocal calls
            calls += 1
            assert len(crops) == 1
            return [TextReading(text="same", confidence=0.9, model="test")]

    source = Ref[TiffFile](
        artifact_id=artifact_id, artifact_type="file.tiff", schema_version=1
    )
    window = TiffPixelWindow(page=0, col=0, row=0, width=100, height=100)
    region = TextRegion(polygon=polygon)
    context = NodeExecutionContext(workspace_id=workspace_id)
    result = await ReadTiffTextNode(
        open_page, cache=ProviderCache(InMemoryCacheStore())
    ).run(
        context,
        RecognizeConfig(),
        RecognizeInput(
            regions=TiffTextRegions(
                source=source, window=window, regions=[region, region]
            ),
            recognizer=Recognizer(),
        ),
    )

    assert calls == 1
    assert context.output_metadata == {"tiff_crops": 2, "tiff_cache_hits": 0}
    assert [item.reading for item in result.text.regions] == [
        TextReading(text="same", confidence=0.9, model="test"),
        TextReading(text="same", confidence=0.9, model="test"),
    ]


async def test_distinct_misses_go_to_the_recognizer_in_one_call():
    workspace_id, artifact_id = uuid4(), uuid4()
    polygons: list[list[PixelPoint]] = [
        [(10, 20), (86, 60), (80, 72), (4, 32)],
        [(8, 78), (70, 84), (66, 94), (4, 88)],
    ]
    scan = Image.new("RGB", (100, 100), "white")
    draw = ImageDraw.Draw(scan)
    for polygon in polygons:
        draw.polygon(polygon, fill="black")
    batches: list[int] = []

    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        buf = BytesIO()
        scan.crop((col, row, col + width, row + height)).save(buf, format="PNG")
        return buf.getvalue()

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id, artifact_id
        return TiffPage(100, 100, read, source_sha256="cd" * 32, page=page)

    class Recognizer(CropTextReader):
        def cache_identity(self):
            return ServiceCacheIdentity("test", "1")

        async def recognize(self, crops: Sequence[bytes]) -> list[TextReading]:
            batches.append(len(crops))
            return [
                TextReading(text="line", confidence=0.4, model="test") for _ in crops
            ]

    source = Ref[TiffFile](
        artifact_id=artifact_id, artifact_type="file.tiff", schema_version=1
    )
    window = TiffPixelWindow(page=0, col=0, row=0, width=100, height=100)
    regions = [TextRegion(polygon=polygon) for polygon in polygons]
    cache = ProviderCache(InMemoryCacheStore())
    node = ReadTiffTextNode(open_page, cache=cache)
    reporter = ReadProgress()

    async def run() -> NodeExecutionContext:
        context = NodeExecutionContext(
            workspace_id=workspace_id, node_id="read", progress_reporter=reporter
        )
        await node.run(
            context,
            RecognizeConfig(),
            RecognizeInput(
                regions=TiffTextRegions(source=source, window=window, regions=regions),
                recognizer=Recognizer(),
            ),
        )
        return context

    await run()
    reporter.updates.clear()
    second = await run()

    assert batches == [2]
    assert second.output_metadata == {"tiff_crops": 2, "tiff_cache_hits": 2}
    assert reporter.updates == [
        ("Reading labels", 0, 2),
        ("Reading labels · 2 cached", 2, 2),
    ]


async def test_a_second_scan_of_the_same_labels_reads_the_cache_not_the_provider():
    workspace_id, artifact_id = uuid4(), uuid4()
    page_side = 400
    scan = Image.new("RGB", (page_side, page_side), "white")
    draw = ImageDraw.Draw(scan)
    regions: list[TextRegion] = []
    for index in range(8):
        # Each crop is cut tight, so these differ in width as well as in place.
        left, top = 12 + (index % 4) * 90, 12 + (index // 4) * 60
        right, bottom = left + 40 + 4 * index, top + 18
        draw.rectangle((left, top, right, bottom), fill="black")
        regions.append(
            TextRegion(
                polygon=[(left, top), (right, top), (right, bottom), (left, bottom)]
            )
        )
    batches: list[int] = []

    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        buf = BytesIO()
        scan.crop((col, row, col + width, row + height)).save(buf, format="PNG")
        return buf.getvalue()

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id, artifact_id
        return TiffPage(page_side, page_side, read, source_sha256="ef" * 32, page=page)

    class Recognizer(CropTextReader):
        def cache_identity(self):
            return ServiceCacheIdentity("test", "1")

        async def recognize(self, crops: Sequence[bytes]) -> list[TextReading]:
            batches.append(len(crops))
            return [
                TextReading(text="line", confidence=0.4, model="test") for _ in crops
            ]

    source = Ref[TiffFile](
        artifact_id=artifact_id, artifact_type="file.tiff", schema_version=1
    )
    window = TiffPixelWindow(page=0, col=0, row=0, width=page_side, height=page_side)
    reporter = ReadProgress()
    context = NodeExecutionContext(
        workspace_id=workspace_id, node_id="read", progress_reporter=reporter
    )
    node = ReadTiffTextNode(open_page, cache=ProviderCache(InMemoryCacheStore()))

    await node.run(
        context,
        RecognizeConfig(),
        RecognizeInput(
            regions=TiffTextRegions(source=source, window=window, regions=regions),
            recognizer=Recognizer(),
        ),
    )

    # One step of eight crops is one provider call, cache or no cache.
    assert batches == [8]
    assert context.output_metadata == {"tiff_crops": 8, "tiff_cache_hits": 0}
    assert reporter.updates == [("Reading labels", 0, 8), ("Reading labels", 8, 8)]

    reporter.updates.clear()
    await node.run(
        context,
        RecognizeConfig(),
        RecognizeInput(
            regions=TiffTextRegions(source=source, window=window, regions=regions),
            recognizer=Recognizer(),
        ),
    )

    assert batches == [8]
    assert context.output_metadata == {"tiff_crops": 8, "tiff_cache_hits": 8}
    assert reporter.updates == [
        ("Reading labels", 0, 8),
        ("Reading labels · 8 cached", 8, 8),
    ]


async def test_the_paddle_route_is_asked_once_for_two_scans_of_one_label():
    # The provider node hands out a PaddleCyrillicRecognizer, and the crop node is
    # the only thing that ever calls it, so that one call site is the one cache.
    workspace_id = uuid4()
    polygon: list[PixelPoint] = [(10, 20), (86, 60), (80, 72), (4, 32)]
    scan = Image.new("RGB", (100, 100), "white")
    ImageDraw.Draw(scan).polygon(polygon, fill="black")
    asked: list[int] = []

    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        buf = BytesIO()
        scan.crop((col, row, col + width, row + height)).save(buf, format="PNG")
        return buf.getvalue()

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id, artifact_id
        return TiffPage(100, 100, read, source_sha256="11" * 32, page=page)

    def respond(request: httpx.Request) -> httpx.Response:
        crops = json.loads(request.content)["images_base64"]
        asked.append(len(crops))
        return httpx.Response(
            200,
            json={
                "results": [
                    {"text": "Бѣлыничи", "confidence": 0.8, "model": PADDLE_MODEL}
                    for _ in crops
                ]
            },
        )

    source = Ref[TiffFile](
        artifact_id=uuid4(), artifact_type="file.tiff", schema_version=1
    )
    window = TiffPixelWindow(page=0, col=0, row=0, width=100, height=100)
    reporter = ReadProgress()
    second = NodeExecutionContext(
        workspace_id=workspace_id, node_id="read", progress_reporter=reporter
    )
    node = ReadTiffTextNode(open_page, cache=ProviderCache(InMemoryCacheStore()))

    async def read_labels(context: NodeExecutionContext) -> None:
        await node.run(
            context,
            RecognizeConfig(),
            RecognizeInput(
                regions=TiffTextRegions(
                    source=source,
                    window=window,
                    regions=[TextRegion(polygon=polygon)],
                ),
                recognizer=PaddleCyrillicRecognizer(
                    SecretStr("scoped-test"), timeout_ms=30_000, max_retries=0
                ),
            ),
        )

    with serve_client(httpx.AsyncClient(transport=httpx.MockTransport(respond))):
        await read_labels(NodeExecutionContext(workspace_id=workspace_id))
        reporter.updates.clear()
        await read_labels(second)

    assert asked == [1]
    assert second.output_metadata == {"tiff_crops": 1, "tiff_cache_hits": 1}
    assert reporter.updates == [
        ("Reading labels", 0, 1),
        ("Reading labels · 1 cached", 1, 1),
    ]


def _window_png(width: int, height: int) -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (width, height), "black").save(buffer, format="PNG")
    return buffer.getvalue()


async def test_a_label_wider_than_one_native_read_is_stitched_from_several_reads():
    # The span a 12 box diagonal run joins into: a 1,280 x 1,280 box, 1,658,944 pixels
    # with its margin, which is more than the tiler serves in one window. It is read
    # in abutting strips and pasted back into one image, so the name is still read
    # once rather than split across the spans it was joined from.
    span = [
        (871.7157287525382, 843.4314575050761),
        (843.4314575050761, 871.7157287525382),
        (2094.2842712474617, 2122.568542494924),
        (2122.568542494924, 2094.2842712474617),
    ]
    reads: list[tuple[int, int, int, int]] = []

    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        assert width * height <= NATIVE_CROP_PIXEL_LIMIT
        reads.append((col, row, width, height))
        return _window_png(width, height)

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id, artifact_id
        return TiffPage(4000, 5000, read, source_sha256="0" * 64, page=page)

    crops: list[bytes] = []

    class Recognizer(CropTextReader):
        def cache_identity(self):
            return ServiceCacheIdentity("test", "1")

        async def recognize(self, requests: Sequence[bytes]) -> list[TextReading]:
            crops.extend(requests)
            return [
                TextReading(text="MI", confidence=0.9, model="test") for _ in requests
            ]

    source = Ref[TiffFile](
        artifact_id=uuid4(), artifact_type="file.tiff", schema_version=1
    )
    window = TiffPixelWindow(page=0, col=0, row=0, width=4000, height=5000)

    await ReadTiffTextNode(open_page).run(
        NodeExecutionContext(workspace_id=uuid4()),
        RecognizeConfig(),
        RecognizeInput(
            regions=TiffTextRegions(
                source=source, window=window, regions=[TextRegion(polygon=span)]
            ),
            recognizer=Recognizer(),
        ),
    )

    # Two strips, each within one read, abutting with no gap and no overlap.
    assert reads == [(839, 839, 776, 1288), (1615, 839, 512, 1288)]
    assert sum(width for _, _, width, _ in reads) == 1288
    assert len(crops) == 1
    with Image.open(BytesIO(crops[0])) as crop:
        assert crop.width * crop.height <= NATIVE_CROP_PIXEL_LIMIT


@pytest.mark.parametrize("invalid_revision", [False, True])
async def test_paddle_passes_ordered_batches_to_the_scoped_route(
    invalid_revision: bool,
):
    requests: list[list[str]] = []

    def respond(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/ocr/cyrillic/recognize"
        assert request.headers["Authorization"] == "Bearer scoped-test"
        crops = [
            b64decode(value).decode()
            for value in json.loads(request.content)["images_base64"]
        ]
        requests.append(crops)
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "text": value,
                        "confidence": 0.8,
                        "model": "wrong" if invalid_revision else PADDLE_MODEL,
                    }
                    for value in crops
                ],
            },
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    provider = PaddleCyrillicRecognizer(
        SecretStr("scoped-test"), timeout_ms=30_000, max_retries=0
    )
    crops = [str(i) for i in range(9)]
    with serve_client(client):
        if invalid_revision:
            with pytest.raises(UserFacingNodeError, match="unexpected model revision"):
                await provider.recognize([crop.encode() for crop in crops])
            return
        result = await provider.recognize([crop.encode() for crop in crops])
    assert requests == [crops[:8], crops[8:]]
    assert [reading.text for reading in result] == crops


async def test_paddle_retries_a_batch_the_provider_never_answered():
    answers = iter(
        (
            httpx.ConnectError("connection refused"),
            httpx.Response(
                200,
                json={
                    "results": [
                        {"text": "да", "confidence": 0.7, "model": PADDLE_MODEL}
                    ]
                },
            ),
        )
    )
    calls = 0

    def respond(request: httpx.Request) -> httpx.Response:
        del request
        nonlocal calls
        calls += 1
        answer = next(answers)
        if isinstance(answer, Exception):
            raise answer
        return answer

    provider = PaddleCyrillicRecognizer(
        SecretStr("scoped-test"), timeout_ms=30_000, max_retries=1
    )
    with serve_client(httpx.AsyncClient(transport=httpx.MockTransport(respond))):
        readings = await provider.recognize([b"crop"])
    assert calls == 2
    assert [reading.text for reading in readings] == ["да"]


async def test_paddle_names_a_provider_that_stops_answering():
    def refuse(request: httpx.Request) -> httpx.Response:
        del request
        raise httpx.ReadTimeout(
            "no response", request=httpx.Request("POST", PADDLE_URL)
        )

    provider = PaddleCyrillicRecognizer(
        SecretStr("scoped-test"), timeout_ms=30_000, max_retries=1
    )
    with (
        serve_client(httpx.AsyncClient(transport=httpx.MockTransport(refuse))),
        pytest.raises(UserFacingNodeError, match="Could not reach Cyrillic OCR"),
    ):
        await provider.recognize([b"crop"])


async def _run_identity_recognition(
    cache: ProviderCache, context: NodeExecutionContext, recognizer: CropTextReader
) -> RecognizeOutput:
    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        return _window_png(width, height)

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        return TiffPage(100, 100, read, source_sha256="c" * 64, page=page)

    source = Ref[TiffFile](
        artifact_id=uuid4(), artifact_type="file.tiff", schema_version=1
    )
    regions = TiffTextRegions(
        source=source,
        window=TiffPixelWindow(page=0, col=0, row=0, width=100, height=100),
        regions=[TextRegion(polygon=[(10, 10), (60, 10), (60, 30), (10, 30)])],
    )
    return await ReadTiffTextNode(open_page, cache=cache).run(
        context,
        RecognizeConfig(),
        RecognizeInput(regions=regions, recognizer=recognizer),
    )


async def test_recognizer_identities_isolate_cache_entries():
    class Recognizer(CropTextReader):
        def __init__(self, deployment: str):
            self.deployment = deployment
            self.calls = 0

        def cache_identity(self) -> ServiceCacheIdentity:
            return ServiceCacheIdentity(self.deployment, "1")

        async def recognize(self, crops: Sequence[bytes]) -> list[TextReading]:
            self.calls += 1
            return [TextReading(text=self.deployment, model="1") for _ in crops]

    cache = ProviderCache(InMemoryCacheStore())
    context = NodeExecutionContext(workspace_id=uuid4())
    first, second = Recognizer("first"), Recognizer("second")

    first_result = await _run_identity_recognition(cache, context, first)
    second_result = await _run_identity_recognition(cache, context, second)
    await _run_identity_recognition(cache, context, second)
    assert first_result.text.regions[0].reading is not None
    assert first_result.text.regions[0].reading.text == "first"
    assert second_result.text.regions[0].reading is not None
    assert second_result.text.regions[0].reading.text == "second"
    assert (first.calls, second.calls) == (1, 1)


async def test_recognizer_moving_revision_bypasses_cache():
    from unittest.mock import AsyncMock

    class Recognizer(CropTextReader):
        def cache_identity(self) -> ServiceCacheIdentity:
            return ServiceCacheIdentity("moving", None)

        async def recognize(self, crops: Sequence[bytes]) -> list[TextReading]:
            return [TextReading(text="fresh", model="latest") for _ in crops]

    cache = ProviderCache(InMemoryCacheStore())
    cache.get_or_compute_many = AsyncMock(side_effect=AssertionError("cache accessed"))

    result = await _run_identity_recognition(
        cache, NodeExecutionContext(workspace_id=uuid4()), Recognizer()
    )
    assert result.text.regions[0].reading is not None
    assert result.text.regions[0].reading.text == "fresh"
    cache.get_or_compute_many.assert_not_called()


async def test_recognizer_preferred_batch_size_drives_wave_size_with_bounded_crop_reads():
    import asyncio

    workspace_id, artifact_id = uuid4(), uuid4()
    page_side = 800
    scan = Image.new("RGB", (page_side, page_side), "white")
    draw = ImageDraw.Draw(scan)
    regions: list[TextRegion] = []
    for index in range(20):
        left = 10 + (index % 5) * 140
        top = 10 + (index // 5) * 80
        right, bottom = left + 50 + index, top + 20
        draw.rectangle((left, top, right, bottom), fill="black")
        regions.append(
            TextRegion(
                polygon=[(left, top), (right, top), (right, bottom), (left, bottom)]
            )
        )

    in_flight = 0
    peak_reads = 0
    batches: list[int] = []

    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        nonlocal in_flight, peak_reads
        in_flight += 1
        peak_reads = max(peak_reads, in_flight)
        await asyncio.sleep(0)
        try:
            buf = BytesIO()
            scan.crop((col, row, col + width, row + height)).save(buf, format="PNG")
            return buf.getvalue()
        finally:
            in_flight -= 1

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id, artifact_id
        return TiffPage(page_side, page_side, read, source_sha256="aa" * 32, page=page)

    class WaveRecognizer(CropTextReader):
        @property
        def preferred_batch_size(self) -> int:
            return 16

        def cache_identity(self) -> ServiceCacheIdentity:
            return ServiceCacheIdentity("wave-test", "1")

        async def recognize(self, crops: Sequence[bytes]) -> list[TextReading]:
            batches.append(len(crops))
            return [
                TextReading(text=f"r-{idx}", confidence=None, model="wave")
                for idx in range(len(crops))
            ]

    source = Ref[TiffFile](
        artifact_id=artifact_id, artifact_type="file.tiff", schema_version=1
    )
    window = TiffPixelWindow(page=0, col=0, row=0, width=page_side, height=page_side)
    result = await ReadTiffTextNode(open_page).run(
        NodeExecutionContext(workspace_id=workspace_id),
        RecognizeConfig(),
        RecognizeInput(
            regions=TiffTextRegions(source=source, window=window, regions=regions),
            recognizer=WaveRecognizer(),
        ),
    )

    assert batches == [16, 4]
    assert peak_reads <= 8
    assert len(result.text.regions) == 20
    assert all(item.reading is not None for item in result.text.regions)


async def test_curved_arch_label_is_unwarped_into_a_horizontal_strip() -> None:
    import math

    # Paint a 180-degree semicircular arch band (R=100, thickness=28) with a dark
    # centerline stripe; rigid rotation would leave an ~114px tall arch, whereas
    # curve unwarping produces a clean ~32px tall horizontal strip with the dark
    # ink centered along the midline from left to right.
    page_w, page_h = 400, 300
    cx, cy = 200.0, 200.0
    radius, thickness = 100.0, 28.0
    angles = [math.pi * i / 16 for i in range(17)]
    outer = [
        (
            cx + (radius + thickness / 2) * math.cos(a),
            cy - (radius + thickness / 2) * math.sin(a),
        )
        for a in angles
    ]
    inner = [
        (
            cx + (radius - thickness / 2) * math.cos(a),
            cy - (radius - thickness / 2) * math.sin(a),
        )
        for a in reversed(angles)
    ]
    arch: list[PixelPoint] = outer + inner
    centerline: list[PixelPoint] = [
        (cx + radius * math.cos(a), cy - radius * math.sin(a)) for a in reversed(angles)
    ]

    scan = Image.new("RGB", (page_w, page_h), "white")
    draw = ImageDraw.Draw(scan)
    draw.line(centerline, fill="black", width=6)

    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        buf = BytesIO()
        scan.crop((col, row, col + width, row + height)).save(buf, format="PNG")
        return buf.getvalue()

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id, artifact_id
        return TiffPage(page_w, page_h, read, source_sha256="22" * 32, page=page)

    crops: list[bytes] = []

    class CapturingRecognizer(CropTextReader):
        def cache_identity(self) -> ServiceCacheIdentity:
            return ServiceCacheIdentity("curve-test", "1")

        async def recognize(self, requests: Sequence[bytes]) -> list[TextReading]:
            crops.extend(requests)
            return [TextReading(text="Волга", confidence=0.95, model="test")]

    source = Ref[TiffFile](
        artifact_id=uuid4(), artifact_type="file.tiff", schema_version=1
    )
    window = TiffPixelWindow(page=0, col=0, row=0, width=page_w, height=page_h)
    result = await ReadTiffTextNode(open_page).run(
        NodeExecutionContext(workspace_id=uuid4()),
        RecognizeConfig(straighten_curves=True),
        RecognizeInput(
            regions=TiffTextRegions(
                source=source,
                window=window,
                regions=[TextRegion(polygon=arch, centerline=centerline, score=0.9)],
            ),
            recognizer=CapturingRecognizer(),
        ),
    )

    assert len(crops) == 1
    assert result.text.regions[0].centerline == centerline
    with Image.open(BytesIO(crops[0])) as rectified:
        # Unwarped strip has arc-length width (~314px) and ribbon-thickness height (~36px),
        # nowhere near the ~114px tall OBB of the unrectified arch.
        assert rectified.width > 260
        assert rectified.height < 60
        mid_y = rectified.height // 2
        # Dark ink sampled cleanly along the horizontal midline at 25%, 50%, 75%.
        for frac in (0.25, 0.5, 0.75):
            pixel = rectified.getpixel((int(rectified.width * frac), mid_y))
            assert isinstance(pixel, tuple) and len(pixel) >= 3
            assert (pixel[0] + pixel[1] + pixel[2]) / 3 < 80

    crops.clear()
    await ReadTiffTextNode(open_page).run(
        NodeExecutionContext(workspace_id=uuid4()),
        RecognizeConfig(),
        RecognizeInput(
            regions=TiffTextRegions(
                source=source,
                window=window,
                regions=[TextRegion(polygon=arch, centerline=centerline)],
            ),
            recognizer=CapturingRecognizer(),
        ),
    )
    with Image.open(BytesIO(crops[0])) as original:
        assert original.height > 100

    # Also verify automatic Voronoi medial-axis unwarping when no explicit
    # centerline is attached to the region.
    crops.clear()
    implicit = await ReadTiffTextNode(open_page).run(
        NodeExecutionContext(workspace_id=uuid4()),
        RecognizeConfig(straighten_curves=True),
        RecognizeInput(
            regions=TiffTextRegions(
                source=source,
                window=window,
                regions=[TextRegion(polygon=arch, score=0.9)],
            ),
            recognizer=CapturingRecognizer(),
        ),
    )
    assert len(crops) == 1
    assert implicit.text.regions[0].centerline is None
    with Image.open(BytesIO(crops[0])) as auto_rectified:
        assert auto_rectified.width > 240
        assert auto_rectified.height < 65


async def test_self_intersecting_polygon_is_repaired_without_crashing_crop() -> None:
    bowtie: list[PixelPoint] = [(20.0, 20.0), (80.0, 60.0), (80.0, 20.0), (20.0, 60.0)]
    scan = Image.new("RGB", (120, 100), "white")
    ImageDraw.Draw(scan).rectangle((20, 20, 80, 60), fill="black")

    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        buf = BytesIO()
        scan.crop((col, row, col + width, row + height)).save(buf, format="PNG")
        return buf.getvalue()

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id, artifact_id
        return TiffPage(120, 100, read, source_sha256="33" * 32, page=page)

    class Recognizer(CropTextReader):
        def cache_identity(self) -> ServiceCacheIdentity:
            return ServiceCacheIdentity("bowtie-test", "1")

        async def recognize(self, requests: Sequence[bytes]) -> list[TextReading]:
            assert len(requests) == 1
            return [TextReading(text="ok", confidence=0.8, model="test")]

    source = Ref[TiffFile](
        artifact_id=uuid4(), artifact_type="file.tiff", schema_version=1
    )
    window = TiffPixelWindow(page=0, col=0, row=0, width=120, height=100)
    result = await ReadTiffTextNode(open_page).run(
        NodeExecutionContext(workspace_id=uuid4()),
        RecognizeConfig(),
        RecognizeInput(
            regions=TiffTextRegions(
                source=source, window=window, regions=[TextRegion(polygon=bowtie)]
            ),
            recognizer=Recognizer(),
        ),
    )
    assert result.text.regions[0].reading is not None
    assert result.text.regions[0].reading.text == "ok"


@pytest.mark.parametrize("explicit", [True, False])
async def test_vertical_s_crop_preserves_start_end_and_sides(explicit: bool) -> None:
    from math import pi, sin, cos, hypot
    from grafy_plugin_map_toponyms.recognition.label_crop import read_label_crop

    scan = Image.new("RGB", (250, 350), "white")
    draw = ImageDraw.Draw(scan)
    axis: list[PixelPoint] = []
    left: list[PixelPoint] = []
    right: list[PixelPoint] = []
    for i in range(41):
        t = i / 40
        x, y = 125 + 40 * sin(2 * pi * t) - t, 50 + 240 * t
        slope = (80 * pi * cos(2 * pi * t) - 1) / 240
        half = 13 / hypot(1, slope)
        axis.append((x, y))
        left.append((x - half, y + slope * half))
        right.append((x + half, y - slope * half))
        if i in (8, 32):
            # For downward reading the top of a letter lies to the right.
            sign = 1 if i == 8 else -1
            u, v = x + sign * half * 0.5, y - sign * slope * half * 0.5
            draw.ellipse((u - 4, v - 4, u + 4, v + 4), fill="red" if i == 8 else "blue")

    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        buf = BytesIO()
        scan.crop((col, row, col + width, row + height)).save(buf, format="PNG")
        return buf.getvalue()

    page = TiffPage(250, 350, read, source_sha256="22" * 32, page=0)
    png = await read_label_crop(
        page,
        right + left[::-1],
        centerline=axis if explicit else None,
        straighten_curves=True,
    )
    assert png is not None
    with Image.open(BytesIO(png)) as image:
        assert image.width > 240 and image.height < 60
        rgb = image.convert("RGB")
        from PIL import ImageChops

        red, _, blue = rgb.split()
        beginning = ImageChops.subtract(red, blue).getbbox()
        end = ImageChops.subtract(blue, red).getbbox()
        assert beginning is not None and end is not None
        assert beginning[2] < image.width / 2 < end[0]
        assert beginning[1] + beginning[3] < image.height < end[1] + end[3]
