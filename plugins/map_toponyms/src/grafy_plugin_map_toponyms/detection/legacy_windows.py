"""Unlisted v1 operators for saved graphs that use TIFF windows."""

from typing import Literal, final, override

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.ocr import TextBoxDetector, TiffPage, TiffPageOpener
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.nodes.config_ui import field_ui, when_field_eq
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.nodes.ports import Ref
from grafy_core.providers.cache import ProviderCache
from grafy_core.raster.transforms import VIRTUAL_RASTER, VirtualRaster
from pydantic import Field

from grafy_plugin_map_toponyms.contracts import TiffPixelWindow, TiffTextRegions
from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.detection.detect_io import (
    DetectInWindowsConfig,
    DetectTextOutput,
)
from grafy_plugin_map_toponyms.detection.tiff_scan import detect_area
from grafy_plugin_map_toponyms.detection.window_grid import (
    DEFAULT_SPLIT_EDGE,
    WindowGridConfig,
    split_windows,
)
from grafy_plugin_map_toponyms.detection.window_types import Window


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


def _source_and_raster(
    tiff_input: Ref[TiffFile] | Ref[VirtualRaster], page: TiffPage
) -> tuple[Ref[TiffFile], Ref[VirtualRaster] | None]:
    if tiff_input.key() != VIRTUAL_RASTER.key:
        return Ref[TiffFile].model_validate(tiff_input.model_dump()), None
    if page.source_ref is None:
        raise UserFacingNodeError(
            "Virtual raster did not expose its underlying source TIFF reference"
        )
    return (
        Ref[TiffFile].model_validate(page.source_ref.model_dump()),
        Ref[VirtualRaster].model_validate(tiff_input.model_dump()),
    )


class DetectTextInput(NodeInput):
    tiff: Ref[TiffFile] | Ref[VirtualRaster] = Field(title="TIFF")
    detector: TextBoxDetector = Field(title="Detector")


@MAP_TOPONYMS.node(
    operator_id="ocr.detect_tiff_text",
    version=1,
    listed=False,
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
            cache=self._cache,
            cache_ttl_seconds=self._cache_ttl_seconds,
        )
        source_ref, raster_ref = _source_and_raster(inputs.tiff, page)
        return DetectTextOutput(
            regions=TiffTextRegions(
                source=source_ref,
                raster=raster_ref,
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


class DetectInWindowsInput(NodeInput):
    reference: TiffTextRegions = Field(
        title="Reference regions",
        description="Provides the source TIFF and pixel window to scan.",
    )
    detector: TextBoxDetector = Field(title="Detector")


class DetectInWindowsOutput(NodeOutput):
    regions: TiffTextRegions = Field(title="Text regions")


@MAP_TOPONYMS.node(
    operator_id="ocr.detect_tiff_text_in_windows",
    version=1,
    listed=False,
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
        scan_ref = inputs.reference.raster or inputs.reference.source
        page = await self._open_page(
            context.workspace_id, scan_ref.artifact_id, page=w.page
        )
        regions = await detect_area(
            context,
            page,
            inputs.detector,
            Window(w.col, w.row, w.width, w.height),
            single=config.strategy == "Single crop",
            cache=self._cache,
            cache_ttl_seconds=self._cache_ttl_seconds,
        )
        return DetectInWindowsOutput(
            regions=TiffTextRegions(
                source=inputs.reference.source,
                raster=inputs.reference.raster,
                window=w,
                regions=regions,
            )
        )


class SplitTiffWindowsConfig(WindowGridConfig):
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
        default=DEFAULT_SPLIT_EDGE,
        gt=0,
        title="Area width in pixels",
        json_schema_extra=field_ui(
            visible_when=when_field_eq("scope", "Selected area")
        ),
    )
    height: int = Field(
        default=DEFAULT_SPLIT_EDGE,
        gt=0,
        title="Area height in pixels",
        json_schema_extra=field_ui(
            visible_when=when_field_eq("scope", "Selected area")
        ),
    )


class SplitTiffWindowsInput(NodeInput):
    tiff: Ref[TiffFile] | Ref[VirtualRaster] = Field(title="TIFF")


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
    listed=False,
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

        source_ref, raster_ref = _source_and_raster(inputs.tiff, page)
        windows = await split_windows(context, page, area, config)
        return SplitTiffWindowsOutput(
            windows=[
                TiffTextRegions(
                    source=source_ref,
                    raster=raster_ref,
                    window=TiffPixelWindow.model_validate(window.model_dump()),
                    regions=[],
                )
                for window in windows
            ]
        )
