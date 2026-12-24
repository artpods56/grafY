from typing import Annotated, final, override
from uuid import UUID

from grafy_core.artifacts import NoConfig, NodeInput
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType
from grafy_core.nodes import Node, NodeExecutionContext, Plugs
from pydantic import Field

from grafy_plugin_map_toponyms.contracts import TiffRecognizedText
from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.places.places_table import PlacesTableOutput
from grafy_plugin_map_toponyms.regions.label_spans import places_table_with_indices


class CollectMapPlacesInput(NodeInput):
    readings: Annotated[
        list[TiffRecognizedText], Plugs(variadic=True, instance=True, spare=True)
    ] = Field(min_length=1, title="Recognized TIFF sheets")


@MAP_TOPONYMS.node(
    operator_id="ocr.collect_map_places",
    version=1,
    title="Collect map places from TIFF sheets",
)
@final
class CollectMapPlacesNode(Node[NoConfig, CollectMapPlacesInput, PlacesTableOutput]):
    """Collect whole-sheet OCR readings without losing their source pixel coordinates."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        _config: NoConfig,
        inputs: CollectMapPlacesInput,
        /,
    ) -> PlacesTableOutput:
        sheets: list[tuple[UUID, Table]] = []
        lineage_mappings: list[PortExplicitLineage] = []
        row_offset = 0
        for sheet_idx, reading in enumerate(inputs.readings):
            sheet, pairs = places_table_with_indices(reading)
            shifted_pairs = tuple(
                (out_row_idx + row_offset, src_region_idx)
                for out_row_idx, src_region_idx in pairs
            )
            lineage_mappings.append(
                PortExplicitLineage(
                    input_port="readings",
                    input_index=sheet_idx,
                    item_kind="region",
                    pairs=shifted_pairs,
                )
            )
            sheets.append((reading.source.artifact_id, sheet))
            row_offset += len(sheet.rows)
        columns = [
            *sheets[0][1].columns,
            TableColumn(
                id="source_artifact_id",
                title="Source TIFF",
                value_type=TableValueType.TEXT,
            ),
        ]
        rows: list[dict[str, TableValue]] = []
        for artifact_id, sheet in sheets:
            source_id = str(artifact_id)
            rows.extend({**row, "source_artifact_id": source_id} for row in sheet.rows)
        context.record_lineage("places", output_kind="row", mappings=lineage_mappings)
        return PlacesTableOutput(places=Table(columns=columns, rows=rows))
