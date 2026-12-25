"""Collaborative Project head, commands, receipts and checkpoints (ADR 0020, 0041).

One room, one head, one command sequence per Project. A command edits one thing on
the Project's canvas and says what it expects to find there, so two people editing
different things never get in each other's way. Moves and removals carry no
expectation: the last one wins, and removing what is already gone changes nothing.
The application layer accepts a batch, so ``apply_project_commands`` is the one place
that decides whether a whole batch goes in: it is atomic, and the rejection names the
batch index that broke it.

Everything here is a pure function of the values it is handed: no clock beyond
``_utc_now`` defaults, no I/O, no locks.
"""

import hmac
import json
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import StrEnum
from hashlib import sha256
from typing import Annotated, ClassVar, Literal, Self, assert_never, cast
from uuid import UUID, uuid4

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SerializerFunctionWrapHandler,
    TypeAdapter,
    ValidationError,
    field_validator,
    model_serializer,
    model_validator,
)

from grafy_core.domain.canvas_placement import (
    place_card,
    place_empty_graph,
    place_node,
)
from grafy_core.domain.errors import CollaborationCommandRejectedError
from grafy_core.domain.graph_documents import (
    DEFAULT_ANNOTATION_COLOR,
    AnnotationColor,
    CanvasCard,
    CanvasCardDraft,
    CanvasEdge,
    CanvasGraph,
    CanvasNode,
    CanvasNodeDraft,
    CanvasNote,
    CanvasOrigin,
    CardSource,
    GraphAnnotationLayout,
    GraphArtifactTypeBinding,
    GraphIdentifier,
    GraphInputPlug,
    GraphName,
    GraphNodeLayout,
    GraphPoint,
    GraphPresentationBinding,
    GraphPresentationCardLayout,
    ProjectView,
)
from grafy_core.domain.projects import validated_project_name
from grafy_core.kernel.project import (
    CanvasDocument,
    CanvasMemberKind,
    DuplicateGraphError,
    GraphCallCycleError,
    GraphHasCallersError,
    MissingCalleeError,
    ProjectDocumentError,
    UnknownGraphError,
    UnknownNodeError,
    is_call_node,
)


def _utc_now() -> datetime:
    return datetime.now(UTC)


class CollaborationActorKind(StrEnum):
    USER = "user"
    SYSTEM = "system"


class CommandReceiptOutcome(StrEnum):
    ACCEPTED = "accepted"
    IDEMPOTENT_REPLAY = "idempotent_replay"


class ProjectCommandKind(StrEnum):
    RENAME_PROJECT = "rename_project"

    CREATE_GRAPH = "create_graph"
    RENAME_GRAPH = "rename_graph"
    UPDATE_GRAPH_STYLE = "update_graph_style"
    MOVE_EMPTY_GRAPH = "move_empty_graph"
    ASSIGN_TO_GRAPH = "assign_to_graph"
    DISSOLVE_GRAPH = "dissolve_graph"
    REMOVE_GRAPH = "remove_graph"

    ADD_NODE = "add_node"
    DUPLICATE_NODES = "duplicate_nodes"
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
    REFRESH_NODE = "refresh_node"

    ADD_EDGE = "add_edge"
    UPDATE_EDGE = "update_edge"
    REMOVE_EDGES = "remove_edges"
    ADD_ORIGIN = "add_origin"
    UPDATE_ORIGIN = "update_origin"
    REMOVE_ORIGINS = "remove_origins"

    ADD_CARD = "add_card"
    UPDATE_CARD = "update_card"
    MOVE_CARDS = "move_cards"
    REMOVE_CARDS = "remove_cards"
    UPSERT_BINDING = "upsert_binding"
    REMOVE_BINDINGS = "remove_bindings"
    ADD_NOTE = "add_note"
    UPDATE_NOTE = "update_note"
    MOVE_NOTES = "move_notes"
    REMOVE_NOTES = "remove_notes"
    UPSERT_VIEW = "upsert_view"
    REMOVE_VIEW = "remove_view"

    REPLACE_CANVAS = "replace_canvas"


class CollaborationValue(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(
        extra="forbid",
        frozen=True,
        allow_inf_nan=False,
    )


class RenameProjectCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.RENAME_PROJECT] = ProjectCommandKind.RENAME_PROJECT
    name: str
    expected_name: str

    @field_validator("name", "expected_name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        return validated_project_name(value)


# --- Graphs -----------------------------------------------------------------------


class GraphMemberAssignment(CollaborationValue):
    """One item to move between Graphs, and the Graph it was last seen in."""

    kind: CanvasMemberKind
    id: GraphIdentifier
    expected_graph_id: GraphIdentifier | None


class CreateGraphCommand(CollaborationValue):
    """Draw a frame, around existing items or empty.

    An empty one without a position gets a free place on the canvas.
    """

    kind: Literal[ProjectCommandKind.CREATE_GRAPH] = ProjectCommandKind.CREATE_GRAPH
    graph_id: GraphIdentifier
    name: GraphName
    color: AnnotationColor = DEFAULT_ANNOTATION_COLOR
    empty_position: GraphPoint | None = None
    member_assignments: tuple[GraphMemberAssignment, ...] = ()


class RenameGraphCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.RENAME_GRAPH] = ProjectCommandKind.RENAME_GRAPH
    graph_id: GraphIdentifier
    name: GraphName
    expected_name: GraphName


class UpdateGraphStyleCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.UPDATE_GRAPH_STYLE] = (
        ProjectCommandKind.UPDATE_GRAPH_STYLE
    )
    graph_id: GraphIdentifier
    color: AnnotationColor
    expected_color: AnnotationColor


class MoveEmptyGraphCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.MOVE_EMPTY_GRAPH] = (
        ProjectCommandKind.MOVE_EMPTY_GRAPH
    )
    graph_id: GraphIdentifier
    position: GraphPoint


class AssignToGraphCommand(CollaborationValue):
    """Move items into one Graph, or out of every Graph when ``graph_id`` is None."""

    kind: Literal[ProjectCommandKind.ASSIGN_TO_GRAPH] = (
        ProjectCommandKind.ASSIGN_TO_GRAPH
    )
    graph_id: GraphIdentifier | None
    assignments: tuple[GraphMemberAssignment, ...] = Field(min_length=1)


class DissolveGraphCommand(CollaborationValue):
    """Drop a frame and keep what was in it."""

    kind: Literal[ProjectCommandKind.DISSOLVE_GRAPH] = ProjectCommandKind.DISSOLVE_GRAPH
    graph_id: GraphIdentifier
    expected_member_ids: tuple[GraphIdentifier, ...]


class RemoveGraphCommand(CollaborationValue):
    """Drop a frame with everything in it."""

    kind: Literal[ProjectCommandKind.REMOVE_GRAPH] = ProjectCommandKind.REMOVE_GRAPH
    graph_id: GraphIdentifier
    expected_member_ids: tuple[GraphIdentifier, ...]


# --- Nodes ------------------------------------------------------------------------


class AddNodeCommand(CollaborationValue):
    """Add a step, a module step or a call of a Graph."""

    kind: Literal[ProjectCommandKind.ADD_NODE] = ProjectCommandKind.ADD_NODE
    node: CanvasNodeDraft


class NodeDuplicate(CollaborationValue):
    source_node_id: GraphIdentifier
    node: CanvasNodeDraft


class DuplicateNodesCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.DUPLICATE_NODES] = (
        ProjectCommandKind.DUPLICATE_NODES
    )
    duplicates: tuple[NodeDuplicate, ...] = Field(min_length=1)


class RemoveNodesCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.REMOVE_NODES] = ProjectCommandKind.REMOVE_NODES
    node_ids: tuple[str, ...] = Field(min_length=1)


class MoveNodePosition(CollaborationValue):
    node_id: str
    x: float
    y: float


class MoveNodesCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.MOVE_NODES] = ProjectCommandKind.MOVE_NODES
    positions: tuple[MoveNodePosition, ...] = Field(min_length=1)


class UpdateNodeConfigurationCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.UPDATE_NODE_CONFIGURATION] = (
        ProjectCommandKind.UPDATE_NODE_CONFIGURATION
    )
    node_id: str
    field: str
    value: object
    expected_value: object | None = None


class UpdateNodeLayoutCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.UPDATE_NODE_LAYOUT] = (
        ProjectCommandKind.UPDATE_NODE_LAYOUT
    )
    node_id: str
    layout: GraphNodeLayout | None
    expected_layout: GraphNodeLayout | None = None


class SetNodeInputPlugsCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.SET_NODE_INPUT_PLUGS] = (
        ProjectCommandKind.SET_NODE_INPUT_PLUGS
    )
    node_id: str
    input_plugs: tuple[GraphInputPlug, ...]
    expected_plug_ids: tuple[str, ...]


class UpdateNodeConfigurationAndInputPlugsCommand(CollaborationValue):
    """Atomic Schema Builder (and similar) config+plug compound gesture."""

    kind: Literal[ProjectCommandKind.UPDATE_NODE_CONFIGURATION_AND_INPUT_PLUGS] = (
        ProjectCommandKind.UPDATE_NODE_CONFIGURATION_AND_INPUT_PLUGS
    )
    node_id: str
    config: dict[str, object]
    input_plugs: tuple[GraphInputPlug, ...]
    expected_config: dict[str, object]
    expected_plug_ids: tuple[str, ...]


class SetNodeArtifactTypeBindingCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.SET_NODE_ARTIFACT_TYPE_BINDING] = (
        ProjectCommandKind.SET_NODE_ARTIFACT_TYPE_BINDING
    )
    node_id: str
    binding: GraphArtifactTypeBinding
    expected_binding: GraphArtifactTypeBinding | None = None


class ClearNodeArtifactTypeBindingCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.CLEAR_NODE_ARTIFACT_TYPE_BINDING] = (
        ProjectCommandKind.CLEAR_NODE_ARTIFACT_TYPE_BINDING
    )
    node_id: str
    variable: str
    expected_binding: GraphArtifactTypeBinding


class RefreshNodeCommand(CollaborationValue):
    """Advance one node's refresh generation, the non-deterministic node's clock.

    The comparison is against the generation the client last saw, so two
    participants refreshing the same node cannot both advance it blindly.
    """

    kind: Literal[ProjectCommandKind.REFRESH_NODE] = ProjectCommandKind.REFRESH_NODE
    node_id: GraphIdentifier
    expected_generation: int = Field(ge=0)


# --- Edges and origins ------------------------------------------------------------


class AddEdgeCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.ADD_EDGE] = ProjectCommandKind.ADD_EDGE
    edge: CanvasEdge


class UpdateEdgeCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.UPDATE_EDGE] = ProjectCommandKind.UPDATE_EDGE
    edge: CanvasEdge
    expected_edge: CanvasEdge


class RemoveEdgesCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.REMOVE_EDGES] = ProjectCommandKind.REMOVE_EDGES
    edge_ids: tuple[str, ...] = Field(min_length=1)


class AddOriginCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.ADD_ORIGIN] = ProjectCommandKind.ADD_ORIGIN
    origin: CanvasOrigin


class UpdateOriginCommand(CollaborationValue):
    """Change a held value, its transport, or whether it is only an example."""

    kind: Literal[ProjectCommandKind.UPDATE_ORIGIN] = ProjectCommandKind.UPDATE_ORIGIN
    origin: CanvasOrigin
    expected_origin: CanvasOrigin


class RemoveOriginsCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.REMOVE_ORIGINS] = ProjectCommandKind.REMOVE_ORIGINS
    origin_ids: tuple[str, ...] = Field(min_length=1)


# --- Cards, notes, selection links and views --------------------------------------


class CanvasPatch(CollaborationValue):
    """Named fields of one item. A field left out is neither read nor changed.

    Leaving a field out and setting it to ``null`` are different things, so only the
    fields that were given are ever sent on.
    """

    model_config: ClassVar[ConfigDict] = ConfigDict(
        extra="forbid",
        frozen=True,
        allow_inf_nan=False,
        json_schema_mode_override="validation",
    )

    @model_serializer(mode="wrap")
    def only_given_fields(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, object]:
        dumped = cast(dict[str, object], handler(self))
        return {name: dumped[name] for name in dumped if name in self.model_fields_set}


class CanvasCardPatch(CanvasPatch):
    layout: GraphPresentationCardLayout | None = None
    mode: str | None = Field(default=None, max_length=255)
    title: str | None = Field(default=None, max_length=160)
    source: CardSource | None = None


class CanvasNotePatch(CanvasPatch):
    layout: GraphAnnotationLayout | None = None
    text: str | None = Field(default=None, max_length=8_000)
    color: AnnotationColor | None = None

    @model_validator(mode="after")
    def require_values(self) -> Self:
        for name in sorted(self.model_fields_set):
            if getattr(self, name) is None:
                raise ValueError(f"A note cannot go without its {name}")
        return self


def _require_same_fields(patch: CanvasPatch, expected: CanvasPatch) -> None:
    if not patch.model_fields_set:
        raise ValueError("A patch must change at least one field")
    if patch.model_fields_set != expected.model_fields_set:
        raise ValueError("A patch and its expected values must name the same fields")


class AddCardCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.ADD_CARD] = ProjectCommandKind.ADD_CARD
    card: CanvasCardDraft


class UpdateCardCommand(CollaborationValue):
    """Change some fields of a card, each compared with what the sender saw."""

    kind: Literal[ProjectCommandKind.UPDATE_CARD] = ProjectCommandKind.UPDATE_CARD
    card_id: str
    patch: CanvasCardPatch
    expected: CanvasCardPatch

    @model_validator(mode="after")
    def validate_patch(self) -> Self:
        _require_same_fields(self.patch, self.expected)
        return self


class MoveCardPosition(CollaborationValue):
    card_id: str
    x: float
    y: float


class MoveCardsCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.MOVE_CARDS] = ProjectCommandKind.MOVE_CARDS
    positions: tuple[MoveCardPosition, ...] = Field(min_length=1)


class RemoveCardsCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.REMOVE_CARDS] = ProjectCommandKind.REMOVE_CARDS
    card_ids: tuple[str, ...] = Field(min_length=1)


class UpsertBindingCommand(CollaborationValue):
    """Add a selection link between two cards, or change the one that was seen."""

    kind: Literal[ProjectCommandKind.UPSERT_BINDING] = ProjectCommandKind.UPSERT_BINDING
    binding: GraphPresentationBinding
    expected_binding: GraphPresentationBinding | None = None


class RemoveBindingsCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.REMOVE_BINDINGS] = (
        ProjectCommandKind.REMOVE_BINDINGS
    )
    binding_ids: tuple[str, ...] = Field(min_length=1)


class AddNoteCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.ADD_NOTE] = ProjectCommandKind.ADD_NOTE
    note: CanvasNote


class UpdateNoteCommand(CollaborationValue):
    """Change some fields of a note, each compared with what the sender saw."""

    kind: Literal[ProjectCommandKind.UPDATE_NOTE] = ProjectCommandKind.UPDATE_NOTE
    note_id: str
    patch: CanvasNotePatch
    expected: CanvasNotePatch

    @model_validator(mode="after")
    def validate_patch(self) -> Self:
        _require_same_fields(self.patch, self.expected)
        return self


class MoveNotePosition(CollaborationValue):
    note_id: str
    x: float
    y: float


class MoveNotesCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.MOVE_NOTES] = ProjectCommandKind.MOVE_NOTES
    positions: tuple[MoveNotePosition, ...] = Field(min_length=1)


class RemoveNotesCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.REMOVE_NOTES] = ProjectCommandKind.REMOVE_NOTES
    note_ids: tuple[str, ...] = Field(min_length=1)


class UpsertViewCommand(CollaborationValue):
    """Add a view, or replace the one that was seen."""

    kind: Literal[ProjectCommandKind.UPSERT_VIEW] = ProjectCommandKind.UPSERT_VIEW
    view: ProjectView
    expected_view: ProjectView | None = None


class RemoveViewCommand(CollaborationValue):
    kind: Literal[ProjectCommandKind.REMOVE_VIEW] = ProjectCommandKind.REMOVE_VIEW
    view_id: str


class ReplaceCanvasCommand(CollaborationValue):
    """Overwrite the whole canvas. Only accepted at the sequence the sender read."""

    kind: Literal[ProjectCommandKind.REPLACE_CANVAS] = ProjectCommandKind.REPLACE_CANVAS
    document: CanvasDocument


ProjectCommand = Annotated[
    RenameProjectCommand
    | CreateGraphCommand
    | RenameGraphCommand
    | UpdateGraphStyleCommand
    | MoveEmptyGraphCommand
    | AssignToGraphCommand
    | DissolveGraphCommand
    | RemoveGraphCommand
    | AddNodeCommand
    | DuplicateNodesCommand
    | RemoveNodesCommand
    | MoveNodesCommand
    | UpdateNodeConfigurationCommand
    | UpdateNodeLayoutCommand
    | SetNodeInputPlugsCommand
    | UpdateNodeConfigurationAndInputPlugsCommand
    | SetNodeArtifactTypeBindingCommand
    | ClearNodeArtifactTypeBindingCommand
    | RefreshNodeCommand
    | AddEdgeCommand
    | UpdateEdgeCommand
    | RemoveEdgesCommand
    | AddOriginCommand
    | UpdateOriginCommand
    | RemoveOriginsCommand
    | AddCardCommand
    | UpdateCardCommand
    | MoveCardsCommand
    | RemoveCardsCommand
    | UpsertBindingCommand
    | RemoveBindingsCommand
    | AddNoteCommand
    | UpdateNoteCommand
    | MoveNotesCommand
    | RemoveNotesCommand
    | UpsertViewCommand
    | RemoveViewCommand
    | ReplaceCanvasCommand,
    Field(discriminator="kind"),
]

PROJECT_COMMAND_ADAPTER: TypeAdapter[ProjectCommand] = TypeAdapter(ProjectCommand)


def empty_canvas_document() -> CanvasDocument:
    """A new Project: an empty canvas."""
    return CanvasDocument()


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
    """Whether a batch replaces the whole canvas and so must be accepted in order.

    A replacement carries no compare-and-set: it silently overwrites whatever arrived
    while it was in flight, so the application layer only accepts it at the exact
    sequence the client read.
    """
    return any(isinstance(command, ReplaceCanvasCommand) for command in commands)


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


def _require(document_ids: Iterable[str], wanted: Iterable[str], what: str) -> None:
    known = set(document_ids)
    for item_id in wanted:
        if item_id not in known:
            raise _missing(what, item_id)


def _missing(what: str, item_id: str) -> CollaborationCommandRejectedError:
    return _rejected(
        code=f"missing_{what}",
        message=f"Command targets missing {what} {item_id}",
    )


def _refuse_duplicate(document_ids: Iterable[str], item_id: str, what: str) -> None:
    if item_id in document_ids:
        raise _rejected(
            code=f"duplicate_{what}",
            message=f"Command adds duplicate {what} {item_id}",
        )


def _node_or_raise(document: CanvasDocument, node_id: str) -> CanvasNode:
    try:
        return document.get_node(node_id)
    except UnknownNodeError as exc:
        raise _missing("node", node_id) from exc


def _graph_or_raise(document: CanvasDocument, graph_id: str) -> CanvasGraph:
    """The Graph a command names, or the rejection the room reports."""
    try:
        return document.get_graph(graph_id)
    except UnknownGraphError as exc:
        raise _rejected(
            code="unknown_graph",
            message=f"Project has no graph {graph_id!r}",
        ) from exc


def _binding_for_variable(
    node: CanvasNode,
    variable: str,
) -> GraphArtifactTypeBinding | None:
    for binding in node.artifact_type_bindings:
        if binding.variable == variable:
            return binding
    return None


#: The document rules a command can break, with the code each reports. Anything else
#: the document rejects is an invalid document.
_DOCUMENT_REJECTIONS: tuple[tuple[type[ProjectDocumentError], str], ...] = (
    (GraphHasCallersError, "graph_has_callers"),
    (GraphCallCycleError, "graph_call_cycle"),
    (MissingCalleeError, "missing_callee"),
    (DuplicateGraphError, "duplicate_graph"),
    (UnknownGraphError, "unknown_graph"),
)


def _document_rejection(
    kind: str,
    exc: ProjectDocumentError | ValidationError,
) -> CollaborationCommandRejectedError:
    """Name the rule a broken document broke, in the code the room reports."""
    if isinstance(exc, ValidationError):
        violations = "; ".join(
            error["msg"].removeprefix("Value error, ") for error in exc.errors()
        )
        return _rejected(
            code="invalid_document",
            message=f"{kind} command would leave the document invalid: {violations}",
        )
    for error_type, code in _DOCUMENT_REJECTIONS:
        if isinstance(exc, error_type):
            return _rejected(code=code, message=str(exc))
    return _rejected(code="invalid_document", message=str(exc))


def apply_project_commands(
    *,
    name: str,
    document: CanvasDocument,
    commands: Sequence[ProjectCommand],
) -> tuple[str, CanvasDocument]:
    """Apply an ordered batch of project commands, all of them or none.

    The batch is a fold over pure document values, so a rejection part-way
    through leaves the caller's values untouched. The rejection names the index
    that broke, because the client resends the batch from there. Every way a
    command can fail surfaces as a rejection: any other exception escaping here
    tears down the caller's room session.
    """
    if not commands:
        raise ValueError("Project command batch must not be empty")

    current_name = name
    current = document
    for index, command in enumerate(commands):
        try:
            if isinstance(command, RenameProjectCommand):
                current_name = _renamed_project(current_name, command)
            else:
                current = _apply_canvas_command(current, command)
        except CollaborationCommandRejectedError as exc:
            raise _at_index(index, exc) from exc
        except (ProjectDocumentError, ValidationError) as exc:
            raise _at_index(index, _document_rejection(command.kind, exc)) from exc
    return current_name, current


def commands_as_applied(
    commands: Sequence[ProjectCommand], document: CanvasDocument
) -> tuple[ProjectCommand, ...]:
    """An accepted batch with the places the server chose filled in.

    ``document`` is the canvas the batch left behind. Peers replay the batch on their
    own copy, and only the server knows where it put what came without a position.
    What the batch added and then removed again has no place left; any will do.
    """
    nowhere = GraphPoint(x=0, y=0)
    nodes = {node.id: node.position for node in document.nodes}
    cards = {card.id: card.position for card in document.cards}
    corners = {graph.id: graph.empty_position for graph in document.graphs}

    def placed(node: CanvasNodeDraft) -> CanvasNodeDraft:
        if node.position is not None:
            return node
        return node.model_copy(update={"position": nodes.get(node.id, nowhere)})

    applied: list[ProjectCommand] = []
    for command in commands:
        if isinstance(command, AddNodeCommand):
            command = command.model_copy(update={"node": placed(command.node)})
        elif isinstance(command, DuplicateNodesCommand):
            duplicates = tuple(
                item.model_copy(update={"node": placed(item.node)})
                for item in command.duplicates
            )
            command = command.model_copy(update={"duplicates": duplicates})
        elif isinstance(command, AddCardCommand) and command.card.position is None:
            position = cards.get(command.card.id, nowhere)
            card = command.card.model_copy(update={"position": position})
            command = command.model_copy(update={"card": card})
        elif (
            isinstance(command, CreateGraphCommand)
            and command.empty_position is None
            and not command.member_assignments
        ):
            corner = corners.get(command.graph_id) or nowhere
            command = command.model_copy(update={"empty_position": corner})
        applied.append(command)
    return tuple(applied)


def _at_index(
    index: int, rejection: CollaborationCommandRejectedError
) -> CollaborationCommandRejectedError:
    return _rejected(
        code=rejection.error_code,
        message=f"Project command batch rejected at index {index}: {rejection}",
    )


def _renamed_project(name: str, command: RenameProjectCommand) -> str:
    if name != command.expected_name:
        raise _field_conflict(
            f"Project name conflict: expected {command.expected_name!r}, "
            f"actual {name!r}"
        )
    return command.name


type _GraphCommand = (
    CreateGraphCommand
    | RenameGraphCommand
    | UpdateGraphStyleCommand
    | MoveEmptyGraphCommand
    | AssignToGraphCommand
    | DissolveGraphCommand
    | RemoveGraphCommand
)
type _NodeCommand = (
    AddNodeCommand
    | DuplicateNodesCommand
    | RemoveNodesCommand
    | MoveNodesCommand
    | UpdateNodeConfigurationCommand
    | UpdateNodeLayoutCommand
    | SetNodeInputPlugsCommand
    | UpdateNodeConfigurationAndInputPlugsCommand
    | SetNodeArtifactTypeBindingCommand
    | ClearNodeArtifactTypeBindingCommand
    | RefreshNodeCommand
)
type _WiringCommand = (
    AddEdgeCommand
    | UpdateEdgeCommand
    | RemoveEdgesCommand
    | AddOriginCommand
    | UpdateOriginCommand
    | RemoveOriginsCommand
)
type _PresentationCommand = (
    AddCardCommand
    | UpdateCardCommand
    | MoveCardsCommand
    | RemoveCardsCommand
    | UpsertBindingCommand
    | RemoveBindingsCommand
    | AddNoteCommand
    | UpdateNoteCommand
    | MoveNotesCommand
    | RemoveNotesCommand
    | UpsertViewCommand
    | RemoveViewCommand
)


def _apply_canvas_command(
    document: CanvasDocument,
    command: (
        _GraphCommand
        | _NodeCommand
        | _WiringCommand
        | _PresentationCommand
        | ReplaceCanvasCommand
    ),
) -> CanvasDocument:
    match command:
        case ReplaceCanvasCommand():
            return command.document
        case (
            CreateGraphCommand()
            | RenameGraphCommand()
            | UpdateGraphStyleCommand()
            | MoveEmptyGraphCommand()
            | AssignToGraphCommand()
            | DissolveGraphCommand()
            | RemoveGraphCommand()
        ):
            return _apply_graph_command(document, command)
        case (
            AddNodeCommand()
            | DuplicateNodesCommand()
            | RemoveNodesCommand()
            | MoveNodesCommand()
            | UpdateNodeConfigurationCommand()
            | UpdateNodeLayoutCommand()
            | SetNodeInputPlugsCommand()
            | UpdateNodeConfigurationAndInputPlugsCommand()
            | SetNodeArtifactTypeBindingCommand()
            | ClearNodeArtifactTypeBindingCommand()
            | RefreshNodeCommand()
        ):
            return _apply_node_command(document, command)
        case (
            AddEdgeCommand()
            | UpdateEdgeCommand()
            | RemoveEdgesCommand()
            | AddOriginCommand()
            | UpdateOriginCommand()
            | RemoveOriginsCommand()
        ):
            return _apply_wiring_command(document, command)
        case _:
            return _apply_presentation_command(document, command)


# --- Graphs -----------------------------------------------------------------------


def _apply_graph_command(
    document: CanvasDocument, command: _GraphCommand
) -> CanvasDocument:
    if isinstance(command, CreateGraphCommand):
        return _created_graph(document, command)
    if isinstance(command, AssignToGraphCommand):
        if command.graph_id is not None:
            _graph_or_raise(document, command.graph_id)
        return _assigned(document, command.graph_id, command.assignments)

    graph = _graph_or_raise(document, command.graph_id)
    match command:
        case RenameGraphCommand():
            if graph.name != command.expected_name:
                raise _field_conflict(
                    f"Graph {graph.id} name conflict: expected "
                    f"{command.expected_name!r}, actual {graph.name!r}"
                )
            return document.rename_graph(graph.id, command.name)
        case UpdateGraphStyleCommand():
            if graph.color != command.expected_color:
                raise _field_conflict(f"Color of graph {graph.id} changed")
            return document.replace_graph(
                graph.model_copy(update={"color": command.color})
            )
        case MoveEmptyGraphCommand():
            if document.members_of(graph.id).ids:
                raise _field_conflict(
                    f"Graph {graph.id} is not empty: its frame follows its members"
                )
            return document.replace_graph(
                graph.model_copy(update={"empty_position": command.position})
            )
        case DissolveGraphCommand():
            _expect_members(document, graph, command.expected_member_ids)
            return document.dissolve_graph(graph.id)
        case RemoveGraphCommand():
            _expect_members(document, graph, command.expected_member_ids)
            return document.remove_graph(graph.id)
        case _:
            assert_never(command)


def _created_graph(
    document: CanvasDocument, command: CreateGraphCommand
) -> CanvasDocument:
    if any(graph.id == command.graph_id for graph in document.graphs):
        raise _rejected(
            code="duplicate_graph",
            message=f"Project already has a graph {command.graph_id!r}",
        )
    corner = command.empty_position
    if corner is None and not command.member_assignments:
        corner = place_empty_graph(document, command.graph_id)
    drawn = document.add_graph(
        CanvasGraph(
            id=command.graph_id,
            name=command.name,
            color=command.color,
            empty_position=corner,
        )
    )
    return _assigned(drawn, command.graph_id, command.member_assignments)


def _assigned(
    document: CanvasDocument,
    graph_id: str | None,
    assignments: Sequence[GraphMemberAssignment],
) -> CanvasDocument:
    """Move items to one Graph, each still where the sender last saw it."""
    if not assignments:
        return document
    membership: dict[tuple[CanvasMemberKind, str], str | None] = {}
    membership.update((("node", node.id), node.graph_id) for node in document.nodes)
    membership.update((("card", card.id), card.graph_id) for card in document.cards)
    membership.update((("note", note.id), note.graph_id) for note in document.notes)
    chosen: dict[CanvasMemberKind, set[str]] = {
        "node": set(),
        "card": set(),
        "note": set(),
    }
    for item in assignments:
        if (item.kind, item.id) not in membership:
            raise _missing(item.kind, item.id)
        if membership[item.kind, item.id] != item.expected_graph_id:
            raise _field_conflict(f"The graph of {item.kind} {item.id} changed")
        chosen[item.kind].add(item.id)
    return document.assign_to_graph(
        graph_id,
        node_ids=chosen["node"],
        card_ids=chosen["card"],
        note_ids=chosen["note"],
    )


def _expect_members(
    document: CanvasDocument, graph: CanvasGraph, expected: Collection[str]
) -> None:
    """Refuse to take apart a Graph that gained or lost something meanwhile."""
    if sorted(document.members_of(graph.id).ids) != sorted(expected):
        raise _field_conflict(f"Members of graph {graph.id} changed")


# --- Nodes ------------------------------------------------------------------------


def _apply_node_command(
    document: CanvasDocument, command: _NodeCommand
) -> CanvasDocument:
    match command:
        case AddNodeCommand():
            return _with_new_node(document, command.node)
        case DuplicateNodesCommand():
            _require(
                (node.id for node in document.nodes),
                (item.source_node_id for item in command.duplicates),
                "node",
            )
            for item in command.duplicates:
                document = _with_new_node(document, item.node)
            return document
        case RemoveNodesCommand():
            return document.remove_items(node_ids=set(command.node_ids))
        case MoveNodesCommand():
            points = {
                item.node_id: GraphPoint(x=item.x, y=item.y)
                for item in command.positions
            }
            _require((node.id for node in document.nodes), points, "node")
            return document.with_changes(
                nodes=tuple(
                    node.model_copy(update={"position": points[node.id]})
                    if node.id in points
                    else node
                    for node in document.nodes
                )
            )
        case UpdateNodeConfigurationCommand():
            node = _node_or_raise(document, command.node_id)
            config = node.config_dict()
            if not _json_equal(config.get(command.field), command.expected_value):
                raise _field_conflict(
                    f"Configuration field {command.field!r} on node {node.id} changed"
                )
            config[command.field] = command.value
            return document.replace_node(node.model_copy(update={"config": config}))
        case UpdateNodeLayoutCommand():
            node = _node_or_raise(document, command.node_id)
            if node.layout != command.expected_layout:
                raise _field_conflict(f"Layout on node {node.id} changed")
            return document.replace_node(
                node.model_copy(update={"layout": command.layout})
            )
        case SetNodeInputPlugsCommand():
            node = _node_or_raise(document, command.node_id)
            _expect_plugs(node, command.expected_plug_ids)
            return _with_plugs(document, node, command.input_plugs)
        case UpdateNodeConfigurationAndInputPlugsCommand():
            node = _node_or_raise(document, command.node_id)
            if not _json_equal(node.config_dict(), command.expected_config):
                raise _field_conflict(f"Configuration on node {node.id} changed")
            _expect_plugs(node, command.expected_plug_ids)
            configured = node.model_copy(update={"config": command.config})
            return _with_plugs(document, configured, command.input_plugs)
        case SetNodeArtifactTypeBindingCommand():
            node = _node_or_raise(document, command.node_id)
            variable = command.binding.variable
            _expect_type_binding(node, variable, command.expected_binding)
            return document.replace_node(
                _with_type_binding(node, variable, command.binding)
            )
        case ClearNodeArtifactTypeBindingCommand():
            node = _node_or_raise(document, command.node_id)
            _expect_type_binding(node, command.variable, command.expected_binding)
            return document.replace_node(
                _with_type_binding(node, command.variable, None)
            )
        case RefreshNodeCommand():
            node = _node_or_raise(document, command.node_id)
            if is_call_node(node):
                raise _rejected(
                    code="not_refreshable",
                    message=(
                        f"Call node {node.id!r} is fresh with its callee and has no "
                        "refresh generation"
                    ),
                )
            if node.refresh_generation != command.expected_generation:
                raise _field_conflict(
                    f"Refresh generation on node {node.id} changed: expected "
                    f"{command.expected_generation}, actual {node.refresh_generation}"
                )
            return document.set_refresh_generation(node.id, node.refresh_generation + 1)
        case _:
            assert_never(command)


def _with_new_node(document: CanvasDocument, draft: CanvasNodeDraft) -> CanvasDocument:
    _refuse_duplicate({node.id for node in document.nodes}, draft.id, "node")
    if draft.graph_id is not None:
        _graph_or_raise(document, draft.graph_id)
    placed = CanvasNode.model_validate(
        {
            **dict(draft),
            "config": draft.config_dict(),
            "position": draft.position or place_node(document, draft),
            "refresh_generation": 0,
        }
    )
    return document.with_changes(nodes=(*document.nodes, placed))


def _expect_plugs(node: CanvasNode, expected_ids: tuple[str, ...]) -> None:
    if tuple(plug.id for plug in node.input_plugs) != expected_ids:
        raise _field_conflict(f"Input plugs on node {node.id} changed")


def _with_plugs(
    document: CanvasDocument, node: CanvasNode, plugs: tuple[GraphInputPlug, ...]
) -> CanvasDocument:
    """Replace a node's input plugs, and drop what was fed into a removed one.

    Edges and origins that targeted a removed plug have to fall away in the same
    mutation, or the resulting document cannot validate.
    """
    kept = {plug.id for plug in plugs}

    def survives(feed: CanvasEdge | CanvasOrigin) -> bool:
        return feed.to_node != node.id or feed.to_plug is None or feed.to_plug in kept

    replacement = node.model_copy(update={"input_plugs": plugs})
    return document.with_changes(
        nodes=tuple(
            replacement if candidate.id == node.id else candidate
            for candidate in document.nodes
        ),
        edges=tuple(edge for edge in document.edges if survives(edge)),
        origins=tuple(origin for origin in document.origins if survives(origin)),
    )


def _expect_type_binding(
    node: CanvasNode, variable: str, expected: GraphArtifactTypeBinding | None
) -> None:
    if _binding_for_variable(node, variable) != expected:
        raise _field_conflict(
            f"Artifact type binding {variable!r} on node {node.id} changed"
        )


def _with_type_binding(
    node: CanvasNode, variable: str, binding: GraphArtifactTypeBinding | None
) -> CanvasNode:
    bindings = [
        item for item in node.artifact_type_bindings if item.variable != variable
    ]
    if binding is not None:
        bindings.append(binding)
    return node.model_copy(update={"artifact_type_bindings": tuple(bindings)})


# --- Edges and origins ------------------------------------------------------------


def _apply_wiring_command(
    document: CanvasDocument, command: _WiringCommand
) -> CanvasDocument:
    match command:
        case AddEdgeCommand():
            _refuse_duplicate(
                {edge.id for edge in document.edges}, command.edge.id, "edge"
            )
            return document.with_changes(edges=(*document.edges, command.edge))
        case UpdateEdgeCommand():
            return document.with_changes(
                edges=_replaced(
                    document.edges, command.edge, command.expected_edge, "edge"
                )
            )
        case RemoveEdgesCommand():
            return document.with_changes(
                edges=tuple(
                    edge for edge in document.edges if edge.id not in command.edge_ids
                )
            )
        case AddOriginCommand():
            _refuse_duplicate(
                {origin.id for origin in document.origins}, command.origin.id, "origin"
            )
            return document.with_changes(origins=(*document.origins, command.origin))
        case UpdateOriginCommand():
            return document.with_changes(
                origins=_replaced(
                    document.origins, command.origin, command.expected_origin, "origin"
                )
            )
        case RemoveOriginsCommand():
            return document.with_changes(
                origins=tuple(
                    origin
                    for origin in document.origins
                    if origin.id not in command.origin_ids
                )
            )
        case _:
            assert_never(command)


type _Replaceable = CanvasEdge | CanvasOrigin | GraphPresentationBinding | ProjectView


def _replaced[T: _Replaceable](
    items: tuple[T, ...], replacement: T, expected: T, what: str
) -> tuple[T, ...]:
    """``items`` with one of them replaced, when it still reads as expected."""
    if replacement.id != expected.id:
        raise _rejected(
            code=f"invalid_{what}_update",
            message=f"Update {what} command cannot change {what} id",
        )
    current = next((item for item in items if item.id == replacement.id), None)
    if current is None:
        raise _missing(what, replacement.id)
    if not _json_equal(_model_json(current), _model_json(expected)):
        raise _field_conflict(f"{what.capitalize()} {replacement.id} changed")
    return tuple(replacement if item.id == replacement.id else item for item in items)


def _upserted[T: _Replaceable](
    items: tuple[T, ...], value: T, expected: T | None, what: str
) -> tuple[T, ...]:
    """``items`` with ``value`` added, or in place of the one that was expected."""
    if expected is not None:
        return _replaced(items, value, expected, what)
    if any(item.id == value.id for item in items):
        raise _field_conflict(f"{what.capitalize()} {value.id} already exists")
    return (*items, value)


# --- Cards, notes, selection links and views --------------------------------------


def _apply_presentation_command(
    document: CanvasDocument, command: _PresentationCommand
) -> CanvasDocument:
    match command:
        case AddCardCommand():
            return _with_new_card(document, command.card)
        case UpdateCardCommand():
            return document.with_changes(
                cards=_patched(
                    document.cards,
                    command.card_id,
                    command.patch,
                    command.expected,
                    "card",
                )
            )
        case MoveCardsCommand():
            points = {
                item.card_id: GraphPoint(x=item.x, y=item.y)
                for item in command.positions
            }
            _require((card.id for card in document.cards), points, "card")
            return document.with_changes(
                cards=tuple(
                    card.model_copy(update={"position": points[card.id]})
                    if card.id in points
                    else card
                    for card in document.cards
                )
            )
        case RemoveCardsCommand():
            return document.remove_items(card_ids=set(command.card_ids))
        case UpsertBindingCommand():
            return document.with_changes(
                bindings=_upserted(
                    document.bindings,
                    command.binding,
                    command.expected_binding,
                    "binding",
                )
            )
        case RemoveBindingsCommand():
            return document.with_changes(
                bindings=tuple(
                    binding
                    for binding in document.bindings
                    if binding.id not in command.binding_ids
                )
            )
        case AddNoteCommand():
            _refuse_duplicate(
                {note.id for note in document.notes}, command.note.id, "note"
            )
            if command.note.graph_id is not None:
                _graph_or_raise(document, command.note.graph_id)
            return document.with_changes(notes=(*document.notes, command.note))
        case UpdateNoteCommand():
            return document.with_changes(
                notes=_patched(
                    document.notes,
                    command.note_id,
                    command.patch,
                    command.expected,
                    "note",
                )
            )
        case MoveNotesCommand():
            points = {
                item.note_id: GraphPoint(x=item.x, y=item.y)
                for item in command.positions
            }
            _require((note.id for note in document.notes), points, "note")
            return document.with_changes(
                notes=tuple(
                    note.model_copy(update={"position": points[note.id]})
                    if note.id in points
                    else note
                    for note in document.notes
                )
            )
        case RemoveNotesCommand():
            return document.remove_items(note_ids=set(command.note_ids))
        case UpsertViewCommand():
            return document.with_changes(
                views=_upserted(
                    document.views, command.view, command.expected_view, "view"
                )
            )
        case RemoveViewCommand():
            return document.with_changes(
                views=tuple(
                    view for view in document.views if view.id != command.view_id
                )
            )
        case _:
            assert_never(command)


def _with_new_card(document: CanvasDocument, draft: CanvasCardDraft) -> CanvasDocument:
    _refuse_duplicate({card.id for card in document.cards}, draft.id, "card")
    if draft.graph_id is not None:
        _graph_or_raise(document, draft.graph_id)
    placed = CanvasCard.model_validate(
        {**dict(draft), "position": draft.position or place_card(document, draft)}
    )
    return document.with_changes(cards=(*document.cards, placed))


def _patched[T: CanvasCard | CanvasNote](
    items: tuple[T, ...],
    item_id: str,
    patch: CanvasPatch,
    expected: CanvasPatch,
    what: str,
) -> tuple[T, ...]:
    current = next((item for item in items if item.id == item_id), None)
    if current is None:
        raise _missing(what, item_id)
    values: Mapping[str, object] = dict(current)
    seen: Mapping[str, object] = dict(expected)
    changed: Mapping[str, object] = dict(patch)
    for name in sorted(patch.model_fields_set):
        if values[name] != seen[name]:
            raise _field_conflict(f"{name.capitalize()} of {what} {item_id} changed")
    # Validated again, so that a patched title is trimmed like any other.
    replacement = type(current).model_validate(
        {**values, **{name: changed[name] for name in patch.model_fields_set}}
    )
    return tuple(replacement if item.id == item_id else item for item in items)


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


# The Corrections steps (ADR 0028) keep, in ``entries``, one entry per corrected
# artifact they read through an origin. Every transfer that strips origins must clear
# these entries too, or the step would hold corrections it can no longer read.
_CORRECTION_OPERATOR_IDS = frozenset(
    {"sequence.apply_corrections", "value.apply_correction"}
)
_CORRECTION_ENTRIES_KEY = "entries"


def _without_corrections(node: CanvasNode) -> tuple[CanvasNode, int]:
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
# Versions 1 to 3 hold a list of Graphs, each with a canvas of its own. No migration
# reaches an exported file, so import refuses them all.
PROJECT_EXPORT_FORMAT_VERSION: Literal[4] = 4


class ProjectExportDocument(CollaborationValue):
    """Versioned portable JSON envelope for transferring a whole Project."""

    format: Literal["grafy.project"] = PROJECT_EXPORT_FORMAT
    format_version: Literal[4] = PROJECT_EXPORT_FORMAT_VERSION
    name: str
    document: CanvasDocument

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        return validated_project_name(value)


@dataclass(frozen=True, slots=True)
class PortableSanitizationSummary:
    """Counts of workspace- or deployment-local entries removed during portable transfer."""

    stripped_origins: int = 0
    stripped_artifact_cards: int = 0
    stripped_legacy_config_keys: int = 0
    reset_refresh_generations: int = 0
    stripped_corrections: int = 0


def _without_local_values(node: CanvasNode) -> tuple[CanvasNode, int, int]:
    """A step without uploads and corrections, and how many of each it held."""
    config, removed_keys = _sanitize_config_value_with_count(node.config_dict())
    cleaned, removed_corrections = _without_corrections(
        node.model_copy(update={"config": config})
    )
    return cleaned, removed_keys, removed_corrections


def sanitize_project_for_portable_transfer(
    document: CanvasDocument,
) -> tuple[CanvasDocument, PortableSanitizationSummary]:
    """Strip everything that means something only in this Workspace or deployment."""
    nodes: list[CanvasNode] = []
    stripped_legacy_config_keys = 0
    stripped_corrections = 0
    for node in document.nodes:
        cleaned, removed_keys, removed_corrections = _without_local_values(node)
        stripped_legacy_config_keys += removed_keys
        stripped_corrections += removed_corrections
        nodes.append(cleaned.model_copy(update={"refresh_generation": 0}))

    # The cards that show stored artifacts stay home, so a saved view keeps only the
    # panes that do not point at one.
    artifact_cards = {
        card.id
        for card in document.cards
        if card.source is not None and card.source.kind == "artifact"
    }
    sanitized = document.with_changes(nodes=tuple(nodes), origins=()).remove_items(
        card_ids=artifact_cards
    )
    return sanitized, PortableSanitizationSummary(
        stripped_origins=len(document.origins),
        stripped_artifact_cards=len(artifact_cards),
        stripped_legacy_config_keys=stripped_legacy_config_keys,
        reset_refresh_generations=sum(
            node.refresh_generation > 0 for node in document.nodes
        ),
        stripped_corrections=stripped_corrections,
    )


def sanitize_project_for_portable_export(document: CanvasDocument) -> CanvasDocument:
    """A canvas ready for a file that another deployment may read."""
    sanitized, _ = sanitize_project_for_portable_transfer(document)
    return sanitized


def sanitize_project_for_cross_workspace_copy(
    document: CanvasDocument,
) -> CanvasDocument:
    """Strip the workspace-scoped references a copy of a Project cannot carry.

    Corrections are cleared without a count: the copy has no channel to report one,
    and its dialog says up front that corrections stay in their Workspace.
    """
    return document.with_changes(
        nodes=tuple(_without_local_values(node)[0] for node in document.nodes),
        origins=(),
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
    document: CanvasDocument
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
        document: CanvasDocument,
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
        document: CanvasDocument,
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
    "AddCardCommand",
    "AddEdgeCommand",
    "AddNodeCommand",
    "AddNoteCommand",
    "AddOriginCommand",
    "AssignToGraphCommand",
    "CanvasCardPatch",
    "CanvasNotePatch",
    "CanvasPatch",
    "ClearNodeArtifactTypeBindingCommand",
    "CollaborationActorKind",
    "CollaborationValue",
    "CommandReceiptOutcome",
    "CreateGraphCommand",
    "DissolveGraphCommand",
    "DuplicateNodesCommand",
    "GraphMemberAssignment",
    "MoveCardPosition",
    "MoveCardsCommand",
    "MoveEmptyGraphCommand",
    "MoveNodePosition",
    "MoveNodesCommand",
    "MoveNotePosition",
    "MoveNotesCommand",
    "NodeDuplicate",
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
    "RemoveBindingsCommand",
    "RemoveCardsCommand",
    "RemoveEdgesCommand",
    "RemoveGraphCommand",
    "RemoveNodesCommand",
    "RemoveNotesCommand",
    "RemoveOriginsCommand",
    "RemoveViewCommand",
    "RenameGraphCommand",
    "RenameProjectCommand",
    "ReplaceCanvasCommand",
    "SetNodeArtifactTypeBindingCommand",
    "SetNodeInputPlugsCommand",
    "UpdateCardCommand",
    "UpdateEdgeCommand",
    "UpdateGraphStyleCommand",
    "UpdateNodeConfigurationAndInputPlugsCommand",
    "UpdateNodeConfigurationCommand",
    "UpdateNodeLayoutCommand",
    "UpdateNoteCommand",
    "UpdateOriginCommand",
    "UpsertBindingCommand",
    "UpsertViewCommand",
    "apply_project_commands",
    "canonical_batch_payload",
    "command_hmac_digest",
    "command_requires_exact_sequence",
    "commands_as_applied",
    "empty_canvas_document",
    "sanitize_project_for_cross_workspace_copy",
    "sanitize_project_for_portable_export",
    "sanitize_project_for_portable_transfer",
]
