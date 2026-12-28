"""Join or link rows to a second table or an ordered list of images."""

import asyncio
from collections.abc import Iterator, Sequence
from typing import Annotated, Literal, Self, final, override

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortExplicitLineage, PortIdentityLineage
from grafy_core.contracts.table import (
    MAX_TABLE_COLUMNS,
    MAX_TABLE_KEY_PAIRS,
    RowMatchCardinality,
    Table,
    TableColumn,
    TableValueType,
)
from grafy_core.nodes import (
    Node,
    NodeExecutionContext,
    UserFacingNodeError,
)
from grafy_core.nodes.config_ui import field_ui, when_all, when_field_in, when_field_neq
from grafy_core.plugins import NodeCachePolicy
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_workbench.sequence_index import (
    sequence_columns,
    sequence_filenames,
    sequence_table,
)
from grafy_workbench.table.record_columns import Row
from grafy_workbench.table.relational_helpers import (
    ColumnReference,
    resolve_column_ids,
    safe_column_id,
)
from grafy_workbench.table.row_matching import match_rows
from grafy_workbench.table.scan_declaration import TABLES, ScanSequence

MAX_JOIN_OUTPUT_ROWS = 100_000
MAX_JOIN_OUTPUT_CELLS = 2_000_000

type JoinHow = Literal[
    "inner",
    "left",
    "right",
    "full",
    "left_anti",
    "left_semi",
    "attach_lineage",
    "links_only",
]

_OUTER_MODES: tuple[str, ...] = ("inner", "left", "right", "full")
_BY_KEY = when_field_neq("match_by", "position")

_HOW_LABELS: dict[str, str] = {
    "inner": "Inner",
    "left": "Left",
    "right": "Right",
    "full": "Full outer",
    "left_anti": "Left anti (unmatched)",
    "left_semi": "Left semi (matched)",
    "attach_lineage": "Attach lineage",
    "links_only": "Links only",
}

_CARDINALITY_LABELS: dict[str, str] = {
    "many_to_many": "Many to many",
    "one_to_one": "One to one",
    "many_to_one": "Many left rows to one right row",
    "one_to_many": "One left row to many right rows",
}


class JoinKey(BaseModel):
    """One left/right column pair in a join key."""

    model_config = ConfigDict(extra="forbid", title="Key pair")

    left: ColumnReference = Field(
        title="Left key column",
        json_schema_extra=field_ui(column_from_port="left"),
    )
    right: ColumnReference = Field(
        title="Right key column",
        json_schema_extra=field_ui(
            column_from_port="right", column_alternate=("scans", sequence_columns())
        ),
    )


class JoinTablesConfig(NodeConfig):
    how: JoinHow = Field(
        default="left",
        title="Join type",
        description=(
            "Attach lineage keeps every left row once with its matching sources. "
            "Links only creates a table of row pairs for two-way selection in Stage."
        ),
        json_schema_extra=field_ui(enum_labels=_HOW_LABELS),
    )
    match_by: Literal["keys", "position"] = Field(
        default="keys",
        title="Match by",
        description="Use row position only when both tables have the same order and row count.",
        json_schema_extra=field_ui(
            widget="segmented",
            enum_labels={"keys": "Key columns", "position": "Row position"},
        ),
    )
    keys: tuple[JoinKey, ...] = Field(
        default=(),
        max_length=MAX_TABLE_KEY_PAIRS,
        title="Key pairs",
        description="Column pairs that must all match.",
        json_schema_extra=field_ui(visible_when=_BY_KEY),
    )
    cardinality: RowMatchCardinality = Field(
        default="many_to_many",
        title="Expected cardinality",
        description="Check the uniqueness of each side's keys before returning a result.",
        json_schema_extra=field_ui(
            enum_labels=_CARDINALITY_LABELS,
            advanced=True,
            visible_when=_BY_KEY,
        ),
    )
    trim_whitespace: bool = Field(
        default=True,
        title="Trim whitespace",
        json_schema_extra=field_ui(
            widget="switch", advanced=True, visible_when=_BY_KEY
        ),
    )
    case_insensitive: bool = Field(
        default=False,
        title="Case insensitive",
        json_schema_extra=field_ui(
            widget="switch", advanced=True, visible_when=_BY_KEY
        ),
    )
    strict_text: bool = Field(
        default=True,
        title="Strict text matching",
        description=(
            "Keep text keys distinct from numbers and preserve leading zeros. "
            'For example, "001", "1" and the number 1 are distinct keys.'
        ),
        json_schema_extra=field_ui(
            widget="switch", advanced=True, visible_when=_BY_KEY
        ),
    )
    match_empty_keys: bool = Field(
        default=False,
        title="Match empty keys",
        description="Allow empty strings to match. Null values never match.",
        json_schema_extra=field_ui(
            widget="switch", advanced=True, visible_when=_BY_KEY
        ),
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
        title="Keep right key columns",
        json_schema_extra=field_ui(
            widget="switch",
            advanced=True,
            visible_when=when_all(_BY_KEY, when_field_in("how", list(_OUTER_MODES))),
        ),
    )

    @model_validator(mode="after")
    def validate_key_pairs(self) -> Self:
        if self.match_by == "position":
            return self
        if not self.keys:
            raise ValueError("Choose at least one key column pair.")
        pairs = [(key.left, key.right) for key in self.keys]
        if len(set(pairs)) != len(pairs):
            raise ValueError("Join key column pairs must be unique.")
        return self


class JoinTablesInput(NodeInput):
    left: Table = Field(title="Left table")
    right: Table | None = Field(default=None, title="Right table")
    scans: ScanSequence | None = Field(
        default=None,
        title="Scans",
        description=(
            "Connect an ordered image list in place of the right table. "
            "Match on position (starting at 1) or original filename."
        ),
    )


class JoinTablesOutput(NodeOutput):
    table: Table = Field(title="Joined table")


def _build_output_columns(
    config: JoinTablesConfig, left: Table, right: Table, right_key_ids: set[str]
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
        if col.id in right_key_ids and not config.keep_right_key:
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


type _LineageMapping = PortIdentityLineage | PortExplicitLineage
type _Matches = Iterator[tuple[int, Sequence[int]]]


def _right_lineage(
    pairs: list[tuple[int, int]], *, scan_count: int | None
) -> list[PortExplicitLineage]:
    if scan_count is None:
        return [
            PortExplicitLineage(
                input_port="right", item_kind="row", pairs=tuple(pairs), role="right"
            )
        ]
    # The right row selects an artifact. Its whole image is item zero.
    # Empty mappings let an unreferenced scan resolve to zero matches.
    by_scan: list[list[tuple[int, int]]] = [[] for _ in range(scan_count)]
    for output_index, scan_index in pairs:
        by_scan[scan_index].append((output_index, 0))
    return [
        PortExplicitLineage(
            input_port="scans",
            input_index=index,
            item_kind="item",
            pairs=tuple(matches),
            role="right",
        )
        for index, matches in enumerate(by_scan)
    ]


def _join_rows(
    config: JoinTablesConfig, left: Table, source: Table | list[str | None]
) -> tuple[JoinTablesOutput, list[_LineageMapping]]:
    """Run in a worker thread; returns the constructed output + lineage.

    The full `JoinTablesOutput` (including Pydantic `Table` validation) is
    built here so the asyncio event loop never re-runs validation.
    """
    if isinstance(source, Table):
        right, scan_count = source, None
    else:
        right, scan_count = sequence_table(source), len(source)
    if config.match_by == "position":
        right_key_ids: set[str] = set()
        if len(left.rows) != len(right.rows):
            raise UserFacingNodeError(
                "Matching by row position requires equal row counts."
            )
        matches: _Matches = ((i, (i,)) for i in range(len(left.rows)))
    else:
        left_ids = resolve_column_ids(
            left.columns, (key.left for key in config.keys), source="Left table"
        )
        right_ids = resolve_column_ids(
            right.columns, (key.right for key in config.keys), source="Right table"
        )
        right_key_ids = set(right_ids.values())
        matches = match_rows(
            left,
            right,
            on=[(left_ids[key.left], right_ids[key.right]) for key in config.keys],
            trim_whitespace=config.trim_whitespace,
            case_insensitive=config.case_insensitive,
            strict_text=config.strict_text,
            match_empty_keys=config.match_empty_keys,
            cardinality=config.cardinality,
        )

    if config.how in ("left_anti", "left_semi"):
        return _join_semi_anti(config, left, matches)
    if config.how == "attach_lineage":
        aligned_tables = config.match_by == "position" and scan_count is None
        return _attach_lineage(
            left, None if aligned_tables else matches, scan_count=scan_count
        )
    if config.how == "links_only":
        return _links_only(matches, scan_count=scan_count)
    return _join_outer(
        config, left, right, matches, right_key_ids, scan_count=scan_count
    )


def _join_semi_anti(
    config: JoinTablesConfig, left: Table, matches: _Matches
) -> tuple[JoinTablesOutput, list[_LineageMapping]]:
    """Left semi/anti join: output carries only left columns, each row at most once.

    Budget checks run ONLY when a row is actually emitted (after the
    qualification check), so 100,000 qualifying rows followed by excluded
    rows succeed cleanly.
    """
    columns = list(left.columns)
    rows: list[Row] = []
    left_pairs: list[tuple[int, int]] = []
    for index, right_indices in matches:
        matched = bool(right_indices)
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
        rows.append(left.rows[index])

    table = Table(columns=columns, rows=rows)
    output = JoinTablesOutput(table=table)
    lineage: list[_LineageMapping] = [
        PortExplicitLineage(
            input_port="left",
            item_kind="row",
            pairs=tuple(left_pairs),
            role="left",
        )
    ]
    return output, lineage


def _join_outer(
    config: JoinTablesConfig,
    left: Table,
    right: Table,
    matches: _Matches,
    right_key_ids: set[str],
    *,
    scan_count: int | None,
) -> tuple[JoinTablesOutput, list[_LineageMapping]]:
    columns, right_id_map = _build_output_columns(config, left, right, right_key_ids)
    left_ids = [c.id for c in left.columns]
    right_source_ids = list(right_id_map.keys())
    right_target_ids = [right_id_map[s] for s in right_source_ids]
    num_columns = len(columns)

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

    for l_index, right_indices in matches:
        if right_indices:
            for r_index in right_indices:
                out_index = emit(left.rows[l_index], right.rows[r_index])
                left_pairs.append((out_index, l_index))
                right_pairs.append((out_index, r_index))
                matched_right.add(r_index)
        elif config.how in ("left", "full"):
            out_index = emit(left.rows[l_index], None)
            left_pairs.append((out_index, l_index))

    if config.how in ("right", "full"):
        for r_index, r_row in enumerate(right.rows):
            if r_index in matched_right:
                continue
            out_index = emit(None, r_row)
            right_pairs.append((out_index, r_index))

    table = Table(columns=columns, rows=rows)
    output = JoinTablesOutput(table=table)
    mappings: list[_LineageMapping] = []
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
        mappings.extend(_right_lineage(right_pairs, scan_count=scan_count))
    return output, mappings


def _attach_lineage(
    left: Table, matches: _Matches | None, *, scan_count: int | None
) -> tuple[JoinTablesOutput, list[_LineageMapping]]:
    """Keep every left row once and attach every matching right row as lineage."""

    if len(left.rows) > MAX_JOIN_OUTPUT_ROWS:
        raise UserFacingNodeError(
            f"Join output exceeds the limit of {MAX_JOIN_OUTPUT_ROWS} rows."
        )
    if left.columns and len(left.columns) * len(left.rows) > MAX_JOIN_OUTPUT_CELLS:
        raise UserFacingNodeError(
            f"Join output exceeds the limit of {MAX_JOIN_OUTPUT_CELLS} cells "
            f"({len(left.columns)} columns). Reduce the input size or add filters."
        )

    output = JoinTablesOutput(table=left)
    mappings: list[_LineageMapping] = [
        PortIdentityLineage(
            input_port="left", item_kind="row", count=len(left.rows), role="left"
        )
    ]
    if matches is None:
        mappings.append(
            PortIdentityLineage(
                input_port="right", item_kind="row", count=len(left.rows), role="right"
            )
        )
        return output, mappings

    right_pairs: list[tuple[int, int]] = []
    for left_index, right_indices in matches:
        for right_index in right_indices:
            if len(right_pairs) >= MAX_JOIN_OUTPUT_ROWS:
                raise UserFacingNodeError(
                    f"Join lineage exceeds the limit of {MAX_JOIN_OUTPUT_ROWS} "
                    "matched row pairs. Reduce the input size or add key columns."
                )
            right_pairs.append((left_index, right_index))
    mappings.extend(_right_lineage(right_pairs, scan_count=scan_count))
    return output, mappings


def _links_only(
    matches: _Matches,
    *,
    scan_count: int | None,
) -> tuple[JoinTablesOutput, list[_LineageMapping]]:
    """Materialize one row per match and mark its lineage as a relation."""

    columns = [
        TableColumn(
            id="left_row",
            title="Left row",
            value_type=TableValueType.INTEGER,
        ),
        TableColumn(
            id="right_row",
            title="Right row",
            value_type=TableValueType.INTEGER,
        ),
    ]
    rows: list[Row] = []
    left_pairs: list[tuple[int, int]] = []
    right_pairs: list[tuple[int, int]] = []
    for left_index, right_indices in matches:
        for right_index in right_indices:
            if len(rows) >= MAX_JOIN_OUTPUT_ROWS:
                raise UserFacingNodeError(
                    f"Join output exceeds the limit of {MAX_JOIN_OUTPUT_ROWS} rows. "
                    "Reduce the input size or add filter conditions."
                )
            _check_cell_budget(len(columns), len(rows))
            output_index = len(rows)
            rows.append({"left_row": left_index, "right_row": right_index})
            left_pairs.append((output_index, left_index))
            right_pairs.append((output_index, right_index))

    output = JoinTablesOutput(table=Table(columns=columns, rows=rows))
    mappings: list[_LineageMapping] = [
        PortExplicitLineage(
            input_port="left",
            item_kind="row",
            pairs=tuple(left_pairs),
            role="left",
        ),
        *_right_lineage(right_pairs, scan_count=scan_count),
    ]
    return output, mappings


@TABLES.node(
    operator_id="table.join",
    version=1,
    title="Join tables",
    cache_policy=NodeCachePolicy.EXACT,
    factory=lambda ctx: JoinTablesNode(ctx.values),
)
@final
class JoinTablesNode(Node[JoinTablesConfig, JoinTablesInput, JoinTablesOutput]):
    """Join or link a table with another table or ordered scans using keys or row position."""

    def __init__(self, values: ArtifactValues | None = None) -> None:
        self._values = values

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: JoinTablesConfig,
        inputs: JoinTablesInput,
        /,
    ) -> JoinTablesOutput:
        source: Table | list[str | None]
        if inputs.right is not None and inputs.scans is None:
            source = inputs.right
        elif inputs.scans is not None and inputs.right is None:
            source = await sequence_filenames(
                inputs.scans, self._values, context.workspace_id
            )
        else:
            raise UserFacingNodeError("Connect exactly one of Right table or Scans.")
        output, mappings = await asyncio.to_thread(
            _join_rows, config, inputs.left, source
        )
        if mappings:
            context.record_lineage(
                "table",
                output_kind="row",
                mappings=mappings,
                relation=config.how == "links_only",
            )
        return output
