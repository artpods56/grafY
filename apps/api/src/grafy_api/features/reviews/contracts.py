"""The shared REST contract for review proposals and human decisions.

Every model is ``extra="forbid"``, ``frozen=True`` and rejects non-finite
numbers, so a client delegate and the MCP tools can be generated against
exactly these field names. ``InspectionContext`` reuses ``ViewSessionPane``
from the realtime View sessions so a Review UI can reopen the exact
View/panes/selection/filters/viewports/candidates the proposal was made in.
"""

from dataclasses import dataclass
from typing import Annotated, Any, Literal, Protocol, Self
from uuid import UUID

from grafy_core.application.collaboration.outcomes import CommandSubmission
from grafy_core.artifacts import ArtifactObject, JsonObject
from grafy_core.application.collaboration.review import ReviewOriginCommand
from grafy_core.ports.artifacts import UnitOfWorkPort
from pydantic import BaseModel, ConfigDict, Field, model_validator

from grafy_api.features.artifacts.contracts import PreparedArtifact
from grafy_api.features.view_sessions.contracts import ViewSessionPane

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

    # Only on snapshots stored before a Project had one canvas (ADR 0041).
    graph_id: str | None = Field(default=None, min_length=1, max_length=255)
    view_id: str = Field(min_length=1, max_length=255)
    view_version: str | None = Field(default=None, max_length=128)
    view_title: str | None = Field(default=None, max_length=255)
    active_pane_id: str | None = Field(default=None, max_length=255)
    captured_at: str | None = Field(default=None, max_length=64)
    panes: tuple[ViewSessionPane, ...] = Field(default=(), max_length=8)


EvidenceHash = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


class ReviewCandidatePick(ReviewModel):
    picked_candidate: str | None = Field(default=None, min_length=1, max_length=255)
    picked_candidate_source: Literal["group", "related"] | None = None

    @model_validator(mode="after")
    def check_pick(self) -> Self:
        if (self.picked_candidate is None) != (self.picked_candidate_source is None):
            raise ValueError("A candidate ID and its source must be specified together")
        return self


class ReviewDecisionRecord(ReviewCandidatePick):
    """One row of the wired ``decisions`` table, as the API reads it back."""

    record_key: str
    decision_status: DecisionStatus
    decision_lon: float | None = None
    decision_lat: float | None = None
    decision_note: str | None = None
    field_overrides: dict[str, Any] = Field(default_factory=dict)
    based_on_hash: EvidenceHash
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


class ReviewEvidenceHashes(ReviewModel):
    """Use item for an item or group pick, related[candidate_id] for a related pick."""

    item: EvidenceHash
    related: dict[str, EvidenceHash]


ReviewInputPort = Literal["items", "candidates"]


class ReviewDecisionsResponse(ReviewModel):
    waiting_for: ReviewInputPort | None = Field(
        default=None,
        description="Wired input awaiting its first result. Evidence is unavailable until it arrives.",
    )
    # Row-aligned strings preserve identifiers beyond a browser's numeric precision.
    item_keys: tuple[str, ...]
    group_candidate_ids: tuple[str, ...]
    related_candidate_keys: tuple[tuple[str | None, str | None], ...]
    items_artifact_id: UUID | None
    candidates_artifact_id: UUID | None
    evidence_hashes: dict[str, ReviewEvidenceHashes]
    project_id: UUID
    node_id: str
    decisions_artifact_id: UUID | None
    counts: ReviewQueueCountsResponse
    decisions: tuple[ReviewDecisionRecord, ...]


class ReviewDecisionChange(ReviewCandidatePick):
    """Only fields owned by the reviewer. Provenance stays on the server."""

    record_key: str = Field(min_length=1, max_length=255)
    decision_status: DecisionStatus
    decision_lon: float | None = Field(default=None, strict=True, ge=-180, le=180)
    decision_lat: float | None = Field(default=None, strict=True, ge=-90, le=90)
    decision_note: str | None = Field(default=None, max_length=4000)
    field_overrides: dict[str, Any] = Field(default_factory=dict)
    based_on_hash: EvidenceHash


class SubmitReviewDecisionsRequest(ReviewModel):
    """A delta against the exact table that the reviewer read."""

    expected_decisions_artifact_id: UUID | None
    changes: tuple[ReviewDecisionChange, ...]
    reset_keys: tuple[str, ...]


class SubmitReviewDecisionsResponse(ReviewModel):
    collaboration_sequence: int
    room_epoch: UUID
    decisions_artifact_id: UUID
    content_hash: str
    decisions: tuple[ReviewDecisionRecord, ...]


class ReviewProposalItem(ReviewCandidatePick):
    record_key: str = Field(min_length=1, max_length=255)
    lon: float | None = Field(default=None, ge=-180, le=180)
    lat: float | None = Field(default=None, ge=-90, le=90)
    note: str | None = Field(default=None, max_length=4000)
    field_overrides: dict[str, Any] = Field(default_factory=dict)
    based_on_hash: EvidenceHash | None = None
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


class ReviewHandbackResponse(ReviewModel):
    decisions_artifact_id: UUID
    content_hash: str
    decision: ReviewDecisionRecord


@dataclass(frozen=True, slots=True)
class AcceptedReviewWrite[ResponseT]:
    """A committed review write plus the batch peers still have to hear about."""

    response: ResponseT
    commands: tuple[ReviewOriginCommand, ...]
    submission: CommandSubmission


class ArtifactTableReader(Protocol):
    """The workspace-scoped table lookup needed by Review."""

    async def get(
        self, workspace_id: UUID, artifact_id: UUID
    ) -> ArtifactObject | None: ...


class ArtifactAuthoring(Protocol):
    """Append the next table to the immutable decisions chain."""

    async def prepare(
        self,
        workspace_id: UUID,
        *,
        artifact_type: str,
        schema_version: int,
        payload: JsonObject,
        author_id: UUID,
        authored_by: Literal["user", "agent"],
        derived_from_artifact_id: UUID | None,
        title: str,
    ) -> PreparedArtifact: ...

    async def append(
        self, uow: UnitOfWorkPort, prepared: PreparedArtifact
    ) -> ArtifactObject: ...
