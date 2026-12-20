"""Merge human edits against the exact table the reviewer read."""

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from grafy_core.application.collaboration import CollaborationService
from grafy_core.domain.errors import (
    CollaborationCommandRejectedError,
    CollaborationHeadConflictError,
    ConcurrentWriteError,
    MissingProjectHeadError,
)
from grafy_core.domain.identity import (
    WorkspaceAccess,
    WorkspaceCapability,
)

from grafy_api.features.reviews._engine.decisions import DecisionWriter
from grafy_api.features.reviews._engine.evidence import (
    note_only,
    validate_human_changes,
)
from grafy_api.features.reviews._engine.graph import (
    decisions_origin,
    review_node,
    writable_decisions_id,
)
from grafy_api.features.reviews._engine.inputs import ReviewReader, RunResults
from grafy_api.features.reviews._engine.queue import mark_stale
from grafy_api.features.reviews.contracts import (
    AcceptedReviewWrite,
    ReviewDecisionChange,
    ReviewDecisionRecord,
    SubmitReviewDecisionsRequest,
    SubmitReviewDecisionsResponse,
)
from grafy_api.features.reviews.errors import (
    ReviewConflictError,
    ReviewError,
    ReviewInvalidError,
    ReviewNotFoundError,
)


@dataclass(frozen=True, slots=True)
class SubmitDecisions:
    reader: ReviewReader
    writer: DecisionWriter

    async def run(
        self,
        *,
        collaboration: CollaborationService,
        runs: RunResults,
        access: WorkspaceAccess,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        request: SubmitReviewDecisionsRequest,
        decided_by: str | None,
    ) -> AcceptedReviewWrite[SubmitReviewDecisionsResponse]:
        """Apply one human delta. A conflict leaves the reviewer's draft intact."""

        access.require(WorkspaceCapability.SUBMIT_DECISIONS)
        actor = access.actor
        if actor.personal_access_token_id is not None:
            raise ReviewError(403, "Human decisions require a browser session")
        workspace_id = access.workspace_id
        keys = [change.record_key for change in request.changes] + list(
            request.reset_keys
        )
        if not keys or len(keys) != len(set(keys)):
            raise ReviewInvalidError(
                "Submit at least one decision and specify each key only once"
            )
        head, graph, node = await review_node(
            collaboration,
            workspace_id=workspace_id,
            project_id=project_id,
            actor=actor,
            graph_id=graph_id,
            node_id=node_id,
        )
        prior_id = writable_decisions_id(graph, node)
        if request.expected_decisions_artifact_id != prior_id:
            raise ReviewConflictError(
                "The decisions changed. Read the current table and retry."
            )

        _, records = await self.reader.decisions(
            workspace_id, decisions_origin(graph, node_id)
        )
        inputs = await self.reader.inputs(
            runs=runs,
            workspace_id=workspace_id,
            project_id=project_id,
            graph=graph,
            node=node,
        )
        evidence = inputs.require_evidence()
        if inputs.items is None:
            raise ReviewConflictError("Cannot read the current items table")
        for key in request.reset_keys:
            if records.pop(key, None) is None:
                raise ReviewInvalidError("Only a saved decision can be reset")

        now = datetime.now(UTC).isoformat()
        confirmations: list[ReviewDecisionChange] = []
        for change in request.changes:
            previous = records.get(change.record_key)
            if previous is not None and note_only(previous, change):
                record = previous.model_copy(
                    update={
                        "decision_note": change.decision_note,
                        "decided_by": decided_by,
                        "decided_at": now,
                    }
                )
            else:
                confirmations.append(change)
                record = ReviewDecisionRecord(
                    **change.model_dump(),
                    decided_by=decided_by,
                    decided_at=now,
                    evidence=previous.evidence if previous else None,
                    inspection_context=previous.inspection_context
                    if previous
                    else None,
                )
            records[change.record_key] = record

        validate_human_changes(confirmations, inputs.items, evidence)
        presented = mark_stale(records, evidence)
        artifact, register = await self.writer.prepare(
            workspace_id=workspace_id,
            actor=actor,
            node_id=node_id,
            records=records,
            prior_artifact_id=prior_id,
        )
        try:
            submission, command = await collaboration.submit_review_decisions(
                actor=actor,
                workspace_id=workspace_id,
                project_id=project_id,
                graph_id=graph_id,
                node_id=node_id,
                observed_sequence=head.collaboration_sequence,
                observed_room_epoch=head.room_epoch,
                artifact=artifact,
                register_artifact=register,
            )
        except (
            CollaborationHeadConflictError,
            CollaborationCommandRejectedError,
            ConcurrentWriteError,
        ) as exc:
            raise ReviewConflictError(
                "The project changed. Read the current decisions and retry."
            ) from exc
        except MissingProjectHeadError as exc:
            raise ReviewNotFoundError("Project not found") from exc
        return AcceptedReviewWrite(
            response=SubmitReviewDecisionsResponse(
                collaboration_sequence=submission.head.collaboration_sequence,
                room_epoch=submission.head.room_epoch,
                decisions_artifact_id=artifact.id,
                content_hash=artifact.sha256 or "",
                decisions=tuple(presented[key] for key in sorted(presented)),
            ),
            commands=(command,),
            submission=submission,
        )
