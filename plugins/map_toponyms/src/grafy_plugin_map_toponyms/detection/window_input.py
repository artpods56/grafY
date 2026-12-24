from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.ocr import TiffPage, TiffPageOpener
from grafy_core.nodes import NodeExecutionContext
from grafy_core.nodes.ports import Ref
from grafy_core.raster.transforms import VirtualRaster
from grafy_core.raster.window_inputs import ArtifactValueResolver, open_tiff_area
from grafy_core.raster.windows import TiffPixelWindow

from grafy_plugin_map_toponyms.detection.tiff_scan import Window

__all__ = ["_resolve_window_input"]


async def _resolve_window_input(
    open_page: TiffPageOpener | None,
    resolve_artifact: ArtifactValueResolver | None,
    context: NodeExecutionContext,
    input_ref: Ref[TiffFile] | Ref[VirtualRaster],
) -> tuple[TiffPage, Window, VirtualRaster, TiffPixelWindow]:
    page, value, w = await open_tiff_area(
        open_page, resolve_artifact, context, input_ref
    )
    return page, Window(w.col, w.row, w.width, w.height), value, w
