"""Detect text in a selected area or page of a TIFF and place it on the source page."""

import asyncio
from io import BytesIO
from math import ceil, floor
from typing import Literal, Self, cast, final, override

from grafy_core.artifacts import (
    ArtifactPreviewKind,
    ArtifactReferenceContract,
    ArtifactTypeKey,
    ArtifactTypeSpec,
    JsonObject,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.config_ui import field_ui, when_field_eq
from grafy_core.contracts.ocr import TextBoxDetector, TextRegion, TiffPageOpener
from grafy_core.documents import RasterImage, TiffFile
from grafy_core.file_contracts import TIFF_FILE
from grafy_core.node_context import UserFacingNodeError
from grafy_core.node_ports import Ref
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.provider_cache import ProviderCache
from grafy_core.runtime.artifact_values import inline_model_artifact
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, model_validator

from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.tiff_scan import (
    CORE_EDGE,
    MAX_READS,
    Window,
    detect_area,
)
from grafy_plugin_map_toponyms.window_preprocess import (
    WindowPreprocessPipeline,
    apply_window_preprocess,
)


class TiffPixelWindow(BaseModel):
    page: int = Field(default=0, ge=0, title="TIFF page (zero-based)")
    col: int = Field(default=0, ge=0, title="Left pixel")
    row: int = Field(default=0, ge=0, title="Top pixel")
    width: int = Field(default=512, gt=0, title="Width in pixels")
    height: int = Field(default=512, gt=0, title="Height in pixels")


class DetectTextConfig(TiffPixelWindow, NodeConfig):
    col: int = Field(
        default=0,
        ge=0,
        title="Left pixel",
        json_schema_extra=field_ui(
            visible_when=when_field_eq("scope", "Selected area")
        ),
    )
    row: int = Field(
        default=0,
        ge=0,
        title="Top pixel",
        json_schema_extra=field_ui(
            visible_when=when_field_eq("scope", "Selected area")
        ),
    )
    width: int = Field(
        default=512,
        gt=0,
        title="Width in pixels",
        json_schema_extra=field_ui(
            visible_when=when_field_eq("scope", "Selected area")
        ),
    )
    height: int = Field(
        default=512,
        gt=0,
        title="Height in pixels",
        json_schema_extra=field_ui(
            visible_when=when_field_eq("scope", "Selected area")
        ),
    )
    scope: Literal["Selected area", "Whole TIFF page"] = Field(
        default="Selected area",
        title="Scan area",
        json_schema_extra=field_ui(widget="segmented"),
    )
    strategy: Literal["Automatic", "Single crop"] = Field(
        default="Automatic",
        title="Window strategy",
        json_schema_extra=field_ui(widget="segmented"),
    )


class TiffTextRegions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: Ref[TiffFile]
    window: TiffPixelWindow
    regions: list[TextRegion]


MAP_TOPONYMS.register(
    inline_model_artifact(
        ArtifactTypeSpec(
            key=ArtifactTypeKey("ocr.tiff_text_regions", 1),
            title="TIFF text regions",
            payload_schema=cast(JsonObject, TiffTextRegions.model_json_schema()),
            references=(
                ArtifactReferenceContract(
                    path=("source",), target=TIFF_FILE.key, shape="one"
                ),
            ),
            preview_kind=ArtifactPreviewKind.TIFF_TEXT,
        ),
        TiffTextRegions,
    )
)


class DetectTextInput(NodeInput):
    tiff: Ref[TiffFile] = Field(title="TIFF")
    detector: TextBoxDetector = Field(title="Detector")
    preprocessor: WindowPreprocessPipeline | None = Field(
        default=None,
        title="Preprocessor",
        description=(
            "Optional window preprocessing pipeline applied lazily to each "
            "window before detection."
        ),
    )


class DetectTextOutput(NodeOutput):
    regions: TiffTextRegions = Field(title="Text regions")


@MAP_TOPONYMS.node(
    operator_id="ocr.detect_tiff_text",
    version=1,
    title="Detect text in TIFF window",
    factory=lambda context: DetectTiffTextNode(
        context.open_tiff_page,
        cache=context.provider_cache,
        cache_ttl_seconds=context.provider_cache_ttl_seconds,
    ),
)
@final
class DetectTiffTextNode(Node[DetectTextConfig, DetectTextInput, DetectTextOutput]):
    """Detect text regions in a TIFF page."""

    def __init__(
        self,
        open_page: TiffPageOpener | None,
        *,
        cache: ProviderCache | None = None,
        cache_ttl_seconds: int = 30 * 24 * 60 * 60,
    ) -> None:
        self._open_page = open_page
        self._cache = cache
        self._cache_ttl_seconds = cache_ttl_seconds

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: DetectTextConfig,
        inputs: DetectTextInput,
        /,
    ) -> DetectTextOutput:
        if self._open_page is None:
            raise UserFacingNodeError("TIFF window reading is unavailable")
        page = await self._open_page(
            context.workspace_id, inputs.tiff.artifact_id, page=config.page
        )
        area = (
            Window(0, 0, page.width, page.height)
            if config.scope == "Whole TIFF page"
            else Window(config.col, config.row, config.width, config.height)
        )
        regions = await detect_area(
            context,
            page,
            inputs.detector,
            area,
            single=config.strategy == "Single crop",
            preprocessor=inputs.preprocessor,
            cache=self._cache,
            cache_ttl_seconds=self._cache_ttl_seconds,
        )
        return DetectTextOutput(
            regions=TiffTextRegions(
                source=inputs.tiff,
                window=TiffPixelWindow(
                    page=config.page,
                    col=area.col,
                    row=area.row,
                    width=area.width,
                    height=area.height,
                ),
                regions=regions,
            )
        )


class DetectInWindowsConfig(NodeConfig):
    strategy: Literal["Automatic", "Single crop"] = Field(
        default="Automatic",
        title="Window strategy",
        json_schema_extra=field_ui(widget="segmented"),
    )


class DetectInWindowsInput(NodeInput):
    reference: TiffTextRegions = Field(
        title="Reference regions",
        description="Provides the source TIFF and pixel window to scan.",
    )
    detector: TextBoxDetector = Field(title="Detector")
    preprocessor: WindowPreprocessPipeline | None = Field(
        default=None,
        title="Preprocessor",
        description=(
            "Optional window preprocessing pipeline applied lazily to each "
            "window before detection."
        ),
    )


class DetectInWindowsOutput(NodeOutput):
    regions: TiffTextRegions = Field(title="Text regions")


@MAP_TOPONYMS.node(
    operator_id="ocr.detect_tiff_text_in_windows",
    version=1,
    title="Detect text in reference windows",
    factory=lambda context: DetectTiffTextInWindowsNode(
        context.open_tiff_page,
        cache=context.provider_cache,
        cache_ttl_seconds=context.provider_cache_ttl_seconds,
    ),
)
@final
class DetectTiffTextInWindowsNode(
    Node[DetectInWindowsConfig, DetectInWindowsInput, DetectInWindowsOutput]
):
    """Scan the TIFF page and window supplied by the reference regions."""

    def __init__(
        self,
        open_page: TiffPageOpener | None,
        *,
        cache: ProviderCache | None = None,
        cache_ttl_seconds: int = 30 * 24 * 60 * 60,
    ) -> None:
        self._open_page = open_page
        self._cache = cache
        self._cache_ttl_seconds = cache_ttl_seconds

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: DetectInWindowsConfig,
        inputs: DetectInWindowsInput,
        /,
    ) -> DetectInWindowsOutput:
        if self._open_page is None:
            raise UserFacingNodeError("TIFF window reading is unavailable")
        w = inputs.reference.window
        page = await self._open_page(
            context.workspace_id, inputs.reference.source.artifact_id, page=w.page
        )
        regions = await detect_area(
            context,
            page,
            inputs.detector,
            Window(w.col, w.row, w.width, w.height),
            single=config.strategy == "Single crop",
            preprocessor=inputs.preprocessor,
            cache=self._cache,
            cache_ttl_seconds=self._cache_ttl_seconds,
        )
        return DetectInWindowsOutput(
            regions=TiffTextRegions(
                source=inputs.reference.source, window=w, regions=regions
            )
        )


_OVERVIEW_THUMBNAIL_EDGE = 1024
_DEFAULT_SPLIT_EDGE = 12_000


def _aligned_step(edge: int) -> int:
    return max(CORE_EDGE, (edge // CORE_EDGE) * CORE_EDGE)


def _grid_boundaries(start: int, end: int, step: int) -> list[tuple[int, int]]:
    """Split [start, end) along multiples of ``step`` so no slice crosses a step line."""
    spans: list[tuple[int, int]] = []
    cursor = start
    while cursor < end:
        next_stop = min(end, ((cursor // step) + 1) * step)
        spans.append((cursor, next_stop - cursor))
        cursor = next_stop
    return spans


def _alpha_overview(png: bytes) -> Image.Image | None:
    try:
        with Image.open(BytesIO(png)) as overview:
            if "A" not in overview.getbands():
                return None
            return overview.getchannel("A").copy()
    except OSError:
        return None


def _window_has_opaque_pixels(
    alpha: Image.Image,
    *,
    page_width: int,
    page_height: int,
    col: int,
    row: int,
    width: int,
    height: int,
) -> bool:
    thumb_width, thumb_height = alpha.size
    left = max(0, floor(col * thumb_width / page_width) - 1)
    top = max(0, floor(row * thumb_height / page_height) - 1)
    right = min(thumb_width, ceil((col + width) * thumb_width / page_width) + 1)
    bottom = min(thumb_height, ceil((row + height) * thumb_height / page_height) + 1)
    if right <= left or bottom <= top:
        return True
    extrema = alpha.crop((left, top, right, bottom)).getextrema()
    _, maximum = cast(tuple[int, int], extrema)
    return maximum > 0


class SplitTiffWindowsConfig(NodeConfig):
    page: int = Field(default=0, ge=0, title="TIFF page (zero-based)")
    scope: Literal["Whole TIFF page", "Selected area"] = Field(
        default="Whole TIFF page",
        title="Split area",
        json_schema_extra=field_ui(widget="segmented"),
    )
    col: int = Field(
        default=0,
        ge=0,
        title="Left pixel",
        json_schema_extra=field_ui(
            visible_when=when_field_eq("scope", "Selected area")
        ),
    )
    row: int = Field(
        default=0,
        ge=0,
        title="Top pixel",
        json_schema_extra=field_ui(
            visible_when=when_field_eq("scope", "Selected area")
        ),
    )
    width: int = Field(
        default=_DEFAULT_SPLIT_EDGE,
        gt=0,
        title="Area width in pixels",
        json_schema_extra=field_ui(
            visible_when=when_field_eq("scope", "Selected area")
        ),
    )
    height: int = Field(
        default=_DEFAULT_SPLIT_EDGE,
        gt=0,
        title="Area height in pixels",
        json_schema_extra=field_ui(
            visible_when=when_field_eq("scope", "Selected area")
        ),
    )
    tile_width: int = Field(
        default=_DEFAULT_SPLIT_EDGE,
        ge=CORE_EDGE,
        le=30_000,
        title="Window width in pixels",
        description=(
            "Snapped down to a multiple of 600 px so adjacent windows share "
            "detector seam context without duplicate labels."
        ),
    )
    tile_height: int = Field(
        default=_DEFAULT_SPLIT_EDGE,
        ge=CORE_EDGE,
        le=30_000,
        title="Window height in pixels",
        description=(
            "Snapped down to a multiple of 600 px so adjacent windows share "
            "detector seam context without duplicate labels."
        ),
    )
    skip_empty: bool = Field(
        default=True,
        title="Skip empty transparent windows",
        description=(
            "Inspect the page overview mask and drop windows whose pixels are "
            "completely transparent."
        ),
    )

    @model_validator(mode="after")
    def _within_detector_read_limit(self) -> Self:
        cols = _aligned_step(self.tile_width) // CORE_EDGE
        rows = _aligned_step(self.tile_height) // CORE_EDGE
        if cols * rows > MAX_READS:
            raise ValueError(
                f"Each split window would require up to {cols * rows} detector reads "
                f"(maximum is {MAX_READS}). Reduce window width or height."
            )
        return self


class SplitTiffWindowsInput(NodeInput):
    tiff: Ref[TiffFile] = Field(title="TIFF")


class SplitTiffWindowsOutput(NodeOutput):
    windows: list[TiffTextRegions] = Field(
        title="TIFF windows",
        description=(
            "Grid-aligned reference windows ready to map into Detect text in "
            "reference windows."
        ),
    )


@MAP_TOPONYMS.node(
    operator_id="ocr.split_tiff_windows",
    version=1,
    title="Split TIFF into windows",
    factory=lambda context: SplitTiffWindowsNode(context.open_tiff_page),
)
@final
class SplitTiffWindowsNode(
    Node[SplitTiffWindowsConfig, SplitTiffWindowsInput, SplitTiffWindowsOutput]
):
    """Split a large TIFF page into scan-sized reference windows for mapped OCR."""

    def __init__(self, open_page: TiffPageOpener | None) -> None:
        self._open_page = open_page

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: SplitTiffWindowsConfig,
        inputs: SplitTiffWindowsInput,
        /,
    ) -> SplitTiffWindowsOutput:
        if self._open_page is None:
            raise UserFacingNodeError("TIFF window reading is unavailable")
        page = await self._open_page(
            context.workspace_id, inputs.tiff.artifact_id, page=config.page
        )
        if config.scope == "Whole TIFF page":
            area = Window(0, 0, page.width, page.height)
        else:
            area = Window(config.col, config.row, config.width, config.height)
            if area.right > page.width or area.bottom > page.height:
                raise UserFacingNodeError("The selection extends beyond the TIFF page")

        step_x = _aligned_step(config.tile_width)
        step_y = _aligned_step(config.tile_height)
        col_spans = _grid_boundaries(area.col, area.right, step_x)
        row_spans = _grid_boundaries(area.row, area.bottom, step_y)

        alpha: Image.Image | None = None
        if config.skip_empty and page.read_thumbnail is not None:
            overview_png = await page.read_thumbnail(edge=_OVERVIEW_THUMBNAIL_EDGE)
            alpha = _alpha_overview(overview_png)

        total_windows = len(col_spans) * len(row_spans)
        windows: list[TiffTextRegions] = []
        skipped_empty = 0
        for row, height in row_spans:
            for col, width in col_spans:
                if alpha is not None and not _window_has_opaque_pixels(
                    alpha,
                    page_width=page.width,
                    page_height=page.height,
                    col=col,
                    row=row,
                    width=width,
                    height=height,
                ):
                    skipped_empty += 1
                    continue
                windows.append(
                    TiffTextRegions(
                        source=inputs.tiff,
                        window=TiffPixelWindow(
                            page=config.page,
                            col=col,
                            row=row,
                            width=width,
                            height=height,
                        ),
                        regions=[],
                    )
                )

        if not windows:
            raise UserFacingNodeError(
                "All windows in this area are empty in the TIFF transparency mask."
            )

        context.output_metadata["total_windows"] = total_windows
        context.output_metadata["kept_windows"] = len(windows)
        context.output_metadata["skipped_empty_windows"] = skipped_empty
        return SplitTiffWindowsOutput(windows=windows)


_PREVIEW_MAX_PIXELS = 1_000_000


class PreviewTiffWindowConfig(TiffPixelWindow, NodeConfig):
    width: int = Field(default=1000, gt=0, title="Width in pixels")
    height: int = Field(default=1000, gt=0, title="Height in pixels")

    @model_validator(mode="after")
    def _within_pixel_limit(self) -> Self:
        if self.width * self.height > _PREVIEW_MAX_PIXELS:
            raise ValueError(
                "Preview window supports at most 1,000,000 pixels (for example "
                "1000×1000). Select a smaller area."
            )
        return self


class PreviewTiffWindowInput(NodeInput):
    tiff: Ref[TiffFile] = Field(title="TIFF")
    preprocessor: WindowPreprocessPipeline | None = Field(
        default=None,
        title="Preprocessor",
        description=(
            "Optional window preprocessing pipeline to apply to the extracted crop."
        ),
    )


class PreviewTiffWindowOutput(NodeOutput):
    processed: RasterImage = Field(
        title="Processed window",
        description=(
            "TIFF crop after applying the preprocessing pipeline (or the raw "
            "crop when no preprocessor is connected)."
        ),
    )
    original: RasterImage = Field(
        title="Original window",
        description="Raw TIFF crop before preprocessing.",
    )


@MAP_TOPONYMS.node(
    operator_id="ocr.preview_tiff_window",
    version=1,
    title="Preview TIFF window",
    factory=lambda context: PreviewTiffWindowNode(context.open_tiff_page),
)
@final
class PreviewTiffWindowNode(
    Node[PreviewTiffWindowConfig, PreviewTiffWindowInput, PreviewTiffWindowOutput]
):
    """Extracts one bounded TIFF window and previews it before and after preprocessing."""

    def __init__(self, open_page: TiffPageOpener | None) -> None:
        self._open_page = open_page

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: PreviewTiffWindowConfig,
        inputs: PreviewTiffWindowInput,
        /,
    ) -> PreviewTiffWindowOutput:
        if self._open_page is None:
            raise UserFacingNodeError("TIFF window reading is unavailable")
        page = await self._open_page(
            context.workspace_id, inputs.tiff.artifact_id, page=config.page
        )
        if config.col + config.width > page.width or (
            config.row + config.height > page.height
        ):
            raise UserFacingNodeError("The selection extends beyond the TIFF page")
        raw_png = await page.read(
            col=config.col,
            row=config.row,
            width=config.width,
            height=config.height,
        )
        has_steps = inputs.preprocessor is not None and bool(inputs.preprocessor.steps)
        if has_steps:
            processed_png = await asyncio.to_thread(
                apply_window_preprocess,
                raw_png,
                inputs.preprocessor,
                width=config.width,
                height=config.height,
            )
        else:
            processed_png = raw_png
        stem = f"window-p{config.page}-{config.col}-{config.row}"
        context.output_metadata["window"] = {
            "page": config.page,
            "col": config.col,
            "row": config.row,
            "width": config.width,
            "height": config.height,
        }
        context.output_metadata["preprocessed"] = has_steps
        return PreviewTiffWindowOutput(
            processed=RasterImage.from_content(
                processed_png,
                content_type="image/png",
                filename=f"{stem}-processed.png",
            ),
            original=RasterImage.from_content(
                raw_png,
                content_type="image/png",
                filename=f"{stem}-original.png",
            ),
        )
