"""Filter table rows by composable column conditions."""

import asyncio
from typing import Literal, Self, final, override

from pydantic import BaseModel, ConfigDict, Field, model_validator

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.table import Table, TableValue
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.nodes.config_ui import field_ui, when_field_in
from grafy_core.plugins import NodeCachePolicy
from grafy_workbench.table.declaration import TABLES
from grafy_workbench.table.record_columns import Row
from grafy_workbench.table.relational_helpers import (
    ColumnReference,
    canonical_json_dumps,
    cell_to_decimal,
    cell_to_string,
    parse_finite_decimal,
    resolve_column_ids,
)

type FilterOperator = Literal[
    "eq",
    "neq",
    "in",
    "not_in",
    "contains",
    "not_contains",
    "starts_with",
    "ends_with",
    "is_empty",
    "is_not_empty",
    "gt",
    "gte",
    "lt",
    "lte",
]

_SINGLE_VALUE_OPERATORS: tuple[str, ...] = (
    "eq",
    "neq",
    "contains",
    "not_contains",
    "starts_with",
    "ends_with",
    "gt",
    "gte",
    "lt",
    "lte",
)
_LIST_VALUE_OPERATORS: tuple[str, ...] = ("in", "not_in")
_NUMERIC_OPERATORS = frozenset({"gt", "gte", "lt", "lte"})
_CASE_INSENSITIVE_OPERATORS: tuple[str, ...] = (
    "eq",
    "neq",
    "in",
    "not_in",
    "contains",
    "not_contains",
    "starts_with",
    "ends_with",
)

_OPERATOR_LABELS: dict[str, str] = {
    "eq": "Equals",
    "neq": "Does not equal",
    "in": "Is in list",
    "not_in": "Is not in list",
    "contains": "Contains",
    "not_contains": "Does not contain",
    "starts_with": "Starts with",
    "ends_with": "Ends with",
    "is_empty": "Is empty",
    "is_not_empty": "Is not empty",
    "gt": "Greater than",
    "gte": "Greater or equal",
    "lt": "Less than",
    "lte": "Less or equal",
}


class TableFilterCondition(BaseModel):
    model_config = ConfigDict(extra="forbid", title="Condition")

    column: ColumnReference = Field(
        title="Column",
        json_schema_extra=field_ui(column_from_port="table"),
    )
    operator: FilterOperator = Field(
        title="Operator",
        json_schema_extra=field_ui(enum_labels=_OPERATOR_LABELS),
    )
    value: str | None = Field(
        default=None,
        title="Value",
        json_schema_extra=field_ui(
            visible_when=when_field_in("operator", list(_SINGLE_VALUE_OPERATORS))
        ),
    )
    values: list[str] = Field(
        default_factory=list,
        max_length=500,
        title="Values",
        json_schema_extra=field_ui(
            visible_when=when_field_in("operator", list(_LIST_VALUE_OPERATORS))
        ),
    )
    case_insensitive: bool = Field(
        default=False,
        title="Case insensitive",
        json_schema_extra=field_ui(
            widget="switch",
            visible_when=when_field_in("operator", list(_CASE_INSENSITIVE_OPERATORS)),
        ),
    )
    strict_text: bool = Field(
        default=False,
        title="Strict text matching",
        description=(
            'Only text cells can match. For example, "001" is different from '
            '"1" and the number 1. The Case insensitive setting still applies.'
        ),
        json_schema_extra=field_ui(
            widget="switch",
            visible_when=when_field_in("operator", ["eq", "neq", "in", "not_in"]),
        ),
    )

    @model_validator(mode="after")
    def validate_value_requirements(self) -> Self:
        if self.operator in _SINGLE_VALUE_OPERATORS and self.value is None:
            raise ValueError(f"Operator {self.operator!r} requires a value.")
        if self.operator in _LIST_VALUE_OPERATORS and not self.values:
            raise ValueError(f"Operator {self.operator!r} requires at least one value.")
        if self.operator in _NUMERIC_OPERATORS and self.value is not None:
            if parse_finite_decimal(self.value) is None:
                raise ValueError(
                    f"Operator {self.operator!r} requires a numeric value, "
                    f"got {self.value!r}."
                )
        return self


class FilterTableConfig(NodeConfig):
    match: Literal["all", "any"] = Field(
        default="all",
        title="Match mode",
        json_schema_extra=field_ui(
            widget="segmented",
            enum_labels={
                "all": "All conditions (AND)",
                "any": "Any condition (OR)",
            },
        ),
    )
    conditions: list[TableFilterCondition] = Field(
        min_length=1,
        max_length=64,
        title="Conditions",
    )


class FilterTableInput(NodeInput):
    table: Table = Field(title="Table")


class FilterTableOutput(NodeOutput):
    matched: Table = Field(title="Matched rows")
    rejected: Table = Field(title="Filtered out rows")


def _values_equal(
    cell: TableValue, target: str, condition: TableFilterCondition
) -> bool:
    """Check equality between a cell and a string target.

    Outside strict text mode, Decimal comparison wins for finite numbers
    (bools are never numeric, arbitrary-precision ints are exact). Non-finite
    floats never match any target. Otherwise the cell's string form is
    compared, optionally case-folded. List/dict cells compare by canonical JSON.
    """
    if condition.strict_text:
        if not isinstance(cell, str):
            return False
        cell_str = cell
    else:
        if cell is None:
            return False
        cell_num = cell_to_decimal(cell)
        target_num = parse_finite_decimal(target)
        if cell_num is not None and target_num is not None:
            return bool(cell_num == target_num)
        if isinstance(cell, list | dict):
            return canonical_json_dumps(cell) == target
        cell_str = cell_to_string(cell)
        if cell_str is None:
            return False
    if condition.case_insensitive:
        return cell_str.casefold() == target.casefold()
    return cell_str == target


def _is_empty_cell(cell: TableValue) -> bool:
    return cell is None or (isinstance(cell, str) and cell.strip() == "")


def _matches_condition(cell: TableValue, condition: TableFilterCondition) -> bool:
    op = condition.operator

    if op == "is_empty":
        return _is_empty_cell(cell)
    if op == "is_not_empty":
        return not _is_empty_cell(cell)

    if op in _NUMERIC_OPERATORS:
        target = parse_finite_decimal(condition.value or "")
        if target is None:
            return False
        cell_num = cell_to_decimal(cell)
        if cell_num is None:
            return False
        if op == "gt":
            return bool(cell_num > target)
        if op == "gte":
            return bool(cell_num >= target)
        if op == "lt":
            return bool(cell_num < target)
        return bool(cell_num <= target)

    if op in ("eq", "neq"):
        equal = _values_equal(cell, condition.value or "", condition)
        return equal if op == "eq" else not equal

    if op in ("in", "not_in"):
        found = any(_values_equal(cell, v, condition) for v in condition.values)
        return found if op == "in" else not found

    cell_str = cell_to_string(cell)
    target = condition.value or ""
    if condition.case_insensitive:
        cell_str = cell_str.casefold() if cell_str is not None else None
        target = target.casefold()

    if op == "contains":
        return cell_str is not None and target in cell_str
    if op == "not_contains":
        return cell_str is None or target not in cell_str
    if op == "starts_with":
        return cell_str is not None and cell_str.startswith(target)
    return cell_str is not None and cell_str.endswith(target)


def _row_matches(
    row: Row, conditions: list[tuple[str, TableFilterCondition]], match: str
) -> bool:
    checks = (_matches_condition(row[key], condition) for key, condition in conditions)
    return all(checks) if match == "all" else any(checks)


def _filter_rows(
    config: FilterTableConfig, table: Table
) -> tuple[FilterTableOutput, list[PortExplicitLineage], list[PortExplicitLineage]]:
    """Run in a worker thread; returns the constructed output + lineage.

    The full `FilterTableOutput` (including Pydantic `Table` validation) is
    built here so the asyncio event loop never re-runs validation.
    """
    ids = resolve_column_ids(table.columns, (c.column for c in config.conditions))
    conditions = [(ids[c.column], c) for c in config.conditions]
    matched: list[Row] = []
    rejected: list[Row] = []
    matched_pairs: list[tuple[int, int]] = []
    rejected_pairs: list[tuple[int, int]] = []
    for index, row in enumerate(table.rows):
        if _row_matches(row, conditions, config.match):
            matched_pairs.append((len(matched), index))
            matched.append(row)
        else:
            rejected_pairs.append((len(rejected), index))
            rejected.append(row)
    matched_table = Table(columns=table.columns, rows=matched)
    rejected_table = Table(columns=table.columns, rows=rejected)
    output = FilterTableOutput(matched=matched_table, rejected=rejected_table)
    matched_lineage = [
        PortExplicitLineage(
            input_port="table", item_kind="row", pairs=tuple(matched_pairs)
        )
    ]
    rejected_lineage = [
        PortExplicitLineage(
            input_port="table", item_kind="row", pairs=tuple(rejected_pairs)
        )
    ]
    return output, matched_lineage, rejected_lineage


@TABLES.node(
    operator_id="table.filter",
    version=1,
    title="Filter rows",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class FilterTableNode(Node[FilterTableConfig, FilterTableInput, FilterTableOutput]):
    """Split rows into matched and rejected outputs by column conditions."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: FilterTableConfig,
        inputs: FilterTableInput,
        /,
    ) -> FilterTableOutput:
        output, matched_lineage, rejected_lineage = await asyncio.to_thread(
            _filter_rows, config, inputs.table
        )
        context.record_lineage("matched", output_kind="row", mappings=matched_lineage)
        context.record_lineage("rejected", output_kind="row", mappings=rejected_lineage)
        return output
