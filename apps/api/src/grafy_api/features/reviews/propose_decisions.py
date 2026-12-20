"""Propose evidence-backed decisions while preserving human authority."""

from dataclasses import dataclass
from uuid import UUID, uuid4

from grafy_core.application.collaboration import CollaborationService
from grafy_core.domain.errors import (
    CollaborationCommandRejectedError,
    CollaborationHeadConflictError,
)
from grafy_core.domain.identity import ActorContext

from grafy_api.features.reviews._engine.decisions import DecisionWriter
from grafy_api.features.reviews._engine.evidence import (
    guard_human_decisions,
    merged_proposals,
)
from grafy_api.features.reviews._engine.graph import (
    RETRYABLE_COMMAND_CODES,
    WRITE_ATTEMPTS,
    decisions_origin,
    origin_command,
    review_node,
    writable_decisions_id,
)
from grafy_api.features.reviews._engine.inputs import ReviewReader, RunResults
from grafy_api.features.reviews._engine.inspection import (
    ViewInspectionHub,
    capture_inspection,
)
from grafy_api.features.reviews._engine.queue import (
    mark_stale,
    queue_counts,
    queue_statuses,
)
from grafy_api.features.reviews.contracts import (
    AcceptedReviewWrite,
    ProposeReviewDecisionsRequest,
    ProposeReviewDecisionsResponse,
)
from grafy_api.features.reviews.errors import ReviewConflictError, ReviewInvalidError


@dataclass(frozen=True, slots=True)
class ProposeDecisions:
    reader: ReviewReader
    writer: DecisionWriter

    async def run(
        self,
        *,
        collaboration: CollaborationService,
        runs: RunResults,
        hub: ViewInspectionHub,
        workspace_id: UUID,
        project_id: UUID,
        actor: ActorContext,
        graph_id: str,
        node_id: str,
        request: ProposeReviewDecisionsRequest,
        decided_by: str | None,
    ) -> AcceptedReviewWrite[ProposeReviewDecisionsResponse]:
        seen: set[str] = set()
        for item in request.proposals:
            if item.record_key in seen:
                raise ReviewInvalidError(
                    f"Duplicate record_key {item.record_key!r} in one proposal batch"
                )
            seen.add(item.record_key)

        last_error: ReviewConflictError | None = None
        for attempt in range(WRITE_ATTEMPTS):
            head, graph, node = await review_node(
                collaboration,
                workspace_id=workspace_id,
                project_id=project_id,
                actor=actor,
                graph_id=graph_id,
                node_id=node_id,
            )
            writable_decisions_id(graph, node)
            origin = decisions_origin(graph, node_id)
            prior_artifact_id, records = await self.reader.decisions(
                workspace_id, origin
            )
            guard_human_decisions(records, request.proposals)
            inputs = await self.reader.inputs(
                runs=runs,
                workspace_id=workspace_id,
                project_id=project_id,
                graph=graph,
                node=node,
            )
            evidence = inputs.require_evidence()
            captured = await capture_inspection(
                hub=hub,
                workspace_id=workspace_id,
                project_id=project_id,
                actor=actor,
                graph=graph,
                graph_id=graph_id,
                session_id=request.session_id,
            )
            merged = merged_proposals(
                records,
                request.proposals,
                evidence=evidence,
                captured=captured,
                decided_by=decided_by,
            )
            presented = mark_stale(merged, evidence)
            counts = queue_counts(queue_statuses(presented, evidence))
            artifact, register = await self.writer.prepare(
                workspace_id=workspace_id,
                actor=actor,
                node_id=node_id,
                records=merged,
                prior_artifact_id=prior_artifact_id,
            )
            command = origin_command(graph_id, node_id, origin, artifact.ref())
            try:
                submission = await collaboration.submit_commands(
                    actor=actor,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    command_id=uuid4(),
                    observed_sequence=head.collaboration_sequence,
                    observed_room_epoch=head.room_epoch,
                    commands=[command],
                    require_exact_sequence=True,
                    register_artifact=register,
                )
            except CollaborationHeadConflictError as exc:
                last_error = ReviewConflictError(
                    "The Project kept changing while the proposals were submitted; "
                    "read the decisions again and retry"
                )
                if attempt + 1 >= WRITE_ATTEMPTS:
                    raise last_error from exc
                continue
            except CollaborationCommandRejectedError as exc:
                if exc.error_code not in RETRYABLE_COMMAND_CODES:
                    raise ReviewInvalidError(str(exc)) from exc
                last_error = ReviewConflictError(
                    "The decisions origin moved while the proposals were submitted; "
                    "read the decisions again and retry"
                )
                if attempt + 1 >= WRITE_ATTEMPTS:
                    raise last_error from exc
                continue
            return AcceptedReviewWrite(
                response=ProposeReviewDecisionsResponse(
                    decisions_artifact_id=artifact.id,
                    content_hash=artifact.sha256 or "",
                    proposed_keys=tuple(item.record_key for item in request.proposals),
                    counts=counts,
                ),
                commands=(command,),
                submission=submission,
            )
        raise last_error or ReviewConflictError("Proposal submit failed")
