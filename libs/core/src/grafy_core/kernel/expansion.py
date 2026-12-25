"""Instance expansion: one target Graph, its calls inlined (ADR 0020, ADR 0040).

``expand_graph`` walks a target Graph of a :class:`ProjectDocument` and places
one :class:`ExpandedInstance` per non-call node of the target and, recursively,
of every callee Graph. A call node never becomes an instance. Its ports are the
callee's derived interface, and each one names the inner node that really owns
the port, however many calls lie between. An edge into or out of a call is
therefore rewritten to connect those inner nodes directly, and an origin held on
a call port moves to the inner node.

Nothing about a call enters an instance except its ``InstanceKey``, so two calls
of one Graph supplied with the same inputs produce equal instances, and equal
fingerprints, at the two call paths. That equality is what lets one computation
serve both calls.

A list input and an artifact type can be left open too. Their values sit on the
call node, as input plugs and type bindings, and are handed to the inner node
here because that is where the operator reads them.

An enabled connection onto a port the callee does not expose cannot be placed. It
is kept in ``ExpandedGraph.broken``, and ``broken_connections`` says whether what a
Run or call asks for depends on one.

The function is pure: it reads the document, mutates nothing, performs no I/O,
and raises :class:`ExpansionError` when the expanded instances form a cycle.
"""

import heapq
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal

from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.domain.graph_documents import (
    GraphArtifactTypeBinding,
    GraphNode,
    GraphOrigin,
)
from grafy_core.kernel.instances import (
    BrokenConnection,
    Connection,
    ExpandedGraph,
    ExpandedInstance,
    InstanceInput,
    InstanceKey,
    numbered_plug_id,
    with_numbered_plugs,
)
from grafy_core.kernel.interface import (
    GraphInterface,
    InterfacePort,
    PortResolver,
    PortSource,
    graph_interfaces,
)
from grafy_core.kernel.project import (
    CALL_NODE_KIND,
    GraphDefinition,
    ProjectDocument,
    ProjectDocumentError,
)


class ExpansionError(ProjectDocumentError):
    """A Graph cannot be expanded into instances a Run could schedule."""


def _describe(key: InstanceKey) -> str:
    """Name one instance in an error message."""
    call_path = "/".join(key.call_path) if key.call_path else "(root)"
    return f"instance node={key.node_id!r} graph={key.graph_id!r} call_path={call_path}"


def _is_call(node: GraphNode) -> bool:
    return node.kind == CALL_NODE_KIND


@dataclass
class _Pending:
    """One instance while its edges, origins and supplied facts are collected."""

    node: GraphNode
    refresh_generation: int
    connections: list[Connection] = field(default_factory=list[Connection])
    origins: list[GraphOrigin] = field(default_factory=list[GraphOrigin])
    #: Plug count per port, for a list a call node supplies.
    supplied_plugs: dict[str, int] = field(default_factory=dict[str, int])
    #: Types a call node binds, by the inner node's own variable name.
    supplied_types: dict[str, ArtifactTypeKey] = field(
        default_factory=dict[str, ArtifactTypeKey]
    )


@dataclass(frozen=True, slots=True)
class _Visit:
    """One occurrence of a Graph: the target, or a callee at one call path."""

    graph: GraphDefinition
    call_path: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class _OutputEnd:
    """The instance and port an edge really reads."""

    key: InstanceKey
    port: str


def source_key(
    source: PortSource,
    *,
    project_id: str,
    call_path: tuple[str, ...],
) -> InstanceKey:
    """The instance behind an exposed port of the Graph placed at ``call_path``."""
    return InstanceKey(
        project_id=project_id,
        graph_id=source.graph_id,
        call_path=(*call_path, *source.call_path),
        node_id=source.node_id,
    )


def _incoming_order(connection: Connection) -> tuple[str, str]:
    """Stable per-target order; ties keep the order the edges were read in."""
    return (connection.edge.to_port, connection.edge.to_plug or "")


def _visits(
    project: ProjectDocument,
    graph: GraphDefinition,
    call_path: tuple[str, ...],
    entered: tuple[str, ...],
) -> list[_Visit]:
    """This Graph and, under each call node in document order, its callees.

    Each call node occurrence opens exactly one deeper call path, so a Graph
    reached twice sits at two paths. ``entered`` holds the Graphs on the way
    here: a document already refuses a call cycle, and one built without
    validation stops here instead of descending forever.
    """
    if graph.id in entered:
        raise ExpansionError(
            f"Graph {graph.id!r} calls itself at call path {'/'.join(call_path)}"
        )
    visits = [_Visit(graph, call_path)]
    for node in graph.document.nodes:
        if _is_call(node):
            visits.extend(
                _visits(
                    project,
                    project.get_graph(node.operator_id),
                    (*call_path, node.id),
                    (*entered, graph.id),
                )
            )
    return visits


@dataclass(frozen=True, slots=True)
class _Wiring:
    """Moves what one Graph occurrence holds onto the instances it concerns."""

    project_id: str
    interfaces: Mapping[str, GraphInterface]
    pending: Mapping[InstanceKey, _Pending]
    broken: list[BrokenConnection] = field(default_factory=list[BrokenConnection])

    def wire(self, visit: _Visit) -> None:
        nodes = {node.id: node for node in visit.graph.document.nodes}
        self._wire_edges(visit, nodes)
        self._wire_origins(visit, nodes)

    def _wire_edges(self, visit: _Visit, nodes: Mapping[str, GraphNode]) -> None:
        for edge in visit.graph.document.edges:
            if not edge.enabled:
                continue
            reader = nodes[edge.to_node]
            source = self._output(visit, nodes[edge.from_node], edge.from_port)
            target = self._input(visit, reader, edge.to_port, edge.to_plug)
            if target is None:
                self._lost_input(visit, reader, edge.to_port)
                continue
            if source is None:
                self.broken.append(
                    BrokenConnection(
                        call=self._node_key(visit, nodes[edge.from_node]),
                        callee_id=nodes[edge.from_node].operator_id,
                        direction="output",
                        port=edge.from_port,
                        target=self._node_key(visit, reader),
                        slot=target,
                    )
                )
                continue
            self.pending[target.key].connections.append(
                Connection(
                    source=source.key,
                    edge=edge.model_copy(
                        update={
                            "from_port": source.port,
                            "to_port": target.port,
                            "to_plug": target.plug,
                        }
                    ),
                )
            )

    def _wire_origins(self, visit: _Visit, nodes: Mapping[str, GraphNode]) -> None:
        for origin in visit.graph.document.origins:
            target = self._input(
                visit, nodes[origin.to_node], origin.to_port, origin.to_plug
            )
            if target is None:
                self._lost_input(visit, nodes[origin.to_node], origin.to_port)
                continue
            self.pending[target.key].origins.append(
                origin.model_copy(
                    update={
                        "to_node": target.key.node_id,
                        "to_port": target.port,
                        "to_plug": target.plug,
                    }
                )
            )

    def _lost_input(self, visit: _Visit, call: GraphNode, port: str) -> None:
        key = self._node_key(visit, call)
        self.broken.append(
            BrokenConnection(
                call=key,
                callee_id=call.operator_id,
                direction="input",
                port=port,
                target=key,
                slot=None,
            )
        )

    def _output(self, visit: _Visit, node: GraphNode, port: str) -> _OutputEnd | None:
        if not _is_call(node):
            return _OutputEnd(self._node_key(visit, node), port)
        exposed = self.interfaces[node.operator_id].output(port)
        if exposed is None:
            return None
        return _OutputEnd(self._exposed_key(visit, node, exposed), exposed.source.port)

    def _input(
        self,
        visit: _Visit,
        node: GraphNode,
        port: str,
        plug: str | None,
    ) -> InstanceInput | None:
        """Where a value aimed at ``port`` lands.

        A call node that feeds a list port also hands over its plugs for it, so the
        inner node reads the caller's list and not the empty one it was saved with.
        """
        if not _is_call(node):
            return InstanceInput(self._node_key(visit, node), port, plug)
        exposed = self.interfaces[node.operator_id].input(port)
        if exposed is None:
            return None
        key = self._exposed_key(visit, node, exposed)
        inner_port = exposed.source.port
        if not exposed.contract.instance_plugs:
            return InstanceInput(key, inner_port, None)
        supplied = [item.id for item in node.input_plugs if item.port == port]
        self.pending[key].supplied_plugs[inner_port] = len(supplied)
        inner_plug = (
            None
            if plug is None
            else numbered_plug_id(inner_port, supplied.index(plug) + 1)
        )
        return InstanceInput(key, inner_port, inner_plug)

    def _node_key(self, visit: _Visit, node: GraphNode) -> InstanceKey:
        return InstanceKey(self.project_id, visit.graph.id, visit.call_path, node.id)

    def _exposed_key(
        self,
        visit: _Visit,
        call: GraphNode,
        exposed: InterfacePort,
    ) -> InstanceKey:
        return source_key(
            exposed.source,
            project_id=self.project_id,
            call_path=(*visit.call_path, call.id),
        )

    def bind_types(self, visit: _Visit, ports: PortResolver) -> None:
        """Hand the types each call node binds to the inner nodes that lack them.

        A bound variable is no longer part of the callee's interface, so a binding
        left over from before the inner node was bound matches nothing here.
        """
        for node in visit.graph.document.nodes:
            if not _is_call(node) or not node.artifact_type_bindings:
                continue
            bindings = node.artifact_type_binding_map()
            interface = self.interfaces[node.operator_id]
            for direction in ("input", "output"):
                exposed_ports = (
                    interface.inputs if direction == "input" else interface.outputs
                )
                for exposed in exposed_ports:
                    exposed_variable = exposed.contract.artifact_type_variable
                    if exposed_variable is None or exposed_variable not in bindings:
                        continue
                    inner = self.pending[self._exposed_key(visit, node, exposed)]
                    variable = _declared_variable(
                        inner.node, direction, exposed.source.port, ports
                    )
                    if variable is not None:
                        inner.supplied_types[variable] = bindings[exposed_variable]

    def calls(
        self, visits: Sequence[_Visit]
    ) -> dict[InstanceKey, tuple[InstanceKey, ...]]:
        """Each placed call node with the instances behind its artifact outputs."""
        calls: dict[InstanceKey, tuple[InstanceKey, ...]] = {}
        for visit in visits:
            for node in visit.graph.document.nodes:
                if not _is_call(node):
                    continue
                behind = dict.fromkeys(
                    self._exposed_key(visit, node, exposed)
                    for exposed in self.interfaces[node.operator_id].outputs
                    if exposed.contract.kind == "artifact"
                )
                calls[self._node_key(visit, node)] = tuple(behind)
        return calls


def _declared_variable(
    node: GraphNode,
    direction: Literal["input", "output"],
    port_name: str,
    ports: PortResolver,
) -> str | None:
    """The unbound variable of one port under the operator's own name for it.

    An operator may use one name for an input and an output of different types.
    """
    resolved = ports.ports_of(node)
    if resolved is None:
        return None
    for port in resolved.inputs if direction == "input" else resolved.outputs:
        if port.name == port_name:
            return port.artifact_type_variable
    return None


def _supplied_node(item: _Pending) -> GraphNode:
    """The node with the plugs and type bindings its callers supply."""
    node = item.node
    for port, count in item.supplied_plugs.items():
        node = with_numbered_plugs(node, port, count)
    if not item.supplied_types:
        return node
    return node.model_copy(
        update={
            "artifact_type_bindings": (
                *node.artifact_type_bindings,
                *(
                    GraphArtifactTypeBinding(
                        variable=variable,
                        artifact_type=item.supplied_types[variable],
                    )
                    for variable in sorted(item.supplied_types)
                ),
            )
        }
    )


def _topological_order(
    instances: Mapping[InstanceKey, ExpandedInstance],
) -> tuple[InstanceKey, ...]:
    """Kahn's algorithm with a heap keyed on ``InstanceKey.sort_key``.

    A heap rather than a set makes the order a property of the graph, not of
    insertion or iteration luck. Instances left over at the end sit in, or
    downstream of, a cycle; one cycle is named in the raised error.
    """
    predecessors = {
        key: {connection.source for connection in instance.connections}
        for key, instance in instances.items()
    }
    successors: dict[InstanceKey, list[InstanceKey]] = {key: [] for key in instances}
    for key, sources in predecessors.items():
        for source in sources:
            successors[source].append(key)

    by_sort_key = {key.sort_key: key for key in instances}
    ready = [key.sort_key for key, sources in predecessors.items() if not sources]
    heapq.heapify(ready)
    remaining = {key: set(sources) for key, sources in predecessors.items()}
    order: list[InstanceKey] = []
    while ready:
        key = by_sort_key[heapq.heappop(ready)]
        order.append(key)
        for successor in successors[key]:
            remaining[successor].discard(key)
            if not remaining[successor]:
                heapq.heappush(ready, successor.sort_key)

    if len(order) != len(instances):
        raise ExpansionError(
            "Expanded graph holds a dependency cycle: "
            + " -> ".join(_describe(key) for key in _one_cycle(order, instances))
        )
    return tuple(order)


def _one_cycle(
    order: list[InstanceKey],
    instances: Mapping[InstanceKey, ExpandedInstance],
) -> tuple[InstanceKey, ...]:
    """One dependency cycle among the unplaced instances, deterministically."""
    unplaced = [key for key in instances if key not in set(order)]
    unplaced.sort(key=lambda key: key.sort_key)
    outside = set(unplaced)
    start = unplaced[0]
    path: list[InstanceKey] = []
    seen: dict[InstanceKey, int] = {}
    current = start
    while current not in seen:
        seen[current] = len(path)
        path.append(current)
        feeders = sorted(
            (
                connection.source
                for connection in instances[current].connections
                if connection.source in outside
            ),
            key=lambda key: key.sort_key,
        )
        current = feeders[0]
    return tuple(path[seen[current] :])


def expand_graph(
    project: ProjectDocument,
    graph_id: str,
    *,
    project_id: str,
    ports: PortResolver | None = None,
) -> ExpandedGraph:
    """Expand one target Graph into every instance it runs, call nodes inlined.

    ``graph_id`` names the target; :class:`UnknownGraphError` is raised when
    the Project holds no such Graph. ``project_id`` labels every produced
    :class:`InstanceKey`: the document is identity-free, so the caller states
    where it lives. ``ports`` reads the operators' ports. Only a Graph that
    reaches no call node can do without it.
    """
    visits = _visits(project, project.get_graph(graph_id), (), ())
    interfaces: Mapping[str, GraphInterface] = {}
    if len(visits) > 1:
        if ports is None:
            raise ExpansionError(
                "expanding a Graph with call nodes needs a port resolver"
            )
        interfaces = graph_interfaces(
            project, (visit.graph.id for visit in visits), ports
        )

    pending = {
        InstanceKey(project_id, visit.graph.id, visit.call_path, node.id): _Pending(
            node=node,
            refresh_generation=visit.graph.refresh_generations.get(node.id, 0),
        )
        for visit in visits
        for node in visit.graph.document.nodes
        if not _is_call(node)
    }
    wiring = _Wiring(project_id=project_id, interfaces=interfaces, pending=pending)
    for visit in visits:
        wiring.wire(visit)
        if ports is not None:
            wiring.bind_types(visit, ports)

    draft = {
        key: ExpandedInstance(
            key=key,
            node=_supplied_node(item),
            connections=tuple(sorted(item.connections, key=_incoming_order)),
            origins=tuple(item.origins),
            refresh_generation=item.refresh_generation,
        )
        for key, item in pending.items()
    }
    order = _topological_order(draft)
    return ExpandedGraph(
        project_id=project_id,
        graph_id=graph_id,
        instances={key: draft[key] for key in order},
        order=order,
        calls=wiring.calls(visits),
        broken=tuple(wiring.broken),
    )


def upstream_closure(
    graph: ExpandedGraph, targets: Iterable[InstanceKey]
) -> set[InstanceKey]:
    """``targets`` and every instance they read, directly or not."""
    reached: set[InstanceKey] = set()
    frontier = list(targets)
    while frontier:
        key = frontier.pop()
        if key in reached:
            continue
        reached.add(key)
        frontier.extend(
            connection.source for connection in graph.instances[key].connections
        )
    return reached


def broken_connections(
    graph: ExpandedGraph, targets: Iterable[InstanceKey]
) -> tuple[BrokenConnection, ...]:
    """The broken connections that ``targets`` depend on, in document order.

    A target is an instance or a placed call node. A call node that lost a value
    taints everything inside it: which inner step the value was for can no longer
    be told.
    """
    if not graph.broken:
        return ()
    asked = list(targets)
    instances = [key for target in asked for key in graph.calls.get(target, (target,))]
    reached = {*asked, *upstream_closure(graph, instances)}
    return tuple(
        broken
        for broken in graph.broken
        if any(_is_at_or_inside(key, broken.target) for key in reached)
    )


def _is_at_or_inside(key: InstanceKey, node: InstanceKey) -> bool:
    """Whether ``key`` is ``node`` or was placed by it, when ``node`` is a call."""
    inside = (*node.call_path, node.node_id)
    return key == node or key.call_path[: len(inside)] == inside


__all__ = [
    "ExpansionError",
    "broken_connections",
    "expand_graph",
    "source_key",
    "upstream_closure",
]
