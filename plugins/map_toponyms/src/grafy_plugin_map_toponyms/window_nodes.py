"""Detect or subdivide a TIFF window or the first page of a scan."""

from typing import final, override

from pydantic import Field

from grafy_core.artifacts import NodeInput, NodeOutput
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.ocr import TiffPage, TiffPageOpener, TextBoxDetector
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.nodes.ports import Ref
from grafy_core.plugins import NodeCachePolicy
from grafy_core.providers.cache import ProviderCache
from grafy_core.raster.transforms import VirtualRaster
from grafy_core.raster.window_inputs import ArtifactValueResolver, open_tiff_area
from grafy_core.raster.windows import TiffPixelWindow, TiffWindow

from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.text_regions import (
    DetectInWindowsConfig,
    DetectTextOutput,
    TiffPixelWindow as TextPixelWindow,
    TiffTextRegions,
)
from grafy_plugin_map_toponyms.tiff_scan import Window, detect_area
from grafy_plugin_map_toponyms.window_grid import WindowGridConfig, split_windows


async def _resolve_window_input(
    open_page: TiffPageOpener | None,
    resolve_artifact: ArtifactValueResolver | None,
    context: NodeExecutionContext,
    input_ref: Ref[TiffWindow] | Ref[TiffFile] | Ref[VirtualRaster],
) -> tuple[TiffPage, Window, Ref[TiffFile], Ref[VirtualRaster] | None, TiffPixelWindow]:
    page, value = await open_tiff_area(open_page, resolve_artifact, context, input_ref)
    w = value.window
    return page, Window(w.col, w.row, w.width, w.height), value.source, value.raster, w


class DetectWindowInput(NodeInput):
    window: Ref[TiffWindow] | Ref[TiffFile] | Ref[VirtualRaster] = Field(
        title="TIFF or window"
    )
    detector: TextBoxDetector = Field(title="Detector")


@MAP_TOPONYMS.node(
    operator_id="ocr.detect_tiff_text",
    version=2,
    title="Detect text",
    factory=lambda context: DetectWindowNode(
        context.open_tiff_page,
        context.values.resolve if context.values is not None else None,
        cache=context.provider_cache,
        cache_ttl_seconds=context.provider_cache_ttl_seconds,
    ),
)
@final
class DetectWindowNode(
    Node[DetectInWindowsConfig, DetectWindowInput, DetectTextOutput]
):
    """Scan a selected window or the first page of a TIFF or virtual raster."""

    def __init__(
        self,
        open_page: TiffPageOpener | None,
        resolve_artifact: ArtifactValueResolver | None = None,
        *,
        cache: ProviderCache | None = None,
        cache_ttl_seconds: int = 30 * 24 * 60 * 60,
    ) -> None:
        self._open_page = open_page
        self._resolve_artifact = resolve_artifact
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
        page, area, source, raster, window = await _resolve_window_input(
            self._open_page, self._resolve_artifact, context, inputs.window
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
        return DetectTextOutput(
            regions=TiffTextRegions(
                source=source,
                raster=raster,
                window=TextPixelWindow.model_validate(window.model_dump()),
                regions=regions,
            )
        )


class SplitWindowInput(NodeInput):
    window: Ref[TiffWindow] | Ref[TiffFile] | Ref[VirtualRaster] = Field(
        title="TIFF or window"
    )


class SplitWindowOutput(NodeOutput):
    windows: list[TiffWindow] = Field(title="TIFF windows")


@MAP_TOPONYMS.node(
    operator_id="ocr.split_tiff_windows",
    version=2,
    title="Split TIFF into windows",
    cache_policy=NodeCachePolicy.EXACT,
    factory=lambda context: SplitWindowNode(
        context.open_tiff_page,
        context.values.resolve if context.values is not None else None,
    ),
)
@final
class SplitWindowNode(Node[WindowGridConfig, SplitWindowInput, SplitWindowOutput]):
    """Divide a window or the first page of a scan into windows for mapped OCR."""

    def __init__(
        self,
        open_page: TiffPageOpener | None,
        resolve_artifact: ArtifactValueResolver | None = None,
    ) -> None:
        self._open_page = open_page
        self._resolve_artifact = resolve_artifact

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: WindowGridConfig,
        inputs: SplitWindowInput,
        /,
    ) -> SplitWindowOutput:
        page, area, source, raster, _ = await _resolve_window_input(
            self._open_page, self._resolve_artifact, context, inputs.window
        )
        windows = await split_windows(context, page, area, config)
        return SplitWindowOutput(
            windows=[
                TiffWindow(source=source, raster=raster, window=window)
                for window in windows
            ]
        )
