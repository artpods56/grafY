"""Validate human changes and preserve the evidence behind decisions."""

import json
import math
from collections.abc import Mapping
from datetime import UTC, datetime

from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.contracts.table import (
    Table,
    TableValue,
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
    if isinstance(value, int | float) and math.isfinite(value):
        return float(value)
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


def validate_human_changes(
    changes: list[ReviewDecisionChange],
    items: Table,
    evidence: ReviewEvidence,
) -> None:
    lon = evidence.lon_column
    lat = evidence.lat_column
    reserved = {column for column, _, _ in DECISIONS_TABLE_COLUMNS}
    editable = {
        column.id: column
        for column in items.columns
        if column.id != evidence.key_column and column.id not in reserved
    }
    for change in changes:
        status = change.decision_status
        if status == "proposed":
            raise ReviewInvalidError("A reviewer cannot create a proposal")
        if status == "handback" and not (change.decision_note or "").strip():
            raise ReviewInvalidError("A handback requires a note")
        if (change.decision_lon is None) != (change.decision_lat is None):
            raise ReviewInvalidError("Both coordinates are required for a point")
        if status == "manual_pin" and (
            change.decision_lon is None or not lon or not lat
        ):
            raise ReviewInvalidError(
                "A manual point requires two configured coordinates"
            )
        if change.decision_lon is not None and (
            (lon is not None and lon not in editable)
            or (lat is not None and lat not in editable)
            or (lon is not None and lon == lat)
        ):
            raise ReviewInvalidError("The configured coordinates cannot be corrected")
        picked = change.picked_candidate
        if status == "picked" and not picked:
            raise ReviewInvalidError("A picked decision requires a candidate")
        if current_hash(evidence, change) != change.based_on_hash:
            raise ReviewConflictError(
                "The source changed. Review the current item and retry."
            )
        overrides = change.field_overrides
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
            for column, limit in ((lon, 180), (lat, 90)):
                if column is None or overrides.get(column) is None:
                    continue
                value = _number_or_none(overrides[column])
                if value is None or abs(value) > limit:
                    raise ReviewInvalidError(
                        "The coordinate correction is out of range"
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
    for item in proposals:
        based_on = current_hash(evidence, item)
        if item.based_on_hash is not None and item.based_on_hash != based_on:
            raise ReviewConflictError("The proposed evidence has changed")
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
