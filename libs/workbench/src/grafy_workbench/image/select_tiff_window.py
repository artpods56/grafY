from typing import Literal, final, override

from pydantic import Field

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.ocr import TiffPageOpener
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.nodes.config_ui import field_ui, when_field_eq
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.nodes.ports import Ref
from grafy_core.plugins import NodeCachePolicy
from grafy_core.raster.transforms import VirtualRaster
from grafy_core.raster.window_inputs import ArtifactValueResolver, open_tiff_area
from grafy_core.raster.windows import TiffPixelWindow, TiffWindow

from grafy_workbench.image.declaration import IMAGES


class SelectTiffWindowConfig(NodeConfig):
    scope: Literal["Whole TIFF page", "Selected area"] = Field(
        default="Whole TIFF page",
        title="Scan area",
        json_schema_extra=field_ui(widget="segmented"),
    )
    page: int = Field(default=0, ge=0, title="TIFF page (zero-based)")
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
        ge=1,
        title="Width in pixels",
        json_schema_extra=field_ui(
            visible_when=when_field_eq("scope", "Selected area")
        ),
    )
    height: int = Field(
        default=512,
        ge=1,
        title="Height in pixels",
        json_schema_extra=field_ui(
            visible_when=when_field_eq("scope", "Selected area")
        ),
    )


class SelectTiffWindowInput(NodeInput):
    tiff: Ref[TiffFile] | Ref[VirtualRaster] | Ref[TiffWindow] = Field(
        title="TIFF or window"
    )


class SelectTiffWindowOutput(NodeOutput):
    window: TiffWindow = Field(title="TIFF window")


@IMAGES.node(
    operator_id="image.select_tiff_window",
    version=1,
    title="Select area",
    cache_policy=NodeCachePolicy.EXACT,
    factory=lambda context: SelectTiffWindowNode(
        context.open_tiff_page,
        context.values.resolve if context.values is not None else None,
    ),
)
@final
class SelectTiffWindowNode(
    Node[SelectTiffWindowConfig, SelectTiffWindowInput, SelectTiffWindowOutput]
):
    """Select all or part of a page or input window in native page coordinates."""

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
        config: SelectTiffWindowConfig,
        inputs: SelectTiffWindowInput,
        /,
    ) -> SelectTiffWindowOutput:
        page, parent = await open_tiff_area(
            self._open_page,
            self._resolve_artifact,
            context,
            inputs.tiff,
            page_number=config.page,
        )
        if config.scope == "Whole TIFF page":
            return SelectTiffWindowOutput(window=parent)

        bounds = parent.window
        area = TiffPixelWindow(
            page=bounds.page,
            col=config.col,
            row=config.row,
            width=config.width,
            height=config.height,
        )
        window = TiffWindow(source=parent.source, raster=parent.raster, window=area)
        window.validate_page(
            width=page.width, height=page.height, source_ref=page.source_ref
        )
        if (
            area.col < bounds.col
            or area.row < bounds.row
            or area.col + area.width > bounds.col + bounds.width
            or area.row + area.height > bounds.row + bounds.height
        ):
            raise UserFacingNodeError(
                "The selection extends beyond the input TIFF window"
            )
        return SelectTiffWindowOutput(window=window)
