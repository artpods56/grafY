from typing import final, override

from grafy_core.artifacts import NoConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.table import Table
from grafy_core.nodes import Node, NodeExecutionContext
from pydantic import Field

from grafy_plugin_map_toponyms.contracts import TiffRecognizedText
from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.regions.label_spans import places_table_with_indices


class PlacesTableInput(NodeInput):
    text: TiffRecognizedText = Field(title="Recognized text")


class PlacesTableOutput(NodeOutput):
    places: Table = Field(title="Places")


@MAP_TOPONYMS.node(
    operator_id="ocr.places_table",
    version=1,
    title="Map places table",
)
@final
class PlacesTableNode(Node[NoConfig, PlacesTableInput, PlacesTableOutput]):
    """Writes one row per recognized place, with its position on the page."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        _config: NoConfig,
        inputs: PlacesTableInput,
        /,
    ) -> PlacesTableOutput:
        places, pairs = places_table_with_indices(inputs.text)
        context.record_lineage(
            "places",
            output_kind="row",
            mappings=[
                PortExplicitLineage(
                    input_port="text",
                    item_kind="region",
                    pairs=tuple(pairs),
                )
            ],
        )
        return PlacesTableOutput(places=places)
