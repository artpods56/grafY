"""Collaborative Project head, commands, receipts and checkpoints (ADR 0020).

One room, one head, one command sequence per Project. Commands come in two
layers: the per-graph commands that edit one Graph's ``GraphDocument``, and the
project-level commands that rename the Project, add, rename and remove Graphs,
place a call node, refresh a node, or wrap a per-graph command and point it at
one Graph. The application layer accepts a batch, so
``apply_project_commands`` is the one place that decides whether a whole batch
goes in: it is atomic, and the rejection names the batch index that broke it.

Everything here is a pure function of the values it is handed: no clock beyond
``_utc_now`` defaults, no I/O, no locks.
"""

import hmac
import json
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import StrEnum
from hashlib import sha256
from typing import Annotated, ClassVar, Literal, Self, cast
from uuid import UUID, uuid4

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    TypeAdapter,
    ValidationError,
    field_validator,
)

from grafy_core.domain.errors import CollaborationCommandRejectedError
from grafy_core.domain.graph_documents import (
    GRAPH_PRESENTATION_VIEWS_MAX_COUNT,
    GraphPoint,
    GraphPresentationAnnotation,
    GraphPresentationDocument,
    GraphPresentationView,
    GraphPresentationViewer,
    GraphArtifactTypeBinding,
    GraphDocument,
    AgentContextLink,
    GraphAgent,
    GraphEdge,
    GraphIdentifier,
    GraphInputPlug,
    GraphNode,
    GraphNodeLayout,
    GraphOrigin,
)
from grafy_core.domain.projects import validated_project_name
from grafy_core.kernel.project import (
    CALL_NODE_KIND,
    CALL_NODE_OPERATOR_VERSION,
    DuplicateGraphError,
    GraphCallCycleError,
    GraphDefinition,
    GraphHasCallersError,
    GraphName,
    MissingCalleeError,
    ProjectDocument,
    ProjectDocumentError,
    UnknownGraphError,
)


def _utc_now() -> datetime:
    return datetime.now(UTC)


class CollaborationActorKind(StrEnum):
    USER = "user"
    SYSTEM = "system"


class CommandReceiptOutcome(StrEnum):
    ACCEPTED = "accepted"
    IDEMPOTENT_REPLAY = "idempotent_replay"


class GraphCommandKind(StrEnum):
    ADD_AGENT = "add_agent"
    CONFIGURE_AGENT = "configure_agent"
    REMOVE_AGENT = "remove_agent"
    ADD_NODE = "add_node"
    DUPLICATE_NODE = "duplicate_node"
    REMOVE_NODES = "remove_nodes"
    MOVE_NODES = "move_nodes"
    UPDATE_NODE_CONFIGURATION = "update_node_configuration"
    UPDATE_NODE_LAYOUT = "update_node_layout"
    SET_NODE_INPUT_PLUGS = "set_node_input_plugs"
    # Schema Builder field edits must use this one accept_command transaction
    # (config fields + owned input plugs). Do not split into separate primitive
    # update_node_configuration and set_node_input_plugs commands.
    UPDATE_NODE_CONFIGURATION_AND_INPUT_PLUGS = (
        "update_node_configuration_and_input_plugs"
    )
    SET_NODE_ARTIFACT_TYPE_BINDING = "set_node_artifact_type_binding"
    CLEAR_NODE_ARTIFACT_TYPE_BINDING = "clear_node_artifact_type_binding"
    ADD_EDGE = "add_edge"
    UPDATE_EDGE = "update_edge"
    REMOVE_EDGES = "remove_edges"
    ADD_ORIGIN = "add_origin"
    UPDATE_ORIGIN = "update_origin"
    REMOVE_ORIGINS = "remove_origins"
    REPLACE_DOCUMENT = "replace_document"
    REPLACE_PRESENTATION = "replace_presentation"
    MOVE_ARTIFACT_VIEWERS = "move_artifact_viewers"
    MOVE_ANNOTATIONS = "move_annotations"


class ProjectCommandKind(StrEnum):
    RENAME_PROJECT = "rename_project"
    ADD_GRAPH = "add_graph"
    RENAME_GRAPH = "rename_graph"
    REMOVE_GRAPH = "remove_graph"
    REFRESH_NODE = "refresh_node"
    ADD_CALL_NODE = "add_call_node"
    IN_GRAPH = "in_graph"


class CollaborationValue(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(
        extra="forbid",
        frozen=True,
        allow_inf_nan=False,
    )


class AddAgentCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.ADD_AGENT] = GraphCommandKind.ADD_AGENT
    agent: GraphAgent


class ConfigureAgentCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.CONFIGURE_AGENT] = GraphCommandKind.CONFIGURE_AGENT
    agent: GraphAgent


class RemoveAgentCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.REMOVE_AGENT] = GraphCommandKind.REMOVE_AGENT
    agent_id: GraphIdentifier


class AddNodeCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.ADD_NODE] = GraphCommandKind.ADD_NODE
    node: GraphNode


class DuplicateNodeCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.DUPLICATE_NODE] = GraphCommandKind.DUPLICATE_NODE
    source_node_id: str
    node: GraphNode


class RemoveNodesCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.REMOVE_NODES] = GraphCommandKind.REMOVE_NODES
    node_ids: tuple[str, ...] = Field(min_length=1)


class MoveNodePosition(CollaborationValue):
    node_id: str
    x: float
    y: float


class MoveNodesCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.MOVE_NODES] = GraphCommandKind.MOVE_NODES
    positions: tuple[MoveNodePosition, ...] = Field(min_length=1)


class UpdateNodeConfigurationCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.UPDATE_NODE_CONFIGURATION] = (
        GraphCommandKind.UPDATE_NODE_CONFIGURATION
    )
    node_id: str
    field: str
    value: object
    expected_value: object | None = None


class UpdateNodeLayoutCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.UPDATE_NODE_LAYOUT] = (
        GraphCommandKind.UPDATE_NODE_LAYOUT
    )
    node_id: str
    layout: GraphNodeLayout | None
    expected_layout: GraphNodeLayout | None = None


class SetNodeInputPlugsCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.SET_NODE_INPUT_PLUGS] = (
        GraphCommandKind.SET_NODE_INPUT_PLUGS
    )
    node_id: str
    input_plugs: tuple[GraphInputPlug, ...]
    expected_plug_ids: tuple[str, ...]


class UpdateNodeConfigurationAndInputPlugsCommand(CollaborationValue):
    """Atomic Schema Builder (and similar) config+plug compound gesture."""

    kind: Literal[GraphCommandKind.UPDATE_NODE_CONFIGURATION_AND_INPUT_PLUGS] = (
        GraphCommandKind.UPDATE_NODE_CONFIGURATION_AND_INPUT_PLUGS
    )
    node_id: str
    config: dict[str, object]
    input_plugs: tuple[GraphInputPlug, ...]
    expected_config: dict[str, object]
    expected_plug_ids: tuple[str, ...]


class SetNodeArtifactTypeBindingCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.SET_NODE_ARTIFACT_TYPE_BINDING] = (
        GraphCommandKind.SET_NODE_ARTIFACT_TYPE_BINDING
    )
    node_id: str
    binding: GraphArtifactTypeBinding
    expected_binding: GraphArtifactTypeBinding | None = None


class ClearNodeArtifactTypeBindingCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.CLEAR_NODE_ARTIFACT_TYPE_BINDING] = (
        GraphCommandKind.CLEAR_NODE_ARTIFACT_TYPE_BINDING
    )
    node_id: str
    variable: str
    expected_binding: GraphArtifactTypeBinding


class AddEdgeCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.ADD_EDGE] = GraphCommandKind.ADD_EDGE
    edge: GraphEdge


class UpdateEdgeCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.UPDATE_EDGE] = GraphCommandKind.UPDATE_EDGE
    edge: GraphEdge
    expected_edge: GraphEdge


class RemoveEdgesCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.REMOVE_EDGES] = GraphCommandKind.REMOVE_EDGES
    edge_ids: tuple[str, ...] = Field(min_length=1)


class AddOriginCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.ADD_ORIGIN] = GraphCommandKind.ADD_ORIGIN
    origin: GraphOrigin


class UpdateOriginCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.UPDATE_ORIGIN] = GraphCommandKind.UPDATE_ORIGIN
    origin: GraphOrigin
    expected_origin: GraphOrigin


class RemoveOriginsCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.REMOVE_ORIGINS] = GraphCommandKind.REMOVE_ORIGINS
    origin_ids: tuple[str, ...] = Field(min_length=1)


class ReplaceDocumentCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.REPLACE_DOCUMENT] = GraphCommandKind.REPLACE_DOCUMENT
    document: GraphDocument


class PresentationReplacement(GraphPresentationDocument):
    """A whole presentation that must name its views.

    A stored presentation defaults to no views. Here an omission would delete every
    saved view, so the sender has to say which ones stay.
    """

    # Dropping the inherited default is the point, and Pydantic fields are keyword-only.
    views: tuple[GraphPresentationView, ...] = Field(  # pyright: ignore[reportGeneralTypeIssues]
        max_length=GRAPH_PRESENTATION_VIEWS_MAX_COUNT
    )

    @classmethod
    def from_document(cls, presentation: GraphPresentationDocument) -> Self:
        if "views" not in presentation.model_fields_set:
            raise ValueError(
                "A presentation replacement must include views: pass the saved "
                "views to keep them, or views=() to delete them"
            )
        return cls.model_validate(dict(presentation))

    def to_document(self) -> GraphPresentationDocument:
        return GraphPresentationDocument.model_validate(dict(self))


class ReplacePresentationCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.REPLACE_PRESENTATION] = (
        GraphCommandKind.REPLACE_PRESENTATION
    )
    presentation: PresentationReplacement


class MoveArtifactViewerPosition(CollaborationValue):
    viewer_id: str
    x: float
    y: float


class MoveArtifactViewersCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.MOVE_ARTIFACT_VIEWERS] = (
        GraphCommandKind.MOVE_ARTIFACT_VIEWERS
    )
    positions: tuple[MoveArtifactViewerPosition, ...] = Field(min_length=1)


class MoveAnnotationPosition(CollaborationValue):
    annotation_id: str
    x: float
    y: float


class MoveAnnotationsCommand(CollaborationValue):
    kind: Literal[GraphCommandKind.MOVE_ANNOTATIONS] = GraphCommandKind.MOVE_ANNOTATIONS
    positions: tuple[MoveAnnotationPosition, ...] = Field(min_length=1)


GraphCommand = Annotated[
    AddAgentCommand
    | ConfigureAgentCommand
    | RemoveAgentCommand
    | AddNodeCommand
    | DuplicateNodeCommand
    | RemoveNodesCommand
    | MoveNodesCommand
    | UpdateNodeConfigurationCommand
    | UpdateNodeLayoutCommand
    | SetNodeInputPlugsCommand
    | UpdateNodeConfigurationAndInputPlugsCommand
    | SetNodeArtifactTypeBindingCommand
    | ClearNodeArtifactTypeBindingCommand
    | AddEdgeCommand
    | UpdateEdgeCommand
    | RemoveEdgesCommand
    | AddOriginCommand
    | UpdateOriginCommand
    | RemoveOriginsCommand
    | ReplaceDocumentCommand
    | ReplacePresentationCommand
    | MoveArtifactViewersCommand
    | MoveAnnotationsCommand,
    Field(discriminator="kind"),
]

GRAPH_COMMAND_ADAPTER: TypeAdapter[GraphCommand] = TypeAdapter(GraphCommand)


class RenameProjectCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.RENAME_PROJECT] = ProjectCommandKind.RENAME_PROJECT
    name: str
    expected_name: str

    @field_validator("name", "expected_name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        return validated_project_name(value)


class AddGraphCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.ADD_GRAPH] = ProjectCommandKind.ADD_GRAPH
    graph_id: GraphIdentifier
    name: GraphName
    document: GraphDocument = Field(default_factory=GraphDocument)


class RenameGraphCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.RENAME_GRAPH] = ProjectCommandKind.RENAME_GRAPH
    graph_id: GraphIdentifier
    name: GraphName
    expected_name: GraphName


class RemoveGraphCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.REMOVE_GRAPH] = ProjectCommandKind.REMOVE_GRAPH
    graph_id: GraphIdentifier


class RefreshNodeCommand(CollaborationValue):
    """Advance one node's refresh generation, the non-deterministic node's clock.

    The comparison is against the generation the client last saw, so two
    participants refreshing the same node cannot both advance it blindly.
    """

    kind: Literal[ProjectCommandKind.REFRESH_NODE] = ProjectCommandKind.REFRESH_NODE
    graph_id: GraphIdentifier
    node_id: GraphIdentifier
    expected_generation: int = Field(ge=0)


class AddCallNodeCommand(CollaborationValue):
    """Place a sibling Graph as a node in another Graph."""

    kind: Literal[ProjectCommandKind.ADD_CALL_NODE] = ProjectCommandKind.ADD_CALL_NODE
    graph_id: GraphIdentifier
    node_id: GraphIdentifier
    callee_graph_id: GraphIdentifier
    position: GraphPoint


class InGraphCommand(CollaborationValue):
    """Apply one per-graph command to one Graph of the Project."""

    kind: Literal[ProjectCommandKind.IN_GRAPH] = ProjectCommandKind.IN_GRAPH
    graph_id: GraphIdentifier
    command: GraphCommand


ProjectCommand = Annotated[
    RenameProjectCommand
    | AddGraphCommand
    | RenameGraphCommand
    | RemoveGraphCommand
    | RefreshNodeCommand
    | AddCallNodeCommand
    | InGraphCommand,
    Field(discriminator="kind"),
]

PROJECT_COMMAND_ADAPTER: TypeAdapter[ProjectCommand] = TypeAdapter(ProjectCommand)


def empty_project_document(graph_id: str, graph_name: str = "Main") -> ProjectDocument:
    """A new Project: one empty Graph with something to open on."""
    return ProjectDocument(
        graphs=(
            GraphDefinition(id=graph_id, name=graph_name, document=GraphDocument()),
        )
    )


def canonical_batch_payload(commands: Sequence[ProjectCommand]) -> bytes:
    """The signed bytes of one batch: its commands, in the order given.

    Command order is part of the batch, so it is part of the payload: the same
    commands in another order sign differently.
    """
    payload = [command.model_dump(mode="json") for command in commands]
    return json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")


def command_hmac_digest(
    key: bytes,
    *,
    key_version: int,
    workspace_id: UUID,
    project_id: UUID,
    actor_user_id: UUID | None,
    room_epoch: UUID,
    observed_sequence: int,
    commands: Sequence[ProjectCommand],
) -> bytes:
    del key_version
    envelope = {
        "actor_user_id": None if actor_user_id is None else str(actor_user_id),
        "commands": [command.model_dump(mode="json") for command in commands],
        "observed_sequence": observed_sequence,
        "project_id": str(project_id),
        "room_epoch": str(room_epoch),
        "workspace_id": str(workspace_id),
    }
    payload = json.dumps(envelope, separators=(",", ":"), sort_keys=True).encode(
        "utf-8"
    )
    return hmac.new(key, payload, sha256).digest()


def command_requires_exact_sequence(commands: Sequence[ProjectCommand]) -> bool:
    """Whether a batch replaces a whole document and so must be accepted in order.

    A whole-document or whole-presentation replace carries no compare-and-set:
    it silently overwrites whatever arrived while it was in flight, so the
    application layer only accepts it at the exact sequence the client read.
    """
    return any(
        isinstance(command, InGraphCommand)
        and isinstance(
            command.command, (ReplaceDocumentCommand, ReplacePresentationCommand)
        )
        for command in commands
    )


def _json_equal(left: object, right: object) -> bool:
    return json.dumps(left, sort_keys=True, separators=(",", ":")) == json.dumps(
        right,
        sort_keys=True,
        separators=(",", ":"),
    )


def _model_json(value: BaseModel | None) -> object:
    if value is None:
        return None
    return value.model_dump(mode="json")


def _field_conflict(message: str) -> CollaborationCommandRejectedError:
    return CollaborationCommandRejectedError(code="field_conflict", message=message)


def _rejected(code: str, message: str) -> CollaborationCommandRejectedError:
    return CollaborationCommandRejectedError(code=code, message=message)


def _node_or_raise(document: GraphDocument, node_id: str) -> GraphNode:
    for node in document.nodes:
        if node.id == node_id:
            return node
    raise _rejected(
        code="missing_node",
        message=f"Graph command targets missing node {node_id}",
    )


def _edge_or_raise(document: GraphDocument, edge_id: str) -> GraphEdge:
    for edge in document.edges:
        if edge.id == edge_id:
            return edge
    raise _rejected(
        code="missing_edge",
        message=f"Graph command targets missing edge {edge_id}",
    )


def _origin_or_raise(
    document: GraphDocument,
    origin_id: str,
) -> GraphOrigin:
    for origin in document.origins:
        if origin.id == origin_id:
            return origin
    raise _rejected(
        code="missing_origin",
        message=f"Graph command targets missing origin {origin_id}",
    )


def _binding_for_variable(
    node: GraphNode,
    variable: str,
) -> GraphArtifactTypeBinding | None:
    for binding in node.artifact_type_bindings:
        if binding.variable == variable:
            return binding
    return None


def _sanitize_config_value_with_count(value: object) -> tuple[object, int]:
    if isinstance(value, dict):
        sanitized: dict[str, object] = {}
        removed = 0
        for key, item in cast(dict[str, object], value).items():
            if key in {"upload_key", "artifact_id"}:
                removed += 1
                continue
            if key == "uploads" and isinstance(item, list):
                removed += 1
                continue
            clean_item, nested_removed = _sanitize_config_value_with_count(item)
            sanitized[key] = clean_item
            removed += nested_removed
        return sanitized, removed
    if isinstance(value, list):
        items: list[object] = []
        removed = 0
        for item in cast(list[object], value):
            clean_item, nested_removed = _sanitize_config_value_with_count(item)
            items.append(clean_item)
            removed += nested_removed
        return items, removed
    return value, 0


def _sanitize_config_value(value: object) -> object:
    sanitized, _ = _sanitize_config_value_with_count(value)
    return sanitized


# The Corrections steps (ADR 0028) keep, in ``entries``, one entry per corrected
# artifact they read through an origin. Every transfer that strips origins must clear
# these entries too, or the step would hold corrections it can no longer read.
_CORRECTION_OPERATOR_IDS = frozenset(
    {"sequence.apply_corrections", "value.apply_correction"}
)
_CORRECTION_ENTRIES_KEY = "entries"


def _without_corrections(node: GraphNode) -> tuple[GraphNode, int]:
    """``node`` with its corrections cleared, and how many it held."""

    if node.operator_id not in _CORRECTION_OPERATOR_IDS:
        return node, 0
    config = node.config_dict()
    entries = config.get(_CORRECTION_ENTRIES_KEY)
    if not isinstance(entries, list) or not entries:
        return node, 0
    config[_CORRECTION_ENTRIES_KEY] = []
    return node.model_copy(update={"config": config}), len(cast(list[object], entries))


PROJECT_EXPORT_FORMAT: Literal["grafy.project"] = "grafy.project"
# Version 1 files hold documents from before ADR 0038 and are refused.
PROJECT_EXPORT_FORMAT_VERSION: Literal[2] = 2


class ProjectExportDocument(CollaborationValue):
    """Versioned portable JSON envelope for transferring a whole Project."""

    format: Literal["grafy.project"] = PROJECT_EXPORT_FORMAT
    format_version: Literal[2] = PROJECT_EXPORT_FORMAT_VERSION
    name: str
    document: ProjectDocument

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        return validated_project_name(value)


@dataclass(frozen=True, slots=True)
class PortableSanitizationSummary:
    """Counts of workspace- or deployment-local entries removed during portable transfer."""

    stripped_origins: int = 0
    stripped_artifact_cards: int = 0
    stripped_library_context_links: int = 0
    stripped_card_context_links: int = 0
    stripped_legacy_config_keys: int = 0
    reset_refresh_generations: int = 0
    stripped_corrections: int = 0


def sanitize_document_for_portable_transfer(
    document: GraphDocument,
) -> tuple[GraphDocument, PortableSanitizationSummary]:
    """Strip all workspace- and deployment-local references from one Graph."""

    sanitized_nodes: list[GraphNode] = []
    stripped_legacy_config_keys = 0
    stripped_corrections = 0
    for node in document.nodes:
        clean_config, removed_keys = _sanitize_config_value_with_count(
            node.config_dict()
        )
        stripped_legacy_config_keys += removed_keys
        clean_node, removed_corrections = _without_corrections(
            node.model_copy(update={"config": clean_config})
        )
        stripped_corrections += removed_corrections
        sanitized_nodes.append(clean_node)

    removed_viewer_ids = {
        viewer.id
        for viewer in document.presentation.viewers
        if viewer.artifact_ref is not None
    }
    # The artifact-ref cards stay home, so a saved view keeps only the panes that
    # do not point at one: steps travel, workspace-local artifacts do not. No
    # node is removed here, so the card-based prune covers the whole
    # presentation, links to removed cards included.
    presentation = document.presentation.prune_for_removed_viewers(removed_viewer_ids)

    stripped_library_context_links = 0
    stripped_card_context_links = 0
    sanitized_agents: list[GraphAgent] = []
    for agent in document.agents:
        kept_context: list[AgentContextLink] = []
        for link in agent.context:
            if link.kind == "library_item":
                stripped_library_context_links += 1
                continue
            if link.kind == "card" and link.card_id in removed_viewer_ids:
                stripped_card_context_links += 1
                continue
            kept_context.append(link)
        sanitized_agents.append(
            agent.model_copy(update={"context": tuple(kept_context)})
        )

    sanitized = GraphDocument(
        agents=tuple(sanitized_agents),
        nodes=tuple(sanitized_nodes),
        edges=document.edges,
        presentation=presentation,
    )
    summary = PortableSanitizationSummary(
        stripped_origins=len(document.origins),
        stripped_artifact_cards=len(removed_viewer_ids),
        stripped_library_context_links=stripped_library_context_links,
        stripped_card_context_links=stripped_card_context_links,
        stripped_legacy_config_keys=stripped_legacy_config_keys,
        stripped_corrections=stripped_corrections,
    )
    return sanitized, summary


def sanitize_project_for_portable_transfer(
    document: ProjectDocument,
) -> tuple[ProjectDocument, PortableSanitizationSummary]:
    """Strip workspace-local state and refresh generations from every Graph of a Project."""

    sanitized_graphs: list[GraphDefinition] = []
    stripped_origins = 0
    stripped_artifact_cards = 0
    stripped_library_context_links = 0
    stripped_card_context_links = 0
    stripped_legacy_config_keys = 0
    reset_refresh_generations = 0
    stripped_corrections = 0

    for graph in document.graphs:
        clean_graph_doc, graph_summary = sanitize_document_for_portable_transfer(
            graph.document
        )
        stripped_origins += graph_summary.stripped_origins
        stripped_artifact_cards += graph_summary.stripped_artifact_cards
        stripped_library_context_links += graph_summary.stripped_library_context_links
        stripped_card_context_links += graph_summary.stripped_card_context_links
        stripped_legacy_config_keys += graph_summary.stripped_legacy_config_keys
        stripped_corrections += graph_summary.stripped_corrections
        reset_refresh_generations += len(graph.refresh_generations)
        sanitized_graphs.append(
            GraphDefinition(
                id=graph.id,
                name=graph.name,
                document=clean_graph_doc,
                refresh_generations={},
            )
        )

    return (
        ProjectDocument(graphs=tuple(sanitized_graphs)),
        PortableSanitizationSummary(
            stripped_origins=stripped_origins,
            stripped_artifact_cards=stripped_artifact_cards,
            stripped_library_context_links=stripped_library_context_links,
            stripped_card_context_links=stripped_card_context_links,
            stripped_legacy_config_keys=stripped_legacy_config_keys,
            reset_refresh_generations=reset_refresh_generations,
            stripped_corrections=stripped_corrections,
        ),
    )


def sanitize_document_for_portable_export(document: GraphDocument) -> GraphDocument:
    """Return a single Graph sanitized for portable cross-environment export/import."""

    sanitized, _ = sanitize_document_for_portable_transfer(document)
    return sanitized


def sanitize_project_for_portable_export(document: ProjectDocument) -> ProjectDocument:
    """Return a ProjectDocument sanitized for portable cross-environment export/import."""

    sanitized, _ = sanitize_project_for_portable_transfer(document)
    return sanitized


def sanitize_document_for_cross_workspace_copy(
    document: GraphDocument,
) -> GraphDocument:
    """Strip the workspace-scoped references one Graph's copy cannot carry.

    Corrections are cleared without a count: the copy has no channel to report one,
    and its dialog says up front that corrections stay in their Workspace.
    """
    sanitized_nodes = tuple(
        _without_corrections(
            node.model_copy(
                update={"config": _sanitize_config_value(node.config_dict())}
            )
        )[0]
        for node in document.nodes
    )
    known_nodes = {node.id for node in sanitized_nodes}
    presentation = GraphPresentationDocument(
        viewers=document.presentation.viewers,
        links=tuple(
            link
            for link in document.presentation.links
            if link.source_node_id in known_nodes
        ),
        bindings=document.presentation.bindings,
        annotations=document.presentation.annotations,
        views=document.presentation.views,
    )
    return GraphDocument(
        # A Library item belongs to the Workspace it was filed in, so an Agent's
        # context link to one cannot follow a copy into another Workspace.
        agents=tuple(
            agent.model_copy(
                update={
                    "context": tuple(
                        link for link in agent.context if link.kind != "library_item"
                    )
                }
            )
            for agent in document.agents
        ),
        nodes=sanitized_nodes,
        edges=document.edges,
        presentation=presentation,
    )


def sanitize_project_for_cross_workspace_copy(
    document: ProjectDocument,
) -> ProjectDocument:
    """Strip workspace-scoped references from every Graph of a Project copy."""
    return ProjectDocument(
        graphs=tuple(
            GraphDefinition(
                id=graph.id,
                name=graph.name,
                document=sanitize_document_for_cross_workspace_copy(graph.document),
                refresh_generations=graph.refresh_generations,
            )
            for graph in document.graphs
        )
    )


def _viewer_or_raise(
    document: GraphDocument,
    viewer_id: str,
) -> GraphPresentationViewer:
    for viewer in document.presentation.viewers:
        if viewer.id == viewer_id:
            return viewer
    raise _rejected(
        code="missing_viewer",
        message=f"Graph command targets missing artifact viewer {viewer_id}",
    )


def _annotation_or_raise(
    document: GraphDocument,
    annotation_id: str,
) -> GraphPresentationAnnotation:
    for annotation in document.presentation.annotations:
        if annotation.id == annotation_id:
            return annotation
    raise _rejected(
        code="missing_annotation",
        message=f"Graph command targets missing annotation {annotation_id}",
    )


def _surviving_edges_and_origins(
    document: GraphDocument,
    *,
    node_id: str,
    retained_plug_ids: set[str],
) -> tuple[tuple[GraphEdge, ...], tuple[GraphOrigin, ...]]:
    """Return the edges and origins left after a node's input plugs are replaced.

    Replacing a node's input plugs is a topology change: edges and origins that
    targeted a removed plug have to fall away in the same mutation, or the
    resulting document cannot validate. Both plug-replacing commands share this
    rule.
    """

    surviving_edges = tuple(
        edge
        for edge in document.edges
        if edge.to_node != node_id
        or edge.to_plug is None
        or edge.to_plug in retained_plug_ids
    )
    surviving_origins = tuple(
        origin
        for origin in document.origins
        if origin.to_node != node_id
        or origin.to_plug is None
        or origin.to_plug in retained_plug_ids
    )
    return surviving_edges, surviving_origins


def apply_graph_command(
    *,
    document: GraphDocument,
    command: GraphCommand,
) -> GraphDocument:
    """Apply one authoring command to one Graph's document, or reject it.

    Every command leaves the document self-consistent. A command that would
    strand an edge or an origin on a removed input must surface as a rejection:
    an exception escaping here tears down the caller's room session. A Graph's
    name is not this layer's business: it belongs to the Project, so renaming is
    a project-level command.
    """

    try:
        return _apply_graph_command(document=document, command=command)
    except ValidationError as exc:
        raise _rejected(
            code="invalid_document",
            message=_validation_summary(command.kind, exc),
        ) from exc


def _validation_summary(kind: str, exc: ValidationError) -> str:
    violations = "; ".join(
        error["msg"].removeprefix("Value error, ") for error in exc.errors()
    )
    return f"{kind} command would leave the document invalid: {violations}"


def _apply_graph_command(
    *,
    document: GraphDocument,
    command: GraphCommand,
) -> GraphDocument:
    if isinstance(
        command, (AddAgentCommand, ConfigureAgentCommand, RemoveAgentCommand)
    ):
        agent_id = (
            command.agent_id
            if isinstance(command, RemoveAgentCommand)
            else command.agent.id
        )
        exists = any(agent.id == agent_id for agent in document.agents)
        if isinstance(command, AddAgentCommand) and exists:
            raise _rejected(
                code="duplicate_agent", message=f"Agent {agent_id} already exists"
            )
        if not isinstance(command, AddAgentCommand) and not exists:
            raise _rejected(
                code="unknown_agent", message=f"Agent {agent_id} does not exist"
            )
        agents = tuple(agent for agent in document.agents if agent.id != agent_id)
        if not isinstance(command, RemoveAgentCommand):
            agents = (*agents, command.agent)
        return GraphDocument.model_validate({**document.model_dump(), "agents": agents})

    if isinstance(command, AddNodeCommand):
        if any(node.id == command.node.id for node in document.nodes):
            raise _rejected(
                code="duplicate_node",
                message=f"Graph command adds duplicate node {command.node.id}",
            )
        return document.with_topology(
            nodes=(*document.nodes, command.node),
        )

    if isinstance(command, DuplicateNodeCommand):
        _node_or_raise(document, command.source_node_id)
        if any(node.id == command.node.id for node in document.nodes):
            raise _rejected(
                code="duplicate_node",
                message=f"Graph command adds duplicate node {command.node.id}",
            )
        return document.with_topology(
            nodes=(*document.nodes, command.node),
        )

    if isinstance(command, RemoveNodesCommand):
        removed = set(command.node_ids)
        return document.with_topology(
            nodes=tuple(node for node in document.nodes if node.id not in removed),
            edges=tuple(
                edge
                for edge in document.edges
                if edge.from_node not in removed and edge.to_node not in removed
            ),
            origins=tuple(
                origin for origin in document.origins if origin.to_node not in removed
            ),
            presentation=document.presentation.prune_for_removed_nodes(removed),
            agents=tuple(agent.without_nodes(removed) for agent in document.agents),
        )

    if isinstance(command, MoveNodesCommand):
        for position in command.positions:
            _node_or_raise(document, position.node_id)
        positions = {
            position.node_id: GraphPoint(x=position.x, y=position.y)
            for position in command.positions
        }
        return document.with_topology(
            nodes=tuple(
                node.model_copy(update={"position": positions[node.id]})
                if node.id in positions
                else node
                for node in document.nodes
            ),
        )

    if isinstance(command, UpdateNodeConfigurationCommand):
        node = _node_or_raise(document, command.node_id)
        current_value = node.config_dict().get(command.field)
        if not _json_equal(current_value, command.expected_value):
            raise _field_conflict(
                f"Configuration field {command.field!r} on node "
                f"{command.node_id} changed"
            )
        updated_nodes: list[GraphNode] = []
        for candidate in document.nodes:
            if candidate.id != command.node_id:
                updated_nodes.append(candidate)
                continue
            config = dict(candidate.config_dict())
            config[command.field] = command.value
            updated_nodes.append(candidate.model_copy(update={"config": config}))
        return document.with_topology(nodes=tuple(updated_nodes))

    if isinstance(command, UpdateNodeLayoutCommand):
        node = _node_or_raise(document, command.node_id)
        if not _json_equal(
            _model_json(node.layout),
            _model_json(command.expected_layout),
        ):
            raise _field_conflict(f"Layout on node {command.node_id} changed")
        return document.with_topology(
            nodes=tuple(
                node.model_copy(update={"layout": command.layout})
                if node.id == command.node_id
                else node
                for node in document.nodes
            ),
        )

    if isinstance(command, SetNodeInputPlugsCommand):
        node = _node_or_raise(document, command.node_id)
        current_ids = tuple(plug.id for plug in node.input_plugs)
        if current_ids != command.expected_plug_ids:
            raise _field_conflict(f"Input plugs on node {command.node_id} changed")
        retained_plug_ids = {plug.id for plug in command.input_plugs}
        surviving_edges, surviving_origins = _surviving_edges_and_origins(
            document,
            node_id=command.node_id,
            retained_plug_ids=retained_plug_ids,
        )
        return document.with_topology(
            nodes=tuple(
                candidate.model_copy(update={"input_plugs": command.input_plugs})
                if candidate.id == command.node_id
                else candidate
                for candidate in document.nodes
            ),
            edges=surviving_edges,
            origins=surviving_origins,
        )

    if isinstance(command, UpdateNodeConfigurationAndInputPlugsCommand):
        node = _node_or_raise(document, command.node_id)
        if not _json_equal(node.config_dict(), command.expected_config):
            raise _field_conflict(f"Configuration on node {command.node_id} changed")
        current_ids = tuple(plug.id for plug in node.input_plugs)
        if current_ids != command.expected_plug_ids:
            raise _field_conflict(f"Input plugs on node {command.node_id} changed")
        retained_plug_ids = {plug.id for plug in command.input_plugs}
        surviving_edges, surviving_origins = _surviving_edges_and_origins(
            document,
            node_id=command.node_id,
            retained_plug_ids=retained_plug_ids,
        )
        return document.with_topology(
            nodes=tuple(
                candidate.model_copy(
                    update={
                        "config": command.config,
                        "input_plugs": command.input_plugs,
                    }
                )
                if candidate.id == command.node_id
                else candidate
                for candidate in document.nodes
            ),
            edges=surviving_edges,
            origins=surviving_origins,
        )

    if isinstance(command, SetNodeArtifactTypeBindingCommand):
        node = _node_or_raise(document, command.node_id)
        current = _binding_for_variable(node, command.binding.variable)
        if not _json_equal(_model_json(current), _model_json(command.expected_binding)):
            raise _field_conflict(
                f"Artifact type binding {command.binding.variable!r} on node "
                f"{command.node_id} changed"
            )
        remaining = tuple(
            binding
            for binding in node.artifact_type_bindings
            if binding.variable != command.binding.variable
        )
        return document.with_topology(
            nodes=tuple(
                candidate.model_copy(
                    update={
                        "artifact_type_bindings": (*remaining, command.binding),
                    }
                )
                if candidate.id == command.node_id
                else candidate
                for candidate in document.nodes
            ),
        )

    if isinstance(command, ClearNodeArtifactTypeBindingCommand):
        node = _node_or_raise(document, command.node_id)
        current = _binding_for_variable(node, command.variable)
        if not _json_equal(_model_json(current), _model_json(command.expected_binding)):
            raise _field_conflict(
                f"Artifact type binding {command.variable!r} on node "
                f"{command.node_id} changed"
            )
        return document.with_topology(
            nodes=tuple(
                candidate.model_copy(
                    update={
                        "artifact_type_bindings": tuple(
                            binding
                            for binding in candidate.artifact_type_bindings
                            if binding.variable != command.variable
                        )
                    }
                )
                if candidate.id == command.node_id
                else candidate
                for candidate in document.nodes
            ),
        )

    if isinstance(command, AddEdgeCommand):
        if any(edge.id == command.edge.id for edge in document.edges):
            raise _rejected(
                code="duplicate_edge",
                message=f"Graph command adds duplicate edge {command.edge.id}",
            )
        return document.with_topology(
            edges=(*document.edges, command.edge),
        )

    if isinstance(command, UpdateEdgeCommand):
        current = _edge_or_raise(document, command.edge.id)
        if not _json_equal(
            _model_json(current),
            _model_json(command.expected_edge),
        ):
            raise _field_conflict(f"Edge {command.edge.id} changed")
        if command.edge.id != command.expected_edge.id:
            raise _rejected(
                code="invalid_edge_update",
                message="Update edge command cannot change edge id",
            )
        return document.with_topology(
            edges=tuple(
                command.edge if edge.id == command.edge.id else edge
                for edge in document.edges
            ),
        )

    if isinstance(command, RemoveEdgesCommand):
        removed_edges = set(command.edge_ids)
        return document.with_topology(
            edges=tuple(
                edge for edge in document.edges if edge.id not in removed_edges
            ),
        )

    if isinstance(command, AddOriginCommand):
        if any(origin.id == command.origin.id for origin in document.origins):
            raise _rejected(
                code="duplicate_origin",
                message=f"Graph command adds duplicate origin {command.origin.id}",
            )
        return document.with_topology(
            origins=(*document.origins, command.origin),
        )

    if isinstance(command, UpdateOriginCommand):
        current = _origin_or_raise(document, command.origin.id)
        if not _json_equal(
            _model_json(current),
            _model_json(command.expected_origin),
        ):
            raise _field_conflict(f"Origin {command.origin.id} changed")
        if command.origin.id != command.expected_origin.id:
            raise _rejected(
                code="invalid_origin_update",
                message="Update origin command cannot change origin id",
            )
        return document.with_topology(
            origins=tuple(
                command.origin if origin.id == command.origin.id else origin
                for origin in document.origins
            ),
        )

    if isinstance(command, RemoveOriginsCommand):
        removed_origins = set(command.origin_ids)
        return document.with_topology(
            origins=tuple(
                origin
                for origin in document.origins
                if origin.id not in removed_origins
            ),
        )

    if isinstance(command, ReplaceDocumentCommand):
        return command.document

    if isinstance(command, ReplacePresentationCommand):
        return document.with_topology(presentation=command.presentation.to_document())

    if isinstance(command, MoveArtifactViewersCommand):
        for position in command.positions:
            _viewer_or_raise(document, position.viewer_id)
        positions = {
            position.viewer_id: GraphPoint(x=position.x, y=position.y)
            for position in command.positions
        }
        return document.with_topology(
            presentation=GraphPresentationDocument(
                viewers=tuple(
                    viewer.model_copy(update={"position": positions[viewer.id]})
                    if viewer.id in positions
                    else viewer
                    for viewer in document.presentation.viewers
                ),
                links=document.presentation.links,
                bindings=document.presentation.bindings,
                annotations=document.presentation.annotations,
                views=document.presentation.views,
            ),
        )

    match command:
        case MoveAnnotationsCommand():
            for position in command.positions:
                _annotation_or_raise(document, position.annotation_id)
            positions = {
                position.annotation_id: GraphPoint(x=position.x, y=position.y)
                for position in command.positions
            }
            return document.with_topology(
                presentation=GraphPresentationDocument(
                    viewers=document.presentation.viewers,
                    links=document.presentation.links,
                    bindings=document.presentation.bindings,
                    annotations=tuple(
                        annotation.model_copy(
                            update={"position": positions[annotation.id]}
                        )
                        if annotation.id in positions
                        else annotation
                        for annotation in document.presentation.annotations
                    ),
                    views=document.presentation.views,
                ),
            )

    raise _rejected(
        code="unsupported_command",
        message=f"Unsupported graph command kind {command.kind!r}",
    )


def _graph_or_raise(
    document: ProjectDocument,
    graph_id: str,
) -> GraphDefinition:
    """The Graph a project command names, or the rejection the room reports."""
    try:
        return document.get_graph(graph_id)
    except UnknownGraphError as exc:
        raise _rejected(
            code="unknown_graph",
            message=f"Project has no graph {graph_id!r}",
        ) from exc


#: The document rules a project command can break, with the code each reports.
#: Anything else the document rejects is an invalid document.
_DOCUMENT_REJECTIONS: tuple[tuple[type[ProjectDocumentError], str], ...] = (
    (GraphHasCallersError, "graph_has_callers"),
    (GraphCallCycleError, "graph_call_cycle"),
    (MissingCalleeError, "missing_callee"),
    (DuplicateGraphError, "duplicate_graph"),
    (UnknownGraphError, "unknown_graph"),
)


def _document_rejection(
    exc: ProjectDocumentError | ValidationError,
) -> CollaborationCommandRejectedError:
    """Name the rule a broken document broke, in the code the room reports."""
    if isinstance(exc, ValidationError):
        return _rejected(
            code="invalid_document",
            message=_validation_summary("Project", exc),
        )
    for error_type, code in _DOCUMENT_REJECTIONS:
        if isinstance(exc, error_type):
            return _rejected(code=code, message=str(exc))
    return _rejected(code="invalid_document", message=str(exc))


def apply_project_commands(
    *,
    name: str,
    document: ProjectDocument,
    commands: Sequence[ProjectCommand],
) -> tuple[str, ProjectDocument]:
    """Apply an ordered batch of project commands, all of them or none.

    The batch is a fold over pure document values, so a rejection part-way
    through leaves the caller's values untouched. The rejection names the index
    that broke, because the client resends the batch from there.
    """
    if not commands:
        raise ValueError("Project command batch must not be empty")

    current_name = name
    current = document
    for index, command in enumerate(commands):
        try:
            current_name, current = _apply_project_command(
                name=current_name,
                document=current,
                command=command,
            )
        except CollaborationCommandRejectedError as exc:
            raise _rejected(
                code=exc.error_code,
                message=f"Project command batch rejected at index {index}: {exc}",
            ) from exc
        except (ProjectDocumentError, ValidationError) as exc:
            rejection = _document_rejection(exc)
            raise _rejected(
                code=rejection.error_code,
                message=(
                    f"Project command batch rejected at index {index}: {rejection}"
                ),
            ) from exc
    return current_name, current


def _apply_project_command(
    *,
    name: str,
    document: ProjectDocument,
    command: ProjectCommand,
) -> tuple[str, ProjectDocument]:
    if isinstance(command, RenameProjectCommand):
        if name != command.expected_name:
            raise _field_conflict(
                f"Project name conflict: expected {command.expected_name!r}, "
                f"actual {name!r}"
            )
        return command.name, document

    if isinstance(command, AddGraphCommand):
        if any(graph.id == command.graph_id for graph in document.graphs):
            raise _rejected(
                code="duplicate_graph",
                message=f"Project already has a graph {command.graph_id!r}",
            )
        return name, document.add_graph(
            GraphDefinition(
                id=command.graph_id,
                name=command.name,
                document=command.document,
            )
        )

    if isinstance(command, RenameGraphCommand):
        graph = _graph_or_raise(document, command.graph_id)
        if graph.name != command.expected_name:
            raise _field_conflict(
                f"Graph {command.graph_id} name conflict: expected "
                f"{command.expected_name!r}, actual {graph.name!r}"
            )
        return name, document.rename_graph(command.graph_id, command.name)

    if isinstance(command, RemoveGraphCommand):
        return name, document.remove_graph(command.graph_id)

    if isinstance(command, RefreshNodeCommand):
        graph = _graph_or_raise(document, command.graph_id)
        node = next(
            (
                candidate
                for candidate in graph.document.nodes
                if candidate.id == command.node_id
            ),
            None,
        )
        if node is None:
            raise _rejected(
                code="missing_node",
                message=f"Graph {command.graph_id} has no node {command.node_id!r}",
            )
        if node.kind == CALL_NODE_KIND:
            raise _rejected(
                code="not_refreshable",
                message=(
                    f"Graph {command.graph_id} call node {command.node_id!r} is "
                    "fresh with its callee and has no refresh generation"
                ),
            )
        current = graph.refresh_generations.get(command.node_id, 0)
        if current != command.expected_generation:
            raise _field_conflict(
                f"Refresh generation on node {command.node_id} changed: expected "
                f"{command.expected_generation}, actual {current}"
            )
        return name, document.set_refresh_generation(
            command.graph_id,
            command.node_id,
            current + 1,
        )

    if isinstance(command, AddCallNodeCommand):
        caller = _graph_or_raise(document, command.graph_id)
        if not any(graph.id == command.callee_graph_id for graph in document.graphs):
            raise _rejected(
                code="missing_callee",
                message=(
                    f"Cannot call graph {command.callee_graph_id!r}: the Project "
                    "has no such graph"
                ),
            )
        if any(node.id == command.node_id for node in caller.document.nodes):
            raise _rejected(
                code="duplicate_node",
                message=(
                    f"Graph {command.graph_id} already has a node {command.node_id!r}"
                ),
            )
        call_node = GraphNode(
            kind=CALL_NODE_KIND,
            id=command.node_id,
            operator_id=command.callee_graph_id,
            operator_version=CALL_NODE_OPERATOR_VERSION,
            position=command.position,
        )
        return name, document.replace_graph_document(
            command.graph_id,
            caller.document.with_topology(
                nodes=(*caller.document.nodes, call_node),
            ),
        )

    match command:
        case InGraphCommand():
            graph = _graph_or_raise(document, command.graph_id)
            return name, document.replace_graph_document(
                command.graph_id,
                apply_graph_command(
                    document=graph.document,
                    command=command.command,
                ),
            )

    raise _rejected(
        code="unsupported_command",
        message=f"Unsupported project command kind {command.kind!r}",
    )


@dataclass
class ProjectHead:
    """Where a Project's collaboration stands: its sequence and its document."""

    workspace_id: UUID
    project_id: UUID
    room_epoch: UUID
    collaboration_sequence: int
    checkpoint_sequence: int
    checkpoint_revision: int
    name: str
    document: ProjectDocument
    updated_at: datetime = field(default_factory=_utc_now)

    def __post_init__(self) -> None:
        if self.collaboration_sequence < 0:
            raise ValueError("Collaboration sequence must be non-negative")
        if self.checkpoint_sequence < 0:
            raise ValueError("Checkpoint sequence must be non-negative")
        if self.checkpoint_sequence > self.collaboration_sequence:
            raise ValueError("Checkpoint sequence cannot exceed collaboration sequence")
        if self.checkpoint_revision < 1:
            raise ValueError("Checkpoint revision must be at least 1")
        self.name = validated_project_name(self.name)
        if self.updated_at.tzinfo is None:
            raise ValueError("Project head timestamp must be timezone-aware")

    @property
    def is_fully_checkpointed(self) -> bool:
        return self.checkpoint_sequence == self.collaboration_sequence

    def apply_accepted_batch(
        self,
        *,
        name: str,
        document: ProjectDocument,
        updated_at: datetime | None = None,
    ) -> None:
        """Take one accepted batch: the sequence advances exactly once."""
        stamp = updated_at or _utc_now()
        if stamp.tzinfo is None:
            raise ValueError("Project head timestamp must be timezone-aware")
        self.name = validated_project_name(name)
        self.document = document
        self.collaboration_sequence += 1
        self.updated_at = stamp

    def record_checkpoint(
        self,
        *,
        sequence: int,
        revision: int,
        updated_at: datetime | None = None,
    ) -> None:
        if sequence != self.collaboration_sequence:
            raise ValueError(
                "Checkpoint sequence must equal the current collaboration sequence"
            )
        if revision < 1:
            raise ValueError("Checkpoint revision must be at least 1")
        stamp = updated_at or _utc_now()
        if stamp.tzinfo is None:
            raise ValueError("Project head timestamp must be timezone-aware")
        self.checkpoint_sequence = sequence
        self.checkpoint_revision = revision
        self.updated_at = stamp

    @classmethod
    def for_existing_project(
        cls,
        *,
        workspace_id: UUID,
        project_id: UUID,
        name: str,
        document: ProjectDocument,
        checkpoint_revision: int,
        room_epoch: UUID | None = None,
        updated_at: datetime | None = None,
    ) -> Self:
        return cls(
            workspace_id=workspace_id,
            project_id=project_id,
            room_epoch=uuid4() if room_epoch is None else room_epoch,
            collaboration_sequence=0,
            checkpoint_sequence=0,
            checkpoint_revision=checkpoint_revision,
            name=name,
            document=document,
            updated_at=_utc_now() if updated_at is None else updated_at,
        )


class ProjectCommandReceipt(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(extra="forbid", frozen=True)

    workspace_id: UUID
    project_id: UUID
    command_id: UUID
    command_hmac: bytes
    hmac_key_version: int
    actor_kind: CollaborationActorKind
    actor_user_id: UUID | None
    room_epoch: UUID
    accepted_sequence: int
    outcome: CommandReceiptOutcome
    created_at: datetime = Field(default_factory=_utc_now)

    @field_validator("created_at")
    @classmethod
    def require_aware(cls, value: datetime) -> datetime:
        if value.tzinfo is None:
            raise ValueError("Receipt timestamp must be timezone-aware")
        return value


class ProjectCheckpointMapping(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(extra="forbid", frozen=True)

    workspace_id: UUID
    project_id: UUID
    room_epoch: UUID
    collaboration_sequence: int
    checkpoint_revision: int
    created_at: datetime = Field(default_factory=_utc_now)

    @field_validator("created_at")
    @classmethod
    def require_aware(cls, value: datetime) -> datetime:
        if value.tzinfo is None:
            raise ValueError("Checkpoint mapping timestamp must be timezone-aware")
        return value


__all__ = [
    "AddEdgeCommand",
    "AddGraphCommand",
    "AddNodeCommand",
    "AddOriginCommand",
    "AddCallNodeCommand",
    "ClearNodeArtifactTypeBindingCommand",
    "CollaborationActorKind",
    "CommandReceiptOutcome",
    "DuplicateNodeCommand",
    "GRAPH_COMMAND_ADAPTER",
    "GraphCommand",
    "GraphCommandKind",
    "InGraphCommand",
    "MoveAnnotationPosition",
    "MoveAnnotationsCommand",
    "MoveArtifactViewerPosition",
    "MoveArtifactViewersCommand",
    "MoveNodePosition",
    "MoveNodesCommand",
    "PROJECT_COMMAND_ADAPTER",
    "PROJECT_EXPORT_FORMAT",
    "PROJECT_EXPORT_FORMAT_VERSION",
    "PortableSanitizationSummary",
    "ProjectCheckpointMapping",
    "ProjectCommand",
    "ProjectCommandKind",
    "ProjectCommandReceipt",
    "ProjectExportDocument",
    "ProjectHead",
    "RefreshNodeCommand",
    "RemoveEdgesCommand",
    "RemoveGraphCommand",
    "RemoveNodesCommand",
    "RemoveOriginsCommand",
    "RenameGraphCommand",
    "RenameProjectCommand",
    "ReplaceDocumentCommand",
    "PresentationReplacement",
    "ReplacePresentationCommand",
    "SetNodeArtifactTypeBindingCommand",
    "SetNodeInputPlugsCommand",
    "UpdateEdgeCommand",
    "UpdateNodeConfigurationAndInputPlugsCommand",
    "UpdateNodeConfigurationCommand",
    "UpdateNodeLayoutCommand",
    "UpdateOriginCommand",
    "apply_graph_command",
    "apply_project_commands",
    "canonical_batch_payload",
    "command_hmac_digest",
    "command_requires_exact_sequence",
    "empty_project_document",
    "sanitize_document_for_cross_workspace_copy",
    "sanitize_document_for_portable_export",
    "sanitize_document_for_portable_transfer",
    "sanitize_project_for_cross_workspace_copy",
    "sanitize_project_for_portable_export",
    "sanitize_project_for_portable_transfer",
]
