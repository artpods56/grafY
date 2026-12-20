"""Hand a record back for a fresh proposal."""

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID, uuid4

from grafy_core.application.collaboration import CollaborationService
from grafy_core.domain.errors import (
    CollaborationCommandRejectedError,
    CollaborationHeadConflictError,
)
from grafy_core.domain.identity import ActorContext

from grafy_api.features.reviews._engine.decisions import DecisionWriter
from grafy_api.features.reviews._engine.graph import (
    RETRYABLE_COMMAND_CODES,
    WRITE_ATTEMPTS,
    decisions_origin,
    origin_command,
    review_node,
    writable_decisions_id,
)
from grafy_api.features.reviews._engine.inputs import ReviewReader, RunResults
from grafy_api.features.reviews.contracts import (
    AcceptedReviewWrite,
    ReviewDecisionRecord,
    ReviewHandbackResponse,
)
from grafy_api.features.reviews.errors import ReviewConflictError, ReviewInvalidError


@dataclass(frozen=True, slots=True)
class HandbackDecision:
    reader: ReviewReader
    writer: DecisionWriter

    async def run(
        self,
        *,
        runs: RunResults,
        collaboration: CollaborationService,
        workspace_id: UUID,
        project_id: UUID,
        actor: ActorContext,
        graph_id: str,
        node_id: str,
        record_key: str,
        note: str,
        decided_by: str | None,
    ) -> AcceptedReviewWrite[ReviewHandbackResponse]:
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
            existing = records.get(record_key)
            now = datetime.now(UTC).isoformat()
            if existing is None:
                inputs = await self.reader.inputs(
                    runs=runs,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    graph=graph,
                    node=node,
                )
                evidence = inputs.require_evidence()
                if record_key not in evidence.groups:
                    raise ReviewInvalidError("Unknown record key")
                existing = ReviewDecisionRecord(
                    record_key=record_key,
                    decision_status="handback",
                    based_on_hash=evidence.snapshot(record_key),
                )
            transitioned = existing.model_copy(
                update={
                    "decision_status": "handback",
                    "decision_note": note,
                    "decided_by": decided_by,
                    "decided_at": now,
                }
            )
            merged = {**records, record_key: transitioned}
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
                    "The Project kept changing while the handback was submitted; "
                    "read the decisions again and retry"
                )
                if attempt + 1 >= WRITE_ATTEMPTS:
                    raise last_error from exc
                continue
            except CollaborationCommandRejectedError as exc:
                if exc.error_code not in RETRYABLE_COMMAND_CODES:
                    raise ReviewInvalidError(str(exc)) from exc
                last_error = ReviewConflictError(
                    "The decisions origin moved while the handback was submitted; "
                    "read the decisions again and retry"
                )
                if attempt + 1 >= WRITE_ATTEMPTS:
                    raise last_error from exc
                continue
            return AcceptedReviewWrite(
                response=ReviewHandbackResponse(
                    decisions_artifact_id=artifact.id,
                    content_hash=artifact.sha256 or "",
                    decision=transitioned,
                ),
                commands=(command,),
                submission=submission,
            )
        raise last_error or ReviewConflictError("Handback submit failed")
