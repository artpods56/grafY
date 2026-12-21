"""Review-queue routes: agent proposals, human decisions and handback (issue #503, Stage 6).

One ``table.apply_decisions@1`` node per route prefix: the wired ``decisions``
table is read with ``GET …/decisions``, a human submits changes with
``POST …/decisions``, an agent proposes evidence-backed rows
with ``POST …/proposals``, and a record is handed back with
``POST …/decisions/handback`` (the key is in the body) so the agent can re-propose.

The rules are the Project routes' rules (ADR 0020): the Project is read under
the Workspace in the path (a Project of another Workspace is a 404), effective
permission is role ∩ PAT scope ∩ capability computed in one place. Human
submissions require ``submit_decisions`` and a browser session. Proposal and
handback routes require ``edit_project``. All three also check ``view_project``
and ``view_artifacts``. The
domain rules — the human authority guard, the immutable artifact chain behind
the ``decisions`` origin, the captured inspection context — live in
the Review handlers. The router translates their errors and publishes the
accepted write afterwards.
"""

import logging
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request
from grafy_core.domain.collaboration import CommandReceiptOutcome
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability

from grafy_api.realtime.pat_presence import AgentActivity
from grafy_api.realtime.protocol import PresenceActivityKind
from grafy_api.realtime.publish import (
    actor_presentation_for,
    publish_accepted_command,
    rederive_instances,
)
from grafy_api.shared.app_state import get_resources
from grafy_api.shared.auth_dependencies import (
    IdentityUnitOfWorkFactoryDependency,
    require_workspace_capability_dependency,
)
from grafy_api.shared.display_names import member_display_names

from grafy_api.features.reviews.contracts import (
    AcceptedReviewWrite,
    ProposeReviewDecisionsRequest,
    ProposeReviewDecisionsResponse,
    ReviewDecisionsResponse,
    ReviewHandbackResponse,
    SubmitReviewDecisionsRequest,
    SubmitReviewDecisionsResponse,
)
from grafy_api.features.reviews.dependencies import (
    CollaborationDependency,
    ProjectRoomHubDependency,
    ReviewServiceDependency,
    RunServiceDependency,
)
from grafy_api.features.reviews.errors import ReviewError
from grafy_api.features.reviews.schemas import ReviewHandbackRequest, StatusFilter

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix=(
        "/workspaces/{workspace_id}/projects/{project_id}"
        "/graphs/{graph_id}/reviews/{node_id}"
    ),
    tags=["projects"],
)

ViewAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.VIEW_PROJECT),
]
ArtifactsAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.VIEW_ARTIFACTS),
]
EditAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.EDIT_PROJECT),
]
SubmitDecisionsAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.SUBMIT_DECISIONS),
]


def _http_error(exc: ReviewError) -> HTTPException:
    return HTTPException(exc.status_code, exc.detail)


async def _decided_by(
    uow_factory: IdentityUnitOfWorkFactoryDependency, access: WorkspaceAccess
) -> str | None:
    names = await member_display_names(
        uow_factory,
        workspace_id=access.workspace_id,
        user_ids=[access.actor.user_id],
    )
    return names.get(access.actor.user_id)


async def _publish_write[ResponseT](
    http_request: Request,
    access: WorkspaceAccess,
    *,
    project_id: UUID,
    graph_id: str,
    node_id: str,
    written: AcceptedReviewWrite[ResponseT],
    uow_factory: IdentityUnitOfWorkFactoryDependency,
) -> None:
    """Tell the room about the origin batch, then show a PAT caller on the node.

    The service commits the batch before this runs. Peers apply that same batch,
    so an open Review queue sees the new decisions without a reload. Presence
    follows the write, and a browser session is never shown as an agent.
    """

    resources = get_resources(http_request.app)
    receipt = written.submission.receipt
    if receipt.outcome is not CommandReceiptOutcome.IDEMPOTENT_REPLAY:
        try:
            await publish_accepted_command(
                resources.project_room_hub,
                actor=access.actor,
                workspace_id=access.workspace_id,
                project_id=project_id,
                commands=written.commands,
                receipt=receipt,
                uow_factory=uow_factory,
            )
        except Exception:
            logger.exception(
                "review_command_publish_failed workspace_id=%s project_id=%s node_id=%s",
                access.workspace_id,
                project_id,
                node_id,
            )
    actor = access.actor
    if (
        actor.personal_access_token_id is not None
        and actor.credential_reference is not None
    ):
        try:
            presentation = await actor_presentation_for(uow_factory, actor)
            await resources.project_room_hub.apply_agent_activity(
                workspace_id=access.workspace_id,
                project_id=project_id,
                actor=presentation,
                user_id=actor.user_id,
                credential_reference=actor.credential_reference,
                activity=AgentActivity(
                    graph_id=graph_id,
                    node_ids=(node_id,),
                    activity=PresenceActivityKind.EDITING_NODE,
                ),
            )
        except Exception:
            logger.exception(
                "review_agent_presence_failed workspace_id=%s project_id=%s node_id=%s",
                access.workspace_id,
                project_id,
                node_id,
            )
    await rederive_instances(
        resources.runs, workspace_id=access.workspace_id, project_id=project_id
    )


@router.get("/decisions", response_model=ReviewDecisionsResponse)
async def list_review_decisions(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    access: ViewAccess,
    artifacts_access: ArtifactsAccess,
    collaboration: CollaborationDependency,
    runs: RunServiceDependency,
    service: ReviewServiceDependency,
    status: Annotated[StatusFilter | None, Query()] = None,
    record_key: Annotated[str | None, Query(min_length=1, max_length=255)] = None,
) -> ReviewDecisionsResponse:
    """The wired decisions table and the queue counts, optionally filtered.

    ``counts`` always describes the full queue (the wired ``items`` table when
    it is materialized, else the decisions rows); ``decisions`` holds the
    recorded rows matching ``status`` and ``record_key``. A human decision with
    changed evidence keeps its saved status and sets ``needs_review``. While its
    item exists it matches pending, never verified or rejected. Omit the
    status filter to inspect a decision whose item has disappeared.
    For the returned input artifact IDs, evidence_hashes maps each live key
    to its item hash and a hash per unique related candidate ID.
    """

    del artifacts_access
    try:
        return await service.list_decisions(
            collaboration=collaboration,
            runs=runs,
            workspace_id=access.workspace_id,
            project_id=project_id,
            actor=access.actor,
            graph_id=graph_id,
            node_id=node_id,
            status=status,
            record_key=record_key,
        )
    except ReviewError as exc:
        raise _http_error(exc) from exc


@router.post("/decisions", response_model=SubmitReviewDecisionsResponse)
async def submit_review_decisions(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    request: SubmitReviewDecisionsRequest,
    http_request: Request,
    access: ViewAccess,
    artifacts_access: ArtifactsAccess,
    submit_access: SubmitDecisionsAccess,
    collaboration: CollaborationDependency,
    runs: RunServiceDependency,
    service: ReviewServiceDependency,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
) -> SubmitReviewDecisionsResponse:
    """Merge a reviewer's edits with the decisions they read, or return 409."""

    del artifacts_access
    try:
        written = await service.submit_decisions(
            collaboration=collaboration,
            runs=runs,
            access=submit_access,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            request=request,
            decided_by=await _decided_by(uow_factory, access),
        )
    except ReviewError as exc:
        raise _http_error(exc) from exc
    await _publish_write(
        http_request,
        access,
        project_id=project_id,
        graph_id=graph_id,
        node_id=node_id,
        written=written,
        uow_factory=uow_factory,
    )
    return written.response


@router.post("/proposals", response_model=ProposeReviewDecisionsResponse)
async def propose_review_decisions(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    request: ProposeReviewDecisionsRequest,
    http_request: Request,
    access: ViewAccess,
    artifacts_access: ArtifactsAccess,
    edit_access: EditAccess,
    collaboration: CollaborationDependency,
    runs: RunServiceDependency,
    hub: ProjectRoomHubDependency,
    service: ReviewServiceDependency,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
) -> ProposeReviewDecisionsResponse:
    """Propose up to 50 evidence-backed decisions as ``proposed`` rows.

    A record key that already carries a human decision is refused with 409
    until it is handed back. When ``session_id`` names the caller's active View
    session, proposals without their own ``inspection_context`` capture that
    session's snapshot server-side.
    """

    del artifacts_access, edit_access
    decided_by = await _decided_by(uow_factory, access)
    try:
        written = await service.propose(
            collaboration=collaboration,
            runs=runs,
            hub=hub,
            workspace_id=access.workspace_id,
            project_id=project_id,
            actor=access.actor,
            graph_id=graph_id,
            node_id=node_id,
            request=request,
            decided_by=decided_by,
        )
    except ReviewError as exc:
        raise _http_error(exc) from exc
    await _publish_write(
        http_request,
        access,
        project_id=project_id,
        graph_id=graph_id,
        node_id=node_id,
        written=written,
        uow_factory=uow_factory,
    )
    return written.response


@router.post(
    "/decisions/handback",
    response_model=ReviewHandbackResponse,
)
async def handback_review_decision(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    request: ReviewHandbackRequest,
    http_request: Request,
    access: ViewAccess,
    artifacts_access: ArtifactsAccess,
    edit_access: EditAccess,
    collaboration: CollaborationDependency,
    runs: RunServiceDependency,
    service: ReviewServiceDependency,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
) -> ReviewHandbackResponse:
    """Set the record to ``handback`` with the caller's note.

    An agent uses this when it cannot decide. A person uses it to send the
    record back for another pass, which also clears a human decision so a new
    proposal is allowed. The picked candidate, coordinates, overrides, hash,
    evidence and inspection context stay on the row.
    """

    del artifacts_access, edit_access
    decided_by = await _decided_by(uow_factory, access)
    try:
        written = await service.handback(
            collaboration=collaboration,
            runs=runs,
            workspace_id=access.workspace_id,
            project_id=project_id,
            actor=access.actor,
            graph_id=graph_id,
            node_id=node_id,
            record_key=request.record_key,
            note=request.note,
            decided_by=decided_by,
        )
    except ReviewError as exc:
        raise _http_error(exc) from exc
    await _publish_write(
        http_request,
        access,
        project_id=project_id,
        graph_id=graph_id,
        node_id=node_id,
        written=written,
        uow_factory=uow_factory,
    )
    return written.response


__all__ = ["router"]
