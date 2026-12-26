"""Resolve the project step and construct its decisions origin."""

from uuid import UUID, uuid4

from grafy_core.application.collaboration import CollaborationService
from grafy_core.application.collaboration.review import ReviewOriginCommand
from grafy_core.artifacts import ArtifactRef
from grafy_core.domain.collaboration import (
    AddOriginCommand,
    ProjectHead,
    UpdateOriginCommand,
)
from grafy_core.domain.errors import (
    MissingProjectHeadError,
    NotFoundError,
)
from grafy_core.domain.graph_documents import (
    CanvasNode,
    CanvasOrigin,
)
from grafy_core.domain.identity import ActorContext
from grafy_core.kernel.project import CanvasDocument, UnknownNodeError
from grafy_core.contracts.table import TABLE_DATA

from grafy_api.features.reviews.errors import (
    ReviewConflictError,
    ReviewInvalidError,
    ReviewNotFoundError,
)

APPLY_DECISIONS_OPERATOR_ID = "table.apply_decisions"
DECISIONS_PORT = "decisions"
#: Bounded retry on a moved head or a lost origin race, like the MCP view writes.
WRITE_ATTEMPTS = 4

#: Command rejections that mean "someone else moved the decisions origin first";
#: re-reading the head turns them into the other command shape and a retry.
RETRYABLE_COMMAND_CODES = frozenset({"field_conflict", "duplicate_origin"})


def decisions_origin(canvas: CanvasDocument, node_id: str) -> CanvasOrigin | None:
    for origin in canvas.origins:
        if origin.to_node == node_id and origin.to_port == DECISIONS_PORT:
            return origin
    return None


def writable_decisions_id(canvas: CanvasDocument, node: CanvasNode) -> UUID | None:
    if node.kind != "builtin" or node.operator_version != 1:
        raise ReviewInvalidError("Unsupported review step")
    if any(
        edge.to_node == node.id and edge.to_port == DECISIONS_PORT
        for edge in canvas.edges
    ):
        raise ReviewConflictError("This review reads decisions from a connected step")
    origin = decisions_origin(canvas, node.id)
    if origin is None:
        return None
    if (
        not isinstance(origin.value, ArtifactRef)
        or origin.value.key() != TABLE_DATA.key
        or origin.to_plug is not None
        or origin.collection_mode != "direct"
        or origin.conversion_path
        or any(origin.source_card_ids or ())
    ):
        raise ReviewConflictError(
            "The decisions input is managed by the project author"
        )
    return origin.value.artifact_id


async def review_node(
    collaboration: CollaborationService,
    *,
    workspace_id: UUID,
    project_id: UUID,
    actor: ActorContext,
    node_id: str,
) -> tuple[ProjectHead, CanvasDocument, CanvasNode]:
    try:
        head = await collaboration.get_head(
            actor=actor, workspace_id=workspace_id, project_id=project_id
        )
    except (NotFoundError, MissingProjectHeadError) as exc:
        raise ReviewNotFoundError("Project not found") from exc
    canvas = head.document
    try:
        node = canvas.get_node(node_id)
    except UnknownNodeError as exc:
        raise ReviewNotFoundError("Node not found") from exc
    if node.operator_id != APPLY_DECISIONS_OPERATOR_ID:
        raise ReviewInvalidError(
            f"Node {node_id!r} runs {node.operator_id!r}, not "
            f"{APPLY_DECISIONS_OPERATOR_ID!r}"
        )
    return head, canvas, node


def origin_command(
    node_id: str,
    origin: CanvasOrigin | None,
    ref: ArtifactRef,
) -> ReviewOriginCommand:
    """Bind the new decisions table, retaining the existing origin ID."""
    if origin is not None:
        updated = origin.model_copy(update={"value": ref, "source_card_ids": None})
        return UpdateOriginCommand(origin=updated, expected_origin=origin)
    return AddOriginCommand(
        origin=CanvasOrigin(
            id=f"decisions-{uuid4().hex[:12]}",
            to_node=node_id,
            to_port=DECISIONS_PORT,
            value=ref,
        )
    )
