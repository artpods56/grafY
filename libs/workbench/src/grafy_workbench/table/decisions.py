"""Apply a keyed human decision table onto source rows.

The decisions table uses fixed column ids: ``record_key``,
``decision_status``, ``picked_candidate``, ``decision_lon``,
``decision_lat``, ``decision_note``, ``field_overrides``,
``based_on_hash``, ``decided_by``, ``decided_at``, plus the optional
``evidence`` and ``inspection_context`` JSON columns an agent proposal
carries. This node reads the key, status, picked candidate, coordinates,
note, field overrides, and review snapshot. Status values written by Review are
``approved``, ``picked``, ``manual_pin``, ``edited``, and ``rejected``;
an agent writes ``proposed`` and ``handback``, which are never verified
and never applied to the source row.
"""

import math
from collections.abc import Mapping, Sequence
from typing import Annotated, Literal, cast, final, override

from pydantic import Field, StringConstraints, ValidationError

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.config_ui import field_ui
from grafy_core.lineage import PortExplicitLineage
from grafy_core.node_context import (
    MAX_NODE_ERROR_MESSAGE_LENGTH,
    UserFacingNodeError,
)
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.plugins import NodeCachePolicy
from grafy_core.table_contracts import (
    Table,
    TableColumn,
    TableColumnLookupError,
    TableValue,
    TableValueType,
    resolve_table_column,
)

from grafy_workbench.table.decision_snapshots import (
    compute_row_snapshot_hash,
    decision_snapshot_hash,
)
from grafy_workbench.table.declaration import TABLES

type ColumnId = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)
]

DECISION_KEY_COL = "record_key"
DECISION_STATUS_COL = "decision_status"
DECISION_CANDIDATE_COL = "picked_candidate"
DECISION_LON_COL = "decision_lon"
DECISION_LAT_COL = "decision_lat"
DECISION_NOTE_COL = "decision_note"
DECISION_PATCH_COL = "field_overrides"
DECISION_BASED_ON_COL = "based_on_hash"
DECISION_BY_COL = "decided_by"
DECISION_AT_COL = "decided_at"
DECISION_EVIDENCE_COL = "evidence"
DECISION_CONTEXT_COL = "inspection_context"

#: Statuses a human verified; only these enter the ``decisions`` (Verified
#: gold) output table.
VERIFIED_DECISION_STATUSES = frozenset({"approved", "picked", "manual_pin", "edited"})
#: Statuses an agent writes. They are proposals, not decisions: they never
#: enter the gold table and never mutate the source row on ``resolved``.
UNVERIFIED_PROPOSAL_STATUSES = frozenset({"proposed", "handback"})
_ADDED_DECISION_COLUMNS = (DECISION_STATUS_COL, DECISION_NOTE_COL)


class ApplyTableDecisionsConfig(NodeConfig):
    key_column: ColumnId = Field(
        title="Key column",
        description="Stable identifier column matching decisions back to input rows across re-runs.",
        json_schema_extra=field_ui(column_from_port="items"),
    )
    mode: Literal["single_row", "candidate_groups"] = Field(
        default="single_row",
        title="Input shape",
        description="One row per item, or several candidate rows that share one key.",
        json_schema_extra=field_ui(
            widget="segmented",
            enum_labels={
                "single_row": "One row",
                "candidate_groups": "Candidates",
            },
        ),
    )
    label_column: ColumnId | None = Field(
        default=None,
        title="Label column",
        description="Column shown as the item title in the review queue.",
        json_schema_extra=field_ui(column_from_port="items"),
    )
    lon_column: ColumnId | None = Field(
        default=None,
        title="Longitude column",
        description="WGS84 longitude column updated when moving or dropping a pin on the map.",
        json_schema_extra=field_ui(
            column_from_port="items",
            column_types=("number", "integer", "decimal"),
        ),
    )
    lat_column: ColumnId | None = Field(
        default=None,
        title="Latitude column",
        description="WGS84 latitude column updated when moving or dropping a pin on the map.",
        json_schema_extra=field_ui(
            column_from_port="items",
            column_types=("number", "integer", "decimal"),
        ),
    )
    candidate_source_column: ColumnId | None = Field(
        default=None,
        title="Candidate source column",
        description="Identifies each candidate source in candidate groups mode.",
        json_schema_extra=field_ui(column_from_port="items"),
    )
    candidate_key_column: ColumnId | None = Field(
        default=None,
        title="Record key in candidates",
        description="Matches the item key. Defaults to the same column ID.",
        json_schema_extra=field_ui(column_from_port="candidates"),
    )
    candidate_id_column: ColumnId | None = Field(
        default=None,
        title="Candidate ID",
        description="Unique within each record. Defaults to candidate_id.",
        json_schema_extra=field_ui(column_from_port="candidates"),
    )
    candidate_label_column: ColumnId | None = Field(
        default=None,
        title="Candidate label",
        description="Text shown in the related candidates list and on pins.",
        json_schema_extra=field_ui(column_from_port="candidates", advanced=True),
    )
    candidate_lon_column: ColumnId | None = Field(
        default=None,
        title="Candidate longitude",
        description="WGS84 longitude of a related record.",
        json_schema_extra=field_ui(column_from_port="candidates", advanced=True),
    )
    candidate_lat_column: ColumnId | None = Field(
        default=None,
        title="Candidate latitude",
        description="WGS84 latitude of a related record.",
        json_schema_extra=field_ui(column_from_port="candidates", advanced=True),
    )
    auto_status_column: ColumnId | None = Field(
        default=None,
        title="Auto-status column",
        description="Optional column marking rows already auto-resolved.",
        json_schema_extra=field_ui(column_from_port="items"),
    )
    auto_resolved_value: str = Field(
        default="auto_agreed",
        title="Auto-resolved value",
    )
    drop_rejected: bool = Field(
        default=False,
        title="Omit rejected rows from resolved output",
        json_schema_extra=field_ui(widget="switch"),
    )


class ApplyTableDecisionsInput(NodeInput):
    items: Table = Field(
        title="Items",
        description="Source table, one row per record or candidate rows grouped by the key column.",
    )
    candidates: Table | None = Field(
        default=None,
        title="Related candidates",
        description="Optional alternatives joined by record key. Choosing one replaces matching fields and adds candidate-only columns.",
    )
    decisions: Table | None = Field(
        default=None,
        title="Decisions",
        description="Human decision table keyed by record_key.",
    )


class ApplyTableDecisionsOutput(NodeOutput):
    resolved: Table = Field(
        title="Resolved table",
        description="One row per key with human decisions applied over automatic inputs.",
    )
    decisions: Table = Field(
        title="Verified decisions",
        description=(
            "Rows a person verified (approved, picked, manual_pin, edited), ready "
            "as gold data. Stale, rejected, pending and unverified agent proposals "
            "(proposed, handback) stay out."
        ),
    )


def _record_key(value: TableValue) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        if value.strip() == "":
            return None
        return value
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if not math.isfinite(value):
            return None
        # Review serializes integral numeric cells through JavaScript String().
        return str(int(value)) if value.is_integer() else str(value)
    return None


def _optional_column(columns: list[TableColumn], reference: str | None) -> str | None:
    if reference is None:
        return None
    return resolve_table_column(columns, reference)


def _coordinate(value: TableValue, limit: int) -> bool:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return False
    return -limit <= value <= limit


def decision_needs_review(
    decision: Mapping[str, TableValue],
    rows: Sequence[Mapping[str, TableValue]],
    key_column: str,
    *,
    point_configured: bool,
    related: Mapping[str, TableValue] | None = None,
) -> bool:
    """Compare the evidence before applying any saved pick or override."""
    status = _decision_status(decision)
    if status in UNVERIFIED_PROPOSAL_STATUSES:
        return False
    if DECISION_BASED_ON_COL not in decision:
        # Older hand-authored tables have no snapshot column at all.
        return False
    saved = decision[DECISION_BASED_ON_COL]
    picked = decision.get(DECISION_CANDIDATE_COL)
    if (
        status == "manual_pin"
        and point_configured
        and picked is None
        and not decision.get(DECISION_PATCH_COL)
        and _coordinate(decision.get(DECISION_LON_COL), 180)
        and _coordinate(decision.get(DECISION_LAT_COL), 90)
    ):
        # A standalone pin supplies both coordinates independently of the match.
        return False
    if not saved:
        # A Review row with a blank snapshot needs one explicit confirmation.
        return True
    if isinstance(picked, str) and picked.startswith("related:"):
        # Earlier snapshots did not cover the chosen row. Reconfirm once.
        return related is None or saved != decision_snapshot_hash(
            rows, key_column, related
        )
    if saved == decision_snapshot_hash(rows, key_column):
        return False
    # Matched rows saved before ordinal normalization included match_id.
    if key_column == "reference_id" and saved == compute_row_snapshot_hash(rows):
        return False
    return True


def selected_candidate_indices(
    table: Table,
    foreign: str,
    identity: str,
    decisions: Mapping[str, Mapping[str, TableValue]],
) -> dict[str, int]:
    """Index the selected rows only. A repeated ID cannot identify a pick."""
    selected: dict[str, int] = {}
    ambiguous: set[str] = set()
    for i, row in enumerate(table.rows):
        key = _record_key(row[foreign])
        candidate_id = _record_key(row[identity])
        if key is None or candidate_id is None or key in ambiguous:
            continue
        decision = decisions.get(key)
        if (
            decision is None
            or decision.get(DECISION_CANDIDATE_COL) != f"related:{candidate_id.strip()}"
        ):
            continue
        if key in selected:
            if DECISION_BASED_ON_COL in decision:
                # The ambiguous pick fails snapshot validation below.
                ambiguous.add(key)
                del selected[key]
                continue
            raise UserFacingNodeError(
                f"Duplicate candidate ID {candidate_id!r} for record {key!r}."
            )
        selected[key] = i
    return selected


def _index_related(
    table: Table | None,
    config: ApplyTableDecisionsConfig,
    key_column: str,
    lon_column: str | None,
    lat_column: str | None,
    output_columns: list[TableColumn],
    decisions: dict[str, dict[str, TableValue]],
) -> dict[str, tuple[int, dict[str, TableValue]]]:
    if table is None:
        return {}
    columns = table.columns
    foreign = resolve_table_column(
        columns, config.candidate_key_column or config.key_column
    )
    identity = resolve_table_column(
        columns, config.candidate_id_column or "candidate_id"
    )
    _optional_column(columns, config.candidate_label_column)
    lon = _optional_column(columns, config.candidate_lon_column)
    lat = _optional_column(columns, config.candidate_lat_column)
    # Keep the schema stable even before a reviewer makes the first choice.
    existing = {col.id for col in output_columns}
    output_columns.extend(
        col
        for col in columns
        if col.id != foreign
        and col.id not in existing
        and col.id not in _ADDED_DECISION_COLUMNS
    )
    # Unselectable rows can still be inspected. Materialize only actual choices.
    index: dict[str, tuple[int, dict[str, TableValue]]] = {}
    selected = selected_candidate_indices(table, foreign, identity, decisions)
    for key, i in selected.items():
        row = table.rows[i]
        fields = dict(row)
        if lon and lon_column:
            fields[lon_column] = row[lon]
        if lat and lat_column:
            fields[lat_column] = row[lat]
        fields.pop(key_column, None)
        fields.pop(foreign, None)
        index[key] = i, fields
    return index


def _index_decisions(
    decisions: Table | None,
) -> tuple[dict[str, dict[str, TableValue]], dict[str, int]]:
    """Decision rows by key, plus the 0-based source row index of each key."""
    if decisions is None:
        return {}, {}
    by_key: dict[str, dict[str, TableValue]] = {}
    row_indices: dict[str, int] = {}
    for row_index, row in enumerate(decisions.rows):
        key = _record_key(row.get(DECISION_KEY_COL))
        if key is None:
            continue
        if key in by_key:
            raise UserFacingNodeError(
                f"Duplicate decision for key {key!r}. Remove one in Review."
            )
        by_key[key] = dict(row)
        row_indices[key] = row_index
    return by_key, row_indices


def _group_rows(
    rows: list[dict[str, TableValue]], key_column: str
) -> tuple[dict[str, list[dict[str, TableValue]]], dict[str, list[int]]]:
    """Group rows by key, plus the 0-based source row indices of each group."""
    groups: dict[str, list[dict[str, TableValue]]] = {}
    group_indices: dict[str, list[int]] = {}
    for row_index, row in enumerate(rows):
        key = _record_key(row.get(key_column))
        if key is None:
            raise UserFacingNodeError(
                f"Input table contains a row with an empty key in column {key_column!r}."
            )
        group = groups.get(key)
        if group is None:
            group = []
            groups[key] = group
            group_indices[key] = []
        group.append(dict(row))
        group_indices[key].append(row_index)
    return groups, group_indices


def _same_candidate(value: TableValue, picked: TableValue) -> bool:
    if value == picked:
        return True
    if value is None or picked is None:
        return False
    if isinstance(value, list | dict) or isinstance(picked, list | dict):
        return False
    return str(value) == str(picked)


def _select_base(
    group_rows: list[dict[str, TableValue]],
    decision: dict[str, TableValue] | None,
    *,
    mode: Literal["single_row", "candidate_groups"],
    candidate_column: str | None,
) -> dict[str, TableValue]:
    base = group_rows[0]
    if decision is None or mode != "candidate_groups" or candidate_column is None:
        return base
    picked = decision.get(DECISION_CANDIDATE_COL)
    if picked is None:
        return base
    for candidate in group_rows:
        if _same_candidate(candidate.get(candidate_column), picked):
            return candidate
    return base


def _decision_status(decision: Mapping[str, TableValue]) -> str:
    raw = decision.get(DECISION_STATUS_COL)
    if isinstance(raw, str) and raw.strip():
        return raw.strip()
    return "edited"


def _undecided_status(
    base: dict[str, TableValue],
    auto_column: str | None,
    auto_resolved_value: str,
) -> str:
    """Pending, or the auto-resolved value when that column already matches.

    The source column itself is left unchanged. ``decision_status`` records
    the same auto-resolved value so a later step can tell it from pending.
    """

    if auto_column is None:
        return "pending"
    if base.get(auto_column) == auto_resolved_value:
        return auto_resolved_value
    return "pending"


def _override_column_id(raw: str) -> str:
    if raw == "" or raw != raw.strip() or len(raw) > 255:
        raise UserFacingNodeError(
            f"Field override column id {raw!r} is not a valid table column id."
        )
    return raw


def _apply_overrides(
    row: dict[str, TableValue], decision: dict[str, TableValue]
) -> None:
    overrides = decision.get(DECISION_PATCH_COL)
    if overrides is None:
        return
    if not isinstance(overrides, dict):
        raise UserFacingNodeError(
            "Field overrides must be a JSON object of column ids to values."
        )
    typed = cast(dict[str, TableValue], overrides)
    for column_id, value in typed.items():
        row[_override_column_id(column_id)] = value


def _apply_decision_to_row(
    base_row: dict[str, TableValue],
    decision: dict[str, TableValue],
    status: str,
    lon_column: str | None,
    lat_column: str | None,
) -> dict[str, TableValue]:
    row = dict(base_row)
    _apply_overrides(row, decision)
    if lon_column is not None and decision.get(DECISION_LON_COL) is not None:
        row[lon_column] = decision[DECISION_LON_COL]
    if lat_column is not None and decision.get(DECISION_LAT_COL) is not None:
        row[lat_column] = decision[DECISION_LAT_COL]
    note = decision.get(DECISION_NOTE_COL)
    if note is not None and not isinstance(note, str):
        raise UserFacingNodeError("Decision note must be text.")
    row[DECISION_STATUS_COL] = status
    row[DECISION_NOTE_COL] = note
    return row


def _unverified_row(
    base_row: dict[str, TableValue],
    decision: dict[str, TableValue],
    status: str,
) -> dict[str, TableValue]:
    """A stale decision or proposal leaves the source row untouched.

    An agent proposal is not a human decision, so its picked candidate,
    coordinates and field overrides never land on the row: only the status
    and the note are set, and the source row's own values stay intact.
    """

    row = dict(base_row)
    note = decision.get(DECISION_NOTE_COL)
    if note is not None and not isinstance(note, str):
        raise UserFacingNodeError("Decision note must be text.")
    row[DECISION_STATUS_COL] = status
    row[DECISION_NOTE_COL] = note
    return row


def _value_type(value: TableValue) -> TableValueType:
    if value is None:
        return TableValueType.UNKNOWN
    if isinstance(value, bool):
        return TableValueType.BOOLEAN
    if isinstance(value, int):
        return TableValueType.INTEGER
    if isinstance(value, float):
        return TableValueType.NUMBER
    if isinstance(value, str):
        return TableValueType.TEXT
    return TableValueType.JSON


def _unify_value_types(
    current: TableValueType, incoming: TableValueType
) -> TableValueType:
    if current is TableValueType.UNKNOWN:
        return incoming
    if incoming is TableValueType.UNKNOWN or current is incoming:
        return current
    if {current, incoming} == {TableValueType.INTEGER, TableValueType.NUMBER}:
        return TableValueType.NUMBER
    return TableValueType.MIXED


def _remember_extra_types(
    row: dict[str, TableValue],
    source_ids: set[str],
    extra_types: dict[str, TableValueType],
) -> None:
    for column_id, value in row.items():
        if column_id in source_ids or column_id in _ADDED_DECISION_COLUMNS:
            continue
        current = extra_types.get(column_id)
        value_type = _value_type(value)
        if current is None:
            extra_types[column_id] = value_type
        else:
            extra_types[column_id] = _unify_value_types(current, value_type)


def _with_decision_columns(
    columns: list[TableColumn], extra_types: dict[str, TableValueType]
) -> list[TableColumn]:
    existing = {column.id for column in columns}
    out = list(columns)
    if DECISION_STATUS_COL not in existing:
        out.append(
            TableColumn(
                id=DECISION_STATUS_COL,
                title="Decision status",
                value_type=TableValueType.TEXT,
            )
        )
        existing.add(DECISION_STATUS_COL)
    if DECISION_NOTE_COL not in existing:
        out.append(
            TableColumn(
                id=DECISION_NOTE_COL,
                title="Decision note",
                value_type=TableValueType.TEXT,
            )
        )
        existing.add(DECISION_NOTE_COL)
    for column_id, value_type in extra_types.items():
        if column_id in existing:
            continue
        out.append(TableColumn(id=column_id, title=column_id, value_type=value_type))
    return out


def _align_row(
    row: dict[str, TableValue], column_ids: list[str]
) -> dict[str, TableValue]:
    return {column_id: row.get(column_id) for column_id in column_ids}


def _validation_message(exc: ValidationError) -> str:
    text = "The resolved table is not valid."
    errors = exc.errors()
    if errors:
        raw = errors[0]["msg"]
        if raw.strip():
            text = raw.removeprefix("Value error, ").strip()
    if len(text) > MAX_NODE_ERROR_MESSAGE_LENGTH:
        text = text[: MAX_NODE_ERROR_MESSAGE_LENGTH - 3] + "..."
    return text


def _table_or_error(
    columns: list[TableColumn], rows: list[dict[str, TableValue]]
) -> Table:
    try:
        return Table(columns=columns, rows=rows)
    except ValidationError as exc:
        raise UserFacingNodeError(_validation_message(exc)) from exc


@TABLES.node(
    operator_id="table.apply_decisions",
    version=1,
    title="Review decisions",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class ApplyTableDecisionsNode(
    Node[ApplyTableDecisionsConfig, ApplyTableDecisionsInput, ApplyTableDecisionsOutput]
):
    """Apply keyed human decisions onto one row per record.

    Rows with no decision are marked pending, and a group uses its first row.
    When that row's auto-status column equals the configured auto-resolved
    value, the row keeps that status and the source column is left unchanged.
    A changed snapshot makes a saved decision stale. Keep its note and the
    original decision input for re-review without applying old corrections.
    Verified decisions are the rows whose status is in
    ``VERIFIED_DECISION_STATUSES``; pending, rejected and the unverified agent
    proposals (``proposed``, ``handback``) stay out of the gold table, and a
    proposal's picked candidate, overrides and coordinates never touch the
    source row on ``resolved`` either.
    """

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: ApplyTableDecisionsConfig,
        inputs: ApplyTableDecisionsInput,
        /,
    ) -> ApplyTableDecisionsOutput:
        decisions_by_key, decision_indices = _index_decisions(inputs.decisions)
        columns = inputs.items.columns
        try:
            key_column = resolve_table_column(columns, config.key_column)
            lon_column = _optional_column(columns, config.lon_column)
            lat_column = _optional_column(columns, config.lat_column)
            candidate_column = _optional_column(columns, config.candidate_source_column)
            output_columns = list(columns)
            related = _index_related(
                inputs.candidates,
                config,
                key_column,
                lon_column,
                lat_column,
                output_columns,
                decisions_by_key,
            )
            auto_column = _optional_column(columns, config.auto_status_column)
            # The label is for the review queue. Resolve it so a bad name fails here.
            _optional_column(columns, config.label_column)
        except TableColumnLookupError as exc:
            raise UserFacingNodeError(str(exc)) from exc

        groups, group_indices = _group_rows(inputs.items.rows, key_column)
        resolved_rows: list[dict[str, TableValue]] = []
        verified_rows: list[dict[str, TableValue]] = []
        resolved_item_pairs: list[tuple[int, int]] = []
        resolved_decision_pairs: list[tuple[int, int]] = []
        verified_item_pairs: list[tuple[int, int]] = []
        verified_decision_pairs: list[tuple[int, int]] = []
        resolved_candidate_pairs: list[tuple[int, int]] = []
        verified_candidate_pairs: list[tuple[int, int]] = []
        extra_types: dict[str, TableValueType] = {}
        source_ids = {column.id for column in output_columns}

        for key, group_rows in groups.items():
            decision = decisions_by_key.get(key)
            dec_idx = decision_indices.get(key)
            status = _decision_status(decision) if decision is not None else ""
            selection = related.get(key)
            candidate = None
            if selection is not None and inputs.candidates is not None:
                candidate = inputs.candidates.rows[selection[0]]
            if decision is not None and decision_needs_review(
                decision,
                group_rows,
                key_column,
                point_configured=lon_column is not None and lat_column is not None,
                related=candidate,
            ):
                status = "stale"
            unverified = status == "stale" or status in UNVERIFIED_PROPOSAL_STATUSES
            base = _select_base(
                group_rows,
                None if unverified else decision,
                mode=config.mode,
                candidate_column=candidate_column,
            )
            if decision is None:
                status = _undecided_status(
                    base, auto_column, config.auto_resolved_value
                )
                row_out = dict(base)
                row_out[DECISION_STATUS_COL] = status
                row_out[DECISION_NOTE_COL] = None
                out_idx = len(resolved_rows)
                resolved_rows.append(row_out)
                for src_idx in group_indices[key]:
                    resolved_item_pairs.append((out_idx, src_idx))
                continue

            picked = decision.get(DECISION_CANDIDATE_COL)
            related_idx = None
            if (
                not unverified
                and isinstance(picked, str)
                and picked.startswith("related:")
            ):
                if selection is None:
                    raise UserFacingNodeError(
                        f"The selected candidate for record {key!r} is missing. Reconnect its table or reset the choice in Review."
                    )
                related_idx, fields = selection
                base = {**base, **fields}
            if unverified:
                row_out = _unverified_row(base, decision, status)
            else:
                row_out = _apply_decision_to_row(
                    base, decision, status, lon_column, lat_column
                )
            keep_resolved = not (status == "rejected" and config.drop_rejected)
            keep_verified = status in VERIFIED_DECISION_STATUSES
            if keep_resolved:
                out_idx = len(resolved_rows)
                resolved_rows.append(row_out)
                for src_idx in group_indices[key]:
                    resolved_item_pairs.append((out_idx, src_idx))
                if dec_idx is not None:
                    resolved_decision_pairs.append((out_idx, dec_idx))
                if related_idx is not None:
                    resolved_candidate_pairs.append((out_idx, related_idx))
            if keep_verified:
                out_idx = len(verified_rows)
                verified_rows.append(row_out)
                for src_idx in group_indices[key]:
                    verified_item_pairs.append((out_idx, src_idx))
                if dec_idx is not None:
                    verified_decision_pairs.append((out_idx, dec_idx))
                if related_idx is not None:
                    verified_candidate_pairs.append((out_idx, related_idx))
            if keep_resolved or keep_verified:
                _remember_extra_types(row_out, source_ids, extra_types)

        out_columns = _with_decision_columns(output_columns, extra_types)
        column_ids = [column.id for column in out_columns]
        resolved_mappings: list[PortExplicitLineage] = [
            PortExplicitLineage(
                input_port="items",
                item_kind="row",
                role="item",
                pairs=tuple(resolved_item_pairs),
            )
        ]
        if resolved_decision_pairs:
            resolved_mappings.append(
                PortExplicitLineage(
                    input_port="decisions",
                    item_kind="row",
                    role="decision",
                    pairs=tuple(resolved_decision_pairs),
                )
            )
        verified_mappings: list[PortExplicitLineage] = [
            PortExplicitLineage(
                input_port="items",
                item_kind="row",
                role="item",
                pairs=tuple(verified_item_pairs),
            )
        ]
        if verified_decision_pairs:
            verified_mappings.append(
                PortExplicitLineage(
                    input_port="decisions",
                    item_kind="row",
                    role="decision",
                    pairs=tuple(verified_decision_pairs),
                )
            )
        for mappings, pairs in (
            (resolved_mappings, resolved_candidate_pairs),
            (verified_mappings, verified_candidate_pairs),
        ):
            if pairs:
                mappings.append(
                    PortExplicitLineage(
                        input_port="candidates",
                        item_kind="row",
                        role="candidate",
                        pairs=tuple(pairs),
                    )
                )
        context.record_lineage(
            "resolved", output_kind="row", mappings=resolved_mappings
        )
        context.record_lineage(
            "decisions", output_kind="row", mappings=verified_mappings
        )
        return ApplyTableDecisionsOutput(
            resolved=_table_or_error(
                out_columns, [_align_row(row, column_ids) for row in resolved_rows]
            ),
            decisions=_table_or_error(
                out_columns, [_align_row(row, column_ids) for row in verified_rows]
            ),
        )
