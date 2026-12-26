"""Instance expansion: the canvas, its calls inlined (ADR 0020, 0040, 0041).

``expand_canvas`` places one :class:`ExpandedInstance` per step of a
:class:`CanvasDocument` where it stands, and one more for every call node that
reaches it. A call node never becomes an instance. Its ports are the callee's derived
interface, and each one names the inner node that really owns the port, however many
calls lie between. An edge into or out of a call is therefore rewritten to connect
those inner nodes directly, and an origin held on a call port moves to the inner node.

On the canvas a step reads everything wired to it. Inside a call it reads only what
belongs to its Graph: the wires between its members and its constants. An engine wired
in from outside is the exception, and every call reads the one instance of it that
stands on the canvas.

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

The functions are pure: they read the document, mutate nothing, perform no I/O, and
raise :class:`ExpansionError` when the instances form a cycle or a call node runs a
Graph that cannot be called. A tolerant expansion places everything else instead and
names what it left out.
"""

import heapq
from collections import deque
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal

from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.domain.graph_documents import (
    CanvasEdge,
    CanvasNode,
    CanvasOrigin,
    GraphArtifactTypeBinding,
    GraphPoint,
)
from grafy_core.kernel.instances import (
    BrokenConnection,
    Connection,
    ExpandedGraph,
    ExpandedInstance,
    InstanceInput,
    InstanceKey,
    UninvocableCall,
    numbered_plug_id,
    with_numbered_plugs,
)
from grafy_core.kernel.interface import (
    CallabilityIssue,
    CanvasInterfaces,
    GraphInterface,
    InterfacePort,
    PortResolver,
    PortSource,
)
from grafy_core.kernel.project import (
    CanvasDocument,
    ProjectDocumentError,
    is_call_node,
)

#: The call node that ``expand_graph_call`` makes up. No canvas holds it.
LIVE_CALL_ID = "__live_call__"


class ExpansionError(ProjectDocumentError):
    """A Graph cannot be expanded into instances a Run could schedule."""


class UninvocableGraphError(ExpansionError):
    """A Graph was called that cannot run as one step."""

    def __init__(self, graph_id: str, issues: Sequence[CallabilityIssue]) -> None:
        self.graph_id = graph_id
        self.issues = tuple(issues)
        reasons = "; ".join(
            f"{issue.reason} ({issue.node_id}"
            + (")" if issue.port is None else f".{issue.port})")
            for issue in self.issues
        )
        super().__init__(f"Graph {graph_id!r} cannot be called: {reasons}")


def _describe(key: InstanceKey) -> str:
    """Name one instance in an error message."""
    call_path = "/".join(key.call_path) if key.call_path else "(root)"
    return f"instance node={key.node_id!r} call_path={call_path}"


@dataclass
class _Pending:
    """One instance while its edges, origins and supplied facts are collected."""

    node: CanvasNode
    connections: list[Connection] = field(default_factory=list[Connection])
    origins: list[CanvasOrigin] = field(default_factory=list[CanvasOrigin])
    #: Plug count per port, for a list a call node supplies.
    supplied_plugs: dict[str, int] = field(default_factory=dict[str, int])
    #: Types a call node binds, by the inner node's own variable name.
    supplied_types: dict[str, ArtifactTypeKey] = field(
        default_factory=dict[str, ArtifactTypeKey]
    )


@dataclass(frozen=True, slots=True)
class _Visit:
    """Steps placed together: those on the canvas, or a callee at one call path.

    ``shared_edges`` bring in engines that stand on the canvas.
    """

    call_path: tuple[str, ...]
    nodes: Mapping[str, CanvasNode]
    edges: tuple[CanvasEdge, ...] = ()
    origins: tuple[CanvasOrigin, ...] = ()
    shared_edges: tuple[CanvasEdge, ...] = ()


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
        call_path=(*call_path, *source.call_path),
        node_id=source.node_id,
    )


def _incoming_order(connection: Connection) -> tuple[str, str]:
    """Stable per-target order; ties keep the order the edges were read in."""
    return (connection.edge.to_port, connection.edge.to_plug or "")


@dataclass
class _Expansion:
    """Places steps, wires them, and keeps what it could not place."""

    canvas: CanvasDocument
    project_id: str
    ports: PortResolver | None
    tolerant: bool = False

    def __post_init__(self) -> None:
        self.canvas_nodes = {node.id: node for node in self.canvas.nodes}
        self.interfaces = (
            None if self.ports is None else CanvasInterfaces(self.canvas, self.ports)
        )
        self.visits: list[_Visit] = []
        self.pending: dict[InstanceKey, _Pending] = {}
        self.broken: list[BrokenConnection] = []
        self.uninvocable: dict[InstanceKey, UninvocableCall] = {}

    # --- What to place ------------------------------------------------------------

    def place_canvas(self, node_ids: Collection[str] | None = None) -> None:
        """Place the steps on the canvas, or only these, with everything they feed on."""
        nodes = self.canvas_nodes
        if node_ids is not None:
            nodes = {node.id: node for node in self.canvas.nodes if node.id in node_ids}
        visit = _Visit(
            call_path=(),
            nodes=nodes,
            edges=tuple(
                edge
                for edge in self.canvas.edges
                if edge.enabled and edge.to_node in nodes
            ),
            origins=tuple(
                origin for origin in self.canvas.origins if origin.to_node in nodes
            ),
        )
        self.place(visit)

    def place(self, visit: _Visit) -> None:
        """Place these steps and, under each call node in document order, its callee.

        Each call node occurrence opens exactly one deeper call path, so a Graph
        reached twice sits at two paths.
        """
        self.visits.append(visit)
        for node in visit.nodes.values():
            if not is_call_node(node):
                self.pending[self._node_key(visit, node)] = _Pending(node)
                continue
            callee_id = node.operator_id
            issues = self._known_interfaces().issues(callee_id)
            if not issues:
                self.place_call(callee_id, (*visit.call_path, node.id))
                continue
            if not self.tolerant:
                raise UninvocableGraphError(callee_id, issues)
            key = self._node_key(visit, node)
            self.uninvocable[key] = UninvocableCall(key, callee_id, issues)

    def place_call(self, graph_id: str, call_path: tuple[str, ...]) -> None:
        interior = self._known_interfaces().interior(graph_id)
        self.place(
            _Visit(
                call_path=call_path,
                nodes={node.id: node for node in interior.nodes},
                edges=interior.edges,
                origins=interior.constants,
                shared_edges=interior.service_edges,
            )
        )

    def upstream_nodes(self, node_ids: Iterable[str]) -> set[str]:
        """These steps on the canvas and every step there that they need.

        A call needs what is wired to it, and the engines its Graph borrows.
        """
        sources: dict[str, list[str]] = {}
        for edge in self.canvas.edges:
            if edge.enabled:
                sources.setdefault(edge.to_node, []).append(edge.from_node)
        reached: set[str] = set()
        frontier = deque(node_ids)
        while frontier:
            node_id = frontier.popleft()
            node = self.canvas_nodes.get(node_id)
            if node is None or node_id in reached:
                continue
            reached.add(node_id)
            frontier.extend(sources.get(node_id, ()))
            if is_call_node(node):
                frontier.extend(self.borrowed_engines(node.operator_id))
        return reached

    def borrowed_engines(self, graph_id: str) -> set[str]:
        """The steps outside that give this Graph, or one it calls, an engine."""
        interior = self._known_interfaces().interior(graph_id)
        engines = {edge.from_node for edge in interior.service_edges}
        for node in interior.nodes:
            if is_call_node(node):
                engines |= self.borrowed_engines(node.operator_id)
        return engines

    # --- Wiring -------------------------------------------------------------------

    def wire(self) -> None:
        canvas_visit = self.visits[0]
        for visit in self.visits:
            for edge in visit.edges:
                self._wire_edge(edge, visit, visit)
            for edge in visit.shared_edges:
                self._wire_edge(edge, canvas_visit, visit)
            for origin in visit.origins:
                self._wire_origin(origin, visit)
            self._bind_types(visit)

    def _wire_edge(self, edge: CanvasEdge, sources: _Visit, readers: _Visit) -> None:
        provider = sources.nodes[edge.from_node]
        reader = readers.nodes[edge.to_node]
        if self._node_key(readers, reader) in self.uninvocable:
            return
        source = self._output(sources, provider, edge.from_port)
        target = self._input(readers, reader, edge.to_port, edge.to_plug)
        if target is None:
            self._lost_input(readers, reader, edge.to_port)
            return
        if source is None:
            self.broken.append(
                BrokenConnection(
                    call=self._node_key(sources, provider),
                    callee_id=provider.operator_id,
                    direction="output",
                    port=edge.from_port,
                    target=self._node_key(readers, reader),
                    slot=target,
                )
            )
            return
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

    def _wire_origin(self, origin: CanvasOrigin, visit: _Visit) -> None:
        reader = visit.nodes[origin.to_node]
        if self._node_key(visit, reader) in self.uninvocable:
            return
        target = self._input(visit, reader, origin.to_port, origin.to_plug)
        if target is None:
            self._lost_input(visit, reader, origin.to_port)
            return
        self.pending[target.key].origins.append(
            origin.model_copy(
                update={
                    "to_node": target.key.node_id,
                    "to_port": target.port,
                    "to_plug": target.plug,
                }
            )
        )

    def _lost_input(self, visit: _Visit, call: CanvasNode, port: str) -> None:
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

    def _output(self, visit: _Visit, node: CanvasNode, port: str) -> _OutputEnd | None:
        if not is_call_node(node):
            return _OutputEnd(self._node_key(visit, node), port)
        if self._node_key(visit, node) in self.uninvocable:
            return None
        exposed = self._interface(node).output(port)
        if exposed is None:
            return None
        return _OutputEnd(self._exposed_key(visit, node, exposed), exposed.source.port)

    def _input(
        self,
        visit: _Visit,
        node: CanvasNode,
        port: str,
        plug: str | None,
    ) -> InstanceInput | None:
        """Where a value aimed at ``port`` lands.

        A call node that feeds a list port also hands over its plugs for it, so the
        inner node reads the caller's list and not the one it has on the canvas.
        """
        if not is_call_node(node):
            return InstanceInput(self._node_key(visit, node), port, plug)
        exposed = self._interface(node).input(port)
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

    def _bind_types(self, visit: _Visit) -> None:
        """Hand the types each call node binds to the inner nodes that lack them.

        A bound variable is no longer part of the callee's interface, so a binding
        left over from before the inner node was bound matches nothing here.
        """
        for node in visit.nodes.values():
            if not is_call_node(node) or not node.artifact_type_bindings:
                continue
            if self._node_key(visit, node) in self.uninvocable:
                continue
            bindings = node.artifact_type_binding_map()
            interface = self._interface(node)
            for direction in ("input", "output"):
                exposed_ports = (
                    interface.inputs if direction == "input" else interface.outputs
                )
                for exposed in exposed_ports:
                    exposed_variable = exposed.contract.artifact_type_variable
                    if exposed_variable is None or exposed_variable not in bindings:
                        continue
                    inner = self.pending[self._exposed_key(visit, node, exposed)]
                    variable = self._declared_variable(
                        inner.node, direction, exposed.source.port
                    )
                    if variable is not None:
                        inner.supplied_types[variable] = bindings[exposed_variable]

    def _declared_variable(
        self,
        node: CanvasNode,
        direction: Literal["input", "output"],
        port_name: str,
    ) -> str | None:
        """The unbound variable of one port under the operator's own name for it.

        An operator may use one name for an input and an output of different types.
        """
        resolved = None if self.ports is None else self.ports.ports_of(node)
        if resolved is None:
            return None
        for port in resolved.inputs if direction == "input" else resolved.outputs:
            if port.name == port_name:
                return port.artifact_type_variable
        return None

    # --- The result ---------------------------------------------------------------

    def result(self) -> ExpandedGraph:
        self.wire()
        draft = {
            key: ExpandedInstance(
                key=key,
                node=_supplied_node(item),
                connections=tuple(sorted(item.connections, key=_incoming_order)),
                origins=tuple(item.origins),
                refresh_generation=item.node.refresh_generation,
            )
            for key, item in self.pending.items()
        }
        order = _topological_order(draft)
        placed = set(order)
        cyclic = [key for key in draft if key not in placed]
        if cyclic and not self.tolerant:
            raise ExpansionError(
                "Expanded graph holds a dependency cycle: "
                + " -> ".join(_describe(key) for key in _one_cycle(cyclic, draft))
            )
        calls: dict[InstanceKey, tuple[InstanceKey, ...]] = {}
        for call, behind in self._calls().items():
            if placed.issuperset(behind):
                calls[call] = behind
            else:
                cyclic.append(call)
        return ExpandedGraph(
            project_id=self.project_id,
            instances={key: draft[key] for key in order},
            order=order,
            calls=calls,
            broken=tuple(self.broken),
            uninvocable=tuple(self.uninvocable.values()),
            cyclic=tuple(cyclic),
        )

    def _calls(self) -> dict[InstanceKey, tuple[InstanceKey, ...]]:
        """Each placed call node with the instances behind its artifact outputs."""
        calls: dict[InstanceKey, tuple[InstanceKey, ...]] = {}
        for visit in self.visits:
            for node in visit.nodes.values():
                key = self._node_key(visit, node)
                if not is_call_node(node) or key in self.uninvocable:
                    continue
                behind = dict.fromkeys(
                    self._exposed_key(visit, node, exposed)
                    for exposed in self._interface(node).outputs
                    if exposed.contract.kind == "artifact"
                )
                calls[key] = tuple(behind)
        return calls

    # --- Addresses ----------------------------------------------------------------

    def _known_interfaces(self) -> CanvasInterfaces:
        if self.interfaces is None:
            raise ExpansionError("expanding a call node needs a port resolver")
        return self.interfaces

    def _interface(self, call: CanvasNode) -> GraphInterface:
        return self._known_interfaces().interface(call.operator_id)

    def _node_key(self, visit: _Visit, node: CanvasNode) -> InstanceKey:
        return InstanceKey(self.project_id, visit.call_path, node.id)

    def _exposed_key(
        self,
        visit: _Visit,
        call: CanvasNode,
        exposed: InterfacePort,
    ) -> InstanceKey:
        return source_key(
            exposed.source,
            project_id=self.project_id,
            call_path=(*visit.call_path, call.id),
        )


def _supplied_node(item: _Pending) -> CanvasNode:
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
    insertion or iteration luck. Instances in, or downstream of, a cycle are left out.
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

    return tuple(order)


def _one_cycle(
    unplaced: Sequence[InstanceKey],
    instances: Mapping[InstanceKey, ExpandedInstance],
) -> tuple[InstanceKey, ...]:
    """One dependency cycle among the unplaced instances, deterministically."""
    outside = set(unplaced)
    path: list[InstanceKey] = []
    seen: dict[InstanceKey, int] = {}
    current = min(unplaced, key=lambda key: key.sort_key)
    while current not in seen:
        seen[current] = len(path)
        path.append(current)
        current = min(
            (
                connection.source
                for connection in instances[current].connections
                if connection.source in outside
            ),
            key=lambda key: key.sort_key,
        )
    return tuple(path[seen[current] :])


def expand_canvas(
    canvas: CanvasDocument,
    *,
    project_id: str,
    ports: PortResolver | None = None,
    targets: Iterable[InstanceKey] | None = None,
    tolerant: bool = False,
) -> ExpandedGraph:
    """Expand the canvas into every instance it runs, call nodes inlined.

    ``project_id`` labels every produced :class:`InstanceKey`: the document is
    identity-free, so the caller states where it lives. ``ports`` reads the
    operators' ports. Only a canvas without call nodes can do without it.

    ``targets`` are instances or call nodes. With them, only the steps on the canvas
    they depend on are placed, so a mistake elsewhere cannot stop them. A target that
    names nothing on the canvas is ignored here: the caller sees it was not placed.

    A ``tolerant`` expansion never raises over a call to a Graph that cannot be
    called or over a dependency cycle. It leaves those out and names them.
    """
    expansion = _Expansion(canvas, project_id, ports, tolerant)
    if targets is None:
        expansion.place_canvas()
    else:
        named = [key.call_path[0] if key.call_path else key.node_id for key in targets]
        expansion.place_canvas(expansion.upstream_nodes(named))
    return expansion.result()


def expand_graph_call(
    canvas: CanvasDocument,
    graph_id: str,
    *,
    project_id: str,
    ports: PortResolver,
    synthetic_call_id: str = LIVE_CALL_ID,
) -> ExpandedGraph:
    """Expand one Graph as a call node would, without a call node on the canvas.

    Its steps sit at ``(synthetic_call_id,)`` and read what any call of it reads: no
    example value and no wire from outside, except the engines it borrows. Those
    stand on the canvas as usual.
    """
    canvas.get_graph(graph_id)
    issues = CanvasInterfaces(canvas, ports).issues(graph_id)
    if issues:
        raise UninvocableGraphError(graph_id, issues)
    call = CanvasNode(
        id=synthetic_call_id,
        kind="call",
        operator_id=graph_id,
        operator_version=1,
        position=GraphPoint(x=0, y=0),
    )
    called = canvas.with_changes(nodes=(*canvas.nodes, call))
    return expand_canvas(
        called,
        project_id=project_id,
        ports=ports,
        targets=(InstanceKey(project_id, (), synthetic_call_id),),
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


def uninvocable_calls(
    graph: ExpandedGraph, targets: Iterable[InstanceKey]
) -> tuple[UninvocableCall, ...]:
    """The calls a tolerant expansion did not enter that ``targets`` depend on."""
    asked = set(targets)
    calls = {uninvocable.call: uninvocable for uninvocable in graph.uninvocable}
    placed = [key for key in asked if key in graph.instances or key in graph.calls]
    needed = {broken.call for broken in broken_connections(graph, placed)}
    return tuple(
        uninvocable
        for call, uninvocable in calls.items()
        if call in needed or any(_is_at_or_inside(key, call) for key in asked)
    )


__all__ = [
    "LIVE_CALL_ID",
    "ExpansionError",
    "UninvocableGraphError",
    "broken_connections",
    "expand_canvas",
    "expand_graph_call",
    "source_key",
    "uninvocable_calls",
    "upstream_closure",
]
