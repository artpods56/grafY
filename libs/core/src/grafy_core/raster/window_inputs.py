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
from grafy_core.raster.windows import TiffPixelWindow

type ArtifactValueResolver = Callable[[ArtifactRef, UUID], Awaitable[object]]


async def resolve_raster(
    resolve_artifact: ArtifactValueResolver | None,
    context: NodeExecutionContext,
    input_ref: Ref[TiffFile] | Ref[VirtualRaster],
) -> VirtualRaster:
    if input_ref.key() == TIFF_FILE.key:
        return VirtualRaster(
            source=Ref[TiffFile].model_validate(input_ref.model_dump())
        )
    if input_ref.key() != VIRTUAL_RASTER.key:
        raise UserFacingNodeError("Expected a TIFF or virtual raster")
    if resolve_artifact is None:
        raise UserFacingNodeError(
            "Cannot chain virtual raster without an artifact resolver"
        )
    value = await resolve_artifact(input_ref, context.workspace_id)
    if not isinstance(value, VirtualRaster):
        raise UserFacingNodeError("Input artifact is not a virtual raster")
    return value


async def open_tiff_area(
    open_page: TiffPageOpener | None,
    resolve_artifact: ArtifactValueResolver | None,
    context: NodeExecutionContext,
    input_ref: Ref[TiffFile] | Ref[VirtualRaster],
    *,
    page_number: int = 0,
) -> tuple[TiffPage, VirtualRaster, TiffPixelWindow]:
    if open_page is None:
        raise UserFacingNodeError("TIFF window reading is unavailable")
    value = await resolve_raster(resolve_artifact, context, input_ref)
    number = value.window.page if value.window else page_number
    page = await open_page(context.workspace_id, input_ref.artifact_id, page=number)
    value.validate_page(
        width=page.width, height=page.height, source_ref=page.source_ref
    )
    active = value.window or TiffPixelWindow(
        page=number, col=0, row=0, width=page.width, height=page.height
    )
    return page, value, active
