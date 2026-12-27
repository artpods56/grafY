"""Join two tables on key columns with SQL-style match semantics."""

import asyncio
from typing import Annotated, Any, Literal, final, override

from pydantic import Field, StringConstraints

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.table import (
    MAX_TABLE_COLUMNS,
    Table,
    TableColumn,
    TableValue,
)
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.config_ui import field_ui, when_field_in
from grafy_core.plugins import NodeCachePolicy
from grafy_workbench.table.declaration import TABLES
from grafy_workbench.table.record_columns import ColumnId, Row
from grafy_workbench.table.relational_helpers import (
    canonical_scalar_key,
    require_columns_bounded,
    safe_column_id,
)

MAX_JOIN_OUTPUT_ROWS = 100_000
MAX_JOIN_OUTPUT_CELLS = 2_000_000

type JoinHow = Literal["inner", "left", "right", "full", "left_anti", "left_semi"]

_OUTER_MODES: tuple[str, ...] = ("inner", "left", "right", "full")

_HOW_LABELS: dict[str, str] = {
    "inner": "Inner",
    "left": "Left",
    "right": "Right",
    "full": "Full outer",
    "left_anti": "Left anti (unmatched)",
    "left_semi": "Left semi (matched)",
}


class JoinTablesConfig(NodeConfig):
    how: JoinHow = Field(
        default="left",
        title="Join type",
        json_schema_extra=field_ui(enum_labels=_HOW_LABELS),
    )
    left_key: ColumnId = Field(
        title="Left key column",
        json_schema_extra=field_ui(column_from_port="left"),
    )
    right_key: ColumnId = Field(
        title="Right key column",
        json_schema_extra=field_ui(column_from_port="right"),
    )
    trim_whitespace: bool = Field(
        default=True,
        title="Trim whitespace",
        json_schema_extra=field_ui(widget="switch", advanced=True),
    )
    case_insensitive: bool = Field(
        default=False,
        title="Case insensitive",
        json_schema_extra=field_ui(widget="switch", advanced=True),
    )
    match_empty_keys: bool = Field(
        default=False,
        title="Match empty keys",
        description="If false, empty or null keys never match across tables.",
        json_schema_extra=field_ui(widget="switch", advanced=True),
    )
    right_prefix: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)
    ] = Field(
        default="right_",
        title="Right column prefix",
        description=(
            "Prefix applied to right-table column IDs that collide with "
            "left-table columns."
        ),
        json_schema_extra=field_ui(
            advanced=True,
            visible_when=when_field_in("how", list(_OUTER_MODES)),
        ),
    )
    keep_right_key: bool = Field(
        default=False,
        title="Keep right key column",
        json_schema_extra=field_ui(
            widget="switch",
            advanced=True,
            visible_when=when_field_in("how", list(_OUTER_MODES)),
        ),
    )


class JoinTablesInput(NodeInput):
    left: Table = Field(title="Left table")
    right: Table = Field(title="Right table")


class JoinTablesOutput(NodeOutput):
    table: Table = Field(title="Joined table")


def _canonical_key(
    cell: TableValue, config: JoinTablesConfig
) -> tuple[str, Any] | None:
    """Canonical join key for a cell; None means the row never matches.

    Delegates to `canonical_scalar_key` for exact Fraction-based numeric
    equality (`0.1` matches `"0.1"`, `1` matches `1.0` matches `"1"`,
    `2**53 != 2**53 + 1`, `10**400` never overflows). Bools are distinct
    from ints. Non-finite floats get a dedicated tag that never matches
    strings. None never matches (SQL semantics). Empty strings never match
    unless ``match_empty_keys``. When `trim_whitespace=False`, `" 1 "` does
    NOT match `"1"`. List/dict cells use recursive structural keys (sorted
    dict keys, tagged non-finite floats).
    """
    if cell is None:
        return None
    if isinstance(cell, str):
        text = cell.strip() if config.trim_whitespace else cell
        if config.case_insensitive:
            text = text.casefold()
        if not config.match_empty_keys and text == "":
            return None
    key = canonical_scalar_key(
        cell,
        trim_whitespace=config.trim_whitespace,
        case_insensitive=config.case_insensitive,
    )
    if key[0] == "null":
        return None
    return key


def _build_output_columns(
    config: JoinTablesConfig, left: Table, right: Table
) -> tuple[list[TableColumn], dict[str, str]]:
    """Build output columns and the right-source-to-output-ID mapping.

    Every generated column ID is at most 255 chars (prefix + numeric suffix
    space is reserved, truncated base is stripped). Raises before constructing
    Table if MAX_TABLE_COLUMNS would be exceeded.
    """
    columns: list[TableColumn] = list(left.columns)
    taken = {c.id for c in columns}
    right_id_map: dict[str, str] = {}
    for col in right.columns:
        if col.id == config.right_key and not config.keep_right_key:
            continue
        if len(taken) >= MAX_TABLE_COLUMNS:
            raise UserFacingNodeError(
                f"Join output exceeds the limit of {MAX_TABLE_COLUMNS} columns."
            )
        target_id = safe_column_id(col.id, config.right_prefix, taken)
        taken.add(target_id)
        right_id_map[col.id] = target_id
        columns.append(
            TableColumn(
                id=target_id,
                title=col.title,
                value_type=col.value_type,
                identity_hint=col.identity_hint,
            )
        )
    return columns, right_id_map


def _check_cell_budget(num_columns: int, emitted_rows: int) -> None:
    """Raise before materializing rows that would exceed the cell budget."""
    if num_columns * (emitted_rows + 1) > MAX_JOIN_OUTPUT_CELLS:
        raise UserFacingNodeError(
            f"Join output exceeds the limit of {MAX_JOIN_OUTPUT_CELLS} cells "
            f"({num_columns} columns). Reduce the input size or add filters."
        )


def _join_rows(
    config: JoinTablesConfig, left: Table, right: Table
) -> tuple[JoinTablesOutput, list[PortExplicitLineage]]:
    """Run in a worker thread; returns the constructed output + lineage.

    The full `JoinTablesOutput` (including Pydantic `Table` validation) is
    built here so the asyncio event loop never re-runs validation.
    """
    require_columns_bounded(left, [config.left_key])
    require_columns_bounded(right, [config.right_key])

    if config.how in ("left_anti", "left_semi"):
        return _join_semi_anti(config, left, right)
    return _join_outer(config, left, right)


def _join_semi_anti(
    config: JoinTablesConfig, left: Table, right: Table
) -> tuple[JoinTablesOutput, list[PortExplicitLineage]]:
    """Left semi/anti join: output carries only left columns, each row at most once.

    Budget checks run ONLY when a row is actually emitted (after the
    qualification check), so 100,000 qualifying rows followed by excluded
    rows succeed cleanly.
    """
    right_keys: set[tuple[str, Any]] = set()
    for row in right.rows:
        key = _canonical_key(row[config.right_key], config)
        if key is not None:
            right_keys.add(key)

    columns = list(left.columns)
    rows: list[Row] = []
    left_pairs: list[tuple[int, int]] = []
    for index, row in enumerate(left.rows):
        key = _canonical_key(row[config.left_key], config)
        matched = key is not None and key in right_keys
        if config.how == "left_semi" and not matched:
            continue
        if config.how == "left_anti" and matched:
            continue
        # Budget checks only when a row is actually going to be emitted.
        if len(rows) >= MAX_JOIN_OUTPUT_ROWS:
            raise UserFacingNodeError(
                f"Join output exceeds the limit of {MAX_JOIN_OUTPUT_ROWS} rows."
            )
        _check_cell_budget(len(columns), len(rows))
        left_pairs.append((len(rows), index))
        rows.append(row)

    table = Table(columns=columns, rows=rows)
    output = JoinTablesOutput(table=table)
    lineage = [
        PortExplicitLineage(
            input_port="left",
            item_kind="row",
            pairs=tuple(left_pairs),
            role="left",
        )
    ]
    return output, lineage


def _join_outer(
    config: JoinTablesConfig, left: Table, right: Table
) -> tuple[JoinTablesOutput, list[PortExplicitLineage]]:
    columns, right_id_map = _build_output_columns(config, left, right)
    left_ids = [c.id for c in left.columns]
    right_source_ids = list(right_id_map.keys())
    right_target_ids = [right_id_map[s] for s in right_source_ids]
    num_columns = len(columns)

    right_index: dict[tuple[str, Any], list[int]] = {}
    for r_index, row in enumerate(right.rows):
        key = _canonical_key(row[config.right_key], config)
        if key is not None:
            right_index.setdefault(key, []).append(r_index)

    rows: list[Row] = []
    left_pairs: list[tuple[int, int]] = []
    right_pairs: list[tuple[int, int]] = []
    matched_right: set[int] = set()

    def emit(left_row: Row | None, right_row: Row | None) -> int:
        if len(rows) >= MAX_JOIN_OUTPUT_ROWS:
            raise UserFacingNodeError(
                f"Join output exceeds the limit of {MAX_JOIN_OUTPUT_ROWS} rows. "
                "Reduce the input size or add filter conditions."
            )
        _check_cell_budget(num_columns, len(rows))
        out_index = len(rows)
        out: Row = {}
        if left_row is not None:
            for cid in left_ids:
                out[cid] = left_row[cid]
        else:
            for cid in left_ids:
                out[cid] = None
        if right_row is not None:
            for src, dst in zip(right_source_ids, right_target_ids, strict=True):
                out[dst] = right_row[src]
        else:
            for dst in right_target_ids:
                out[dst] = None
        rows.append(out)
        return out_index

    for l_index, l_row in enumerate(left.rows):
        key = _canonical_key(l_row[config.left_key], config)
        matches = right_index.get(key, []) if key is not None else []
        if matches:
            for r_index in matches:
                out_index = emit(l_row, right.rows[r_index])
                left_pairs.append((out_index, l_index))
                right_pairs.append((out_index, r_index))
                matched_right.add(r_index)
        elif config.how in ("left", "full"):
            out_index = emit(l_row, None)
            left_pairs.append((out_index, l_index))

    if config.how in ("right", "full"):
        for r_index, r_row in enumerate(right.rows):
            if r_index in matched_right:
                continue
            out_index = emit(None, r_row)
            right_pairs.append((out_index, r_index))

    table = Table(columns=columns, rows=rows)
    output = JoinTablesOutput(table=table)
    mappings: list[PortExplicitLineage] = []
    if left_pairs:
        mappings.append(
            PortExplicitLineage(
                input_port="left",
                item_kind="row",
                pairs=tuple(left_pairs),
                role="left",
            )
        )
    if right_pairs:
        mappings.append(
            PortExplicitLineage(
                input_port="right",
                item_kind="row",
                pairs=tuple(right_pairs),
                role="right",
            )
        )
    return output, mappings


@TABLES.node(
    operator_id="table.join",
    version=1,
    title="Join tables",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class JoinTablesNode(Node[JoinTablesConfig, JoinTablesInput, JoinTablesOutput]):
    """Join two tables on key columns with inner, outer, semi, and anti modes."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: JoinTablesConfig,
        inputs: JoinTablesInput,
        /,
    ) -> JoinTablesOutput:
        output, mappings = await asyncio.to_thread(
            _join_rows, config, inputs.left, inputs.right
        )
        if mappings:
            context.record_lineage("table", output_kind="row", mappings=mappings)
        return output
