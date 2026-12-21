"""Detect or subdivide an explicit TIFF window."""

from typing import final, override

from pydantic import Field

from grafy_core.artifacts import NodeInput, NodeOutput
from grafy_core.contracts.ocr import TiffPage, TiffPageOpener, TextBoxDetector
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.plugins import NodeCachePolicy
from grafy_core.providers.cache import ProviderCache
from grafy_core.raster.windows import TiffWindow

from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.text_regions import (
    DetectInWindowsConfig,
    DetectTextOutput,
    TiffPixelWindow,
    TiffTextRegions,
)
from grafy_plugin_map_toponyms.tiff_scan import Window, detect_area
from grafy_plugin_map_toponyms.window_grid import WindowGridConfig, split_windows


async def _open_window(
    open_page: TiffPageOpener | None, context: NodeExecutionContext, value: TiffWindow
) -> tuple[TiffPage, Window]:
    if open_page is None:
        raise UserFacingNodeError("TIFF window reading is unavailable")
    ref = value.raster or value.source
    w = value.window
    page = await open_page(context.workspace_id, ref.artifact_id, page=w.page)
    value.validate_page(
        width=page.width, height=page.height, source_ref=page.source_ref
    )
    return page, Window(w.col, w.row, w.width, w.height)


class DetectWindowInput(NodeInput):
    window: TiffWindow = Field(title="TIFF window")
    detector: TextBoxDetector = Field(title="Detector")


@MAP_TOPONYMS.node(
    operator_id="ocr.detect_tiff_text",
    version=2,
    title="Detect text",
    factory=lambda context: DetectWindowNode(
        context.open_tiff_page,
        cache=context.provider_cache,
        cache_ttl_seconds=context.provider_cache_ttl_seconds,
    ),
)
@final
class DetectWindowNode(
    Node[DetectInWindowsConfig, DetectWindowInput, DetectTextOutput]
):
    """Scan the TIFF page and window selected upstream."""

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
        inputs: DetectWindowInput,
        /,
    ) -> DetectTextOutput:
        value = inputs.window
        page, area = await _open_window(self._open_page, context, value)
        regions = await detect_area(
            context,
            page,
            inputs.detector,
            area,
            single=config.strategy == "Single crop",
            cache=self._cache,
            cache_ttl_seconds=self._cache_ttl_seconds,
        )
        return DetectTextOutput(
            regions=TiffTextRegions(
                source=value.source,
                raster=value.raster,
                window=TiffPixelWindow.model_validate(value.window.model_dump()),
                regions=regions,
            )
        )


class SplitWindowInput(NodeInput):
    window: TiffWindow = Field(title="TIFF window")


class SplitWindowOutput(NodeOutput):
    windows: list[TiffWindow] = Field(title="TIFF windows")


@MAP_TOPONYMS.node(
    operator_id="ocr.split_tiff_windows",
    version=2,
    title="Split TIFF into windows",
    cache_policy=NodeCachePolicy.EXACT,
    factory=lambda context: SplitWindowNode(context.open_tiff_page),
)
@final
class SplitWindowNode(Node[WindowGridConfig, SplitWindowInput, SplitWindowOutput]):
    """Divide the selected area into page-aligned windows for mapped OCR."""

    def __init__(self, open_page: TiffPageOpener | None) -> None:
        self._open_page = open_page

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: WindowGridConfig,
        inputs: SplitWindowInput,
        /,
    ) -> SplitWindowOutput:
        value = inputs.window
        page, area = await _open_window(self._open_page, context, value)
        windows = await split_windows(context, page, area, config)
        return SplitWindowOutput(
            windows=[
                TiffWindow(source=value.source, raster=value.raster, window=window)
                for window in windows
            ]
        )
