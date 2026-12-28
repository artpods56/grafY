"""Group table rows and compute aggregate values per group."""

import asyncio
import math
from fractions import Fraction
from typing import Annotated, Any, Literal, Self, final, override

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.config_ui import (
    field_ui,
    when_field_neq,
    when_field_truthy,
)
from grafy_core.plugins import NodeCachePolicy
from grafy_workbench.table.declaration import TABLES
from grafy_workbench.table.record_columns import ColumnId, Row
from grafy_workbench.table.relational_helpers import (
    ColumnReference,
    canonical_json_dumps,
    canonical_scalar_key,
    cell_to_decimal,
    cell_to_fraction,
    decimal_to_float_checked,
    fraction_to_float_checked,
    resolve_column_ids,
)

type AggregationOperation = Literal[
    "count",
    "count_non_empty",
    "distinct_count",
    "sum",
    "mean",
    "min",
    "max",
    "first",
]

_OPERATION_LABELS: dict[str, str] = {
    "count": "Count rows",
    "count_non_empty": "Count non-empty",
    "distinct_count": "Distinct count",
    "sum": "Sum",
    "mean": "Mean",
    "min": "Minimum",
    "max": "Maximum",
    "first": "First value",
}

_COUNT_OPERATIONS = frozenset({"count", "count_non_empty", "distinct_count"})


class TableAggregationSpec(BaseModel):
    model_config = ConfigDict(extra="forbid", title="Aggregation")

    operation: AggregationOperation = Field(
        title="Operation",
        json_schema_extra=field_ui(enum_labels=_OPERATION_LABELS),
    )
    column: ColumnReference | None = Field(
        default=None,
        title="Column",
        json_schema_extra=field_ui(
            column_from_port="table",
            visible_when=when_field_neq("operation", "count"),
        ),
    )
    output_column: ColumnId = Field(title="Output column ID")
    output_title: Annotated[
        str | None,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=255),
    ] = Field(default=None, title="Output column title")

    @model_validator(mode="after")
    def validate_column_required(self) -> Self:
        if self.operation != "count" and self.column is None:
            raise ValueError(f"Operation {self.operation!r} requires a source column.")
        return self


class AggregateTableConfig(NodeConfig):
    group_by: list[ColumnReference] = Field(
        default_factory=list,
        max_length=32,
        title="Group by columns",
        description=(
            "Columns to group rows by. Leave empty to aggregate the entire "
            "table into one row."
        ),
        json_schema_extra=field_ui(column_from_port="table"),
    )
    aggregations: list[TableAggregationSpec] = Field(
        min_length=1,
        max_length=64,
        title="Aggregations",
    )
    strict_text: bool = Field(
        default=True,
        title="Strict text matching",
        description=(
            'Treat "001", "1" and the number 1 as separate values when grouping '
            "rows and counting distinct values. Numeric calculations stay the same."
        ),
        json_schema_extra=field_ui(widget="switch", advanced=True),
    )
    sort_by: ColumnReference | None = Field(
        default=None,
        title="Sort by output column",
        json_schema_extra=field_ui(advanced=True),
    )
    sort_descending: bool = Field(
        default=False,
        title="Sort descending",
        json_schema_extra=field_ui(
            advanced=True,
            widget="switch",
            visible_when=when_field_truthy("sort_by"),
        ),
    )

    @model_validator(mode="after")
    def validate_output_columns(self) -> Self:
        if len(set(self.group_by)) != len(self.group_by):
            raise ValueError("Group-by columns must be distinct.")
        # A group reference may be a title that matches an unrelated output ID.
        output_ids = [agg.output_column for agg in self.aggregations]
        if len(set(output_ids)) != len(output_ids):
            raise ValueError("Output column IDs must be unique.")
        if self.sort_by is not None and not self.group_by:
            titles = {agg.output_title for agg in self.aggregations}
            if self.sort_by not in output_ids and self.sort_by not in titles:
                raise ValueError("Sort column is not one of the output columns.")
        return self


class AggregateTableInput(NodeInput):
    table: Table = Field(title="Table")


class AggregateTableOutput(NodeOutput):
    table: Table = Field(title="Summary table")


def _is_empty_value(cell: TableValue) -> bool:
    return cell is None or (isinstance(cell, str) and cell.strip() == "")


def _is_non_finite_float(cell: TableValue) -> bool:
    return isinstance(cell, float) and not math.isfinite(cell)


def _compute_sum(values: list[TableValue]) -> TableValue:
    """Exact sum using Fraction arithmetic.

    Pure int inputs use exact Python int sum (arbitrary precision, so
    `[10**30 + 1, -10**30]` == `1`). Mixed int/float/numeric-string inputs
    use `Fraction` (exact IEEE-754 for floats, so `Fraction(1e308) +
    Fraction(-1e308) == 0`). Returns None when no numeric values exist.
    Raises UserFacingNodeError if the float result would be non-finite.
    """
    fractions: list[Fraction] = []
    all_int = True
    for v in values:
        f = cell_to_fraction(v)
        if f is None:
            continue
        fractions.append(f)
        if not isinstance(v, int) or isinstance(v, bool):
            all_int = False
    if not fractions:
        return None
    total = sum(fractions, Fraction(0))
    if all_int:
        # All inputs were ints: return exact int (arbitrary precision).
        return int(total)
    return fraction_to_float_checked(total, context="sum aggregation")


def _compute_mean(values: list[TableValue]) -> TableValue:
    """Mean via Fraction: sum exactly, divide by count, THEN convert to float.

    Dividing before float conversion means `[1e308, 1e308]` gives mean ==
    `1e308` (finite) even though the intermediate Fraction sum is `2e308`.
    Raises UserFacingNodeError if the final float is non-finite.
    """
    fractions: list[Fraction] = []
    for v in values:
        f = cell_to_fraction(v)
        if f is not None:
            fractions.append(f)
    if not fractions:
        return None
    total = sum(fractions, Fraction(0))
    mean = total / len(fractions)
    return fraction_to_float_checked(mean, context="mean aggregation")


def _compute_min_max(values: list[TableValue], *, is_min: bool) -> TableValue:
    """Min/max with non-finite float guard.

    Non-finite floats (inf, -inf, nan) are excluded from consideration
    entirely — they never appear in the output. Numeric comparison is used
    when all remaining non-empty values are numeric; otherwise values are
    compared as strings (never raising TypeError on mixed types).
    Returns None when no eligible values exist.
    """
    # Exclude non-finite floats entirely (Blocker #2).
    eligible = [
        v for v in values if not _is_empty_value(v) and not _is_non_finite_float(v)
    ]
    if not eligible:
        return None
    decimals = [cell_to_decimal(v) for v in eligible]
    if all(d is not None for d in decimals):
        nums = [d for d in decimals if d is not None]
        result = min(nums) if is_min else max(nums)
        if all(isinstance(v, int) and not isinstance(v, bool) for v in eligible):
            return int(result)
        return decimal_to_float_checked(
            result, context="min aggregation" if is_min else "max aggregation"
        )
    # Mixed or non-numeric: compare as strings, return the original value.
    str_pairs = [(str(v), v) for v in eligible]
    chosen = (
        min(str_pairs, key=lambda p: p[0])
        if is_min
        else max(str_pairs, key=lambda p: p[0])
    )
    return chosen[1]


def _compute_aggregation(
    spec: TableAggregationSpec, table: Table, indices: list[int], *, strict_text: bool
) -> TableValue:
    op = spec.operation
    if op == "count":
        return len(indices)

    column = spec.column
    assert column is not None  # guaranteed by parse-time validation
    values = [table.rows[i][column] for i in indices]

    if op == "count_non_empty":
        return sum(1 for v in values if not _is_empty_value(v))

    if op == "distinct_count":
        seen: set[tuple[str, Any]] = set()
        for v in values:
            if _is_empty_value(v):
                continue
            seen.add(canonical_scalar_key(v, strict_text=strict_text))
        return len(seen)

    if op == "sum":
        return _compute_sum(values)

    if op == "mean":
        return _compute_mean(values)

    if op == "min":
        return _compute_min_max(values, is_min=True)

    if op == "max":
        return _compute_min_max(values, is_min=False)

    # first
    for v in values:
        if not _is_empty_value(v):
            return v
    return None


def _infer_value_type(values: list[TableValue]) -> TableValueType:
    """Infer the TableValueType from computed output values."""
    non_null = [v for v in values if v is not None]
    if not non_null:
        return TableValueType.UNKNOWN
    if all(isinstance(v, bool) for v in non_null):
        return TableValueType.BOOLEAN
    if all(isinstance(v, int) and not isinstance(v, bool) for v in non_null):
        return TableValueType.INTEGER
    if all(isinstance(v, int | float) and not isinstance(v, bool) for v in non_null):
        return TableValueType.NUMBER
    if all(isinstance(v, str) for v in non_null):
        return TableValueType.TEXT
    return TableValueType.MIXED


def _sort_value_key(value: TableValue) -> tuple[int, Any]:
    """Sort key for non-None values; bools before numbers before strings."""
    if isinstance(value, bool):
        return (0, value)
    if isinstance(value, int | float):
        f = cell_to_fraction(value)
        if f is not None:
            return (1, f)
        return (1, Fraction(0))
    if isinstance(value, str):
        return (2, value)
    return (3, canonical_json_dumps(value))


def _resolve_sources(
    config: AggregateTableConfig, table: Table
) -> tuple[list[str], list[TableAggregationSpec]]:
    # A hidden source left on a count operation has no effect.
    references = list(config.group_by)
    for spec in config.aggregations:
        if spec.operation != "count" and spec.column is not None:
            references.append(spec.column)
    ids = resolve_column_ids(table.columns, references)
    group_by = [ids[reference] for reference in config.group_by]
    if len(set(group_by)) != len(group_by):
        raise UserFacingNodeError("Group-by columns must be distinct.")
    for spec in config.aggregations:
        if spec.output_column in group_by:
            raise UserFacingNodeError(
                f"Output column {spec.output_column!r:.260} conflicts with a group-by column. "
                "Choose a unique output column ID."
            )
    aggregations = [
        spec.model_copy(update={"column": ids[spec.column]})
        if spec.operation != "count" and spec.column is not None
        else spec
        for spec in config.aggregations
    ]
    return group_by, aggregations


def _aggregate_rows(
    config: AggregateTableConfig, table: Table
) -> tuple[AggregateTableOutput, list[PortExplicitLineage]]:
    """Run in a worker thread; returns the constructed output + lineage.

    The full `AggregateTableOutput` (including Pydantic `Table` validation)
    is built here so the asyncio event loop never re-runs validation.
    """
    group_by, aggregations = _resolve_sources(config, table)
    source_columns = {c.id: c for c in table.columns}
    aggregate_columns = [
        TableColumn(id=agg.output_column, title=agg.output_title or agg.output_column)
        for agg in aggregations
    ]
    output_columns = [source_columns[key] for key in group_by] + aggregate_columns
    sort_col = config.sort_by
    if sort_col is not None:
        sort_col = resolve_column_ids(
            output_columns, [sort_col], source="Output table"
        )[sort_col]

    # Group rows by their group-by key tuple, preserving first-seen order.
    groups: dict[tuple[tuple[str, Any], ...], list[int]] = {}
    group_order: list[tuple[tuple[str, Any], ...]] = []
    if not group_by:
        groups[()] = list(range(len(table.rows)))
        group_order.append(())
    else:
        for index, row in enumerate(table.rows):
            key = tuple(
                canonical_scalar_key(row[col], strict_text=config.strict_text)
                for col in group_by
            )
            if key not in groups:
                groups[key] = []
                group_order.append(key)
            groups[key].append(index)

    # Compute aggregation values per group.
    group_results: list[tuple[tuple[tuple[str, Any], ...], list[int], Row]] = []
    for key in group_order:
        indices = groups[key]
        out_row: Row = {}
        if group_by:
            first_row = table.rows[indices[0]]
            for col_id in group_by:
                out_row[col_id] = first_row[col_id]
        for agg in aggregations:
            out_row[agg.output_column] = _compute_aggregation(
                agg, table, indices, strict_text=config.strict_text
            )
        group_results.append((key, indices, out_row))

    # Sort if requested; None values always place last.
    if sort_col is not None:
        with_value = [gr for gr in group_results if gr[2][sort_col] is not None]
        without_value = [gr for gr in group_results if gr[2][sort_col] is None]
        with_value.sort(
            key=lambda gr: _sort_value_key(gr[2][sort_col]),
            reverse=config.sort_descending,
        )
        group_results = with_value + without_value

    for agg, column in zip(aggregations, aggregate_columns, strict=True):
        if agg.operation in _COUNT_OPERATIONS:
            column.value_type = TableValueType.INTEGER
        else:
            col_values = [gr[2][agg.output_column] for gr in group_results]
            column.value_type = _infer_value_type(col_values)

    rows = [gr[2] for gr in group_results]
    lineage_pairs: list[tuple[int, int]] = []
    for out_index, (_key, indices, _row) in enumerate(group_results):
        for src_index in indices:
            lineage_pairs.append((out_index, src_index))

    result_table = Table(columns=output_columns, rows=rows)
    output = AggregateTableOutput(table=result_table)
    lineage = [
        PortExplicitLineage(
            input_port="table",
            item_kind="row",
            pairs=tuple(lineage_pairs),
        )
    ]
    return output, lineage


@TABLES.node(
    operator_id="table.aggregate",
    version=1,
    title="Group and aggregate",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class AggregateTableNode(
    Node[AggregateTableConfig, AggregateTableInput, AggregateTableOutput]
):
    """Group rows by column values and compute per-group aggregate summaries."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: AggregateTableConfig,
        inputs: AggregateTableInput,
        /,
    ) -> AggregateTableOutput:
        output, lineage = await asyncio.to_thread(_aggregate_rows, config, inputs.table)
        context.record_lineage("table", output_kind="row", mappings=lineage)
        return output
