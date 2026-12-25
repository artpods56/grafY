"""The Project document: named Graphs and the calls between them (ADR 0020).

A **Project** is the collaborative document. It holds **Graphs**, each a set of
nodes, edges and canvas layout. A **call node** places a sibling Graph as a node.
Every Graph can be called, because its ports are derived from what its own nodes
leave open (ADR 0040). A definition alone does not know what ports its operators
have, so that derivation lives in ``grafy_core.kernel.interface``, which imports
this module and never the other way round.

The call relation must be acyclic and a Graph with callers cannot be removed. An
edit that changes a Graph's ports is never rejected on behalf of its callers.

The document is a value: every mutation returns a new one, so a command is a
pure function of the previous checkpoint.

Nodes and edges use the Graph value types in
``grafy_core.domain.graph_documents``.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from types import MappingProxyType
from typing import Annotated, Self

from pydantic import (
    Field,
    StringConstraints,
    field_serializer,
    field_validator,
    model_validator,
)

from grafy_core.domain.graph_documents import (
    GraphIdentifier,
    GraphDocument,
    GraphNode,
    GraphValue,
)

#: The ``GraphNode.kind`` of a node that calls a sibling Graph.
CALL_NODE_KIND = "call"
#: The only operator version a call node may name; it is the callee Graph itself.
CALL_NODE_OPERATOR_VERSION = 1

GRAPH_NAME_MAX_LENGTH = 160

#: Operators that declared a Graph's ports by hand before ADR 0040.
_REMOVED_OPERATOR_IDS: frozenset[str] = frozenset({"graph.input", "graph.output"})

GraphName = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=GRAPH_NAME_MAX_LENGTH
    ),
]
RefreshGeneration = Annotated[int, Field(ge=0)]


@dataclass(frozen=True, slots=True)
class CallSite:
    """One call node: the Graph it sits in and the node itself."""

    graph_id: str
    node_id: str


class ProjectDocumentError(ValueError):
    """A Project document rule was broken."""


class GraphCallCycleError(ProjectDocumentError):
    """The call relation would no longer be acyclic."""


class MissingCalleeError(ProjectDocumentError):
    """A call node names a Graph this Project does not hold."""


class GraphHasCallersError(ProjectDocumentError):
    """A Graph still called by other Graphs cannot be removed.

    The way back from an accepted change is checkpoint restore, so removal is
    refused rather than repaired: the caller has to drop its call node first.
    """

    def __init__(self, graph_id: str, callers: Sequence[CallSite]) -> None:
        self.graph_id = graph_id
        self.callers: tuple[CallSite, ...] = tuple(callers)
        named = ", ".join(f"{site.graph_id}/{site.node_id}" for site in self.callers)
        super().__init__(
            f"Graph {graph_id!r} is still called by: {named}; remove those call "
            "nodes first"
        )


class DuplicateGraphError(ProjectDocumentError):
    """A Graph id or name was already taken in this Project."""


class UnknownGraphError(ProjectDocumentError, KeyError):
    """No Graph in this Project carries that id."""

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


def _freeze_generations(value: Mapping[str, int]) -> Mapping[str, int]:
    return MappingProxyType(dict(value))


def _thaw_generations(value: Mapping[str, int]) -> dict[str, int]:
    return dict(value)


def _is_call(node: GraphNode) -> bool:
    return node.kind == CALL_NODE_KIND


class GraphDefinition(GraphValue):
    """One Graph of a Project: its nodes, its connections, its layout.

    A call node is a ``GraphNode`` with ``kind == "call"``, ``operator_id``
    set to the callee Graph's id and ``operator_version == 1``. Any other Graph
    of the Project may call this one: its inputs and outputs are the ports its
    nodes leave open.
    """

    id: GraphIdentifier
    name: GraphName
    document: GraphDocument
    refresh_generations: Mapping[str, RefreshGeneration] = Field(default_factory=dict)

    @field_validator("refresh_generations")
    @classmethod
    def freeze_refresh_generations(
        cls,
        value: Mapping[str, int],
    ) -> Mapping[str, int]:
        return _freeze_generations(value)

    @field_serializer("refresh_generations")
    def serialize_refresh_generations(self, value: Mapping[str, int]) -> dict[str, int]:
        return _thaw_generations(value)

    @model_validator(mode="after")
    def validate_graph(self) -> Self:
        known_nodes = {node.id for node in self.document.nodes}
        for node_id in sorted(self.refresh_generations):
            if node_id not in known_nodes:
                raise ValueError(
                    f"Graph {self.id} refresh generation names unknown node {node_id}"
                )
        for node in self.document.nodes:
            if node.operator_id in _REMOVED_OPERATOR_IDS:
                raise ValueError(
                    f"Graph {self.id} node {node.id} uses {node.operator_id}, which "
                    "no longer exists. A Graph's inputs and outputs are the ports "
                    "its steps leave open (ADR 0040)."
                )
        return self


def _callees(graphs: Sequence[GraphDefinition]) -> dict[str, tuple[str, ...]]:
    """The call relation: each Graph id to the distinct sibling ids it calls."""
    edges: dict[str, set[str]] = {graph.id: set() for graph in graphs}
    for graph in graphs:
        for node in graph.document.nodes:
            if _is_call(node) and node.operator_id in edges:
                edges[graph.id].add(node.operator_id)
    return {graph_id: tuple(sorted(called)) for graph_id, called in edges.items()}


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


def _check_project(graphs: Sequence[GraphDefinition]) -> None:
    """Project rules every document must satisfy, raising the specific errors.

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

    for graph in graphs:
        for node in graph.document.nodes:
            if not _is_call(node):
                continue
            if node.operator_version != CALL_NODE_OPERATOR_VERSION:
                raise ProjectDocumentError(
                    f"Graph {graph.id} call node {node.id} must use "
                    f"operator_version {CALL_NODE_OPERATOR_VERSION}"
                )
            if node.operator_id not in ids:
                raise MissingCalleeError(
                    f"Graph {graph.id} node {node.id} calls unknown graph "
                    f"{node.operator_id!r}"
                )

    cycle = _find_call_cycle(_callees(graphs))
    if cycle is not None:
        raise GraphCallCycleError("Graph call cycle: " + " -> ".join(cycle))


class ProjectDocument(GraphValue):
    """The document of a Project: its Graphs and the calls between them."""

    graphs: tuple[GraphDefinition, ...] = ()

    @model_validator(mode="after")
    def validate_project(self) -> Self:
        _check_project(self.graphs)
        return self

    def get_graph(self, graph_id: str) -> GraphDefinition:
        for graph in self.graphs:
            if graph.id == graph_id:
                return graph
        raise UnknownGraphError(f"Project has no graph {graph_id!r}")

    def callers_of(self, graph_id: str) -> tuple[CallSite, ...]:
        """Every call node placing this Graph, ordered by graph then node."""
        self.get_graph(graph_id)
        callers = [
            CallSite(graph_id=graph.id, node_id=node.id)
            for graph in self.graphs
            for node in graph.document.nodes
            if _is_call(node) and node.operator_id == graph_id
        ]
        return tuple(sorted(callers, key=lambda site: (site.graph_id, site.node_id)))

    def callees_of(self, graph_id: str) -> tuple[str, ...]:
        """The distinct Graphs this Graph calls, sorted."""
        self.get_graph(graph_id)
        return tuple(sorted(_callees(self.graphs)[graph_id]))

    def add_graph(self, graph: GraphDefinition) -> "ProjectDocument":
        return self._rebuild((*self.graphs, graph))

    def rename_graph(self, graph_id: str, name: str) -> "ProjectDocument":
        graph = self.get_graph(graph_id)
        replacement = GraphDefinition(
            id=graph.id,
            name=_graph_name(name),
            document=graph.document,
            refresh_generations=graph.refresh_generations,
        )
        return self._rebuild(
            tuple(
                replacement if existing.id == graph_id else existing
                for existing in self.graphs
            )
        )

    def replace_graph_document(
        self,
        graph_id: str,
        document: GraphDocument,
    ) -> "ProjectDocument":
        """Swap one Graph's document, dropping generations for nodes it removed."""
        self.get_graph(graph_id)
        known_nodes = {node.id for node in document.nodes}
        return self._rebuild(
            tuple(
                GraphDefinition(
                    id=existing.id,
                    name=existing.name,
                    document=document,
                    refresh_generations={
                        node_id: generation
                        for node_id, generation in existing.refresh_generations.items()
                        if node_id in known_nodes
                    },
                )
                if existing.id == graph_id
                else existing
                for existing in self.graphs
            )
        )

    def set_refresh_generation(
        self,
        graph_id: str,
        node_id: str,
        generation: int,
    ) -> "ProjectDocument":
        graph = self.get_graph(graph_id)
        if isinstance(generation, bool):
            raise ProjectDocumentError(
                f"Refresh generation must be an integer, got {generation!r}"
            )
        if generation < 0:
            raise ProjectDocumentError(
                f"Refresh generation must not be negative, got {generation}"
            )
        if node_id not in {node.id for node in graph.document.nodes}:
            raise ProjectDocumentError(
                f"Graph {graph_id} has no node {node_id!r} to refresh"
            )
        return self._rebuild(
            tuple(
                GraphDefinition(
                    id=existing.id,
                    name=existing.name,
                    document=existing.document,
                    refresh_generations={
                        **existing.refresh_generations,
                        node_id: generation,
                    },
                )
                if existing.id == graph_id
                else existing
                for existing in self.graphs
            )
        )

    def remove_graph(self, graph_id: str) -> "ProjectDocument":
        """Drop a Graph. Refused while another Graph still calls it."""
        graph = self.get_graph(graph_id)
        callers = self.callers_of(graph.id)
        if callers:
            raise GraphHasCallersError(graph.id, callers)
        survivors: list[GraphDefinition] = []
        for existing in self.graphs:
            if existing.id == graph_id:
                continue
            document = existing.document
            presentation = document.presentation.prune_for_removed_graph(graph_id)
            if presentation is not document.presentation:
                document = document.model_copy(update={"presentation": presentation})
                existing = existing.model_copy(update={"document": document})
            survivors.append(existing)
        return self._rebuild(survivors)

    def _rebuild(self, graphs: Sequence[GraphDefinition]) -> "ProjectDocument":
        """Validate the rules callers can be told about, then build the value."""
        replacement = tuple(graphs)
        _check_project(replacement)
        return ProjectDocument(graphs=replacement)


__all__ = [
    "CALL_NODE_KIND",
    "CALL_NODE_OPERATOR_VERSION",
    "CallSite",
    "DuplicateGraphError",
    "GraphCallCycleError",
    "GraphDefinition",
    "GraphHasCallersError",
    "MissingCalleeError",
    "ProjectDocument",
    "ProjectDocumentError",
    "UnknownGraphError",
]
