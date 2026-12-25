"""Apply a keyed human decision table onto source rows.

The decisions table uses fixed column ids: ``record_key``,
``decision_status``, ``picked_candidate``, ``picked_candidate_source``, ``decision_lon``,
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
import re
from collections.abc import Collection, Mapping, Sequence
from decimal import Decimal, InvalidOperation
from typing import Annotated, Literal, cast, final, override

from pydantic import Field, StringConstraints, ValidationError

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ui import field_ui
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.nodes.context import (
    MAX_NODE_ERROR_MESSAGE_LENGTH,
    UserFacingNodeError,
)
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.plugins import NodeCachePolicy
from grafy_core.contracts.table import (
    Table,
    TableColumn,
    TableColumnLookupError,
    TableValue,
    TableValueType,
    resolve_table_column,
)

from grafy_workbench.table.decision_snapshots import (
    EvidencePolicy,
    record_key,
)
from grafy_workbench.table.declaration import TABLES

type ColumnId = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)
]

DECISION_KEY_COL = "record_key"
DECISION_STATUS_COL = "decision_status"
DECISION_CANDIDATE_COL = "picked_candidate"
DECISION_CANDIDATE_SOURCE_COL = "picked_candidate_source"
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
    ignored_item_columns: list[ColumnId] = Field(
        default_factory=list,
        title="Ignored item columns",
        description="Changes to these item fields do not invalidate a decision.",
        json_schema_extra=field_ui(column_from_port="items"),
    )
    ignored_candidate_columns: list[ColumnId] = Field(
        default_factory=list,
        title="Ignored candidate columns",
        description="Changes to these fields on the selected related candidate do not invalidate a decision.",
        json_schema_extra=field_ui(column_from_port="candidates"),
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


def _optional_column(columns: list[TableColumn], reference: str | None) -> str | None:
    if reference is None:
        return None
    return resolve_table_column(columns, reference)


def _ignored_columns(
    columns: list[TableColumn], references: list[str], protected: set[str | None]
) -> tuple[str, ...]:
    ignored = {resolve_table_column(columns, ref) for ref in references}
    for column in ignored:
        if column in protected:
            raise UserFacingNodeError(
                f"Cannot ignore protected Review column {column!r}."
            )
    return tuple(sorted(ignored))


def _resolve_policy(
    config: ApplyTableDecisionsConfig, items: Table, candidates: Table | None
) -> EvidencePolicy:
    columns = items.columns
    key = resolve_table_column(columns, config.key_column)
    lon = _optional_column(columns, config.lon_column)
    lat = _optional_column(columns, config.lat_column)
    source = _optional_column(columns, config.candidate_source_column)
    ignored = _ignored_columns(
        columns, config.ignored_item_columns, {key, lon, lat, source}
    )
    foreign = identity = candidate_lon = candidate_lat = None
    ignored_related: tuple[str, ...] = ()
    if candidates is not None:
        columns = candidates.columns
        foreign = resolve_table_column(columns, config.candidate_key_column or key)
        identity = resolve_table_column(
            columns, config.candidate_id_column or "candidate_id"
        )
        candidate_lon = _optional_column(columns, config.candidate_lon_column)
        candidate_lat = _optional_column(columns, config.candidate_lat_column)
        _optional_column(columns, config.candidate_label_column)
        # Shared columns are also overlaid even without an explicit point mapping.
        ignored_related = _ignored_columns(
            columns,
            config.ignored_candidate_columns,
            {foreign, identity, candidate_lon, candidate_lat, lon, lat},
        )
    return EvidencePolicy(
        mode=config.mode,
        key_column=key,
        lon_column=lon,
        lat_column=lat,
        candidate_source_column=source,
        candidate_key_column=foreign,
        candidate_id_column=identity,
        candidate_lon_column=candidate_lon,
        candidate_lat_column=candidate_lat,
        ignored_item_columns=ignored,
        ignored_candidate_columns=ignored_related,
    )


class ReviewEvidence:
    """Resolve the policy and index one pair of input tables once per read."""

    def __init__(
        self,
        config: ApplyTableDecisionsConfig,
        items: Table,
        candidates: Table | None = None,
    ) -> None:
        try:
            self.policy = _resolve_policy(config, items, candidates)
            self.auto_column = _optional_column(
                items.columns, config.auto_status_column
            )
            _optional_column(items.columns, config.label_column)
        except TableColumnLookupError as exc:
            raise UserFacingNodeError(str(exc)) from exc

        self.item_columns = tuple(items.columns)
        self.key_column = self.policy.key_column
        self.lon_column = self.policy.lon_column
        self.lat_column = self.policy.lat_column
        self.candidate_source_column = self.policy.candidate_source_column
        self.item_keys: list[str] = []
        self.group_candidate_ids: list[str] = []
        self.related_candidate_keys: list[tuple[str | None, str | None]] = []
        self.groups: dict[str, list[dict[str, TableValue]]] = {}
        self.group_indices: dict[str, list[int]] = {}
        for i, row in enumerate(items.rows):
            key = record_key(row[self.key_column])
            if key is None:
                raise UserFacingNodeError(
                    f"Input table contains a row with an empty key in column {self.key_column!r}."
                )
            if config.mode == "single_row" and key in self.groups:
                raise UserFacingNodeError(
                    f"Duplicate key {key!r} in column {self.key_column!r}. Choose a unique key or use candidate groups."
                )
            self.item_keys.append(key)
            group = self.groups.setdefault(key, [])
            if config.mode == "candidate_groups":
                source = self.candidate_source_column
                identity = record_key(row[source]) if source else None
                self.group_candidate_ids.append(identity or f"row-{len(group)}")
            group.append(row)
            self.group_indices.setdefault(key, []).append(i)

        self.candidates = candidates
        self.related: dict[str, dict[str, int]] = {}
        if candidates is not None:
            self._index_candidates(candidates)

    def _index_candidates(self, candidates: Table) -> None:
        foreign = self.policy.candidate_key_column
        identity = self.policy.candidate_id_column
        assert foreign is not None and identity is not None
        ambiguous: set[tuple[str, str]] = set()
        for i, row in enumerate(candidates.rows):
            key = record_key(row[foreign])
            candidate_id = record_key(row[identity])
            self.related_candidate_keys.append((key, candidate_id))
            if key is None or key not in self.groups or candidate_id is None:
                continue
            if (key, candidate_id) in ambiguous:
                continue
            by_id = self.related.setdefault(key, {})
            if candidate_id in by_id:
                ambiguous.add((key, candidate_id))
                del by_id[candidate_id]
            else:
                by_id[candidate_id] = i

    def group_index(self, key: str, picked: str) -> int | None:
        if self.policy.mode != "candidate_groups":
            return None
        selected = None
        for i, index in enumerate(self.group_indices[key]):
            if self.group_candidate_ids[index] == picked:
                if selected is not None:
                    return None
                selected = i
        return selected

    def validate_overrides(self, overrides: Mapping[str, TableValue]) -> None:
        for column in overrides:
            if (
                column in self.policy.ignored_item_columns
                or column in self.policy.ignored_candidate_columns
            ):
                raise UserFacingNodeError(
                    f"Cannot ignore overridden Review column {column!r}."
                )

    def snapshot(self, key: str, related_id: str | None = None) -> str:
        if key not in self.groups:
            raise UserFacingNodeError(f"No Review item for key {key!r}.")
        candidate = None
        if related_id is not None:
            index = self.related.get(key, {}).get(related_id)
            if self.candidates is None or index is None:
                raise UserFacingNodeError(
                    f"Missing or ambiguous candidate for key {key!r}."
                )
            candidate = self.candidates.rows[index]
        return self.policy.snapshot(self.groups[key], candidate)

    def validate_related_coordinates(
        self, key: str, related_id: str, *, covered: Collection[str]
    ) -> None:
        """Refuse a related pick whose coordinate the item column cannot hold.

        ``covered`` names the columns a point or a cell edit writes instead. A
        missing candidate is left to the snapshot check.
        """
        index = self.related.get(key, {}).get(related_id)
        if self.candidates is None or index is None:
            return
        fields = _related_fields(self.candidates.rows[index], self.policy)
        row = {**self.groups[key][0], **fields}
        coordinates = (self.lon_column, self.lat_column)
        for column in self.item_columns:
            if column.id in coordinates and column.id not in covered:
                _coordinate_cell(row[column.id], column, key)


def _coordinate(value: TableValue, limit: int) -> bool:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return False
    return -limit <= value <= limit


def decision_needs_review(
    decision: Mapping[str, TableValue], key: str, evidence: ReviewEvidence
) -> bool:
    """Compare the evidence before applying any saved pick or override."""
    status = _decision_status(decision)
    if status in UNVERIFIED_PROPOSAL_STATUSES:
        return False
    if key not in evidence.groups:
        return True
    picked = decision.get(DECISION_CANDIDATE_COL)
    source = decision.get(DECISION_CANDIDATE_SOURCE_COL)
    overrides = decision.get(DECISION_PATCH_COL)
    if isinstance(overrides, dict):
        evidence.validate_overrides(overrides)
    if status == "manual_pin":
        if (
            not evidence.lon_column
            or not evidence.lat_column
            or evidence.lon_column == evidence.lat_column
            or evidence.key_column in (evidence.lon_column, evidence.lat_column)
            or not _coordinate(decision.get(DECISION_LON_COL), 180)
            or not _coordinate(decision.get(DECISION_LAT_COL), 90)
        ):
            return True
        if picked is None and source is None and not overrides:
            return False
    related_id = None
    if picked is None:
        if source is not None or status == "picked":
            return True
    elif not isinstance(picked, str):
        return True
    elif source == "related":
        if picked not in evidence.related.get(key, {}):
            return True
        related_id = picked
    elif source != "group" or evidence.group_index(key, picked) is None:
        return True
    return decision[DECISION_BASED_ON_COL] != evidence.snapshot(key, related_id)


def _related_fields(
    row: dict[str, TableValue], policy: EvidencePolicy
) -> dict[str, TableValue]:
    fields = dict(row)
    # Always written, so the item's own coordinate never stands in for one the
    # candidate lacks.
    if policy.lon_column:
        source = policy.candidate_lon_column or policy.lon_column
        fields[policy.lon_column] = row.get(source)
    if policy.lat_column:
        source = policy.candidate_lat_column or policy.lat_column
        fields[policy.lat_column] = row.get(source)
    fields.pop(policy.key_column, None)
    if policy.candidate_key_column:
        fields.pop(policy.candidate_key_column, None)
    return fields


def _index_decisions(
    decisions: Table | None,
) -> tuple[dict[str, dict[str, TableValue]], dict[str, int]]:
    """Decision rows by key, plus the 0-based source row index of each key."""
    if decisions is None:
        return {}, {}
    required = {DECISION_KEY_COL, DECISION_STATUS_COL, DECISION_BASED_ON_COL}
    missing = required.difference(column.id for column in decisions.columns)
    if missing:
        raise UserFacingNodeError(
            f"Missing required decision columns: {', '.join(sorted(missing))}."
        )
    by_key: dict[str, dict[str, TableValue]] = {}
    row_indices: dict[str, int] = {}
    for row_index, row in enumerate(decisions.rows):
        key = record_key(row[DECISION_KEY_COL])
        if key is None:
            raise UserFacingNodeError(
                f"Empty record_key in decision row {row_index + 1}."
            )
        if key in by_key:
            raise UserFacingNodeError(
                f"Duplicate decision for key {key!r}. Remove one in Review."
            )
        saved = row[DECISION_BASED_ON_COL]
        if not isinstance(saved, str) or not re.fullmatch(r"[a-f0-9]{64}", saved):
            raise UserFacingNodeError(
                f"Decision for key {key!r} requires a valid based_on_hash."
            )
        by_key[key] = dict(row)
        row_indices[key] = row_index
    return by_key, row_indices


def _decision_status(decision: Mapping[str, TableValue]) -> str:
    raw = decision.get(DECISION_STATUS_COL)
    if isinstance(raw, str) and raw.strip():
        return raw.strip()
    raise UserFacingNodeError("A decision requires a non-empty decision_status.")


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
) -> set[str]:
    """Write the reviewer's cells and name the columns they cover."""
    overrides = decision.get(DECISION_PATCH_COL)
    if overrides is None:
        return set()
    if not isinstance(overrides, dict):
        raise UserFacingNodeError(
            "Field overrides must be a JSON object of column ids to values."
        )
    typed = cast(dict[str, TableValue], overrides)
    for column_id, value in typed.items():
        row[_override_column_id(column_id)] = value
    return set(typed)


def _is_same_number(cell: str, number: int | float) -> bool:
    if isinstance(number, float) and not math.isfinite(number):
        return False
    try:
        parsed = Decimal(cell)
    except InvalidOperation:
        return False
    if not parsed.is_finite():
        return False
    return parsed == Decimal(repr(number))


def _unfit_coordinate(column: TableColumn, key: str) -> UserFacingNodeError:
    return UserFacingNodeError(
        _bounded(
            f"The {column.value_type.value} column {column.id!r} cannot hold "
            f"the coordinate of record {key!r}."
        )
    )


def _finite_decimal(text: str) -> Decimal | None:
    """Read a coordinate spelled as text, or None when no finite float holds it."""
    try:
        parsed = Decimal(text.strip())
    except InvalidOperation:
        return None
    if not parsed.is_finite() or not math.isfinite(float(parsed)):
        return None
    return parsed


def _is_decimal_text(text: str) -> bool:
    """Whether a ``decimal`` column accepts this cell."""
    try:
        Decimal(text)
    except InvalidOperation:
        return False
    return True


def _coordinate_cell(
    value: TableValue,
    column: TableColumn,
    key: str,
    *,
    replaced: TableValue = None,
) -> TableValue:
    """Write a point or candidate coordinate as its item column stores it.

    An ``integer`` column never takes a rounded value. A ``number`` or
    ``integer`` column reads a candidate's numeric text. A ``decimal`` or
    ``text`` cell that already spells the same number is kept, so ``5.00`` keeps
    its scale. Whole numbers format without a trailing ``.0`` so the server and
    browser produce the same text.
    """
    if value is None:
        return None
    if column.value_type is TableValueType.INTEGER:
        if isinstance(value, str):
            parsed = _finite_decimal(value)
            if parsed is not None and parsed == parsed.to_integral_value():
                return int(parsed)
        elif isinstance(value, float):
            if value.is_integer():
                return int(value)
        elif isinstance(value, int) and not isinstance(value, bool):
            return value
        raise _unfit_coordinate(column, key)
    if column.value_type is TableValueType.NUMBER:
        if isinstance(value, str):
            parsed = _finite_decimal(value)
            if parsed is not None:
                return float(parsed)
        elif isinstance(value, float):
            if math.isfinite(value):
                return value
        elif isinstance(value, int) and not isinstance(value, bool):
            return value
        raise _unfit_coordinate(column, key)
    if column.value_type not in (TableValueType.DECIMAL, TableValueType.TEXT):
        return value
    if isinstance(value, str):
        if column.value_type is TableValueType.DECIMAL and not _is_decimal_text(value):
            raise _unfit_coordinate(column, key)
        return value
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise _unfit_coordinate(column, key)
    if isinstance(value, float) and not math.isfinite(value):
        raise _unfit_coordinate(column, key)
    if isinstance(replaced, str) and _is_same_number(replaced, value):
        return replaced
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return format(Decimal(repr(value)), "f")


def _apply_decision_to_row(
    base_row: dict[str, TableValue],
    decision: dict[str, TableValue],
    status: str,
    key: str,
    coordinates: Sequence[tuple[TableColumn, str]],
    *,
    from_candidate: bool,
) -> dict[str, TableValue]:
    row = dict(base_row)
    overridden = _apply_overrides(row, decision)
    for column, point_column in coordinates:
        point = decision.get(point_column)
        if point is not None:
            row[column.id] = _coordinate_cell(
                point, column, key, replaced=row[column.id]
            )
        elif from_candidate and column.id not in overridden:
            row[column.id] = _coordinate_cell(row[column.id], column, key)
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


def _bounded(text: str) -> str:
    if len(text) > MAX_NODE_ERROR_MESSAGE_LENGTH:
        return text[: MAX_NODE_ERROR_MESSAGE_LENGTH - 3] + "..."
    return text


def _validation_message(exc: ValidationError) -> str:
    text = "The resolved table is not valid."
    errors = exc.errors()
    if errors:
        raw = errors[0]["msg"]
        if raw.strip():
            text = raw.removeprefix("Value error, ").strip()
    return _bounded(text)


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
        evidence = ReviewEvidence(config, inputs.items, inputs.candidates)
        items_by_id = {column.id: column for column in inputs.items.columns}
        coordinates = tuple(
            (items_by_id[column_id], point_column)
            for column_id, point_column in (
                (evidence.lon_column, DECISION_LON_COL),
                (evidence.lat_column, DECISION_LAT_COL),
            )
            if column_id is not None
        )
        group_indices = evidence.group_indices
        output_columns = list(inputs.items.columns)
        if inputs.candidates is not None:
            existing = {col.id for col in output_columns}
            output_columns.extend(
                col
                for col in inputs.candidates.columns
                if col.id != evidence.policy.candidate_key_column
                and col.id not in existing
                and col.id not in _ADDED_DECISION_COLUMNS
            )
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

        for key, group_rows in evidence.groups.items():
            decision = decisions_by_key.get(key)
            dec_idx = decision_indices.get(key)
            status = _decision_status(decision) if decision is not None else ""
            if decision is not None and decision_needs_review(decision, key, evidence):
                status = "stale"
            unverified = status == "stale" or status in UNVERIFIED_PROPOSAL_STATUSES
            base = group_rows[0]
            if decision is None:
                status = _undecided_status(
                    base, evidence.auto_column, config.auto_resolved_value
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
            if not unverified and isinstance(picked, str):
                if decision.get(DECISION_CANDIDATE_SOURCE_COL) == "related":
                    assert inputs.candidates is not None
                    related_idx = evidence.related[key][picked]
                    fields = _related_fields(
                        inputs.candidates.rows[related_idx], evidence.policy
                    )
                    base = {**base, **fields}
                else:
                    selected = evidence.group_index(key, picked)
                    assert selected is not None
                    base = group_rows[selected]
            if unverified:
                row_out = _unverified_row(base, decision, status)
            else:
                row_out = _apply_decision_to_row(
                    base,
                    decision,
                    status,
                    key,
                    coordinates,
                    from_candidate=related_idx is not None,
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
