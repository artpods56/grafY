from typing import final, override

from grafy_core.artifacts import NodeInput, NodeOutput
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.ocr import TiffPageOpener
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.nodes.ports import Ref
from grafy_core.plugins import NodeCachePolicy
from grafy_core.raster.transforms import VirtualRaster
from grafy_core.raster.window_inputs import ArtifactValueResolver
from pydantic import Field

from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.detection.window_grid import (
    WindowGridConfig,
    split_windows,
)
from grafy_plugin_map_toponyms.detection.window_input import _resolve_window_input  # pyright: ignore[reportPrivateUsage]


class SplitWindowInput(NodeInput):
    window: Ref[TiffFile] | Ref[VirtualRaster] = Field(title="TIFF")


class SplitWindowOutput(NodeOutput):
    windows: list[VirtualRaster] = Field(title="TIFF windows")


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
        page, area, value, _ = await _resolve_window_input(
            self._open_page, self._resolve_artifact, context, inputs.window
        )
        windows = await split_windows(context, page, area, config)
        return SplitWindowOutput(
            windows=[value.model_copy(update={"window": window}) for window in windows]
        )
