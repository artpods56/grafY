"""Resolve a scan or an explicit window in the root TIFF's coordinate system."""

from collections.abc import Awaitable, Callable
from uuid import UUID

from grafy_core.artifacts import ArtifactRef
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.files import TIFF_FILE
from grafy_core.contracts.ocr import TiffPage, TiffPageOpener
from grafy_core.nodes.context import NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.ports import Ref
from grafy_core.raster.transforms import VIRTUAL_RASTER, VirtualRaster
from grafy_core.raster.windows import TIFF_WINDOW, TiffPixelWindow, TiffWindow

type ArtifactValueResolver = Callable[[ArtifactRef, UUID], Awaitable[object]]


async def open_tiff_area(
    open_page: TiffPageOpener | None,
    resolve_artifact: ArtifactValueResolver | None,
    context: NodeExecutionContext,
    input_ref: ArtifactRef,
    *,
    page_number: int = 0,
) -> tuple[TiffPage, TiffWindow]:
    if open_page is None:
        raise UserFacingNodeError("TIFF window reading is unavailable")
    if input_ref.key() == TIFF_WINDOW.key:
        if resolve_artifact is None:
            raise UserFacingNodeError("TIFF window resolution is unavailable")
        value = await resolve_artifact(input_ref, context.workspace_id)
        if not isinstance(value, TiffWindow):
            raise UserFacingNodeError("Input artifact is not a TIFF window")
        ref = value.raster or value.source
        page = await open_page(
            context.workspace_id, ref.artifact_id, page=value.window.page
        )
        value.validate_page(
            width=page.width, height=page.height, source_ref=page.source_ref
        )
        return page, value

    page = await open_page(
        context.workspace_id, input_ref.artifact_id, page=page_number
    )
    raster = None
    if input_ref.key() == VIRTUAL_RASTER.key:
        if page.source_ref is None:
            raise UserFacingNodeError(
                "Virtual raster did not expose its underlying source TIFF reference"
            )
        source = Ref[TiffFile].model_validate(page.source_ref.model_dump())
        raster = Ref[VirtualRaster].model_validate(input_ref.model_dump())
    elif input_ref.key() == TIFF_FILE.key:
        source = Ref[TiffFile].model_validate(input_ref.model_dump())
    else:
        raise UserFacingNodeError("Expected a TIFF, virtual raster or TIFF window")
    return page, TiffWindow(
        source=source,
        raster=raster,
        window=TiffPixelWindow(
            page=page_number, col=0, row=0, width=page.width, height=page.height
        ),
    )
