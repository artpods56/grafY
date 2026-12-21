"""Assemble fragments in source order and retain all source row identities."""

from typing import Literal, final, override

from pydantic import BaseModel, ConfigDict, Field, StrictStr

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType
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

type MergeStrategy = Literal[
    "first",
    "last",
    "join_text",
    "concat_list",
    "join_unique",
    "page_range",
    "mixed_source_kind",
]


class ColumnStrategyRule(BaseModel):
    model_config = ConfigDict(extra="forbid", title="Column strategy")

    column: ColumnId = Field(
        title="Column",
        description="Column to combine across fragments.",
        json_schema_extra=field_ui(column_from_port="table"),
    )
    strategy: MergeStrategy = Field(
        title="Strategy", description="How to combine values in this column."
    )


class MergeByKeyConfig(NodeConfig):
    key_column: ColumnId = Field(json_schema_extra=field_ui(column_from_port="table"))
    column_strategies: tuple[ColumnStrategyRule, ...] = Field(
        default=(),
        title="Column strategies",
        description="Choose how to combine each column. By default, concatenate lists and keep the first value in other columns.",
    )
    text_separator: StrictStr = Field(
        default="\n", json_schema_extra=field_ui(advanced=True)
    )
    unique_separator: StrictStr = Field(
        default="; ", json_schema_extra=field_ui(advanced=True)
    )
    consistency_columns: list[ColumnId] = Field(default_factory=list)
    flag_non_contiguous: bool = Field(
        default=True,
        title="Flag separated fragments",
        json_schema_extra=field_ui(widget="switch"),
    )
    note_column: ColumnId | None = Field(
        default=None, json_schema_extra=field_ui(column_from_port="table")
    )


class MergeByKeyInput(NodeInput):
    table: Table = Field(title="Fragments")


class MergeByKeyOutput(NodeOutput):
    table: Table = Field(title="Merged records")
    issues: Table = Field(title="Merge issues")


def _merge(
    values: list[TableValue],
    column: TableColumn,
    strategy: MergeStrategy | None,
    config: MergeByKeyConfig,
) -> TableValue:
    present = [v for v in values if v is not None]
    if strategy is None:
        strategy = "first"
        if (
            column.value_type == TableValueType.JSON
            and present
            and all(isinstance(v, list) for v in present)
        ):
            strategy = "concat_list"
    if strategy == "first":
        return values[0]
    if strategy == "last":
        return values[-1]
    if not present:
        return None
    if strategy == "concat_list":
        result: list[TableValue] = []
        for value in present:
            if not isinstance(value, list):
                raise UserFacingNodeError(
                    f"Column {column.id!r} must contain lists for concat_list."
                )
            result.extend(value)
        return result
    text = [str(v) for v in present if v != ""]
    if strategy == "join_text":
        return config.text_separator.join(text)
    unique = list(dict.fromkeys(text))
    if strategy == "join_unique":
        return config.unique_separator.join(unique)
    if len(unique) < 2:
        return "".join(unique)
    if strategy == "page_range":
        return f"{text[0]}–{text[-1]}"
    return "mixed"


def _issues(
    config: MergeByKeyConfig,
    key: str | int | float,
    rows: list[Row],
    indices: list[int],
) -> list[tuple[Row, list[int]]]:
    issues: list[tuple[Row, list[int]]] = []
    if config.flag_non_contiguous and indices[-1] - indices[0] + 1 != len(indices):
        issues.append(
            (
                dict(
                    record_key=key,
                    issue_code="non_contiguous",
                    column=config.key_column,
                    message=f"Key {key!r} reappears after another record.",
                ),
                indices,
            )
        )
    for name in config.consistency_columns:
        for index in indices[1:]:
            first = rows[indices[0]][name]
            actual = rows[index][name]
            if actual != first:
                issues.append(
                    (
                        dict(
                            record_key=key,
                            issue_code="inconsistent",
                            column=name,
                            message=f"Row {index + 1}: {name} differs ({actual!r} vs {first!r}).",
                        ),
                        [indices[0], index],
                    )
                )
    if config.note_column:
        for index in indices:
            note = rows[index][config.note_column]
            if note and str(note).strip():
                issues.append(
                    (
                        dict(
                            record_key=key,
                            issue_code="note",
                            column=config.note_column,
                            message=f"Row {index + 1}: {note}",
                        ),
                        [index],
                    )
                )
    return issues


@TABLES.node(
    operator_id="table.merge_by_key",
    version=1,
    title="Merge fragments by key",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class MergeByKeyNode(Node[MergeByKeyConfig, MergeByKeyInput, MergeByKeyOutput]):
    """Combine rows sharing a key and flag gaps, disagreements and notes for review."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: MergeByKeyConfig,
        inputs: MergeByKeyInput,
        /,
    ) -> MergeByKeyOutput:
        table = inputs.table
        strategies: dict[str, MergeStrategy] = {
            rule.column: rule.strategy for rule in config.column_strategies
        }
        if len(strategies) != len(config.column_strategies):
            raise UserFacingNodeError("Choose only one merge strategy per column.")
        required = [
            config.key_column,
            *strategies,
            *config.consistency_columns,
        ]
        if config.note_column:
            required.append(config.note_column)
        require_columns(table, required)
        if strategies.get(config.key_column, "first") not in ("first", "last"):
            raise UserFacingNodeError("The key must stay unchanged when merging.")
        columns: list[TableColumn] = []
        for column in table.columns:
            strategy = strategies.get(column.id)
            if strategy in (
                "join_text",
                "join_unique",
                "page_range",
                "mixed_source_kind",
            ):
                column = column.model_copy(update={"value_type": TableValueType.TEXT})
            elif strategy == "concat_list":
                column = column.model_copy(update={"value_type": TableValueType.JSON})
            columns.append(column)
        columns.extend(
            extra_columns(
                table,
                [
                    ("_fragment_count", TableValueType.INTEGER),
                    ("_boundary_status", TableValueType.TEXT),
                    ("_continuity_issues", TableValueType.TEXT),
                    ("_needs_review", TableValueType.BOOLEAN),
                ],
            )
        )
        groups: dict[str | int | float, list[int]] = {}
        for index, row in enumerate(table.rows):
            groups.setdefault(record_key(row, config.key_column, index), []).append(
                index
            )
        rows: list[Row] = []
        issues: list[Row] = []
        pairs: list[tuple[int, int]] = []
        issue_pairs: list[tuple[int, int]] = []
        for key, indices in groups.items():
            problems = _issues(config, key, table.rows, indices)
            for issue, sources in problems:
                issue_pairs.extend((len(issues), i) for i in sources)
                issues.append(issue)
            merged: Row = {
                column.id: _merge(
                    [table.rows[i][column.id] for i in indices],
                    column,
                    strategies.get(column.id),
                    config,
                )
                for column in table.columns
            }
            merged.update(
                _fragment_count=len(indices),
                _boundary_status="merged" if len(indices) > 1 else "complete",
                _continuity_issues="\n".join(
                    str(issue["message"]) for issue, _ in problems
                ),
                _needs_review=bool(problems),
            )
            pairs.extend((len(rows), i) for i in indices)
            rows.append(merged)
        context.record_lineage(
            "table",
            output_kind="row",
            mappings=[
                PortExplicitLineage(
                    input_port="table", item_kind="row", pairs=tuple(pairs)
                )
            ],
        )
        context.record_lineage(
            "issues",
            output_kind="row",
            mappings=[
                PortExplicitLineage(
                    input_port="table", item_kind="row", pairs=tuple(issue_pairs)
                )
            ],
        )
        key_type = next(
            c.value_type for c in table.columns if c.id == config.key_column
        )
        issue_columns = [
            TableColumn(
                id=name,
                title=name,
                value_type=key_type if name == "record_key" else TableValueType.TEXT,
            )
            for name in ("record_key", "issue_code", "column", "message")
        ]
        return MergeByKeyOutput(
            table=Table(columns=columns, rows=rows),
            issues=Table(columns=issue_columns, rows=issues),
        )
