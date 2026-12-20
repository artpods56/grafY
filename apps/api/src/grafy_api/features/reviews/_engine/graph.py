"""Resolve the project step and construct its decisions origin."""

from uuid import UUID, uuid4

from grafy_core.application.collaboration import CollaborationService
from grafy_core.artifacts import ArtifactRef
from grafy_core.domain.collaboration import (
    AddOriginCommand,
    InGraphCommand,
    ProjectHead,
    UpdateOriginCommand,
)
from grafy_core.domain.errors import (
    MissingProjectHeadError,
    NotFoundError,
)
from grafy_core.domain.graph_documents import (
    GraphNode,
    GraphOrigin,
)
from grafy_core.domain.identity import ActorContext
from grafy_core.kernel.project import GraphDefinition, UnknownGraphError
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


def decisions_origin(graph: GraphDefinition, node_id: str) -> GraphOrigin | None:
    for origin in graph.document.origins:
        if origin.to_node == node_id and origin.to_port == DECISIONS_PORT:
            return origin
    return None


def writable_decisions_id(graph: GraphDefinition, node: GraphNode) -> UUID | None:
    if node.kind != "builtin" or node.operator_version != 1:
        raise ReviewInvalidError("Unsupported review step")
    if any(
        edge.to_node == node.id and edge.to_port == DECISIONS_PORT
        for edge in graph.document.edges
    ):
        raise ReviewConflictError("This review reads decisions from a connected step")
    origin = decisions_origin(graph, node.id)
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
    graph_id: str,
    node_id: str,
) -> tuple[ProjectHead, GraphDefinition, GraphNode]:
    try:
        head = await collaboration.get_head(
            actor=actor, workspace_id=workspace_id, project_id=project_id
        )
    except (NotFoundError, MissingProjectHeadError) as exc:
        raise ReviewNotFoundError("Project not found") from exc
    try:
        graph = head.document.get_graph(graph_id)
    except UnknownGraphError as exc:
        raise ReviewNotFoundError("Graph not found") from exc
    node = next((item for item in graph.document.nodes if item.id == node_id), None)
    if node is None:
        raise ReviewNotFoundError("Node not found")
    if node.operator_id != APPLY_DECISIONS_OPERATOR_ID:
        raise ReviewInvalidError(
            f"Node {node_id!r} runs {node.operator_id!r}, not "
            f"{APPLY_DECISIONS_OPERATOR_ID!r}"
        )
    return head, graph, node


def origin_command(
    graph_id: str,
    node_id: str,
    origin: GraphOrigin | None,
    ref: ArtifactRef,
) -> InGraphCommand:
    """Bind the new decisions table, retaining the existing origin ID."""
    if origin is not None:
        updated = origin.model_copy(update={"value": ref, "source_card_ids": None})
        return InGraphCommand(
            graph_id=graph_id,
            command=UpdateOriginCommand(origin=updated, expected_origin=origin),
        )
    return InGraphCommand(
        graph_id=graph_id,
        command=AddOriginCommand(
            origin=GraphOrigin(
                id=f"decisions-{uuid4().hex[:12]}",
                to_node=node_id,
                to_port=DECISIONS_PORT,
                to_plug=None,
                value=ref,
                source_card_ids=None,
                collection_mode="direct",
                conversion_path=(),
            )
        ),
    )
