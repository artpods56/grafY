"""The Project's one canvas document, and the rules that span it (ADR 0041).

A **Project** has one canvas. Every step, wire, card and note stands on it. A
**Graph** is a named frame there: the steps that name it in ``graph_id``. A **call
node** runs a Graph as one step. Any Graph can be called, because its ports are
derived from what its own steps leave open (ADR 0040). The document does not know
what ports its operators have, so that derivation lives in
``grafy_core.kernel.interface``, which imports this module and never the other way
round.

The call relation must be acyclic, and a Graph with callers cannot be dissolved or
removed. An edit that changes a Graph's ports is never rejected on behalf of its
callers.

The document is a value: every mutation returns a new one, so a command is a pure
function of the document before it.
"""

from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Final, Literal, Self, TypedDict, Unpack, cast

from pydantic import Field, ValidationInfo, field_validator, model_validator

from grafy_core.domain.graph_documents import (
    GRAPH_NAME_MAX_LENGTH,
    PROJECT_VIEWS_MAX_COUNT,
    CanvasCard,
    CanvasEdge,
    CanvasGraph,
    CanvasNode,
    CanvasNote,
    CanvasOrigin,
    GraphInputPlug,
    GraphPoint,
    GraphPresentationBinding,
    GraphValue,
    ProjectView,
    graph_input_slot,
    pane_source_node_id,
    prune_views,
)
from grafy_core.layout import CELL_SIZE, FRAME_HEADER_CELLS, FRAME_PADDING_CELLS

CANVAS_SCHEMA_VERSION: Final = 8

#: The ``CanvasNode.kind`` of a node that calls a Graph.
CALL_NODE_KIND = "call"
#: The only operator version a call node may name; it is the called Graph itself.
CALL_NODE_OPERATOR_VERSION = 1

#: Operators that declared a Graph's ports by hand before ADR 0040.
_REMOVED_OPERATOR_IDS: frozenset[str] = frozenset({"graph.input", "graph.output"})

type CanvasMemberKind = Literal["node", "card", "note"]


@dataclass(frozen=True, slots=True)
class GraphMembers:
    """What names one Graph in ``graph_id``, in document order."""

    nodes: tuple[CanvasNode, ...]
    cards: tuple[CanvasCard, ...]
    notes: tuple[CanvasNote, ...]

    @property
    def ids(self) -> tuple[str, ...]:
        return tuple(item.id for item in (*self.nodes, *self.cards, *self.notes))

    def frame_corner(self) -> GraphPoint | None:
        """The top-left corner of the frame drawn around these members."""
        points = [item.position for item in (*self.nodes, *self.cards, *self.notes)]
        if not points:
            return None
        padding = FRAME_PADDING_CELLS * CELL_SIZE
        header = FRAME_HEADER_CELLS * CELL_SIZE
        return GraphPoint(
            x=min(point.x for point in points) - padding,
            y=min(point.y for point in points) - padding - header,
        )


class ProjectDocumentError(ValueError):
    """A Project document rule was broken."""


class GraphCallCycleError(ProjectDocumentError):
    """The call relation would no longer be acyclic."""


class MissingCalleeError(ProjectDocumentError):
    """A call node names a Graph this Project does not hold."""


class GraphHasCallersError(ProjectDocumentError):
    """A Graph that call nodes still run cannot be dissolved or removed.

    The way back from an accepted change is checkpoint restore, so removal is
    refused rather than repaired: the caller has to drop its call node first.
    """

    def __init__(self, graph_id: str, callers: Sequence[CanvasNode]) -> None:
        self.graph_id = graph_id
        self.caller_node_ids: tuple[str, ...] = tuple(node.id for node in callers)
        super().__init__(
            f"Graph {graph_id!r} is still called by: "
            f"{', '.join(self.caller_node_ids)}; remove those call nodes first"
        )


class DuplicateGraphError(ProjectDocumentError):
    """A Graph id or name was already taken in this Project."""


class UnknownGraphError(ProjectDocumentError, KeyError):
    """No Graph in this Project carries that id."""

    def __str__(self) -> str:
        return str(self.args[0]) if self.args else ""


class UnknownNodeError(ProjectDocumentError, KeyError):
    """No node on this canvas carries that id."""

    def __str__(self) -> str:
        return str(self.args[0]) if self.args else ""


def _graph_name(value: str) -> str:
    """Strip and range-check a Graph name, raising the Project error type."""
    name = value.strip()
    if not name:
        raise ProjectDocumentError("Graph name must not be blank")
    if len(name) > GRAPH_NAME_MAX_LENGTH:
        raise ProjectDocumentError(
            f"Graph name must be at most {GRAPH_NAME_MAX_LENGTH} characters"
        )
    return name


def is_call_node(node: CanvasNode) -> bool:
    return node.kind == CALL_NODE_KIND


def _callees(
    graphs: Iterable[CanvasGraph], nodes: Iterable[CanvasNode]
) -> dict[str, tuple[str, ...]]:
    """The call relation: each Graph id to the distinct Graph ids it calls."""
    called: dict[str, set[str]] = {graph.id: set() for graph in graphs}
    for node in nodes:
        if not is_call_node(node) or node.graph_id not in called:
            continue
        if node.operator_id in called:
            called[node.graph_id].add(node.operator_id)
    return {graph_id: tuple(sorted(ids)) for graph_id, ids in called.items()}


def _find_call_cycle(callees: Mapping[str, tuple[str, ...]]) -> tuple[str, ...] | None:
    """One cycle path (repeated at both ends) in the call relation, if any."""
    done: set[str] = set()
    path: list[str] = []
    on_path: set[str] = set()

    def visit(graph_id: str) -> tuple[str, ...] | None:
        path.append(graph_id)
        on_path.add(graph_id)
        for callee in callees.get(graph_id, ()):
            if callee in on_path:
                return (*path[path.index(callee) :], callee)
            if callee not in done:
                found = visit(callee)
                if found is not None:
                    return found
        path.pop()
        on_path.discard(graph_id)
        done.add(graph_id)
        return None

    for graph_id in sorted(callees):
        if graph_id not in done:
            found = visit(graph_id)
            if found is not None:
                return found
    return None


def _check_graphs(graphs: Sequence[CanvasGraph], nodes: Sequence[CanvasNode]) -> None:
    """The Graph and call rules, raising the specific errors.

    Called by the mutation methods before they build a new document, and by the
    model validator as the backstop for a document built from raw values.
    """
    ids: set[str] = set()
    names: dict[str, str] = {}
    for graph in graphs:
        if graph.id in ids:
            raise DuplicateGraphError(f"Graph id {graph.id!r} appears twice")
        ids.add(graph.id)
        folded = graph.name.casefold()
        if folded in names:
            raise DuplicateGraphError(
                f"Graph name {graph.name!r} is used by both {names[folded]!r} and "
                f"{graph.id!r}"
            )
        names[folded] = graph.id

    for node in nodes:
        if node.graph_id is not None and node.graph_id not in ids:
            raise UnknownGraphError(
                f"Node {node.id} belongs to unknown graph {node.graph_id!r}"
            )
        if not is_call_node(node):
            continue
        if node.operator_version != CALL_NODE_OPERATOR_VERSION:
            raise ProjectDocumentError(
                f"Call node {node.id} must use operator_version "
                f"{CALL_NODE_OPERATOR_VERSION}"
            )
        if node.operator_id not in ids:
            raise MissingCalleeError(
                f"Node {node.id} calls unknown graph {node.operator_id!r}"
            )

    cycle = _find_call_cycle(_callees(graphs, nodes))
    if cycle is not None:
        raise GraphCallCycleError("Graph call cycle: " + " -> ".join(cycle))


def _check_unique(what: str, ids: Iterable[str]) -> None:
    seen: set[str] = set()
    for item_id in ids:
        if item_id in seen:
            raise ValueError(f"Canvas {what} ids must be unique, got {item_id!r} twice")
        seen.add(item_id)


def _slot(connection: CanvasEdge | CanvasOrigin) -> tuple[str, str]:
    return graph_input_slot(
        to_node=connection.to_node,
        to_port=connection.to_port,
        to_plug=connection.to_plug,
    )


class CanvasChanges(TypedDict, total=False):
    """The parts of a document one mutation replaces."""

    graphs: tuple[CanvasGraph, ...]
    nodes: tuple[CanvasNode, ...]
    edges: tuple[CanvasEdge, ...]
    cards: tuple[CanvasCard, ...]
    origins: tuple[CanvasOrigin, ...]
    bindings: tuple[GraphPresentationBinding, ...]
    notes: tuple[CanvasNote, ...]
    views: tuple[ProjectView, ...]


class CanvasDocument(GraphValue):
    """Everything on a Project's canvas."""

    schema_version: Literal[8] = CANVAS_SCHEMA_VERSION
    graphs: tuple[CanvasGraph, ...] = ()
    nodes: tuple[CanvasNode, ...] = ()
    edges: tuple[CanvasEdge, ...] = ()
    # Before ``origins``, whose validator reads the cards.
    cards: tuple[CanvasCard, ...] = ()
    origins: tuple[CanvasOrigin, ...] = ()
    bindings: tuple[GraphPresentationBinding, ...] = ()
    notes: tuple[CanvasNote, ...] = ()
    views: tuple[ProjectView, ...] = Field(
        default=(), max_length=PROJECT_VIEWS_MAX_COUNT
    )

    @field_validator("nodes")
    @classmethod
    def refuse_removed_operators(
        cls, nodes: tuple[CanvasNode, ...]
    ) -> tuple[CanvasNode, ...]:
        for node in nodes:
            if node.operator_id in _REMOVED_OPERATOR_IDS:
                raise ValueError(
                    f"Node {node.id} uses {node.operator_id}, which no longer "
                    "exists. A Graph's inputs and outputs are the ports its steps "
                    "leave open (ADR 0040)."
                )
        return nodes

    @field_validator("origins")
    @classmethod
    def forget_missing_cards(
        cls, origins: tuple[CanvasOrigin, ...], info: ValidationInfo
    ) -> tuple[CanvasOrigin, ...]:
        """Clear an owner that is gone; the value it handed over stays exact."""
        cards = cast(tuple[CanvasCard, ...] | None, info.data.get("cards"))
        if cards is None:
            return origins
        known = {card.id for card in cards}
        kept: list[CanvasOrigin] = []
        for origin in origins:
            owners = origin.source_card_ids
            if owners is None or known.issuperset(filter(None, owners)):
                kept.append(origin)
                continue
            cleared = tuple(owner if owner in known else None for owner in owners)
            kept.append(origin.model_copy(update={"source_card_ids": cleared}))
        return tuple(kept)

    @model_validator(mode="after")
    def validate_canvas(self) -> Self:
        _check_graphs(self.graphs, self.nodes)
        _check_unique("node", (node.id for node in self.nodes))
        _check_unique("edge", (edge.id for edge in self.edges))
        _check_unique("origin", (origin.id for origin in self.origins))
        _check_unique("card", (card.id for card in self.cards))
        _check_unique("binding", (binding.id for binding in self.bindings))
        _check_unique("note", (note.id for note in self.notes))
        _check_unique("view", (view.id for view in self.views))
        self._check_wiring()
        self._check_presentation()
        return self

    def _check_wiring(self) -> None:
        plugs_by_node: dict[str, dict[str, GraphInputPlug]] = {}
        for node in self.nodes:
            plugs = {plug.id: plug for plug in node.input_plugs}
            if len(plugs) != len(node.input_plugs):
                raise ValueError(f"Input plug ids must be unique within node {node.id}")
            plugs_by_node[node.id] = plugs

        def check_plug(what: str, connection: CanvasEdge | CanvasOrigin) -> None:
            if connection.to_plug is None:
                return
            plug = plugs_by_node[connection.to_node].get(connection.to_plug)
            if plug is None:
                raise ValueError(
                    f"{what} {connection.id} references missing input plug "
                    f"{connection.to_plug} on target node {connection.to_node}"
                )
            if plug.port != connection.to_port:
                raise ValueError(
                    f"{what} {connection.id} targets port {connection.to_port}, but "
                    f"input plug {connection.to_plug} belongs to port {plug.port}"
                )

        # Two enabled edges on one port without a plug are kept: the Run refuses
        # them with a reason, and refusing here would make the document unreadable.
        connected_plugs: set[tuple[str, str]] = set()
        fed_by_edge: dict[tuple[str, str], str] = {}
        for edge in self.edges:
            for end, node_id in (("source", edge.from_node), ("target", edge.to_node)):
                if node_id not in plugs_by_node:
                    raise ValueError(
                        f"Edge {edge.id} references missing {end} node {node_id}"
                    )
            check_plug("Edge", edge)
            if edge.to_plug is not None:
                plug_key = (edge.to_node, edge.to_plug)
                if plug_key in connected_plugs:
                    raise ValueError(
                        f"Input plug {edge.to_plug} on node {edge.to_node} accepts "
                        "at most one edge"
                    )
                connected_plugs.add(plug_key)
            if edge.enabled:
                fed_by_edge.setdefault(_slot(edge), edge.id)

        fed_by_origin: dict[tuple[str, str], str] = {}
        for origin in self.origins:
            if origin.to_node not in plugs_by_node:
                raise ValueError(
                    f"Origin {origin.id} references missing target node "
                    f"{origin.to_node}"
                )
            check_plug("Origin", origin)
            slot = _slot(origin)
            other = fed_by_edge.get(slot) or fed_by_origin.get(slot)
            if other is not None:
                raise ValueError(
                    f"Input {origin.to_plug or origin.to_port} on node "
                    f"{origin.to_node} is already satisfied by {other}"
                )
            fed_by_origin[slot] = origin.id

    def _check_presentation(self) -> None:
        graph_ids = {graph.id for graph in self.graphs}
        node_ids = {node.id for node in self.nodes}
        card_ids = {card.id for card in self.cards}

        for what, items in (("Card", self.cards), ("Note", self.notes)):
            for item in items:
                if item.graph_id is not None and item.graph_id not in graph_ids:
                    raise ValueError(
                        f"{what} {item.id} belongs to unknown graph {item.graph_id!r}"
                    )
        for card in self.cards:
            source = card.source
            if source is None or source.kind != "output":
                continue
            if source.node_id not in node_ids:
                raise ValueError(
                    f"Card {card.id} references missing source node {source.node_id}"
                )
        for binding in self.bindings:
            for card_id in (binding.source_card_id, binding.target_card_id):
                if card_id not in card_ids:
                    raise ValueError(
                        f"Binding {binding.id} references missing card {card_id}"
                    )
        for view in self.views:
            coordinator = view.coordinator_node_id
            if coordinator is not None and coordinator not in node_ids:
                raise ValueError(
                    f"View {view.id} references missing coordinator node {coordinator}"
                )
            for pane in view.panes:
                where = f"View {view.id} pane {pane.id} references missing"
                source = pane.source
                if source.kind == "card" and source.card_id not in card_ids:
                    raise ValueError(f"{where} card {source.card_id}")
                if (
                    source.kind == "live-tool"
                    and source.graph_id is not None
                    and source.graph_id not in graph_ids
                ):
                    raise ValueError(f"{where} graph {source.graph_id}")
                node_id = pane_source_node_id(source)
                if node_id is not None and node_id not in node_ids:
                    raise ValueError(f"{where} node {node_id}")

    # --- Reading ------------------------------------------------------------------

    def get_graph(self, graph_id: str) -> CanvasGraph:
        for graph in self.graphs:
            if graph.id == graph_id:
                return graph
        raise UnknownGraphError(f"Project has no graph {graph_id!r}")

    def get_node(self, node_id: str) -> CanvasNode:
        for node in self.nodes:
            if node.id == node_id:
                return node
        raise UnknownNodeError(f"Canvas has no node {node_id!r}")

    def members_of(self, graph_id: str) -> GraphMembers:
        self.get_graph(graph_id)
        return GraphMembers(
            nodes=tuple(node for node in self.nodes if node.graph_id == graph_id),
            cards=tuple(card for card in self.cards if card.graph_id == graph_id),
            notes=tuple(note for note in self.notes if note.graph_id == graph_id),
        )

    def callers_of(self, graph_id: str) -> tuple[CanvasNode, ...]:
        """Every call node running this Graph, in document order."""
        self.get_graph(graph_id)
        return tuple(
            node
            for node in self.nodes
            if is_call_node(node) and node.operator_id == graph_id
        )

    def callees_of(self, graph_id: str) -> tuple[str, ...]:
        """The distinct Graphs this Graph calls, sorted."""
        self.get_graph(graph_id)
        return _callees(self.graphs, self.nodes)[graph_id]

    # --- Editing ------------------------------------------------------------------

    def with_changes(self, **changes: Unpack[CanvasChanges]) -> "CanvasDocument":
        """The document with those parts replaced, checked as a whole.

        A Graph that loses its last member keeps its frame where it stood.
        """
        graphs = changes.get("graphs", self.graphs)
        nodes = changes.get("nodes", self.nodes)
        cards = changes.get("cards", self.cards)
        notes = changes.get("notes", self.notes)
        occupied = {item.graph_id for item in (*nodes, *cards, *notes)}
        emptied = {item.graph_id for item in (*self.nodes, *self.cards, *self.notes)}
        emptied -= occupied
        graphs = tuple(
            graph.model_copy(
                update={"empty_position": self.members_of(graph.id).frame_corner()}
            )
            if graph.id in emptied
            else graph
            for graph in graphs
        )
        _check_graphs(graphs, nodes)
        return CanvasDocument(
            graphs=graphs,
            nodes=nodes,
            edges=changes.get("edges", self.edges),
            cards=cards,
            origins=changes.get("origins", self.origins),
            bindings=changes.get("bindings", self.bindings),
            notes=notes,
            views=changes.get("views", self.views),
        )

    def replace_node(self, replacement: CanvasNode) -> "CanvasDocument":
        self.get_node(replacement.id)
        return self.with_changes(
            nodes=tuple(
                replacement if node.id == replacement.id else node
                for node in self.nodes
            )
        )

    def replace_graph(self, replacement: CanvasGraph) -> "CanvasDocument":
        self.get_graph(replacement.id)
        return self.with_changes(
            graphs=tuple(
                replacement if graph.id == replacement.id else graph
                for graph in self.graphs
            )
        )

    def add_graph(self, graph: CanvasGraph) -> "CanvasDocument":
        return self.with_changes(graphs=(*self.graphs, graph))

    def rename_graph(self, graph_id: str, name: str) -> "CanvasDocument":
        graph = self.get_graph(graph_id)
        return self.replace_graph(graph.model_copy(update={"name": _graph_name(name)}))

    def assign_to_graph(
        self,
        graph_id: str | None,
        *,
        node_ids: Collection[str] = (),
        card_ids: Collection[str] = (),
        note_ids: Collection[str] = (),
    ) -> "CanvasDocument":
        """Move items into a Graph, or out of every Graph when it is None."""
        membership = {"graph_id": graph_id}
        return self.with_changes(
            nodes=tuple(
                node.model_copy(update=membership) if node.id in node_ids else node
                for node in self.nodes
            ),
            cards=tuple(
                card.model_copy(update=membership) if card.id in card_ids else card
                for card in self.cards
            ),
            notes=tuple(
                note.model_copy(update=membership) if note.id in note_ids else note
                for note in self.notes
            ),
        )

    def set_refresh_generation(self, node_id: str, generation: int) -> "CanvasDocument":
        if isinstance(generation, bool):
            raise ProjectDocumentError(
                f"Refresh generation must be an integer, got {generation!r}"
            )
        if generation < 0:
            raise ProjectDocumentError(
                f"Refresh generation must not be negative, got {generation}"
            )
        node = self.get_node(node_id)
        return self.replace_node(
            node.model_copy(update={"refresh_generation": generation})
        )

    def remove_items(
        self,
        *,
        node_ids: Collection[str] = (),
        card_ids: Collection[str] = (),
        note_ids: Collection[str] = (),
    ) -> "CanvasDocument":
        """Drop items and everything that only made sense with them.

        A removed step takes its wires and origins along. A card that showed it
        stays, empty. A removed card takes its selection links along and leaves the
        value it handed to an origin. An id that is already gone is ignored.
        """
        dropped_nodes = {node.id for node in self.nodes if node.id in node_ids}
        dropped_cards = {card.id for card in self.cards if card.id in card_ids}
        cards: list[CanvasCard] = []
        for card in self.cards:
            if card.id in dropped_cards:
                continue
            source = card.source
            if (
                source is not None
                and source.kind == "output"
                and source.node_id in dropped_nodes
            ):
                card = card.model_copy(update={"source": None})
            cards.append(card)
        return self.with_changes(
            nodes=tuple(node for node in self.nodes if node.id not in dropped_nodes),
            edges=tuple(
                edge
                for edge in self.edges
                if edge.from_node not in dropped_nodes
                and edge.to_node not in dropped_nodes
            ),
            origins=tuple(
                origin for origin in self.origins if origin.to_node not in dropped_nodes
            ),
            cards=tuple(cards),
            bindings=tuple(
                binding
                for binding in self.bindings
                if binding.source_card_id not in dropped_cards
                and binding.target_card_id not in dropped_cards
            ),
            notes=tuple(note for note in self.notes if note.id not in note_ids),
            views=prune_views(
                self.views,
                cards=self.cards,
                removed_node_ids=dropped_nodes,
                removed_card_ids=dropped_cards,
            ),
        )

    def dissolve_graph(self, graph_id: str) -> "CanvasDocument":
        """Drop a frame and leave its members loose. Refused while it is called."""
        self._refuse_while_called(graph_id)
        members = self.members_of(graph_id)
        loose = self.assign_to_graph(
            None,
            node_ids={node.id for node in members.nodes},
            card_ids={card.id for card in members.cards},
            note_ids={note.id for note in members.notes},
        )
        return loose._without_frame(graph_id)

    def remove_graph(self, graph_id: str) -> "CanvasDocument":
        """Drop a frame with everything in it. Refused while it is called."""
        self._refuse_while_called(graph_id)
        members = self.members_of(graph_id)
        emptied = self.remove_items(
            node_ids={node.id for node in members.nodes},
            card_ids={card.id for card in members.cards},
            note_ids={note.id for note in members.notes},
        )
        return emptied._without_frame(graph_id)

    def _refuse_while_called(self, graph_id: str) -> None:
        callers = self.callers_of(graph_id)
        if callers:
            raise GraphHasCallersError(graph_id, callers)

    def _without_frame(self, graph_id: str) -> "CanvasDocument":
        return self.with_changes(
            graphs=tuple(graph for graph in self.graphs if graph.id != graph_id),
            views=prune_views(
                self.views, cards=self.cards, removed_graph_ids={graph_id}
            ),
        )


# ``grafy_testkit`` still annotates with this name.
ProjectDocument = CanvasDocument

__all__ = [
    "CALL_NODE_KIND",
    "CALL_NODE_OPERATOR_VERSION",
    "CANVAS_SCHEMA_VERSION",
    "CanvasDocument",
    "CanvasMemberKind",
    "DuplicateGraphError",
    "GraphCallCycleError",
    "GraphHasCallersError",
    "GraphMembers",
    "MissingCalleeError",
    "ProjectDocument",
    "ProjectDocumentError",
    "UnknownGraphError",
    "UnknownNodeError",
    "is_call_node",
]
