"""Stack multiple tables with compatible or overlapping columns into one table."""

from typing import Annotated, final, override

from pydantic import Field, StringConstraints

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ui import field_ui, when_field_eq
from grafy_core.artifacts.lineage import PortIdentityLineage
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.contracts.table import (
    Table,
    TableColumn,
    TableIdentityHint,
    TableValue,
    TableValueType,
)

from grafy_workbench.table.declaration import TABLES

type ColumnId = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)
]


def _unify_value_types(
    current: TableValueType, incoming: TableValueType
) -> TableValueType:
    if current == TableValueType.UNKNOWN:
        return incoming
    if incoming == TableValueType.UNKNOWN or current == incoming:
        return current
    if {current, incoming} == {TableValueType.INTEGER, TableValueType.NUMBER}:
        return TableValueType.NUMBER
    return TableValueType.MIXED


class ConcatTablesConfig(NodeConfig):
    add_source_index: bool = Field(
        default=False,
        title="Add source index column",
        description="Record the 1-based index of the input table each row came from.",
        json_schema_extra=field_ui(widget="switch"),
    )
    source_index_column: ColumnId = Field(
        default="source_index",
        title="Source index column ID",
        json_schema_extra=field_ui(
            visible_when=when_field_eq("add_source_index", True)
        ),
    )


class ConcatTablesInput(NodeInput):
    tables: list[Table] = Field(
        min_length=1,
        title="Tables",
        description="Ordered sequence of tables to stack into one table.",
    )


class ConcatTablesOutput(NodeOutput):
    table: Table = Field(title="Combined table")


@TABLES.node(
    operator_id="table.concat",
    version=1,
    title="Concatenate tables",
)
@final
class ConcatTablesNode(Node[ConcatTablesConfig, ConcatTablesInput, ConcatTablesOutput]):
    """Stack rows from an ordered sequence of tables into one table."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: ConcatTablesConfig,
        inputs: ConcatTablesInput,
        /,
    ) -> ConcatTablesOutput:
        column_order: list[str] = []
        titles: dict[str, str] = {}
        types: dict[str, TableValueType] = {}
        hints: dict[str, TableIdentityHint | None] = {}

        for table in inputs.tables:
            for column in table.columns:
                if column.id not in titles:
                    column_order.append(column.id)
                    titles[column.id] = column.title
                    types[column.id] = column.value_type
                    hints[column.id] = column.identity_hint
                else:
                    if hints[column.id] != column.identity_hint:
                        hints[column.id] = None
                    types[column.id] = _unify_value_types(
                        types[column.id], column.value_type
                    )

        if config.add_source_index and config.source_index_column in titles:
            raise UserFacingNodeError(
                f"Source index column {config.source_index_column!r} already exists "
                "in the input tables"
            )

        out_columns: list[TableColumn] = []
        if config.add_source_index:
            out_columns.append(
                TableColumn(
                    id=config.source_index_column,
                    title="Source",
                    identity_hint="ordinal",
                    value_type=TableValueType.INTEGER,
                )
            )
        out_columns.extend(
            TableColumn(
                id=col_id,
                title=titles[col_id],
                value_type=types[col_id],
                identity_hint=hints[col_id],
            )
            for col_id in column_order
        )

        out_rows: list[dict[str, TableValue]] = []
        lineage_mappings: list[PortIdentityLineage] = []
        output_offset = 0
        table_total = len(inputs.tables)
        if table_total:
            await context.progress("Stacking tables…", current=0, total=table_total)
        for input_index, table in enumerate(inputs.tables):
            source_index = input_index + 1
            if table_total > 1:
                await context.progress(
                    f"Stacking table {source_index} of {table_total}",
                    current=source_index,
                    total=table_total,
                )
            if len(table.rows) > 0:
                lineage_mappings.append(
                    PortIdentityLineage(
                        input_port="tables",
                        input_index=input_index,
                        item_kind="row",
                        output_offset=output_offset,
                        source_offset=0,
                        count=len(table.rows),
                    )
                )
                output_offset += len(table.rows)
            for raw_row in table.rows:
                row: dict[str, TableValue] = {}
                if config.add_source_index:
                    row[config.source_index_column] = source_index
                for col_id in column_order:
                    row[col_id] = raw_row.get(col_id)
                out_rows.append(row)

        context.record_lineage("table", output_kind="row", mappings=lineage_mappings)
        return ConcatTablesOutput(table=Table(columns=out_columns, rows=out_rows))
