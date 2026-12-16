"""Evidence-backed agent review proposals (Stage 6 of issue #503).

This package owns the shared models and the domain service behind the
``/reviews/{node_id}`` REST routes. It is HTTP-free on purpose: the routes in
``grafy_api.v1.routes.projects.reviews`` translate its errors, and nothing here
imports ``fastapi`` or a route module.
"""

from grafy_api.reviews.models import (
    DECISION_STATUSES,
    DecisionStatus,
    EvidenceSource,
    EvidenceSourceRegion,
    InspectionContext,
    ProposalEvidence,
    ProposeReviewDecisionsRequest,
    ProposeReviewDecisionsResponse,
    ReviewDecisionRecord,
    ReviewDecisionsResponse,
    ReviewHandbackRequest,
    ReviewHandbackResponse,
    ReviewProposalItem,
    ReviewQueueCountsResponse,
)
from grafy_api.reviews.service import (
    ReviewConflictError,
    ReviewError,
    ReviewInvalidError,
    ReviewNotFoundError,
    ReviewService,
)

__all__ = [
    "DECISION_STATUSES",
    "DecisionStatus",
    "EvidenceSource",
    "EvidenceSourceRegion",
    "InspectionContext",
    "ProposalEvidence",
    "ProposeReviewDecisionsRequest",
    "ProposeReviewDecisionsResponse",
    "ReviewConflictError",
    "ReviewDecisionRecord",
    "ReviewDecisionsResponse",
    "ReviewError",
    "ReviewHandbackRequest",
    "ReviewHandbackResponse",
    "ReviewInvalidError",
    "ReviewNotFoundError",
    "ReviewProposalItem",
    "ReviewQueueCountsResponse",
    "ReviewService",
]
