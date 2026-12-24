from typing import final, override

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes import Node, NodeExecutionContext
from pydantic import Field

from grafy_plugin_map_toponyms.contracts import TiffTextRegions
from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.regions.label_spans import prepare_labels


class PrepareLabelsConfig(NodeConfig):
    min_height_ratio: float = Field(
        title="Minimum height ratio",
        default=0.55,
        ge=0,
        le=1,
        description=(
            "Drop a box shorter than this fraction of the sheet's letter height "
            "when it is also not elongated. Trees and hatching are smaller than "
            "the lettering."
        ),
    )
    max_gap_heights: float = Field(
        title="Maximum join gap",
        default=1.5,
        ge=0,
        le=8,
        description=(
            "Join boxes on the same line when the gap is at most this many letter "
            "heights."
        ),
    )
    max_baseline_offset: float = Field(
        title="Maximum baseline offset",
        default=0.45,
        ge=0,
        le=2,
        json_schema_extra={"x-grafy-advanced": True},
        description=(
            "How far above or below a shared baseline two boxes may sit, in letter "
            "heights, and still be joined."
        ),
    )
    max_angle_degrees: float = Field(
        title="Maximum angle difference",
        default=12,
        ge=0,
        le=45,
        json_schema_extra={"x-grafy-advanced": True},
        description=(
            "How much two boxes may be tilted relative to each other, in degrees, "
            "and still be joined."
        ),
    )


class PrepareLabelsInput(NodeInput):
    regions: TiffTextRegions = Field(title="Text regions")


class PrepareLabelsOutput(NodeOutput):
    regions: TiffTextRegions = Field(title="Text regions")


@MAP_TOPONYMS.node(
    operator_id="ocr.prepare_tiff_labels",
    version=1,
    title="Prepare map labels",
)
@final
class PrepareMapLabelsNode(
    Node[PrepareLabelsConfig, PrepareLabelsInput, PrepareLabelsOutput]
):
    """Drops symbol-sized boxes and joins the boxes of one name into one span."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: PrepareLabelsConfig,
        inputs: PrepareLabelsInput,
        /,
    ) -> PrepareLabelsOutput:
        detected = inputs.regions
        return PrepareLabelsOutput(
            regions=TiffTextRegions(
                source=detected.source,
                raster=detected.raster,
                window=detected.window,
                regions=prepare_labels(
                    detected.regions,
                    min_height_ratio=config.min_height_ratio,
                    max_gap_heights=config.max_gap_heights,
                    max_baseline_offset=config.max_baseline_offset,
                    max_angle_degrees=config.max_angle_degrees,
                ),
            )
        )
