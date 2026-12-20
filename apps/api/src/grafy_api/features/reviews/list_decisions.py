"""Read a filtered queue and compute counts over the full queue."""

from dataclasses import dataclass
from uuid import UUID

from grafy_core.application.collaboration import CollaborationService
from grafy_core.domain.identity import ActorContext

from grafy_api.features.reviews._engine.graph import decisions_origin, review_node
from grafy_api.features.reviews._engine.inputs import ReviewReader, RunResults
from grafy_api.features.reviews._engine.queue import (
    mark_stale,
    matches_status_filter,
    queue_counts,
    queue_statuses,
)
from grafy_api.features.reviews.contracts import (
    ReviewDecisionRecord,
    ReviewDecisionsResponse,
    ReviewEvidenceHashes,
)


@dataclass(frozen=True, slots=True)
class ListDecisions:
    reader: ReviewReader

    async def run(
        self,
        *,
        collaboration: CollaborationService,
        runs: RunResults,
        workspace_id: UUID,
        project_id: UUID,
        actor: ActorContext,
        graph_id: str,
        node_id: str,
        status: str | None = None,
        record_key: str | None = None,
    ) -> ReviewDecisionsResponse:
        head, graph, node = await review_node(
            collaboration,
            workspace_id=workspace_id,
            project_id=project_id,
            actor=actor,
            graph_id=graph_id,
            node_id=node_id,
        )
        del head
        origin = decisions_origin(graph, node_id)
        artifact_id, records = await self.reader.decisions(workspace_id, origin)
        inputs = await self.reader.inputs(
            runs=runs,
            workspace_id=workspace_id,
            project_id=project_id,
            graph=graph,
            node=node,
        )
        evidence = inputs.evidence
        records = mark_stale(records, evidence)
        statuses = queue_statuses(records, evidence)
        hashes: dict[str, ReviewEvidenceHashes] = {}
        if evidence is not None:
            for key in evidence.groups:
                if record_key is not None and key != record_key:
                    continue
                hashes[key] = ReviewEvidenceHashes(
                    item=evidence.snapshot(key),
                    related={
                        candidate: evidence.snapshot(key, candidate)
                        for candidate in evidence.related.get(key, {})
                    },
                )
        counts = queue_counts(statuses)
        decisions: list[ReviewDecisionRecord] = []
        for key, record in records.items():
            if record_key is not None and key != record_key:
                continue
            queue_status = statuses.get(key, record.decision_status)
            # Keep orphaned decisions intact for inspection by key. Only
            # live human decisions can enter a filtered review queue.
            if status is not None and record.needs_review and key not in statuses:
                continue
            if status is None or matches_status_filter(queue_status, status):
                decisions.append(record)
        return ReviewDecisionsResponse(
            items_artifact_id=inputs.items_id,
            candidates_artifact_id=inputs.candidates_id,
            evidence_hashes=hashes,
            item_keys=tuple(evidence.item_keys) if evidence else (),
            group_candidate_ids=tuple(evidence.group_candidate_ids) if evidence else (),
            related_candidate_keys=tuple(evidence.related_candidate_keys)
            if evidence
            else (),
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            decisions_artifact_id=artifact_id,
            counts=counts,
            decisions=tuple(decisions),
        )
