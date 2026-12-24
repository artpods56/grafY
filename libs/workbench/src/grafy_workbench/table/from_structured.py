"""Turn one extracted object into a table."""

from typing import Annotated, final, override

from pydantic import Field, StrictStr

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ui import field_ui, when_field_truthy
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.plugins import NodeCachePolicy
from grafy_core.contracts.schema import (
    JsonData,
    parse_json_schema,
    validate_json_schema_value,
)
from grafy_core.contracts.table import MAX_TABLE_COLUMNS, Table, TableColumn

import grafy_workbench.schema.declaration  # noqa: F401  # pyright: ignore[reportUnusedImport]
from grafy_workbench.schema.values import JsonSchemaText
from grafy_workbench.table.declaration import TABLES
from grafy_workbench.table.structured_projection import (
    compile_projection,
    project_rows,
)


class MakeTableConfig(NodeConfig):
    explode_field: StrictStr = Field(
        default="",
        title="One row for each",
        description=(
            "Name a list in the object to make one row for each of its items, "
            "or leave this empty for a single row."
        ),
        json_schema_extra=field_ui(
            schema_field_from_port="json_schema",
            schema_field_kind="array",
            schema_field_none_label="Document",
        ),
    )
    repeat_fields: list[StrictStr] = Field(
        default_factory=list,
        title="Repeat on every row",
        description="Names of fields from the object that are copied onto every row.",
        json_schema_extra=field_ui(
            schema_field_from_port="json_schema",
            schema_field_kind="repeatable",
            visible_when=when_field_truthy("explode_field"),
        ),
    )
    flatten_records: bool = Field(
        default=True,
        title="Split records into columns",
        description="Give each part of a record its own column.",
        json_schema_extra=field_ui(widget="switch"),
    )
    keep_empty_rows: bool = Field(
        default=False,
        title="Keep a row when the list is empty",
        description=(
            "Keep one row of the repeated fields when the chosen list has nothing in it."
        ),
        json_schema_extra=field_ui(
            widget="switch",
            visible_when=when_field_truthy("explode_field"),
        ),
    )


class MakeTableInput(NodeInput):
    data: Annotated[
        JsonData,
        Field(
            title="Data",
            description="The extracted object.",
        ),
    ]
    json_schema: Annotated[
        JsonSchemaText,
        Field(
            title="Answer format",
            description=(
                "The answer format that names each field and what kind of value it holds."
            ),
        ),
    ]


class MakeTableOutput(NodeOutput):
    table: Annotated[
        Table,
        Field(
            title="Table",
            description="Rows built from the extracted object.",
        ),
    ]


@TABLES.node(
    operator_id="table.from_structured",
    version=1,
    title="Make table",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class MakeTableNode(Node[MakeTableConfig, MakeTableInput, MakeTableOutput]):
    """Turns extracted data into a table, one row for each item in a list you pick."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: MakeTableConfig,
        inputs: MakeTableInput,
        /,
    ) -> MakeTableOutput:
        try:
            schema_def = parse_json_schema(
                inputs.json_schema.value,
                context="answer format",
            )
        except ValueError as exc:
            raise UserFacingNodeError(str(exc)) from exc
        try:
            validate_json_schema_value(inputs.json_schema.value, inputs.data.value)
        except ValueError as exc:
            raise UserFacingNodeError(
                "The data does not match the answer format."
            ) from exc
        columns = compile_projection(
            schema_def,
            explode_field=config.explode_field,
            repeat_fields=tuple(config.repeat_fields),
            flatten_records=config.flatten_records,
        )
        if len(columns) > MAX_TABLE_COLUMNS:
            raise UserFacingNodeError(
                f"This table would have {len(columns)} columns, which exceeds "
                f"the limit of {MAX_TABLE_COLUMNS}."
            )
        rows = project_rows(
            inputs.data.value,
            columns,
            explode_field=config.explode_field,
            keep_empty_rows=config.keep_empty_rows,
        )
        table = Table(
            columns=[
                TableColumn(id=column.id, title=column.id, value_type=column.value_type)
                for column in columns
            ],
            rows=rows,
        )
        # json.data@1 has no addressable record identity (ADR 0031).
        return MakeTableOutput(table=table)
