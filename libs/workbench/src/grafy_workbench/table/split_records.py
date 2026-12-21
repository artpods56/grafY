"""Partition composite records by labelled groups or item prefixes."""

import re
from collections.abc import Iterator
from typing import final, override

from pydantic import BaseModel, ConfigDict, Field, StrictStr

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.table import Table, TableValue, TableValueType
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.config_ui import field_ui
from grafy_core.plugins import NodeCachePolicy
from grafy_workbench.table.declaration import TABLES
from grafy_workbench.table.record_columns import (
    ColumnId,
    Row,
    extra_columns,
    record_key,
    require_columns,
)


class SplitSubcategoryRule(BaseModel):
    model_config = ConfigDict(extra="forbid")
    subcategory: StrictStr = Field(min_length=1)
    pattern: StrictStr = Field(min_length=1)


class SplitRecordsConfig(NodeConfig):
    key_column: ColumnId = Field(
        default="record_id",
        json_schema_extra=field_ui(
            advanced=True, group="Source columns", column_from_port="table"
        ),
    )
    filter_column: ColumnId = Field(
        default="category",
        json_schema_extra=field_ui(
            advanced=True, group="Source columns", column_from_port="table"
        ),
    )
    filter_values: list[StrictStr] = Field(
        default_factory=lambda: ["private_collection"]
    )
    name_column: ColumnId = Field(
        default="name",
        json_schema_extra=field_ui(
            advanced=True, group="Source columns", column_from_port="table"
        ),
    )
    owner_column: ColumnId = Field(
        default="owner_name",
        json_schema_extra=field_ui(
            advanced=True, group="Source columns", column_from_port="table"
        ),
    )
    move_name_to_owner_when_empty: bool = Field(
        default=True, json_schema_extra=field_ui(advanced=True, widget="switch")
    )
    contents_column: ColumnId = Field(
        default="contents",
        json_schema_extra=field_ui(
            advanced=True, group="Source columns", column_from_port="table"
        ),
    )
    subcategory_column: ColumnId = Field(
        default="subcategory", json_schema_extra=field_ui(advanced=True)
    )
    group_id_column: ColumnId = Field(
        default="group_id", json_schema_extra=field_ui(advanced=True)
    )
    single_copy_columns: list[ColumnId] = Field(
        default_factory=lambda: ["history", "losses", "bibliography"]
    )
    rules: list[SplitSubcategoryRule] = Field(
        default_factory=list,
        description="First matching label or item prefix wins, ignoring case.",
    )
    default_subcategory: StrictStr = Field(
        default="private_collection",
        min_length=1,
        json_schema_extra=field_ui(advanced=True),
    )


class SplitRecordsInput(NodeInput):
    table: Table = Field(title="Records")


class SplitRecordsOutput(NodeOutput):
    table: Table = Field(title="Split records")


class _Buckets:
    def __init__(self, config: SplitRecordsConfig) -> None:
        self.default = config.default_subcategory
        try:
            self.rules = [
                (rule.subcategory, re.compile(rule.pattern, re.IGNORECASE))
                for rule in config.rules
            ]
        except re.error as exc:
            raise UserFacingNodeError(f"Invalid subcategory pattern: {exc}") from exc

    def _category(self, text: TableValue, *, label: bool = False) -> str | None:
        if isinstance(text, str):
            for category, regex in self.rules:
                match = regex.search(text) if label else regex.match(text.lstrip())
                if match:
                    return category
        return None

    def _parts(self, entry: TableValue) -> Iterator[tuple[str, TableValue]]:
        if isinstance(entry, str):
            yield self._category(entry) or self.default, entry
            return
        if not isinstance(entry, dict):
            raise UserFacingNodeError("Expected text or a group with an items list.")
        items = entry.get("items")
        if not isinstance(items, list):
            raise UserFacingNodeError("Expected text or a group with an items list.")
        category = self._category(entry.get("label"), label=True)
        if category or not items:
            yield category or self.default, entry
            return
        groups: dict[str, list[TableValue]] = {}
        for item in items:
            groups.setdefault(self._category(item) or self.default, []).append(item)
        for category, subset in groups.items():
            yield category, {**entry, "items": subset}

    def split(self, contents: TableValue) -> dict[str, TableValue]:
        entries: list[TableValue]
        if isinstance(contents, str):
            entries = [part.strip() for part in contents.split("|") if part.strip()]
        elif isinstance(contents, list):
            entries = contents
        elif contents is None:
            entries = []
        else:
            raise UserFacingNodeError(
                "Expected a list or pipe-separated text in the contents column."
            )
        buckets: dict[str, list[TableValue]] = {}
        for entry in entries:
            for category, part in self._parts(entry):
                buckets.setdefault(category, []).append(part)
        if len(buckets) <= 1:
            return {next(iter(buckets), self.default): contents}
        if isinstance(contents, str):
            return {
                category: " | ".join(map(str, parts))
                for category, parts in buckets.items()
            }
        return dict(buckets)


def _check_owner_types(table: Table, config: SplitRecordsConfig) -> None:
    types = {column.id: column.value_type for column in table.columns}
    source = types[config.name_column]
    target = types[config.owner_column]
    if target in (source, TableValueType.MIXED, TableValueType.UNKNOWN):
        return
    if source == TableValueType.INTEGER and target == TableValueType.NUMBER:
        return
    if target == TableValueType.TEXT and source in (
        TableValueType.DATE,
        TableValueType.DATETIME,
        TableValueType.DECIMAL,
        TableValueType.BINARY,
    ):
        return
    raise UserFacingNodeError(
        f"Cannot move {config.name_column!r} ({source.value}) into "
        f"{config.owner_column!r} ({target.value}). Choose compatible columns "
        "or turn off moving the name to the owner.",
        code="invalid_setting",
    )


def _split_row(
    config: SplitRecordsConfig, buckets: _Buckets, source: Row, index: int
) -> Iterator[Row]:
    row = source.copy()
    row[config.group_id_column] = None
    row[config.subcategory_column] = None
    if row[config.filter_column] not in config.filter_values:
        yield row
        return
    key = record_key(row, config.key_column, index)
    row[config.group_id_column] = str(key)
    if config.move_name_to_owner_when_empty:
        owner = row[config.owner_column]
        if owner is None or (isinstance(owner, str) and not owner.strip()):
            row[config.owner_column] = row[config.name_column]
            row[config.name_column] = None
    groups = buckets.split(row[config.contents_column])
    for position, (category, contents) in enumerate(groups.items()):
        part = row.copy()
        part[config.subcategory_column] = category
        part[config.contents_column] = contents
        if len(groups) > 1:
            part[config.key_column] = f"{key}::{category}"
        if position:
            for name in config.single_copy_columns:
                if name in source:
                    part[name] = [] if isinstance(source[name], list) else None
        yield part


@TABLES.node(
    operator_id="table.split_records",
    version=1,
    title="Split composite records",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class SplitRecordsNode(Node[SplitRecordsConfig, SplitRecordsInput, SplitRecordsOutput]):
    """Split selected holdings into related rows, keeping shared history on the first row."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: SplitRecordsConfig,
        inputs: SplitRecordsInput,
        /,
    ) -> SplitRecordsOutput:
        table = inputs.table
        required = [config.key_column, config.filter_column, config.contents_column]
        if config.move_name_to_owner_when_empty:
            required.extend([config.name_column, config.owner_column])
        require_columns(table, required)
        if config.move_name_to_owner_when_empty:
            _check_owner_types(table, config)
        if len(set(required)) != len(required) or set(required).intersection(
            config.single_copy_columns
        ):
            raise UserFacingNodeError(
                "Key, filter, contents, name, owner and single-copy columns must be distinct."
            )
        columns = table.columns + extra_columns(
            table,
            [
                (config.group_id_column, TableValueType.TEXT),
                (config.subcategory_column, TableValueType.TEXT),
            ],
        )
        buckets = _Buckets(config)
        rows: list[Row] = []
        pairs: list[tuple[int, int]] = []
        keys: set[str | int | float] = set()
        for index, source in enumerate(table.rows):
            for row in _split_row(config, buckets, source, index):
                key = record_key(row, config.key_column, index)
                if key in keys:
                    raise UserFacingNodeError(
                        f"Duplicate output key {key!r}. Merge fragments or choose a unique key first."
                    )
                keys.add(key)
                pairs.append((len(rows), index))
                rows.append(row)
        if len(rows) > len(table.rows):
            columns = [
                c.model_copy(update={"value_type": TableValueType.MIXED})
                if c.id == config.key_column and c.value_type != TableValueType.TEXT
                else c
                for c in columns
            ]
        context.record_lineage(
            "table",
            output_kind="row",
            mappings=[
                PortExplicitLineage(
                    input_port="table", item_kind="row", pairs=tuple(pairs)
                )
            ],
        )
        return SplitRecordsOutput(table=Table(columns=columns, rows=rows))
