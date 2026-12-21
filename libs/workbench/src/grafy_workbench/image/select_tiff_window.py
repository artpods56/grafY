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
from grafy_core.raster.transforms import VIRTUAL_RASTER, VirtualRaster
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
    tiff: Ref[TiffFile] | Ref[VirtualRaster] = Field(title="TIFF")


class SelectTiffWindowOutput(NodeOutput):
    window: TiffWindow = Field(title="TIFF window")


@IMAGES.node(
    operator_id="image.select_tiff_window",
    version=1,
    title="Select area",
    cache_policy=NodeCachePolicy.EXACT,
    factory=lambda context: SelectTiffWindowNode(context.open_tiff_page),
)
@final
class SelectTiffWindowNode(
    Node[SelectTiffWindowConfig, SelectTiffWindowInput, SelectTiffWindowOutput]
):
    """Select a page or a native pixel rectangle without materializing a crop."""

    def __init__(self, open_page: TiffPageOpener | None) -> None:
        self._open_page = open_page

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: SelectTiffWindowConfig,
        inputs: SelectTiffWindowInput,
        /,
    ) -> SelectTiffWindowOutput:
        if self._open_page is None:
            raise UserFacingNodeError("TIFF window reading is unavailable")
        page = await self._open_page(
            context.workspace_id, inputs.tiff.artifact_id, page=config.page
        )
        raster = None
        if inputs.tiff.key() == VIRTUAL_RASTER.key:
            if page.source_ref is None:
                raise UserFacingNodeError(
                    "Virtual raster did not expose its underlying source TIFF reference"
                )
            source = Ref[TiffFile].model_validate(page.source_ref.model_dump())
            raster = Ref[VirtualRaster].model_validate(inputs.tiff.model_dump())
        else:
            source = Ref[TiffFile].model_validate(inputs.tiff.model_dump())
        whole = config.scope == "Whole TIFF page"
        window = TiffWindow(
            source=source,
            raster=raster,
            window=TiffPixelWindow(
                page=config.page,
                col=0 if whole else config.col,
                row=0 if whole else config.row,
                width=page.width if whole else config.width,
                height=page.height if whole else config.height,
            ),
        )
        window.validate_page(
            width=page.width, height=page.height, source_ref=page.source_ref
        )
        return SelectTiffWindowOutput(window=window)
