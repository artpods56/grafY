"""Project saved decisions onto the current queue without rewriting them."""

from collections.abc import Mapping

from grafy_core.nodes.context import UserFacingNodeError
from grafy_workbench.table.decisions import (
    ReviewEvidence,
    decision_needs_review,
)

from grafy_api.features.reviews.contracts import (
    ReviewDecisionRecord,
    ReviewQueueCountsResponse,
)
from grafy_api.features.reviews.errors import ReviewConflictError

#: Statuses only a human writes; a proposal over one of these is refused.
HUMAN_DECISION_STATUSES = frozenset(
    {"approved", "picked", "manual_pin", "edited", "rejected"}
)
#: Statuses that count as verified in the queue and in the gold table.
VERIFIED_DECISION_STATUSES = frozenset({"approved", "picked", "manual_pin", "edited"})


def mark_stale(
    records: dict[str, ReviewDecisionRecord],
    evidence: ReviewEvidence | None,
) -> dict[str, ReviewDecisionRecord]:
    """Project the current state without changing the saved decision artifact."""
    if evidence is None:
        return records
    result = dict(records)
    for key, record in records.items():
        if record.decision_status not in HUMAN_DECISION_STATUSES:
            continue
        try:
            if key not in evidence.groups or decision_needs_review(
                record.model_dump(), key, evidence
            ):
                result[key] = record.model_copy(update={"needs_review": True})
        except UserFacingNodeError as exc:
            raise ReviewConflictError(str(exc)) from exc
    return result


def queue_statuses(
    records: Mapping[str, ReviewDecisionRecord],
    evidence: ReviewEvidence | None,
) -> dict[str, str]:
    """Current queue status by live item key, or by saved row without items."""
    if evidence is None:
        return {key: record.decision_status for key, record in records.items()}
    statuses: dict[str, str] = {}
    for key in evidence.groups:
        record = records.get(key)
        if record is None or record.needs_review:
            statuses[key] = "pending"
        else:
            statuses[key] = record.decision_status
    return statuses


def matches_status_filter(status: str, status_filter: str) -> bool:
    if status_filter == "verified":
        return status in VERIFIED_DECISION_STATUSES
    return status == status_filter


def queue_counts(statuses: Mapping[str, str]) -> ReviewQueueCountsResponse:
    pending = proposed = handback = verified = rejected = 0
    for status in statuses.values():
        if status in VERIFIED_DECISION_STATUSES:
            verified += 1
        elif status == "rejected":
            rejected += 1
        elif status == "proposed":
            proposed += 1
        elif status == "handback":
            handback += 1
        else:
            pending += 1
    return ReviewQueueCountsResponse(
        pending=pending,
        proposed=proposed,
        handback=handback,
        verified=verified,
        rejected=rejected,
        total=len(statuses),
    )
