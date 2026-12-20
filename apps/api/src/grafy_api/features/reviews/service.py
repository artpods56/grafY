"""Review a project through its wired decisions table."""

from uuid import UUID

from grafy_core.application.collaboration import CollaborationService
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
)
from grafy_core.ports.storage import FileStoragePort

from grafy_api.features.reviews._engine.decisions import DecisionWriter
from grafy_api.features.reviews._engine.inputs import ReviewReader, RunResults
from grafy_api.features.reviews._engine.inspection import ViewInspectionHub
from grafy_api.features.reviews.contracts import (
    AcceptedReviewWrite,
    ArtifactAuthoring,
    ArtifactTableReader,
    ProposeReviewDecisionsRequest,
    ProposeReviewDecisionsResponse,
    ReviewDecisionsResponse,
    ReviewHandbackResponse,
    SubmitReviewDecisionsRequest,
    SubmitReviewDecisionsResponse,
)
from grafy_api.features.reviews.handback_decision import HandbackDecision
from grafy_api.features.reviews.list_decisions import ListDecisions
from grafy_api.features.reviews.propose_decisions import ProposeDecisions
from grafy_api.features.reviews.submit_decisions import SubmitDecisions


class ReviewService:
    """Compose the four Review operations for a workbench."""

    def __init__(
        self,
        *,
        storage: FileStoragePort,
        authoring: ArtifactAuthoring,
        tables: ArtifactTableReader,
    ) -> None:
        reader = ReviewReader(tables=tables, storage=storage)
        writer = DecisionWriter(authoring)
        self._list = ListDecisions(reader)
        self._submit = SubmitDecisions(reader, writer)
        self._propose = ProposeDecisions(reader, writer)
        self._handback = HandbackDecision(reader, writer)

    async def list_decisions(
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
        return await self._list.run(
            collaboration=collaboration,
            runs=runs,
            workspace_id=workspace_id,
            project_id=project_id,
            actor=actor,
            graph_id=graph_id,
            node_id=node_id,
            status=status,
            record_key=record_key,
        )

    async def submit_decisions(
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
        return await self._submit.run(
            collaboration=collaboration,
            runs=runs,
            access=access,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            request=request,
            decided_by=decided_by,
        )

    async def propose(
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
        return await self._propose.run(
            collaboration=collaboration,
            runs=runs,
            hub=hub,
            workspace_id=workspace_id,
            project_id=project_id,
            actor=actor,
            graph_id=graph_id,
            node_id=node_id,
            request=request,
            decided_by=decided_by,
        )

    async def handback(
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
        return await self._handback.run(
            runs=runs,
            collaboration=collaboration,
            workspace_id=workspace_id,
            project_id=project_id,
            actor=actor,
            graph_id=graph_id,
            node_id=node_id,
            record_key=record_key,
            note=note,
            decided_by=decided_by,
        )
