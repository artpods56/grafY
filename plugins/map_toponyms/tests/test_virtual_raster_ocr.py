"""Virtual rasters flowing through TIFF detection, reading, and label nodes."""

from __future__ import annotations

from collections.abc import Sequence
from io import BytesIO
from unittest.mock import AsyncMock
from uuid import UUID

from grafy_core.artifacts import NoConfig
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.ocr import (
    CropTextReader,
    PixelPolygon,
    ServiceCacheIdentity,
    TextBoxDetector,
    TextReading,
    TextRegion,
    TiffPage,
)
from grafy_core.nodes.context import NodeExecutionContext
from grafy_core.nodes.ports import Ref
from grafy_core.providers.cache import InMemoryCacheStore, ProviderCache
from grafy_core.raster.transforms import VirtualRaster
from grafy_plugin_map_toponyms.contracts import (
    TiffPixelWindow,
    TiffRecognizedRegion,
    TiffRecognizedText,
    TiffTextRegions,
)
from grafy_plugin_map_toponyms.detection.detect_io import DetectInWindowsConfig
from grafy_plugin_map_toponyms.detection.detect_window import (
    DetectWindowInput,
    DetectWindowNode,
)
from grafy_plugin_map_toponyms.detection.legacy_windows import (
    DetectInWindowsInput,
    DetectTextConfig,
    DetectTextInput,
    DetectTiffTextInWindowsNode,
    DetectTiffTextNode,
    SplitTiffWindowsConfig,
    SplitTiffWindowsInput,
    SplitTiffWindowsNode,
)
from grafy_plugin_map_toponyms.recognition.filter_readings import (
    FilterReadingsConfig,
    FilterReadingsInput,
    FilterReadingsNode,
)
from grafy_plugin_map_toponyms.recognition.recognize import (
    ReadTiffTextNode,
    RecognizeConfig,
    RecognizeInput,
)
from grafy_plugin_map_toponyms.region_postprocess.node import (
    PostprocessRegionsConfig,
    PostprocessRegionsInput,
    PostprocessTiffRegionsNode,
)
from grafy_plugin_map_toponyms.regions.jev_filter import (
    FilterTiffJevConfig,
    FilterTiffJevInput,
    FilterTiffJevNode,
    _JevVerdict,  # pyright: ignore[reportPrivateUsage]
)
from grafy_plugin_map_toponyms.regions.prepare_labels import (
    PrepareLabelsConfig,
    PrepareLabelsInput,
    PrepareMapLabelsNode,
)
from grafy_plugin_map_toponyms.transliteration import (
    TransliterateCyrillicTextNode,
    TransliterateTextInput,
)
from PIL import Image

ROOT_ID = UUID(int=11)
VIRTUAL_ID = UUID(int=22)
OTHER_VIRTUAL_ID = UUID(int=23)
RAW_SHA = "a" * 64
DERIVED_SHA = "b" * 64
OTHER_SHA = "c" * 64
BOX: PixelPolygon = [(10.0, 14.0), (52.0, 10.0), (56.0, 32.0), (14.0, 36.0)]


def _png(image: Image.Image) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _tiff(artifact_id: UUID = ROOT_ID) -> Ref[TiffFile]:
    return Ref[TiffFile](
        artifact_id=artifact_id,
        artifact_type="file.tiff",
        schema_version=1,
        content_hash=RAW_SHA,
    )


def _raster(artifact_id: UUID = VIRTUAL_ID) -> Ref[VirtualRaster]:
    return Ref[VirtualRaster](
        artifact_id=artifact_id,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_hash=DERIVED_SHA,
    )


def _window(**overrides: int) -> TiffPixelWindow:
    values = {"page": 0, "col": 0, "row": 0, "width": 80, "height": 40}
    values.update(overrides)
    return TiffPixelWindow.model_validate(values)


def _regions(
    *,
    raster: Ref[VirtualRaster] | None,
    regions: list[TextRegion] | None = None,
) -> TiffTextRegions:
    return TiffTextRegions(
        source=_tiff(),
        raster=raster,
        window=_window(),
        regions=regions
        if regions is not None
        else [TextRegion(polygon=BOX, score=0.9)],
    )


class _Detector(TextBoxDetector):
    def __init__(self) -> None:
        self.calls = 0

    def cache_identity(self) -> ServiceCacheIdentity:
        return ServiceCacheIdentity("test.detector", "1")

    async def detect(self, png: bytes, *, width: int, height: int) -> list[TextRegion]:
        del png, width, height
        self.calls += 1
        return [
            TextRegion(
                polygon=[(2.0, 2.0), (8.0, 2.0), (8.0, 8.0), (2.0, 8.0)], score=0.8
            )
        ]


class _Reader(CropTextReader):
    def __init__(self) -> None:
        self.calls = 0
        self.crops: list[bytes] = []

    def cache_identity(self) -> ServiceCacheIdentity:
        return ServiceCacheIdentity("test.reader", "1")

    async def recognize(self, crops: Sequence[bytes]) -> list[TextReading]:
        self.calls += 1
        self.crops.extend(crops)
        return [
            TextReading(text="Бѣлыничи", confidence=0.9, model="test") for _ in crops
        ]


def _page(
    artifact_id: UUID,
    *,
    page: int,
    width: int = 100,
    height: int = 80,
    sha: str = DERIVED_SHA,
    color: tuple[int, int, int] = (240, 230, 210),
    thumbnail: bytes | None = None,
    source_ref: Ref[TiffFile] | None = None,
) -> TiffPage:
    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        del col, row
        return _png(Image.new("RGB", (width, height), color))

    async def read_thumbnail(*, edge: int) -> bytes:
        del edge
        assert thumbnail is not None
        return thumbnail

    return TiffPage(
        width,
        height,
        read,
        source_sha256=sha,
        page=page,
        read_thumbnail=read_thumbnail if thumbnail is not None else None,
        source_ref=source_ref,
    )


def _context() -> NodeExecutionContext:
    return NodeExecutionContext(workspace_id=UUID(int=7), node_id="ocr")


async def test_detect_tiff_text_keeps_root_and_raster_and_isolates_the_cache() -> None:
    opened: list[UUID] = []
    root = _tiff()
    virtual = _raster()

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id
        opened.append(artifact_id)
        if artifact_id == virtual.artifact_id:
            return _page(
                artifact_id,
                page=page,
                sha=DERIVED_SHA,
                source_ref=root,
            )
        return _page(artifact_id, page=page, sha=RAW_SHA, color=(10, 10, 10))

    detector = _Detector()
    cache = ProviderCache(InMemoryCacheStore())
    node = DetectTiffTextNode(open_page, cache=cache)
    config = DetectTextConfig(
        scope="Selected area",
        strategy="Single crop",
        col=0,
        row=0,
        width=40,
        height=30,
        page=0,
    )
    context = _context()

    first = await node.run(
        context, config, DetectTextInput(tiff=virtual, detector=detector)
    )
    assert opened == [virtual.artifact_id]
    assert first.regions.source == root
    assert first.regions.raster == virtual
    assert detector.calls == 1

    await node.run(context, config, DetectTextInput(tiff=virtual, detector=detector))
    assert detector.calls == 1

    await node.run(context, config, DetectTextInput(tiff=root, detector=detector))
    assert detector.calls == 2
    await node.run(context, config, DetectTextInput(tiff=root, detector=detector))
    assert detector.calls == 2


async def test_detect_skips_spatially_masked_window_read_cache_and_detector() -> None:
    reads: list[tuple[int, int, int, int]] = []
    empty_checks: list[tuple[int, int, int, int]] = []
    cache_calls: list[str] = []

    class CacheSpy:
        async def get(self, workspace: UUID, key: str) -> bytes | None:
            del workspace
            cache_calls.append(key)
            return None

        async def put_if_absent(
            self,
            workspace: UUID,
            key: str,
            value: bytes,
            *,
            ttl_seconds: int,
        ) -> bytes:
            del workspace, ttl_seconds
            cache_calls.append(key)
            return value

    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        reads.append((col, row, width, height))
        return _png(Image.new("RGB", (width, height)))

    def window_is_empty(*, col: int, row: int, width: int, height: int) -> bool:
        empty_checks.append((col, row, width, height))
        return True

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id, artifact_id
        return TiffPage(
            100,
            80,
            read,
            source_sha256=RAW_SHA,
            page=page,
            window_is_empty=window_is_empty,
        )

    detector = _Detector()
    output = await DetectTiffTextNode(open_page, cache=ProviderCache(CacheSpy())).run(
        _context(),
        DetectTextConfig(
            scope="Selected area",
            strategy="Single crop",
            col=0,
            row=0,
            width=40,
            height=30,
        ),
        DetectTextInput(tiff=_tiff(), detector=detector),
    )

    assert output.regions.regions == []
    assert empty_checks == [(0, 0, 40, 30)]
    assert reads == []
    assert cache_calls == []
    assert detector.calls == 0


async def test_split_windows_carry_the_virtual_raster_and_skip_empty_alpha() -> None:
    root = _tiff()
    virtual = _raster()
    overview = Image.new("RGBA", (100, 100), (0, 0, 0, 0))
    for y in range(40):
        for x in range(40):
            overview.putpixel((x, y), (200, 180, 160, 255))
    thumb = _png(overview)

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id
        assert artifact_id == virtual.artifact_id
        return _page(
            artifact_id,
            page=page,
            width=24_000,
            height=24_000,
            sha=DERIVED_SHA,
            thumbnail=thumb,
            source_ref=root,
        )

    output = await SplitTiffWindowsNode(open_page).run(
        _context(),
        SplitTiffWindowsConfig(tile_width=12_000, tile_height=12_000, skip_empty=True),
        SplitTiffWindowsInput(tiff=virtual),
    )
    assert len(output.windows) == 1
    assert output.windows[0].window.col == 0
    assert output.windows[0].window.row == 0
    assert all(
        item.source == root and item.raster == virtual for item in output.windows
    )


async def test_detect_in_windows_opens_the_raster_when_present() -> None:
    opened: list[UUID] = []
    root = _tiff()
    virtual = _raster()

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id
        opened.append(artifact_id)
        return _page(artifact_id, page=page, sha=DERIVED_SHA, source_ref=root)

    node = DetectTiffTextInWindowsNode(open_page)
    reference = _regions(raster=virtual, regions=[])
    detected = await node.run(
        _context(),
        DetectInWindowsConfig(strategy="Single crop"),
        DetectInWindowsInput(reference=reference, detector=_Detector()),
    )
    assert opened == [virtual.artifact_id]
    assert detected.regions.source == root
    assert detected.regions.raster == virtual

    plain = _regions(raster=None, regions=[])
    await node.run(
        _context(),
        DetectInWindowsConfig(strategy="Single crop"),
        DetectInWindowsInput(reference=plain, detector=_Detector()),
    )
    assert opened[-1] == root.artifact_id


async def test_read_tiff_text_chooses_the_crop_source_and_keeps_raster() -> None:
    opened: list[UUID] = []
    root = _tiff()
    virtual = _raster()
    colors = {
        root.artifact_id: (255, 0, 0),
        virtual.artifact_id: (0, 0, 255),
    }

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id
        opened.append(artifact_id)
        return _page(
            artifact_id,
            page=page,
            sha=DERIVED_SHA,
            color=colors[artifact_id],
            source_ref=root,
        )

    detected = TiffTextRegions(
        source=root,
        raster=virtual,
        window=_window(width=100, height=80),
        regions=[TextRegion(polygon=BOX, score=0.7)],
    )
    reader = _Reader()
    node = ReadTiffTextNode(open_page)
    original = await node.run(
        _context(),
        RecognizeConfig(),
        RecognizeInput(regions=detected, recognizer=reader),
    )
    assert opened == [root.artifact_id]
    assert original.text.source == root
    assert original.text.raster == virtual
    assert original.text.regions[0].reading is not None
    assert original.text.regions[0].reading.text == "Бѣлыничи"

    await node.run(
        _context(),
        RecognizeConfig(crop_source="Preprocessed raster"),
        RecognizeInput(regions=detected, recognizer=reader),
    )
    assert opened[-1] == virtual.artifact_id

    bare = detected.model_copy(update={"raster": None})
    await node.run(
        _context(),
        RecognizeConfig(crop_source="Preprocessed raster"),
        RecognizeInput(regions=bare, recognizer=reader),
    )
    assert opened[-1] == root.artifact_id


async def test_preprocessed_crops_do_not_share_a_cache_entry_when_pixels_differ() -> (
    None
):
    root = _tiff()
    first_raster = _raster(VIRTUAL_ID)
    second_raster = _raster(OTHER_VIRTUAL_ID)
    colors = {
        first_raster.artifact_id: (255, 0, 0),
        second_raster.artifact_id: (0, 255, 0),
    }

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id
        return _page(
            artifact_id,
            page=page,
            sha=DERIVED_SHA if artifact_id == first_raster.artifact_id else OTHER_SHA,
            color=colors[artifact_id],
            source_ref=root,
        )

    def detected(raster: Ref[VirtualRaster]) -> TiffTextRegions:
        return TiffTextRegions(
            source=root,
            raster=raster,
            window=_window(width=100, height=80),
            regions=[TextRegion(polygon=BOX, score=0.7)],
        )

    reader = _Reader()
    node = ReadTiffTextNode(open_page, cache=ProviderCache(InMemoryCacheStore()))
    config = RecognizeConfig(crop_source="Preprocessed raster")
    context = _context()
    await node.run(
        context,
        config,
        RecognizeInput(regions=detected(first_raster), recognizer=reader),
    )
    await node.run(
        context,
        config,
        RecognizeInput(regions=detected(first_raster), recognizer=reader),
    )
    assert reader.calls == 1
    await node.run(
        context,
        config,
        RecognizeInput(regions=detected(second_raster), recognizer=reader),
    )
    assert reader.calls == 2
    assert reader.crops[0] != reader.crops[1]


async def test_downstream_nodes_propagate_the_raster_reference() -> None:
    raster = _raster()
    kept = TextRegion(
        polygon=[(10.0, 12.0), (70.0, 10.0), (72.0, 28.0), (12.0, 30.0)],
        text="Минск",
        score=0.92,
    )
    dropped = TextRegion(
        polygon=[(10.0, 44.0), (40.0, 42.0), (42.0, 60.0), (12.0, 62.0)],
        text="шум",
        score=0.1,
    )
    context = _context()
    prepared = await PrepareMapLabelsNode().run(
        context,
        PrepareLabelsConfig(),
        PrepareLabelsInput(regions=_regions(raster=raster, regions=[kept])),
    )
    assert prepared.regions.raster == raster
    assert prepared.regions.source.artifact_id == ROOT_ID

    post = await PostprocessTiffRegionsNode(None).run(
        context,
        PostprocessRegionsConfig(
            preset="custom",
            min_score=0.5,
            drop_large_outliers=False,
            resolve_overlaps=False,
            join_baselines=False,
            drop_small_noise=False,
            polygon_shape="keep_original",
        ),
        PostprocessRegionsInput(
            regions=_regions(raster=raster, regions=[kept, dropped])
        ),
    )
    assert post.regions.raster == raster
    assert post.dropped.raster == raster
    assert [item.score for item in post.regions.regions] == [0.92]
    assert [item.score for item in post.dropped.regions] == [0.1]

    node = FilterTiffJevNode(None)

    async def classify(
        self: FilterTiffJevNode,
        context: NodeExecutionContext,
        config: FilterTiffJevConfig,
        detected: TiffTextRegions,
    ) -> list[_JevVerdict]:
        del self, context, config
        assert detected.raster == raster
        return [
            _JevVerdict(
                is_text=0.95,
                predicted_kind="settlement_or_place_name",
                probabilities={
                    "settlement_or_place_name": 0.8,
                    "other_text": 0.1,
                    "trees_or_vegetation": 0.05,
                    "other_symbol_or_artifact": 0.05,
                },
            )
        ]

    node._classify = classify.__get__(  # pyright: ignore[reportPrivateUsage, reportAttributeAccessIssue]
        node, FilterTiffJevNode
    )
    filtered = await node.run(
        context,
        FilterTiffJevConfig(),
        FilterTiffJevInput(regions=_regions(raster=raster, regions=[kept])),
    )
    assert filtered.regions.raster == raster
    assert len(filtered.regions.regions) == 1

    recognized = TiffRecognizedText(
        source=_tiff(),
        raster=raster,
        window=_window(),
        regions=[
            TiffRecognizedRegion(
                polygon=kept.polygon,
                text="Минск",
                score=0.92,
                reading=TextReading(text="Минск", confidence=0.9, model="test"),
            )
        ],
    )
    readings = await FilterReadingsNode().run(
        context,
        FilterReadingsConfig(),
        FilterReadingsInput(text=recognized),
    )
    assert readings.text.raster == raster
    assert readings.text.regions[0].reading is not None

    latin = await TransliterateCyrillicTextNode().run(
        context,
        NoConfig(),
        TransliterateTextInput(
            recognized=recognized.model_copy(
                update={
                    "regions": [
                        TiffRecognizedRegion(
                            polygon=kept.polygon,
                            text="Бѣлыничи",
                            score=0.92,
                            reading=TextReading(
                                text="Бѣлыничи", confidence=0.9, model="test"
                            ),
                        )
                    ]
                }
            )
        ),
    )
    assert latin.recognized is not None
    assert latin.recognized.raster == raster
    assert latin.recognized.regions[0].reading is not None
    assert latin.recognized.regions[0].reading.text == "Belynichi"


async def test_explicit_window_reuses_provider_cache_and_preserves_legacy_output() -> (
    None
):
    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        assert (artifact_id, page) == (VIRTUAL_ID, 2)
        return _page(artifact_id, page=page, source_ref=_tiff())

    detector = _Detector()
    expected = _window(page=2, col=10, row=20)
    value = VirtualRaster.model_validate(
        {
            "source": _tiff(),
            "steps": [{"transform_id": "image.grayscale"}],
            "window": expected.model_dump(),
        }
    )
    node = DetectWindowNode(
        open_page,
        AsyncMock(return_value=value),
        cache=ProviderCache(InMemoryCacheStore()),
    )
    inputs = DetectWindowInput(
        window=_raster(),
        detector=detector,
    )
    config = DetectInWindowsConfig(strategy="Single crop")

    first = await node.run(_context(), config, inputs)
    context = _context()
    repeated = await node.run(context, config, inputs)

    assert first == repeated
    assert repeated.regions.source == _tiff() and repeated.regions.raster == _raster()
    assert repeated.regions.window == expected
    assert repeated.regions.regions[0].polygon[0] == (12, 22)
    assert detector.calls == 1
    assert context.output_metadata["tiff_cache_hits"] == 1
