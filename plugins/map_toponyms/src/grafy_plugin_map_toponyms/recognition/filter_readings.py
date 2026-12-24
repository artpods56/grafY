from typing import final, override

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.nodes import Node, NodeExecutionContext
from pydantic import Field

from grafy_plugin_map_toponyms.contracts import TiffRecognizedText
from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.regions.label_spans import filter_readings_with_indices


class FilterReadingsConfig(NodeConfig):
    min_confidence: float = Field(
        title="Minimum confidence",
        default=0.4,
        ge=0,
        le=1,
        description=(
            "Drop a reading the recognizer is less sure about than this. A reading "
            "with no confidence keeps its place."
        ),
    )
    min_letters: int = Field(
        title="Minimum letters",
        default=3,
        ge=1,
        le=40,
        description="Drop a reading with fewer letters than this.",
    )


class FilterReadingsInput(NodeInput):
    text: TiffRecognizedText = Field(title="Recognized text")


class FilterReadingsOutput(NodeOutput):
    text: TiffRecognizedText = Field(title="Recognized text")


@MAP_TOPONYMS.node(
    operator_id="ocr.filter_tiff_readings",
    version=1,
    title="Filter recognized labels",
)
@final
class FilterReadingsNode(
    Node[FilterReadingsConfig, FilterReadingsInput, FilterReadingsOutput]
):
    """Drops readings that are not name-like."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: FilterReadingsConfig,
        inputs: FilterReadingsInput,
        /,
    ) -> FilterReadingsOutput:
        recognized = inputs.text
        regions, pairs = filter_readings_with_indices(
            recognized.regions,
            min_confidence=config.min_confidence,
            min_letters=config.min_letters,
        )
        context.record_lineage(
            "text",
            output_kind="region",
            mappings=[
                PortExplicitLineage(
                    input_port="text",
                    item_kind="region",
                    pairs=tuple(pairs),
                )
            ],
        )
        return FilterReadingsOutput(
            text=TiffRecognizedText(
                source=recognized.source,
                raster=recognized.raster,
                window=recognized.window,
                regions=regions,
            )
        )
