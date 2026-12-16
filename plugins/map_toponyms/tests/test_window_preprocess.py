"""Tests for lazy TIFF-window preprocessing and its detector cache key."""

from __future__ import annotations

from io import BytesIO
from uuid import UUID, uuid4

import pytest
from grafy_core.contracts.ocr import (
    ServiceCacheIdentity,
    TextBoxDetector,
    TextRegion,
    TiffPage,
)
from grafy_core.documents import RasterImage, TiffFile
from grafy_core.node_context import NodeExecutionContext, UserFacingNodeError
from grafy_core.node_ports import Ref
from grafy_core.provider_cache import InMemoryCacheStore, ProviderCache
from grafy_plugin_map_toponyms.text_regions import (
    DetectInWindowsConfig,
    DetectInWindowsInput,
    DetectTextConfig,
    DetectTextInput,
    DetectTiffTextInWindowsNode,
    DetectTiffTextNode,
    PreviewTiffWindowConfig,
    PreviewTiffWindowInput,
    PreviewTiffWindowNode,
    TiffPixelWindow,
    TiffTextRegions,
)
from grafy_plugin_map_toponyms.tiff_scan import (
    Window,
    _detector_request,  # pyright: ignore[reportPrivateUsage]
    detect_area,
)
from grafy_plugin_map_toponyms.window_preprocess import (
    AutoContrastStep,
    ContrastStretchStep,
    GrayscaleStep,
    MedianDenoiseStep,
    NormalizeBackgroundStep,
    UnsharpMaskStep,
    WindowPreprocessPipeline,
    WindowPreprocessStep,
    WindowPreprocessorConfig,
    WindowPreprocessorInput,
    WindowPreprocessorNode,
    apply_window_preprocess,
)
from PIL import Image
from pydantic import ValidationError

_MAX_PIPELINE_STEPS = 16

SOURCE_REF = Ref[TiffFile](
    artifact_id=uuid4(),
    artifact_type="file.tiff",
    schema_version=1,
    content_hash="a" * 64,
)
_PAGE_SHA = "b" * 64


def _png_bytes(image: Image.Image) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _pattern_png(width: int, height: int) -> bytes:
    image = Image.new("RGB", (width, height))
    for y in range(height):
        for x in range(width):
            image.putpixel((x, y), (20 + x * 17, 40 + y * 19, 210 - x * 9))
    return _png_bytes(image)


def _context(node_id: str = "preprocess") -> NodeExecutionContext:
    return NodeExecutionContext(workspace_id=uuid4(), node_id=node_id)


def _rgb(image: Image.Image, x: int, y: int) -> tuple[int, int, int]:
    pixel = image.getpixel((x, y))
    if not isinstance(pixel, tuple) or len(pixel) < 3:
        raise AssertionError(f"expected an RGB pixel at {(x, y)}, got {pixel!r}")
    return int(pixel[0]), int(pixel[1]), int(pixel[2])


def _grayscale_pipeline(count: int) -> WindowPreprocessPipeline:
    steps: list[WindowPreprocessStep] = [GrayscaleStep() for _ in range(count)]
    return WindowPreprocessPipeline(steps=steps)


def _all_six_steps() -> list[WindowPreprocessStep]:
    return [
        GrayscaleStep(),
        NormalizeBackgroundStep(radius_px=3, target_background=220),
        ContrastStretchStep(black_point=20, white_point=200, gamma=0.6),
        AutoContrastStep(cutoff_percent=1.0),
        MedianDenoiseStep(size=3),
        UnsharpMaskStep(radius=1.0, percent=140, threshold=1),
    ]


class RecordingDetector(TextBoxDetector):
    def __init__(self) -> None:
        self.seen: list[bytes] = []

    def cache_identity(self) -> ServiceCacheIdentity:
        return ServiceCacheIdentity("test.window_preprocess", "1")

    async def detect(self, png: bytes, *, width: int, height: int) -> list[TextRegion]:
        assert width > 0 and height > 0
        self.seen.append(png)
        return []


class FixedCrop:
    def __init__(self, png: bytes, *, width: int, height: int, page: int) -> None:
        self.png = png
        self.width = width
        self.height = height
        self.page = page
        self.boxes: list[tuple[int, int, int, int]] = []

    async def read(self, *, col: int, row: int, width: int, height: int) -> bytes:
        self.boxes.append((col, row, width, height))
        return self.png

    async def open_page(
        self, workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id, artifact_id
        assert page == self.page
        return TiffPage(
            self.width,
            self.height,
            self.read,
            source_sha256=_PAGE_SHA,
            page=page,
        )


def _patch_preprocess(
    monkeypatch: pytest.MonkeyPatch,
) -> list[tuple[bytes, WindowPreprocessPipeline | None, int, int]]:
    calls: list[tuple[bytes, WindowPreprocessPipeline | None, int, int]] = []

    def spy(
        png: bytes,
        pipeline: WindowPreprocessPipeline | None,
        *,
        width: int,
        height: int,
    ) -> bytes:
        calls.append((png, pipeline, width, height))
        return apply_window_preprocess(png, pipeline, width=width, height=height)

    monkeypatch.setattr(
        "grafy_plugin_map_toponyms.tiff_scan.apply_window_preprocess",
        spy,
    )
    return calls


async def _run_preprocessor(
    config: WindowPreprocessorConfig,
    previous: WindowPreprocessPipeline | None = None,
) -> tuple[WindowPreprocessPipeline, NodeExecutionContext]:
    context = _context()
    output = await WindowPreprocessorNode().run(
        context,
        config,
        WindowPreprocessorInput(previous=previous),
    )
    return output.pipeline, context


@pytest.mark.asyncio
async def test_historical_engraving_preset_builds_the_fixed_pipeline() -> None:
    pipeline, context = await _run_preprocessor(
        WindowPreprocessorConfig(
            preset="historical_engraving",
            grayscale=False,
            normalize_background=False,
            contrast_stretch=False,
            background_radius_px=7,
            target_background=200,
            black_point=10,
            white_point=250,
            gamma=2.0,
            auto_contrast=True,
            cutoff_percent=9.0,
        )
    )

    assert pipeline.steps == [
        GrayscaleStep(),
        NormalizeBackgroundStep(radius_px=25, target_background=235),
        ContrastStretchStep(black_point=40, white_point=195, gamma=1.0),
    ]
    assert context.output_metadata["step_count"] == 3
    assert context.output_metadata["step_kinds"] == [
        "grayscale",
        "normalize_background",
        "contrast_stretch",
    ]


@pytest.mark.asyncio
async def test_auto_contrast_preset_is_a_single_fixed_step() -> None:
    pipeline, context = await _run_preprocessor(
        WindowPreprocessorConfig(
            preset="auto_contrast",
            grayscale=True,
            cutoff_percent=9.0,
            normalize_background=True,
        )
    )

    assert pipeline.steps == [AutoContrastStep(cutoff_percent=2.0)]
    assert context.output_metadata["step_count"] == 1
    assert context.output_metadata["step_kinds"] == ["autocontrast"]


@pytest.mark.asyncio
async def test_custom_preset_enables_every_stage_with_its_parameters() -> None:
    pipeline, context = await _run_preprocessor(
        WindowPreprocessorConfig(
            preset="custom",
            grayscale=True,
            normalize_background=True,
            background_radius_px=9,
            target_background=210,
            contrast_stretch=True,
            black_point=12,
            white_point=240,
            gamma=1.4,
            auto_contrast=True,
            cutoff_percent=4.5,
            median_denoise=True,
            median_size=5,
            unsharp_mask=True,
            unsharp_radius=2.5,
            unsharp_percent=180,
            unsharp_threshold=6,
        )
    )

    assert pipeline.steps == [
        GrayscaleStep(),
        NormalizeBackgroundStep(radius_px=9, target_background=210),
        ContrastStretchStep(black_point=12, white_point=240, gamma=1.4),
        AutoContrastStep(cutoff_percent=4.5),
        MedianDenoiseStep(size=5),
        UnsharpMaskStep(radius=2.5, percent=180, threshold=6),
    ]
    assert context.output_metadata["step_count"] == 6
    assert context.output_metadata["step_kinds"] == [
        "grayscale",
        "normalize_background",
        "contrast_stretch",
        "autocontrast",
        "median_denoise",
        "unsharp_mask",
    ]


@pytest.mark.asyncio
async def test_custom_preset_respects_a_subset_of_stage_switches() -> None:
    pipeline, context = await _run_preprocessor(
        WindowPreprocessorConfig(
            preset="custom",
            grayscale=False,
            normalize_background=False,
            contrast_stretch=False,
            auto_contrast=False,
            median_denoise=True,
            median_size=5,
            unsharp_mask=True,
            unsharp_radius=2.0,
            unsharp_percent=120,
            unsharp_threshold=8,
        )
    )

    assert pipeline.steps == [
        MedianDenoiseStep(size=5),
        UnsharpMaskStep(radius=2.0, percent=120, threshold=8),
    ]
    assert context.output_metadata["step_kinds"] == ["median_denoise", "unsharp_mask"]


@pytest.mark.asyncio
async def test_custom_preset_with_every_stage_off_is_an_empty_pipeline() -> None:
    pipeline, context = await _run_preprocessor(
        WindowPreprocessorConfig(
            preset="custom",
            grayscale=False,
            normalize_background=False,
            contrast_stretch=False,
            auto_contrast=False,
            median_denoise=False,
            unsharp_mask=False,
        )
    )

    assert pipeline.steps == []
    assert context.output_metadata["step_count"] == 0
    assert context.output_metadata["step_kinds"] == []


@pytest.mark.asyncio
async def test_previous_pipeline_is_concatenated_before_this_node() -> None:
    upstream = WindowPreprocessPipeline(
        steps=[
            UnsharpMaskStep(radius=2.5, percent=180, threshold=6),
            MedianDenoiseStep(size=5),
        ]
    )
    pipeline, context = await _run_preprocessor(
        WindowPreprocessorConfig(
            preset="custom",
            grayscale=True,
            normalize_background=False,
            contrast_stretch=True,
            black_point=15,
            white_point=230,
            gamma=1.25,
            auto_contrast=False,
            median_denoise=False,
            unsharp_mask=False,
        ),
        previous=upstream,
    )

    assert pipeline.steps == [
        UnsharpMaskStep(radius=2.5, percent=180, threshold=6),
        MedianDenoiseStep(size=5),
        GrayscaleStep(),
        ContrastStretchStep(black_point=15, white_point=230, gamma=1.25),
    ]
    assert context.output_metadata["step_count"] == 4
    assert context.output_metadata["step_kinds"] == [
        "unsharp_mask",
        "median_denoise",
        "grayscale",
        "contrast_stretch",
    ]

    empty_previous, _ = await _run_preprocessor(
        WindowPreprocessorConfig(preset="auto_contrast"),
        previous=WindowPreprocessPipeline(steps=[]),
    )
    no_previous, _ = await _run_preprocessor(
        WindowPreprocessorConfig(preset="auto_contrast"),
    )
    assert (
        empty_previous.steps
        == no_previous.steps
        == [AutoContrastStep(cutoff_percent=2.0)]
    )


@pytest.mark.asyncio
async def test_pipeline_longer_than_the_maximum_is_rejected() -> None:
    accepted, context = await _run_preprocessor(
        WindowPreprocessorConfig(preset="historical_engraving"),
        previous=_grayscale_pipeline(_MAX_PIPELINE_STEPS - 3),
    )
    assert len(accepted.steps) == _MAX_PIPELINE_STEPS
    assert context.output_metadata["step_count"] == _MAX_PIPELINE_STEPS
    step_kinds = context.output_metadata["step_kinds"]
    assert isinstance(step_kinds, list)
    assert step_kinds[-3:] == [
        "grayscale",
        "normalize_background",
        "contrast_stretch",
    ]

    rejected = _context()
    with pytest.raises(UserFacingNodeError, match=r"17 steps \(maximum is 16\)"):
        await WindowPreprocessorNode().run(
            rejected,
            WindowPreprocessorConfig(preset="historical_engraving"),
            WindowPreprocessorInput(
                previous=_grayscale_pipeline(_MAX_PIPELINE_STEPS - 2)
            ),
        )
    assert "step_count" not in rejected.output_metadata


@pytest.mark.parametrize(
    ("black_point", "white_point"),
    [(120, 120), (200, 80)],
)
def test_custom_contrast_stretch_rejects_inverted_points(
    black_point: int, white_point: int
) -> None:
    with pytest.raises(ValidationError, match="smaller than white"):
        WindowPreprocessorConfig(
            preset="custom",
            contrast_stretch=True,
            black_point=black_point,
            white_point=white_point,
        )
    with pytest.raises(ValidationError, match="smaller than white"):
        ContrastStretchStep(black_point=black_point, white_point=white_point)


@pytest.mark.parametrize(
    "pipeline",
    [None, WindowPreprocessPipeline(steps=[])],
)
def test_empty_pipeline_returns_the_original_bytes(
    pipeline: WindowPreprocessPipeline | None,
) -> None:
    original = b"raw-window-bytes-that-are-not-a-png"
    assert apply_window_preprocess(original, pipeline, width=4, height=3) == original


def test_rgba_transparency_composites_over_white_without_a_dark_halo() -> None:
    width, height = 12, 4
    image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    for y in range(height):
        for x in range(6):
            image.putpixel((x, y), (40, 80, 120, 255))
        image.putpixel((6, y), (0, 0, 0, 64))
    raw = _png_bytes(image)

    gray = apply_window_preprocess(
        raw,
        WindowPreprocessPipeline(steps=[GrayscaleStep()]),
        width=width,
        height=height,
    )
    with Image.open(BytesIO(gray)) as opened:
        assert opened.mode == "RGB"
        assert opened.size == (width, height)
        row = [_rgb(opened, x, 1) for x in range(width)]
    assert row[:6] == [(73, 73, 73)] * 6
    assert row[6] == (191, 191, 191)
    assert row[7:] == [(255, 255, 255)] * 5

    normalized = apply_window_preprocess(
        raw,
        WindowPreprocessPipeline(
            steps=[
                NormalizeBackgroundStep(radius_px=3, target_background=235),
            ]
        ),
        width=width,
        height=height,
    )
    with Image.open(BytesIO(normalized)) as opened:
        assert opened.mode == "RGB"
        assert opened.size == (width, height)
        fringe = _rgb(opened, 6, 1)
        assert min(fringe) >= 200
        for x in range(7, width):
            assert min(_rgb(opened, x, 1)) >= 230


def test_sixteen_bit_png_converts_to_8bit_rgb() -> None:
    image = Image.new("I;16", (2, 2))
    image.putpixel((0, 0), 0xAB00)
    image.putpixel((1, 0), 255)
    image.putpixel((0, 1), 65535)
    image.putpixel((1, 1), 256)
    raw = _png_bytes(image)

    converted = apply_window_preprocess(
        raw,
        WindowPreprocessPipeline(steps=[GrayscaleStep()]),
        width=2,
        height=2,
    )

    with Image.open(BytesIO(converted)) as opened:
        assert opened.mode == "RGB"
        assert opened.size == (2, 2)
        assert opened.format == "PNG"
        assert _rgb(opened, 0, 0) == (171, 171, 171)
        assert _rgb(opened, 1, 0) == (0, 0, 0)
        assert _rgb(opened, 0, 1) == (255, 255, 255)
        assert _rgb(opened, 1, 1) == (1, 1, 1)


def test_normalize_background_keeps_rgb_mode_and_size() -> None:
    width, height = 9, 7
    raw = _pattern_png(width, height)
    processed = apply_window_preprocess(
        raw,
        WindowPreprocessPipeline(
            steps=[NormalizeBackgroundStep(radius_px=3, target_background=220)]
        ),
        width=width,
        height=height,
    )

    with Image.open(BytesIO(processed)) as opened:
        assert opened.mode == "RGB"
        assert opened.size == (width, height)
        assert opened.format == "PNG"
        colored = False
        for y in range(height):
            for x in range(width):
                red, green, blue = _rgb(opened, x, y)
                if red != green or green != blue:
                    colored = True
    assert colored


def test_all_six_steps_keep_the_window_geometry() -> None:
    width, height = 9, 7
    raw = _pattern_png(width, height)
    processed = apply_window_preprocess(
        raw,
        WindowPreprocessPipeline(steps=_all_six_steps()),
        width=width,
        height=height,
    )

    assert processed.startswith(b"\x89PNG\r\n\x1a\n")
    assert processed != raw
    with Image.open(BytesIO(processed)) as opened:
        assert opened.format == "PNG"
        assert opened.size == (width, height)


def test_dimension_mismatch_and_malformed_png_are_user_facing() -> None:
    pipeline = WindowPreprocessPipeline(steps=[GrayscaleStep()])
    raw = _pattern_png(3, 2)

    with pytest.raises(UserFacingNodeError, match="dimensions"):
        apply_window_preprocess(raw, pipeline, width=4, height=2)
    with pytest.raises(UserFacingNodeError, match="dimensions"):
        apply_window_preprocess(raw, pipeline, width=3, height=3)
    with pytest.raises(UserFacingNodeError, match="malformed PNG"):
        apply_window_preprocess(b"not-a-png", pipeline, width=3, height=2)
    with pytest.raises(UserFacingNodeError, match="malformed PNG"):
        apply_window_preprocess(
            b"\x89PNG\r\n\x1a\ntruncated", pipeline, width=3, height=2
        )


def _preview_page(png: bytes, *, width: int, height: int) -> FixedCrop:
    return FixedCrop(png, width=width, height=height, page=0)


async def _raster_bytes(image: RasterImage) -> bytes:
    return await image.read(max_bytes=1_000_000)


@pytest.mark.parametrize(
    "preprocessor",
    [None, WindowPreprocessPipeline(steps=[])],
)
@pytest.mark.asyncio
async def test_preview_without_preprocessor_returns_the_raw_crop(
    preprocessor: WindowPreprocessPipeline | None,
) -> None:
    width, height = 8, 6
    raw = _pattern_png(width, height)
    crop = _preview_page(raw, width=30, height=20)
    context = _context("preview")

    output = await PreviewTiffWindowNode(crop.open_page).run(
        context,
        PreviewTiffWindowConfig(page=0, col=4, row=5, width=width, height=height),
        PreviewTiffWindowInput(tiff=SOURCE_REF, preprocessor=preprocessor),
    )

    original = await _raster_bytes(output.original)
    processed = await _raster_bytes(output.processed)
    assert crop.boxes == [(4, 5, width, height)]
    assert original == raw
    assert processed == original
    assert output.original.content_type == "image/png"
    assert output.processed.content_type == "image/png"
    assert context.output_metadata["preprocessed"] is False
    with Image.open(BytesIO(original)) as image:
        assert image.size == (width, height)
    with Image.open(BytesIO(processed)) as image:
        assert image.size == (width, height)


@pytest.mark.asyncio
async def test_preview_with_preprocessor_returns_a_changed_png() -> None:
    width, height = 8, 6
    raw = _pattern_png(width, height)
    pipeline = WindowPreprocessPipeline(steps=[GrayscaleStep()])
    crop = _preview_page(raw, width=30, height=20)
    context = _context("preview")

    output = await PreviewTiffWindowNode(crop.open_page).run(
        context,
        PreviewTiffWindowConfig(page=0, col=4, row=5, width=width, height=height),
        PreviewTiffWindowInput(tiff=SOURCE_REF, preprocessor=pipeline),
    )

    original = await _raster_bytes(output.original)
    processed = await _raster_bytes(output.processed)
    assert original == raw
    assert processed != original
    assert processed == apply_window_preprocess(
        raw, pipeline, width=width, height=height
    )
    assert context.output_metadata["preprocessed"] is True
    with Image.open(BytesIO(processed)) as image:
        assert image.format == "PNG"
        assert image.size == (width, height)


@pytest.mark.parametrize(
    ("col", "row", "width", "height"),
    [(15, 0, 10, 10), (0, 15, 10, 10)],
)
@pytest.mark.asyncio
async def test_preview_rejects_a_window_outside_the_page(
    col: int, row: int, width: int, height: int
) -> None:
    crop = _preview_page(_pattern_png(4, 4), width=20, height=20)

    with pytest.raises(UserFacingNodeError, match="extends beyond the TIFF page"):
        await PreviewTiffWindowNode(crop.open_page).run(
            _context("preview"),
            PreviewTiffWindowConfig(
                page=0, col=col, row=row, width=width, height=height
            ),
            PreviewTiffWindowInput(tiff=SOURCE_REF),
        )
    assert crop.boxes == []


@pytest.mark.parametrize(
    ("width", "height"),
    [(1001, 1000), (1000, 1001), (2000, 501)],
)
def test_preview_config_rejects_more_than_one_million_pixels(
    width: int, height: int
) -> None:
    with pytest.raises(ValidationError, match="1,000,000"):
        PreviewTiffWindowConfig(width=width, height=height)


def test_preview_config_accepts_one_million_pixels() -> None:
    PreviewTiffWindowConfig(width=1000, height=1000)
    PreviewTiffWindowConfig(width=2000, height=500)


def test_detector_request_omits_preprocess_unless_steps_exist() -> None:
    page = TiffPage(24, 16, _unused_read, source_sha256=_PAGE_SHA, page=3)
    window = Window(1, 2, 8, 6)
    identity = ServiceCacheIdentity("test.window_preprocess", "1")
    empty = WindowPreprocessPipeline(steps=[])

    without = _detector_request(page, window, identity, preprocessor=None)
    vacant = _detector_request(page, window, identity, preprocessor=empty)
    assert without == vacant
    assert isinstance(without, dict)
    assert "preprocess" not in without

    pipeline = WindowPreprocessPipeline(
        steps=[GrayscaleStep(), AutoContrastStep(cutoff_percent=2.0)]
    )
    with_steps = _detector_request(page, window, identity, preprocessor=pipeline)
    assert isinstance(with_steps, dict)
    assert with_steps["preprocess"] == {
        "version": 1,
        "steps": [
            {"kind": "grayscale"},
            {"kind": "autocontrast", "cutoff_percent": 2.0},
        ],
    }
    remainder = {key: value for key, value in with_steps.items() if key != "preprocess"}
    assert remainder == without


async def _unused_read(*, col: int, row: int, width: int, height: int) -> bytes:
    raise AssertionError(f"unexpected read {(col, row, width, height)}")


@pytest.mark.asyncio
async def test_preprocess_splits_provider_cache_entries_from_raw_scans() -> None:
    width, height = 8, 6
    raw = _pattern_png(width, height)
    pipeline = WindowPreprocessPipeline(
        steps=[GrayscaleStep(), ContrastStretchStep(gamma=0.7)]
    )
    page = TiffPage(width, height, _returning(raw), source_sha256=_PAGE_SHA, page=0)
    area = Window(0, 0, width, height)
    cache = ProviderCache(InMemoryCacheStore())
    workspace_id = uuid4()
    detector = RecordingDetector()

    async def scan(
        preprocessor: WindowPreprocessPipeline | None,
    ) -> NodeExecutionContext:
        context = NodeExecutionContext(workspace_id=workspace_id, node_id="detect")
        await detect_area(
            context,
            page,
            detector,
            area,
            single=True,
            preprocessor=preprocessor,
            cache=cache,
        )
        return context

    first = await scan(None)
    assert detector.seen == [raw]
    assert first.output_metadata["tiff_cache_hits"] == 0

    empty = await scan(WindowPreprocessPipeline(steps=[]))
    assert detector.seen == [raw]
    assert empty.output_metadata["tiff_cache_hits"] == 1

    processed = apply_window_preprocess(raw, pipeline, width=width, height=height)
    miss = await scan(pipeline)
    assert detector.seen == [raw, processed]
    assert processed != raw
    assert miss.output_metadata["tiff_cache_hits"] == 0
    with Image.open(BytesIO(processed)) as image:
        assert image.format == "PNG"
        assert image.size == (width, height)

    hit = await scan(pipeline)
    assert detector.seen == [raw, processed]
    assert hit.output_metadata["tiff_cache_hits"] == 1

    raw_again = await scan(None)
    assert detector.seen == [raw, processed]
    assert raw_again.output_metadata["tiff_cache_hits"] == 1


def _returning(png: bytes):
    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        del col, row, width, height
        return png

    return read


@pytest.mark.asyncio
async def test_fully_transparent_window_skips_preprocess_and_detection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _patch_preprocess(monkeypatch)
    pipeline = WindowPreprocessPipeline(steps=[GrayscaleStep()])
    width, height = 8, 6
    mode = {"transparent": True}
    reads: list[tuple[int, int, int, int]] = []

    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        reads.append((col, row, width, height))
        if mode["transparent"]:
            return _png_bytes(Image.new("RGBA", (width, height), (0, 0, 0, 0)))
        return _pattern_png(width, height)

    page = TiffPage(width, height, read, source_sha256=_PAGE_SHA, page=0)
    area = Window(0, 0, width, height)
    detector = RecordingDetector()
    context = _context("detect")

    regions = await detect_area(
        context,
        page,
        detector,
        area,
        single=True,
        preprocessor=pipeline,
    )
    assert regions == []
    assert reads == [(0, 0, width, height)]
    assert calls == []
    assert detector.seen == []

    mode["transparent"] = False
    opaque = await detect_area(
        _context("detect"),
        page,
        detector,
        area,
        single=True,
        preprocessor=pipeline,
    )
    raw = _pattern_png(width, height)
    processed = apply_window_preprocess(raw, pipeline, width=width, height=height)
    assert opaque == []
    assert calls == [(raw, pipeline, width, height)]
    assert detector.seen == [processed]
    assert processed != raw


@pytest.mark.asyncio
async def test_detect_nodes_forward_preprocessor_into_the_scan(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    width, height = 8, 6
    raw = _pattern_png(width, height)
    pipeline = WindowPreprocessPipeline(
        steps=[GrayscaleStep(), AutoContrastStep(cutoff_percent=2.0)]
    )
    processed = apply_window_preprocess(raw, pipeline, width=width, height=height)
    crop = FixedCrop(raw, width=40, height=30, page=0)
    calls = _patch_preprocess(monkeypatch)
    workspace_id = uuid4()
    config = DetectTextConfig(
        scope="Selected area",
        strategy="Single crop",
        page=0,
        col=4,
        row=5,
        width=width,
        height=height,
    )
    reference = TiffTextRegions(
        source=SOURCE_REF,
        window=TiffPixelWindow(page=0, col=4, row=5, width=width, height=height),
        regions=[],
    )

    async def run_page(
        detector: RecordingDetector,
        preprocessor: WindowPreprocessPipeline | None,
    ) -> None:
        await DetectTiffTextNode(crop.open_page).run(
            NodeExecutionContext(workspace_id=workspace_id, node_id="detect-page"),
            config,
            DetectTextInput(
                tiff=SOURCE_REF,
                detector=detector,
                preprocessor=preprocessor,
            ),
        )

    async def run_windows(
        detector: RecordingDetector,
        preprocessor: WindowPreprocessPipeline | None,
    ) -> None:
        await DetectTiffTextInWindowsNode(crop.open_page).run(
            NodeExecutionContext(workspace_id=workspace_id, node_id="detect-windows"),
            DetectInWindowsConfig(strategy="Single crop"),
            DetectInWindowsInput(
                reference=reference,
                detector=detector,
                preprocessor=preprocessor,
            ),
        )

    for run in (run_page, run_windows):
        detector = RecordingDetector()
        calls.clear()
        await run(detector, None)
        assert calls == []
        assert detector.seen == [raw]

        detector.seen.clear()
        await run(detector, pipeline)
        assert calls == [(raw, pipeline, width, height)]
        assert detector.seen == [processed]
        assert processed != raw

    assert crop.boxes == [(4, 5, width, height)] * 4
