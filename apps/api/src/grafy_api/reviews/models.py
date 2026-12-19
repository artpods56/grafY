"""The shared REST contract for review proposals and human decisions.

Every model is ``extra="forbid"``, ``frozen=True`` and rejects non-finite
numbers, so a client delegate and the MCP tools can be generated against
exactly these field names. ``InspectionContext`` reuses ``ViewSessionPane``
from the realtime View sessions so a Review UI can reopen the exact
View/panes/selection/filters/viewports/candidates the proposal was made in.
"""

from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from grafy_api.realtime.view_sessions import ViewSessionPane

type DecisionStatus = Literal[
    "approved", "picked", "manual_pin", "edited", "rejected", "proposed", "handback"
]

DECISION_STATUSES: tuple[DecisionStatus, ...] = (
    "approved",
    "picked",
    "manual_pin",
    "edited",
    "rejected",
    "proposed",
    "handback",
)
"""Every status a decisions-table row may carry, in contract order."""


class ReviewModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, allow_inf_nan=False)


class EvidenceSourceRegion(ReviewModel):
    """An exact rectangle of a source page or image, in pixels."""

    x: int = Field(ge=0)
    y: int = Field(ge=0)
    width: int = Field(ge=1)
    height: int = Field(ge=1)


class EvidenceSource(ReviewModel):
    kind: Literal["source_region", "candidate", "table_row", "artifact", "external"]
    label: str = Field(min_length=1, max_length=255)
    artifact_id: UUID | None = None
    content_hash: str | None = Field(default=None, max_length=128)
    page: int | None = Field(default=None, ge=0, le=1023)
    region: EvidenceSourceRegion | None = None
    candidate_id: str | None = Field(default=None, max_length=255)
    row_index: int | None = Field(default=None, ge=0)
    url: str | None = Field(default=None, max_length=2048)
    quote: str | None = Field(default=None, max_length=2000)


class ProposalEvidence(ReviewModel):
    summary: str = Field(min_length=1, max_length=2000)
    confidence: float | None = Field(default=None, ge=0.0, le=1.0)
    sources: tuple[EvidenceSource, ...] = Field(default=(), max_length=16)


class InspectionContext(ReviewModel):
    """A reproducible snapshot of the View session the proposal was made in.

    The shape matches ``ViewSessionPane`` so the Review UI can reopen the
    exact panes, selection, filters, viewports and candidates locally.
    """

    graph_id: str = Field(min_length=1, max_length=255)
    view_id: str = Field(min_length=1, max_length=255)
    view_version: str | None = Field(default=None, max_length=128)
    view_title: str | None = Field(default=None, max_length=255)
    active_pane_id: str | None = Field(default=None, max_length=255)
    captured_at: str | None = Field(default=None, max_length=64)
    panes: tuple[ViewSessionPane, ...] = Field(default=(), max_length=8)


class ReviewDecisionRecord(ReviewModel):
    """One row of the wired ``decisions`` table, as the API reads it back."""

    record_key: str
    decision_status: DecisionStatus
    picked_candidate: str | None = None
    decision_lon: float | None = None
    decision_lat: float | None = None
    decision_note: str | None = None
    field_overrides: dict[str, Any] = Field(default_factory=dict)
    based_on_hash: str = ""
    needs_review: bool = False
    decided_by: str | None = None
    decided_at: str = ""
    evidence: ProposalEvidence | None = None
    inspection_context: InspectionContext | None = None


class ReviewQueueCountsResponse(ReviewModel):
    pending: int
    proposed: int
    handback: int
    verified: int
    rejected: int
    total: int


class ReviewDecisionsResponse(ReviewModel):
    project_id: UUID
    graph_id: str
    node_id: str
    decisions_artifact_id: UUID | None
    counts: ReviewQueueCountsResponse
    decisions: tuple[ReviewDecisionRecord, ...]


class ReviewDecisionChange(ReviewModel):
    """Only fields owned by the reviewer. Provenance stays on the server."""

    record_key: str = Field(min_length=1, max_length=255)
    decision_status: DecisionStatus
    picked_candidate: str | None = Field(default=None, min_length=1, max_length=255)
    decision_lon: float | None = Field(default=None, strict=True, ge=-180, le=180)
    decision_lat: float | None = Field(default=None, strict=True, ge=-90, le=90)
    decision_note: str | None = Field(default=None, max_length=4000)
    field_overrides: dict[str, Any] = Field(default_factory=dict)
    based_on_hash: str = Field(max_length=128)


class SubmitReviewDecisionsRequest(ReviewModel):
    """A delta against the exact table that the reviewer read."""

    expected_decisions_artifact_id: UUID | None
    changes: tuple[ReviewDecisionChange, ...]
    reset_keys: tuple[str, ...]


class SubmitReviewDecisionsResponse(ReviewModel):
    decisions_artifact_id: UUID
    content_hash: str
    decisions: tuple[ReviewDecisionRecord, ...]


class ReviewProposalItem(ReviewModel):
    record_key: str = Field(min_length=1, max_length=255)
    picked_candidate: str | None = Field(default=None, max_length=255)
    lon: float | None = Field(default=None, ge=-180, le=180)
    lat: float | None = Field(default=None, ge=-90, le=90)
    note: str | None = Field(default=None, max_length=4000)
    field_overrides: dict[str, Any] = Field(default_factory=dict)
    based_on_hash: str | None = Field(default=None, max_length=128)
    evidence: ProposalEvidence | None = None
    inspection_context: InspectionContext | None = None


class ProposeReviewDecisionsRequest(ReviewModel):
    proposals: tuple[ReviewProposalItem, ...] = Field(min_length=1, max_length=50)
    session_id: UUID | None = None


class ProposeReviewDecisionsResponse(ReviewModel):
    decisions_artifact_id: UUID
    content_hash: str
    proposed_keys: tuple[str, ...]
    counts: ReviewQueueCountsResponse


class ReviewHandbackRequest(ReviewModel):
    """Hand one record back. The key is a body field so a slash stays one record."""

    record_key: str = Field(min_length=1, max_length=255)
    note: str = Field(min_length=1, max_length=4000)


class ReviewHandbackResponse(ReviewModel):
    decisions_artifact_id: UUID
    content_hash: str
    decision: ReviewDecisionRecord


__all__ = [
    "DECISION_STATUSES",
    "DecisionStatus",
    "EvidenceSource",
    "EvidenceSourceRegion",
    "InspectionContext",
    "ProposalEvidence",
    "ProposeReviewDecisionsRequest",
    "ProposeReviewDecisionsResponse",
    "ReviewDecisionChange",
    "ReviewDecisionRecord",
    "ReviewDecisionsResponse",
    "ReviewHandbackRequest",
    "ReviewHandbackResponse",
    "ReviewModel",
    "ReviewProposalItem",
    "ReviewQueueCountsResponse",
    "SubmitReviewDecisionsRequest",
    "SubmitReviewDecisionsResponse",
]
