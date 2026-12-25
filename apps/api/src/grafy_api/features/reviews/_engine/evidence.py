"""Validate human changes and preserve the evidence behind decisions."""

import json
import math
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.contracts.table import (
    Table,
    TableColumn,
    TableValue,
    TableValueType,
)
from grafy_workbench.table.decisions import ReviewEvidence

from grafy_api.features.reviews.contracts import (
    InspectionContext,
    ReviewDecisionChange,
    ReviewDecisionRecord,
    ReviewProposalItem,
)
from grafy_api.features.reviews.errors import ReviewConflictError, ReviewInvalidError
from grafy_api.features.reviews._engine.decisions import (
    DECISIONS_TABLE_COLUMNS,
    canonicalize,
)
from grafy_api.features.reviews._engine.queue import HUMAN_DECISION_STATUSES


def _number_or_none(value: TableValue) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        try:
            number = float(value)
        except OverflowError:
            return None
        return number if math.isfinite(number) else None
    if isinstance(value, str) and value.strip() != "":
        try:
            parsed = float(value)
        except ValueError:
            return None
        return parsed if math.isfinite(parsed) else None
    return None


def current_hash(
    evidence: ReviewEvidence, change: ReviewDecisionChange | ReviewProposalItem
) -> str:
    key = change.record_key
    if key not in evidence.groups:
        raise ReviewInvalidError("Every decision must refer to a current item")
    try:
        evidence.validate_overrides(change.field_overrides)
    except UserFacingNodeError as exc:
        raise ReviewInvalidError(str(exc)) from exc
    picked = change.picked_candidate
    if change.picked_candidate_source == "related":
        try:
            return evidence.snapshot(key, picked)
        except UserFacingNodeError as exc:
            raise ReviewConflictError(
                "The chosen candidate is missing or ambiguous"
            ) from exc
    if picked is not None and evidence.group_index(key, picked) is None:
        raise ReviewInvalidError("The chosen candidate is not unique in this item")
    return evidence.snapshot(key)


def note_only(previous: ReviewDecisionRecord, change: ReviewDecisionChange) -> bool:
    """A note must never renew the old decision's evidence."""

    if previous.decision_note == change.decision_note:
        return False
    # Compare canonical JSON so Python's True == 1 cannot hide a cell edit.
    fields = set(ReviewDecisionChange.model_fields) - {"decision_note", "based_on_hash"}
    return json.dumps(canonicalize(previous.model_dump(include=fields))) == json.dumps(
        canonicalize(change.model_dump(include=fields))
    )


def _editable_columns(
    columns: Sequence[TableColumn], key_column: str
) -> dict[str, TableColumn]:
    reserved = {column for column, _, _ in DECISIONS_TABLE_COLUMNS}
    return {
        column.id: column
        for column in columns
        if column.id != key_column and column.id not in reserved
    }


def _validate_correction(
    point: tuple[float | None, float | None],
    overrides: dict[str, Any],
    *,
    editable: Mapping[str, TableColumn],
    lon_column: str | None,
    lat_column: str | None,
) -> None:
    """Refuse a point or field correction that could not be applied.

    Coordinates are stored once: a complete point, or cells in ``overrides``.
    """
    lon, lat = point
    if lon is None and lat is not None:
        raise ReviewInvalidError(
            "Both coordinates are required for a point; the longitude is missing"
        )
    if lat is None and lon is not None:
        raise ReviewInvalidError(
            "Both coordinates are required for a point; the latitude is missing"
        )
    if lon is not None and (
        (lon_column is not None and lon_column not in editable)
        or (lat_column is not None and lat_column not in editable)
        or (lon_column is not None and lon_column == lat_column)
    ):
        raise ReviewInvalidError("The configured coordinates cannot be corrected")
    if not overrides.keys() <= editable.keys():
        raise ReviewInvalidError("Only editable item columns may be corrected")
    if overrides:
        try:
            json.dumps(overrides, allow_nan=False)
            Table(columns=[editable[key] for key in overrides], rows=[overrides])
        except ValueError as exc:
            raise ReviewInvalidError(
                "The correction does not match the column type"
            ) from exc
    for column, value, limit in ((lon_column, lon, 180), (lat_column, lat, 90)):
        if value is not None and not -limit <= value <= limit:
            raise ReviewInvalidError("The point is out of range")
        if column is None:
            continue
        if value is not None:
            if column in overrides:
                raise ReviewInvalidError(
                    f"Send a point or a correction of column {column!r}, not both"
                )
            whole_only = editable[column].value_type is TableValueType.INTEGER
            if whole_only and not float(value).is_integer():
                raise ReviewInvalidError(
                    f"Column {column!r} holds integers; the point must be a "
                    "whole number there"
                )
        if overrides.get(column) is not None:
            number = _number_or_none(overrides[column])
            if number is None or abs(number) > limit:
                raise ReviewInvalidError("The coordinate correction is out of range")


def _validate_related_coordinates(
    evidence: ReviewEvidence,
    change: ReviewDecisionChange | ReviewProposalItem,
    point: tuple[float | None, float | None],
) -> None:
    """A picked candidate's coordinates must fit the columns they will fill."""
    picked = change.picked_candidate
    if change.picked_candidate_source != "related" or picked is None:
        return
    covered = set(change.field_overrides)
    for column, value in zip((evidence.lon_column, evidence.lat_column), point):
        if column is not None and value is not None:
            covered.add(column)
    try:
        evidence.validate_related_coordinates(
            change.record_key, picked, covered=covered
        )
    except UserFacingNodeError as exc:
        raise ReviewInvalidError(str(exc)) from exc


def validate_human_changes(
    changes: list[ReviewDecisionChange],
    items: Table,
    evidence: ReviewEvidence,
) -> None:
    lon = evidence.lon_column
    lat = evidence.lat_column
    editable = _editable_columns(items.columns, evidence.key_column)
    for change in changes:
        status = change.decision_status
        if status == "proposed":
            raise ReviewInvalidError("A reviewer cannot create a proposal")
        if status == "handback" and not (change.decision_note or "").strip():
            raise ReviewInvalidError("A handback requires a note")
        if status == "manual_pin" and (
            change.decision_lon is None or not lon or not lat
        ):
            raise ReviewInvalidError(
                "A manual point requires two configured coordinates"
            )
        picked = change.picked_candidate
        if status == "picked" and not picked:
            raise ReviewInvalidError("A picked decision requires a candidate")
        if current_hash(evidence, change) != change.based_on_hash:
            raise ReviewConflictError(
                "The source changed. Review the current item and retry."
            )
        _validate_correction(
            (change.decision_lon, change.decision_lat),
            change.field_overrides,
            editable=editable,
            lon_column=lon,
            lat_column=lat,
        )
        # A handback is never applied, so a reviewer can return a bad candidate.
        if status != "handback":
            _validate_related_coordinates(
                evidence, change, (change.decision_lon, change.decision_lat)
            )


def guard_human_decisions(
    records: Mapping[str, ReviewDecisionRecord],
    proposals: tuple[ReviewProposalItem, ...],
) -> None:
    for item in proposals:
        existing = records.get(item.record_key)
        if existing is not None and existing.decision_status in HUMAN_DECISION_STATUSES:
            raise ReviewConflictError(
                f"Record {item.record_key!r} already has a human decision; "
                "hand it back before proposing again"
            )


def merged_proposals(
    records: dict[str, ReviewDecisionRecord],
    proposals: tuple[ReviewProposalItem, ...],
    *,
    evidence: ReviewEvidence,
    captured: InspectionContext | None,
    decided_by: str | None,
) -> dict[str, ReviewDecisionRecord]:
    merged = dict(records)
    now = datetime.now(UTC).isoformat()
    editable = _editable_columns(evidence.item_columns, evidence.key_column)
    for item in proposals:
        based_on = current_hash(evidence, item)
        if item.based_on_hash is not None and item.based_on_hash != based_on:
            raise ReviewConflictError("The proposed evidence has changed")
        # A proposal a person could not accept must not be stored.
        _validate_correction(
            (item.lon, item.lat),
            item.field_overrides,
            editable=editable,
            lon_column=evidence.lon_column,
            lat_column=evidence.lat_column,
        )
        _validate_related_coordinates(evidence, item, (item.lon, item.lat))
        merged[item.record_key] = ReviewDecisionRecord(
            record_key=item.record_key,
            decision_status="proposed",
            picked_candidate=item.picked_candidate,
            picked_candidate_source=item.picked_candidate_source,
            decision_lon=item.lon,
            decision_lat=item.lat,
            decision_note=item.note,
            field_overrides=dict(item.field_overrides),
            based_on_hash=based_on,
            decided_by=decided_by,
            decided_at=now,
            evidence=item.evidence,
            inspection_context=(
                item.inspection_context
                if item.inspection_context is not None
                else captured
            ),
        )
    return merged
