"""Review decisions for one sequence-review node: proposals, evidence, handback.

A review node's decisions are one digest-addressed artifact keyed by ``record_key``.
An agent never edits it directly: it reads the queue, files evidence-backed
proposals (status ``proposed``), and hands a record back to the human (status
``handback``) when only a person can decide. A proposal carries why it was made
(:class:`ProposalEvidence`) and where the agent was looking when it was made
(:class:`InspectionContext`), so a person can reproduce the inspection instead of
re-deriving it. Human decisions (``approved`` / ``picked`` / ``manual_pin`` /
``edited``) and rejections (``rejected``) are the gold rows; a proposal is never
one.
"""

from collections.abc import Sequence
from typing import Annotated, Any, Literal, Self
from uuid import UUID

from pydantic import ConfigDict, Field, model_validator

from grafy_client.models import ClientModel
from grafy_client.transport import HttpTransport
from grafy_client.view_sessions import SessionPane

ReviewDecisionStatus = Literal[
    "approved",
    "picked",
    "manual_pin",
    "edited",
    "rejected",
    "proposed",
    "handback",
]
"""What a record's decision is. Agent proposals and human gold decisions differ."""

ReviewStatusFilter = Literal[
    "pending",
    "proposed",
    "handback",
    "verified",
    "rejected",
    "approved",
    "picked",
    "manual_pin",
    "edited",
]
"""Queue filter. ``pending``, ``proposed``, ``handback`` and ``rejected`` name
statuses directly; ``verified`` gathers every gold decision."""


class ReviewModel(ClientModel):
    """A review wire model: no infinity or NaN hides in a decision."""

    model_config = ConfigDict(allow_inf_nan=False)


class EvidenceSourceRegion(ReviewModel):
    """A pixel rectangle of a source page: origin top-left, x right, y down."""

    x: int
    y: int
    width: int
    height: int


class EvidenceSource(ReviewModel):
    """Where one piece of evidence came from.

    Only the fields meaningful for ``kind`` are set: a ``source_region`` names an
    artifact, page and region; a ``candidate`` a candidate id; a ``table_row`` a
    row index; an ``external`` a URL and a quote.
    """

    kind: Literal["source_region", "candidate", "table_row", "artifact", "external"]
    label: str
    artifact_id: UUID | None = None
    content_hash: str | None = None
    page: int | None = None
    region: EvidenceSourceRegion | None = None
    candidate_id: str | None = None
    row_index: int | None = None
    url: str | None = None
    quote: str | None = None


class ProposalEvidence(ReviewModel):
    """Why an agent decided what it did, with bounded provenance for every claim."""

    summary: str
    confidence: float | None = Field(default=None, ge=0, le=1)
    sources: tuple[EvidenceSource, ...] = ()


class InspectionContext(ReviewModel):
    """What the agent was looking at when it decided: the View session it read.

    ``panes`` reuses the View session pane shape, so the same selection, filters,
    viewport and candidates the agent saw can be reopened.
    """

    graph_id: str
    view_id: str
    view_version: str | None = None
    view_title: str | None = None
    active_pane_id: str | None = None
    captured_at: str | None = None
    panes: tuple[SessionPane, ...] = ()


class ReviewQueueCounts(ReviewModel):
    """The decision queue as a person sees it: gold, proposals, work left."""

    pending: int
    proposed: int
    handback: int
    verified: int
    rejected: int
    total: int


EvidenceHash = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


class ReviewCandidatePick(ReviewModel):
    picked_candidate: str | None = Field(default=None, min_length=1, max_length=255)
    picked_candidate_source: Literal["group", "related"] | None = None

    @model_validator(mode="after")
    def check_pick(self) -> Self:
        if (self.picked_candidate is None) != (self.picked_candidate_source is None):
            raise ValueError("A candidate ID and its source must be specified together")
        return self


class ReviewEvidenceHashes(ReviewModel):
    """Use item for an item or group pick, related[candidate_id] for a related pick."""

    item: EvidenceHash
    related: dict[str, EvidenceHash]


class ReviewDecisionRecord(ReviewCandidatePick):
    """One record's decision, keyed by ``record_key`` within the node's artifact.

    Fields carry only what the status uses: a ``picked`` decision sets
    ``picked_candidate`` (and maybe ``decision_lon``/``decision_lat`` for a pin),
    a proposal may add a note, overrides and its evidence and inspection context.
    """

    record_key: str
    decision_status: ReviewDecisionStatus
    decision_lon: float | None = None
    decision_lat: float | None = None
    decision_note: str | None = None
    field_overrides: dict[str, Any] = {}
    based_on_hash: EvidenceHash
    needs_review: bool = False
    decided_by: str | None = None
    decided_at: str = ""
    evidence: ProposalEvidence | None = None
    inspection_context: InspectionContext | None = None


class ReviewDecisionsResponse(ReviewModel):
    """The whole decision queue of one review node, plus its artifact and counts."""

    project_id: UUID
    graph_id: str
    node_id: str
    decisions_artifact_id: UUID | None
    items_artifact_id: UUID | None
    candidates_artifact_id: UUID | None
    # Row-aligned strings preserve identifiers beyond a browser's numeric precision.
    item_keys: tuple[str, ...]
    group_candidate_ids: tuple[str, ...]
    related_candidate_keys: tuple[tuple[str | None, str | None], ...]
    evidence_hashes: dict[str, ReviewEvidenceHashes]
    counts: ReviewQueueCounts
    decisions: tuple[ReviewDecisionRecord, ...]


class ReviewProposalItem(ReviewCandidatePick):
    """One agent proposal for one record, with its evidence and context.

    ``based_on_hash`` records the source rows used for later change detection.
    Use the item or selected related hash from the queue to reject changed
    evidence. Omit it to capture the current evidence.
    """

    record_key: str
    lon: float | None = None
    lat: float | None = None
    note: str | None = None
    field_overrides: dict[str, Any] = {}
    based_on_hash: EvidenceHash | None = None
    evidence: ProposalEvidence | None = None
    inspection_context: InspectionContext | None = None


class ProposeReviewDecisionsRequest(ReviewModel):
    """A batch of 1 to 50 proposals for one review node."""

    proposals: tuple[ReviewProposalItem, ...] = Field(min_length=1, max_length=50)
    session_id: UUID | None = None


class ProposeReviewDecisionsResponse(ReviewModel):
    """The decisions artifact after the batch: its id, digest and new keys."""

    decisions_artifact_id: UUID
    content_hash: str
    proposed_keys: tuple[str, ...]
    counts: ReviewQueueCounts


class ReviewHandbackResponse(ReviewModel):
    """The handback's result: the artifact now carrying the handed-back record."""

    decisions_artifact_id: UUID
    content_hash: str
    decision: ReviewDecisionRecord


def _reviews_path(
    workspace_id: UUID,
    project_id: UUID,
    graph_id: str,
    node_id: str,
    suffix: str = "",
) -> str:
    return (
        f"/v1/workspaces/{workspace_id}/projects/{project_id}"
        f"/graphs/{graph_id}/reviews/{node_id}{suffix}"
    )


class ReviewsClient:
    """Read a review node's decision queue and file proposals the human decides on.

    Proposals and handbacks are the only writes: an agent proposes and hands back,
    a person verifies, rejects and picks. The handback key is a JSON field, so a
    key with spaces or slashes addresses exactly one record.
    """

    def __init__(self, transport: HttpTransport) -> None:
        self._transport = transport

    async def list_decisions(
        self,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        *,
        status: ReviewStatusFilter | None = None,
        record_key: str | None = None,
    ) -> ReviewDecisionsResponse:
        """The node's decisions, optionally narrowed to one status and/or key."""
        params: dict[str, str] = {}
        if status is not None:
            params["status"] = status
        if record_key is not None:
            params["record_key"] = record_key
        payload = await self._transport.request_json(
            operation="list review decisions",
            method="GET",
            path=_reviews_path(
                workspace_id, project_id, graph_id, node_id, "/decisions"
            ),
            params=params or None,
        )
        return ReviewDecisionsResponse.model_validate(payload)

    async def propose(
        self,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        proposals: Sequence[ReviewProposalItem],
        *,
        session_id: UUID | None = None,
    ) -> ProposeReviewDecisionsResponse:
        """File 1 to 50 evidence-backed proposals as status ``proposed``.

        With ``session_id`` the queue's temporary proposals ride that View
        session too. A proposal never becomes a gold decision on its own.
        """
        request = ProposeReviewDecisionsRequest(
            proposals=tuple(proposals), session_id=session_id
        )
        body = request.model_dump(mode="json", exclude_none=True)
        for proposal, row in zip(request.proposals, body["proposals"], strict=True):
            # Session panes require explicit nulls for inactive fields.
            if proposal.inspection_context is not None:
                row["inspection_context"] = proposal.inspection_context.model_dump(
                    mode="json"
                )
        payload = await self._transport.request_json(
            operation="propose review decisions",
            method="POST",
            path=_reviews_path(
                workspace_id, project_id, graph_id, node_id, "/proposals"
            ),
            json_payload=body,
        )
        return ProposeReviewDecisionsResponse.model_validate(payload)

    async def handback(
        self,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        record_key: str,
        *,
        note: str,
    ) -> ReviewHandbackResponse:
        """Hand one record back with ``note``. The key rides the body, so a slash stays one record."""
        payload = await self._transport.request_json(
            operation="hand back review decision",
            method="POST",
            path=_reviews_path(
                workspace_id,
                project_id,
                graph_id,
                node_id,
                "/decisions/handback",
            ),
            json_payload={"record_key": record_key, "note": note},
        )
        return ReviewHandbackResponse.model_validate(payload)


__all__ = [
    "EvidenceSource",
    "EvidenceSourceRegion",
    "InspectionContext",
    "ProposalEvidence",
    "ProposeReviewDecisionsRequest",
    "ProposeReviewDecisionsResponse",
    "ReviewDecisionRecord",
    "ReviewDecisionStatus",
    "ReviewDecisionsResponse",
    "ReviewEvidenceHashes",
    "ReviewHandbackResponse",
    "ReviewModel",
    "ReviewProposalItem",
    "ReviewQueueCounts",
    "ReviewStatusFilter",
    "ReviewsClient",
]
