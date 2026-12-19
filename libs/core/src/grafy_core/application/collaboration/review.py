"""Review: bind one server-authored decisions table at the exact head it was built for."""

from uuid import UUID, uuid4

from grafy_core.application.collaboration.commands import prepare_batch, stage_batch
from grafy_core.application.collaboration.guard import (
    CollaborationGuard,
    authorize,
    head_moved,
    project_or_raise,
    reject,
)
from grafy_core.application.collaboration.outcomes import (
    CommandSubmission,
    RegisterArtifact,
)
from grafy_core.application.collaboration.receipts import CommandSigner
from grafy_core.artifacts import ArtifactObject, ArtifactRef
from grafy_core.domain.collaboration import (
    AddOriginCommand,
    InGraphCommand,
    ProjectHead,
    UpdateOriginCommand,
)
from grafy_core.domain.errors import (
    CapabilityDeniedError,
    CollaborationCommandRejectedError,
    MissingProjectHeadError,
)
from grafy_core.domain.graph_documents import GraphOrigin
from grafy_core.domain.identity import ActorContext, WorkspaceCapability
from grafy_core.kernel.project import UnknownGraphError
from grafy_core.table_contracts import TABLE_DATA


class ReviewDecisionSubmitter:
    """Advances a review step's decisions input with a reviewer's new table."""

    def __init__(self, guard: CollaborationGuard, signer: CommandSigner) -> None:
        self._guard = guard
        self._signer = signer

    async def submit(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        observed_sequence: int,
        observed_room_epoch: UUID,
        artifact: ArtifactObject,
        register_artifact: RegisterArtifact,
    ) -> tuple[CommandSubmission, InGraphCommand]:
        operation = "reviews.decisions.submit"
        async with self._guard.transaction() as uow:
            access = await authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.SUBMIT_DECISIONS,
                operation=operation,
                resource_id=str(project_id),
            )
            try:
                access.require(WorkspaceCapability.VIEW_PROJECT)
                access.require(WorkspaceCapability.VIEW_ARTIFACTS)
                if actor.personal_access_token_id is not None:
                    raise CapabilityDeniedError(
                        capability=WorkspaceCapability.SUBMIT_DECISIONS.value,
                        workspace_id=workspace_id,
                        user_id=actor.user_id,
                    )
            except CapabilityDeniedError as exc:
                raise reject(
                    exc,
                    actor=actor,
                    workspace_id=workspace_id,
                    operation=operation,
                    error_code="capability_denied",
                    resource_id=str(project_id),
                ) from exc
            await project_or_raise(uow, workspace_id, project_id)
            head = await uow.collaboration.lock_head(workspace_id, project_id)
            if head is None:
                raise MissingProjectHeadError(
                    workspace_id=workspace_id, project_id=project_id
                )
            if (
                head.room_epoch != observed_room_epoch
                or head.collaboration_sequence != observed_sequence
            ):
                raise head_moved(
                    actor=actor,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    head=head,
                    expected_sequence=observed_sequence,
                )
            try:
                command = review_origin_command(
                    head, graph_id, node_id, artifact, actor
                )
            except CollaborationCommandRejectedError as exc:
                raise reject(
                    exc,
                    actor=actor,
                    workspace_id=workspace_id,
                    operation=operation,
                    error_code=exc.error_code,
                    resource_id=str(project_id),
                ) from exc
            digest = self._signer.digest(
                workspace_id=workspace_id,
                project_id=project_id,
                actor_user_id=actor.user_id,
                room_epoch=observed_room_epoch,
                observed_sequence=observed_sequence,
                commands=(command,),
            )
            submission = prepare_batch(
                self._signer,
                actor=actor,
                head=head,
                command_id=uuid4(),
                batch=(command,),
                digest=digest,
            )
            await stage_batch(
                uow,
                actor=actor,
                submission=submission,
                operation=operation,
                batch=(command,),
                register_artifact=register_artifact,
            )
            await uow.commit()
            return submission, command


def review_origin_command(
    head: ProjectHead,
    graph_id: str,
    node_id: str,
    artifact: ArtifactObject,
    actor: ActorContext,
) -> InGraphCommand:
    """A reviewer may advance only the review step's cardless decisions input."""

    def rejected() -> CollaborationCommandRejectedError:
        return CollaborationCommandRejectedError(
            code="invalid_review_target",
            message="This input cannot accept review decisions",
        )

    if (
        artifact.workspace_id != head.workspace_id
        or artifact.ref().key() != TABLE_DATA.key
        or not artifact.sha256
        or artifact.metadata.get("authored_by") != "user"
        or artifact.metadata.get("authored_by_user_id") != str(actor.user_id)
    ):
        raise rejected()
    try:
        document = head.document.get_graph(graph_id).document
    except UnknownGraphError as exc:
        raise rejected() from exc
    node = next((node for node in document.nodes if node.id == node_id), None)
    if (
        node is None
        or node.kind != "builtin"
        or node.operator_id != "table.apply_decisions"
        or node.operator_version != 1
    ):
        raise rejected()
    if any(
        edge.to_node == node_id and edge.to_port == "decisions"
        for edge in document.edges
    ):
        raise rejected()
    origins = [
        origin
        for origin in document.origins
        if origin.to_node == node_id and origin.to_port == "decisions"
    ]
    parent = artifact.metadata.get("derived_from_artifact_id")
    if not origins:
        if parent is not None:
            raise rejected()
        return InGraphCommand(
            graph_id=graph_id,
            command=AddOriginCommand(
                origin=GraphOrigin(
                    id=f"decisions-{uuid4().hex[:12]}",
                    to_node=node_id,
                    to_port="decisions",
                    value=artifact.ref(),
                )
            ),
        )
    prior = origins[0]
    if (
        len(origins) != 1
        or prior.to_plug is not None
        or prior.collection_mode != "direct"
        or prior.conversion_path
        or any(prior.source_card_ids or ())
        or not isinstance(prior.value, ArtifactRef)
        or prior.value.key() != TABLE_DATA.key
        or str(prior.value.artifact_id) != parent
    ):
        raise rejected()
    return InGraphCommand(
        graph_id=graph_id,
        command=UpdateOriginCommand(
            origin=prior.model_copy(update={"value": artifact.ref()}),
            expected_origin=prior,
        ),
    )
