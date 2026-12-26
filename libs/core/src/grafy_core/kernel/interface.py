"""The ports a Graph offers its callers, derived from its inside (ADR 0040, 0041).

Nothing in a document declares an interface. An input port that nothing in the Graph
feeds is an input of it, and an output port that nothing in the Graph reads is an
output of it. A call node has the ports of its callee, so a port two levels down that
every level leaves open reaches the outermost caller, with :class:`PortSource` naming
the node that really owns it.

The canvas around a Graph never changes its interface. A wire from outside and an
example value feed a step where it stands, and a call does without both. The one
exception is an engine: a step whose service port is wired to an engine outside the
Graph takes that same engine along into every call.

A Graph that cannot do without its surroundings still runs on the canvas, but not as
a step. :func:`callability_issues` says why.

What ports an operator has is a host's knowledge, so it comes in through
:class:`PortResolver`. The Web derives the same interface from its own catalog;
``libs/core/tests/unit/fixtures/graph_interfaces.json`` holds both to one answer.

A public name is opaque. It is looked up in a :class:`GraphInterface` and never
taken apart: splitting one on ``@`` outside this module is a defect.
"""

from collections import Counter
from collections.abc import Iterable, Mapping, Sequence, Set
from dataclasses import dataclass, replace
from typing import Literal, Protocol

from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.contracts.services import ServiceContractKey
from grafy_core.domain.graph_documents import (
    CanvasEdge,
    CanvasGraph,
    CanvasNode,
    CanvasOrigin,
)
from grafy_core.kernel.project import (
    CanvasDocument,
    GraphCallCycleError,
    is_call_node,
)
from grafy_core.nodes.config_ports import is_config_port_name
from grafy_core.nodes.ports import PortShape

#: The longest port name an edge can store, in Unicode code points.
PORT_NAME_MAX_LENGTH = 255


@dataclass(frozen=True, slots=True)
class PortContract:
    """One port as its operator declares it for one configured node.

    ``artifact_type`` is ``None`` for a service port and for a port whose type
    variable is still unbound; only then is ``artifact_type_variable`` set.
    """

    name: str
    title: str | None
    description: str | None
    kind: Literal["artifact", "service"]
    artifact_type: ArtifactTypeKey | None
    artifact_type_variable: str | None
    also_accepts: tuple[ArtifactTypeKey, ...]
    service_contracts: tuple[ServiceContractKey, ...]
    shape: PortShape
    accepted_shapes: tuple[PortShape, ...]
    required: bool
    variadic: bool
    instance_plugs: bool
    exclusive_group: str | None


@dataclass(frozen=True, slots=True)
class ResolvedPorts:
    """The ports of one configured node in contract order, without config ports."""

    title: str
    inputs: tuple[PortContract, ...]
    outputs: tuple[PortContract, ...]


class PortResolver(Protocol):
    """Reads what ports a node has from whatever catalog the host holds."""

    def ports_of(self, node: CanvasNode) -> ResolvedPorts | None:
        """Ports of one non-call node, or ``None`` when the operator is unknown."""
        ...


@dataclass(frozen=True, slots=True)
class PortSource:
    """The real port behind an exposed one, relative to the exposing Graph.

    ``call_path`` lists the call nodes to descend through, outermost first.
    """

    call_path: tuple[str, ...]
    node_id: str
    port: str


@dataclass(frozen=True, slots=True)
class InterfacePort:
    """One port a Graph exposes.

    ``name`` is what a caller writes and ``title`` what a person reads.
    ``node_id`` is the node of this Graph that leaves the port open, which is a
    call node when the port comes from deeper. ``contract`` keeps the facts of the
    port in ``source``, its own name included. Only its type variable and its
    exclusive group carry the node they belong to, so that ports of two inner
    nodes never look related.
    """

    name: str
    title: str
    node_id: str
    source: PortSource
    contract: PortContract


@dataclass(frozen=True, slots=True)
class GraphInterface:
    """The ports a Graph offers its call sites, in document then contract order."""

    inputs: tuple[InterfacePort, ...] = ()
    outputs: tuple[InterfacePort, ...] = ()

    def input(self, name: str) -> InterfacePort | None:
        return _named(self.inputs, name)

    def output(self, name: str) -> InterfacePort | None:
        return _named(self.outputs, name)


type CallSiteIssueKind = Literal[
    "unknown_input_port", "unknown_output_port", "missing_required_input"
]


@dataclass(frozen=True, slots=True)
class CallSiteIssue:
    """One broken connection at a call node after an interface changed."""

    node_id: str
    edge_id: str | None
    origin_id: str | None
    kind: CallSiteIssueKind
    port: str


type CallabilityIssueKind = Literal[
    "external_config_input",
    "partly_external_list",
    "external_service_dynamic_config",
    "external_service_cycle",
    "lost_list_input",
    "uninvocable_callee",
]

_CALLABILITY_REASONS: Mapping[CallabilityIssueKind, str] = {
    "external_config_input": (
        "a setting is fed from outside the Graph or by an example value"
    ),
    "partly_external_list": (
        "a list input is fed partly from inside the Graph and partly from outside"
    ),
    "external_service_dynamic_config": (
        "the engine it borrows from the canvas has a connected setting"
    ),
    "external_service_cycle": (
        "the engine it borrows from the canvas comes from a Graph that depends on it "
        "or cannot be called itself"
    ),
    "lost_list_input": (
        "a step expects a list that exists only because of a value from outside"
    ),
    "uninvocable_callee": "a Graph it calls cannot be called",
}


@dataclass(frozen=True, slots=True)
class CallabilityIssue:
    """Why a Graph runs on the canvas but not as one step.

    ``node_id`` and ``port`` name the input inside the Graph that is to blame;
    ``port`` is None when the whole step is.
    """

    kind: CallabilityIssueKind
    node_id: str
    port: str | None = None
    edge_id: str | None = None
    origin_id: str | None = None

    @property
    def reason(self) -> str:
        return _CALLABILITY_REASONS[self.kind]


@dataclass(frozen=True, slots=True)
class GraphInterior:
    """What a call of a Graph runs, taken out of the canvas around it.

    ``edges`` have both ends inside. ``constants`` are the values held for good.
    ``service_edges`` come from an engine outside, which every call shares.
    """

    graph: CanvasGraph
    nodes: tuple[CanvasNode, ...]
    edges: tuple[CanvasEdge, ...]
    constants: tuple[CanvasOrigin, ...]
    service_edges: tuple[CanvasEdge, ...]


@dataclass(frozen=True, slots=True)
class _NodePort:
    """One port of one node: its name and title there, and where it comes from."""

    name: str
    title: str
    source: PortSource
    contract: PortContract


@dataclass(frozen=True, slots=True)
class _NodePorts:
    title: str
    inputs: tuple[_NodePort, ...]
    outputs: tuple[_NodePort, ...]


@dataclass(frozen=True, slots=True)
class _OpenPort:
    """A port nothing in the Graph uses, before it has a public name."""

    node_id: str
    node_title: str
    port: _NodePort


def graph_interface(
    canvas: CanvasDocument,
    graph_id: str,
    ports: PortResolver,
) -> GraphInterface:
    """The interface of one Graph of a Project."""
    return CanvasInterfaces(canvas, ports).interface(graph_id)


def graph_interfaces(
    canvas: CanvasDocument,
    graph_ids: Iterable[str],
    ports: PortResolver,
) -> Mapping[str, GraphInterface]:
    """The interfaces of these Graphs and of every Graph they call, callees first.

    Each Graph is derived once. A document already refuses a call cycle; one that
    was built without validation raises :class:`GraphCallCycleError` here.
    """
    interfaces = CanvasInterfaces(canvas, ports)
    for graph_id in graph_ids:
        interfaces.interface(graph_id)
    return interfaces.derived


def callability_issues(
    canvas: CanvasDocument,
    graph_id: str,
    ports: PortResolver,
) -> tuple[CallabilityIssue, ...]:
    """Everything that keeps a Graph from running as one step; empty when it can."""
    return CanvasInterfaces(canvas, ports).issues(graph_id)


def call_site_issues(
    canvas: CanvasDocument,
    ports: PortResolver,
) -> tuple[CallSiteIssue, ...]:
    """Every connection at a call node its callee's interface cannot satisfy.

    An interface change is not a document error, so it is never rejected; it
    reads here as a connection issue, exactly like an edge whose artifact types
    do not line up. Each call is read where it stands, with everything the canvas
    feeds it. Disabled edges neither satisfy a port nor report one.
    """
    interfaces = CanvasInterfaces(canvas, ports)
    issues: list[CallSiteIssue] = []
    for node in canvas.nodes:
        if is_call_node(node):
            issues.extend(
                _issues_at(canvas, node, interfaces.interface(node.operator_id))
            )
    return tuple(
        sorted(
            issues,
            key=lambda issue: (
                issue.node_id,
                issue.kind,
                issue.port,
                issue.edge_id or "",
                issue.origin_id or "",
            ),
        )
    )


def _named(ports: tuple[InterfacePort, ...], name: str) -> InterfacePort | None:
    for port in ports:
        if port.name == name:
            return port
    return None


class CanvasInterfaces:
    """The interface of every Graph of one canvas, each derived once on demand."""

    def __init__(self, canvas: CanvasDocument, ports: PortResolver) -> None:
        self._canvas = canvas
        self._ports = ports
        self._nodes = {node.id: node for node in canvas.nodes}
        self._interiors: dict[str, GraphInterior] = {}
        self._derived: dict[str, GraphInterface] = {}
        self._deriving: list[str] = []
        self._issues: dict[str, tuple[CallabilityIssue, ...]] = {}
        self._checking: set[str] = set()

    @property
    def derived(self) -> Mapping[str, GraphInterface]:
        """The interfaces asked for so far, callees first."""
        return self._derived

    def interface(self, graph_id: str) -> GraphInterface:
        known = self._derived.get(graph_id)
        if known is not None:
            return known
        if graph_id in self._deriving:
            cycle = (*self._deriving[self._deriving.index(graph_id) :], graph_id)
            raise GraphCallCycleError("Graph call cycle: " + " -> ".join(cycle))
        self._deriving.append(graph_id)
        try:
            derived = self._derive(graph_id)
        finally:
            self._deriving.pop()
        self._derived[graph_id] = derived
        return derived

    def interior(self, graph_id: str) -> GraphInterior:
        known = self._interiors.get(graph_id)
        if known is not None:
            return known
        canvas = self._canvas
        graph = canvas.get_graph(graph_id)
        nodes = tuple(node for node in canvas.nodes if node.graph_id == graph_id)
        inside = {node.id for node in nodes}
        entering = [
            edge
            for edge in canvas.edges
            if edge.enabled and edge.to_node in inside and edge.from_node not in inside
        ]
        interior = GraphInterior(
            graph=graph,
            nodes=nodes,
            edges=tuple(
                edge
                for edge in canvas.edges
                if edge.enabled and edge.to_node in inside and edge.from_node in inside
            ),
            constants=tuple(
                origin
                for origin in canvas.origins
                if origin.to_node in inside and origin.role == "constant"
            ),
            service_edges=tuple(
                edge for edge in entering if self._lands_on_service(edge)
            ),
        )
        self._interiors[graph_id] = interior
        return interior

    def _lands_on_service(self, edge: CanvasEdge) -> bool:
        placed = self._ports_at(self._nodes[edge.to_node], frozenset())
        if placed is None:
            return False
        port = _port_named(placed.inputs, edge.to_port)
        return port is not None and port.contract.kind == "service"

    def _derive(self, graph_id: str) -> GraphInterface:
        interior = self.interior(graph_id)
        node_ports = self._ports_inside(
            interior, (*interior.edges, *interior.constants)
        )
        return _expose(interior, node_ports)

    def _ports_inside(
        self,
        interior: GraphInterior,
        feeds: Sequence[CanvasEdge | CanvasOrigin],
    ) -> dict[str, _NodePorts]:
        """The ports of every step of a Graph when exactly ``feeds`` reach them."""
        mapped = _mapped_inputs(feeds)
        placed: dict[str, _NodePorts] = {}
        for node in interior.nodes:
            ports = self._ports_at(node, mapped.get(node.id, frozenset()))
            if ports is not None:
                placed[node.id] = ports
        return placed

    def _ports_at(self, node: CanvasNode, mapped: Set[str]) -> _NodePorts | None:
        if is_call_node(node):
            interface = self.interface(node.operator_id)
            callee = self._canvas.get_graph(node.operator_id)
            return _run_per_item(_call_ports(node, callee, interface), mapped)
        resolved = self._ports.ports_of(node)
        if resolved is None:
            return None
        placed = _operator_ports(node, resolved)
        if not mapped:
            return placed
        return replace(placed, outputs=tuple(map(_listed, placed.outputs)))

    # --- Callability --------------------------------------------------------------

    def issues(self, graph_id: str) -> tuple[CallabilityIssue, ...]:
        known = self._issues.get(graph_id)
        if known is not None:
            return known
        self._checking.add(graph_id)
        try:
            found = tuple(self._find_issues(graph_id))
        finally:
            self._checking.discard(graph_id)
        self._issues[graph_id] = found
        return found

    def _find_issues(self, graph_id: str) -> Iterable[CallabilityIssue]:
        interior = self.interior(graph_id)
        inside = {node.id for node in interior.nodes}
        kept = {edge.id for edge in (*interior.edges, *interior.service_edges)}
        cut_edges = [
            edge
            for edge in self._canvas.edges
            if edge.enabled and edge.to_node in inside and edge.id not in kept
        ]
        examples = [
            origin
            for origin in self._canvas.origins
            if origin.to_node in inside and origin.role == "example"
        ]
        yield from self._cut_config_inputs(cut_edges, examples)
        yield from self._half_cut_lists(interior, cut_edges, examples)
        yield from self._lost_lists(interior, cut_edges, examples)
        for edge in interior.service_edges:
            kind = self._engine_issue(edge)
            if kind is not None:
                yield CallabilityIssue(
                    kind, edge.to_node, edge.to_port, edge_id=edge.id
                )
        for node in interior.nodes:
            if is_call_node(node) and self._cannot_be_called(node.operator_id):
                yield CallabilityIssue("uninvocable_callee", node.id)

    def _cannot_be_called(self, graph_id: str) -> bool:
        """Also true for a Graph still being checked: it was reached from itself.

        Calls alone never form a cycle, but an engine borrowed from the canvas can
        lead back to the Graph that borrows it.
        """
        return graph_id in self._checking or bool(self.issues(graph_id))

    def _cut_config_inputs(
        self, cut_edges: Sequence[CanvasEdge], examples: Sequence[CanvasOrigin]
    ) -> Iterable[CallabilityIssue]:
        """A call can neither keep a setting fed from outside nor offer it."""
        for edge in cut_edges:
            if is_config_port_name(edge.to_port):
                yield CallabilityIssue(
                    "external_config_input",
                    edge.to_node,
                    edge.to_port,
                    edge_id=edge.id,
                )
        for origin in examples:
            if is_config_port_name(origin.to_port):
                yield CallabilityIssue(
                    "external_config_input",
                    origin.to_node,
                    origin.to_port,
                    origin_id=origin.id,
                )

    def _half_cut_lists(
        self,
        interior: GraphInterior,
        cut_edges: Sequence[CanvasEdge],
        examples: Sequence[CanvasOrigin],
    ) -> Iterable[CallabilityIssue]:
        """A list that keeps some items and loses others is not what anyone built."""
        kept_feeds = (*interior.edges, *interior.constants)
        kept = {(feed.to_node, feed.to_port) for feed in kept_feeds}
        cut = {(feed.to_node, feed.to_port) for feed in (*cut_edges, *examples)}
        for node in interior.nodes:
            ports = self._ports_at(node, frozenset())
            if ports is None:
                continue
            for port in ports.inputs:
                if not (port.contract.variadic or port.contract.instance_plugs):
                    continue
                address = (node.id, port.name)
                if address in kept and address in cut:
                    yield CallabilityIssue("partly_external_list", *address)

    def _lost_lists(
        self,
        interior: GraphInterior,
        cut_edges: Sequence[CanvasEdge],
        examples: Sequence[CanvasOrigin],
    ) -> Iterable[CallabilityIssue]:
        """A step that hands on a list here may hand on one value in a call."""
        kept_feeds = (*interior.edges, *interior.constants)
        on_canvas = self._ports_inside(interior, (*kept_feeds, *cut_edges, *examples))
        in_call = self._ports_inside(interior, kept_feeds)
        for edge in interior.edges:
            if edge.from_node not in on_canvas:
                continue
            before = _port_named(on_canvas[edge.from_node].outputs, edge.from_port)
            after = _port_named(in_call[edge.from_node].outputs, edge.from_port)
            if before is None or after is None:
                continue
            if before.contract.shape == after.contract.shape:
                continue
            if edge.collection_mode == "direct" and self._takes_one(edge):
                continue
            yield CallabilityIssue(
                "lost_list_input", edge.to_node, edge.to_port, edge_id=edge.id
            )

    def _takes_one(self, edge: CanvasEdge) -> bool:
        ports = self._ports_at(self._nodes[edge.to_node], frozenset())
        port = None if ports is None else _port_named(ports.inputs, edge.to_port)
        if port is None or port.contract.variadic:
            return True
        return PortShape.ONE in port.contract.accepted_shapes

    def _engine_issue(self, edge: CanvasEdge) -> CallabilityIssueKind | None:
        """Why the engine an edge brings in from outside cannot be shared by calls."""
        provider = self._nodes[edge.from_node]
        engine_id = provider.id
        if is_call_node(provider):
            callee_id = provider.operator_id
            if self._cannot_be_called(callee_id):
                return "external_service_cycle"
            exposed = self.interface(callee_id).output(edge.from_port)
            if exposed is None:
                return None
            engine_id = exposed.source.node_id
        feeds = (
            *(item for item in self._canvas.edges if item.enabled),
            *self._canvas.origins,
        )
        for feed in feeds:
            if feed.to_node == engine_id and is_config_port_name(feed.to_port):
                return "external_service_dynamic_config"
        return None


def _mapped_inputs(
    feeds: Iterable[CanvasEdge | CanvasOrigin],
) -> dict[str, set[str]]:
    """The ports of each node that one of these feeds maps over."""
    mapped: dict[str, set[str]] = {}
    for feed in feeds:
        if feed.collection_mode == "map":
            mapped.setdefault(feed.to_node, set()).add(feed.to_port)
    return mapped


def _port_named(ports: tuple[_NodePort, ...], name: str) -> _NodePort | None:
    for port in ports:
        if port.name == name:
            return port
    return None


def _run_per_item(call: _NodePorts, mapped: Set[str]) -> _NodePorts:
    """A call node's ports when a list is mapped over some of its inputs.

    Expansion hands the list to the step that owns the input, so that step runs
    once per item and its outputs become lists. The callee's other steps still run
    once, and their outputs keep their shape.
    """
    steps = {_step(port) for port in call.inputs if port.name in mapped}
    if not steps:
        return call
    return replace(
        call,
        outputs=tuple(
            _listed(port) if _step(port) in steps else port for port in call.outputs
        ),
    )


def _step(port: _NodePort) -> tuple[tuple[str, ...], str]:
    """The step that owns a port, among those placed under one call node."""
    return (port.source.call_path, port.source.node_id)


def _listed(port: _NodePort) -> _NodePort:
    """An output of a step that runs once per item. An engine is never a list."""
    if port.contract.kind == "service":
        return port
    return replace(
        port,
        contract=replace(
            port.contract, shape=PortShape.MANY, accepted_shapes=(PortShape.MANY,)
        ),
    )


def _operator_ports(
    node: CanvasNode,
    resolved: ResolvedPorts,
) -> _NodePorts:
    def on_node(contract: PortContract) -> _NodePort:
        return _NodePort(
            name=contract.name,
            title=contract.title or _humanised(contract.name),
            source=PortSource((), node.id, contract.name),
            contract=contract,
        )

    return _NodePorts(
        title=resolved.title,
        inputs=tuple(map(on_node, resolved.inputs)),
        outputs=tuple(map(on_node, resolved.outputs)),
    )


def _call_ports(
    node: CanvasNode,
    callee: CanvasGraph,
    interface: GraphInterface,
) -> _NodePorts:
    """A call node's ports: its callee's interface under the types bound here."""
    bindings = node.artifact_type_binding_map()

    def on_node(exposed: InterfacePort) -> _NodePort:
        contract = exposed.contract
        variable = contract.artifact_type_variable
        if variable is not None and variable in bindings:
            contract = replace(
                contract,
                artifact_type=bindings[variable],
                artifact_type_variable=None,
            )
        return _NodePort(
            name=exposed.name,
            title=exposed.title,
            source=replace(
                exposed.source, call_path=(node.id, *exposed.source.call_path)
            ),
            contract=contract,
        )

    return _NodePorts(
        title=callee.name,
        inputs=tuple(map(on_node, interface.inputs)),
        outputs=tuple(map(on_node, interface.outputs)),
    )


def _expose(
    interior: GraphInterior,
    node_ports: Mapping[str, _NodePorts],
) -> GraphInterface:
    """Keep the ports nothing in the Graph uses, and name them.

    An enabled edge uses both of its ends whether or not the other end is healthy:
    a broken connection is reported where it is, not by a port that reappears. An
    output read inside stays hidden even when a wire leaves the Graph from it too.
    """
    feeds = (*interior.edges, *interior.service_edges, *interior.constants)
    fed = {(feed.to_node, feed.to_port) for feed in feeds}
    read = {(edge.from_node, edge.from_port) for edge in interior.edges}

    inputs: list[_OpenPort] = []
    outputs: list[_OpenPort] = []
    for node in interior.nodes:
        ports = node_ports.get(node.id)
        if ports is None:
            continue
        # Members of an exclusive group rule each other out, so one that is fed
        # leaves the rest unusable rather than open.
        settled_groups = {
            port.contract.exclusive_group
            for port in ports.inputs
            if (node.id, port.name) in fed
        }
        settled_groups.discard(None)
        inputs.extend(
            _OpenPort(node.id, ports.title, port)
            for port in ports.inputs
            if (node.id, port.name) not in fed
            and port.contract.exclusive_group not in settled_groups
        )
        outputs.extend(
            _OpenPort(node.id, ports.title, port)
            for port in ports.outputs
            if (node.id, port.name) not in read
        )
    return GraphInterface(inputs=_published(inputs), outputs=_published(outputs))


def _published(open_ports: list[_OpenPort]) -> tuple[InterfacePort, ...]:
    """Name and title the open ports of one direction.

    A name that occurs once stays bare, so a caller follows the role and not the
    node that fills it. When a name occurs twice every port that has it is
    qualified: letting the first keep it would move the name to another port once
    that first node goes, and a caller would silently read something else.
    """
    occurrences = Counter(open_port.port.name for open_port in open_ports)
    titles: Counter[str] = Counter()
    published: list[InterfacePort] = []
    for open_port in open_ports:
        port = open_port.port
        bare = occurrences[port.name] == 1 and "@" not in port.name
        name = port.name if bare else _qualified(port.name, open_port.node_id)
        if len(name) > PORT_NAME_MAX_LENGTH:
            continue
        title = port.title if bare else f"{port.title} ({open_port.node_title})"
        titles[title] += 1
        ordinal = titles[title]
        if ordinal > 1:
            counted = str(ordinal) if bare else f"{open_port.node_title} {ordinal}"
            title = f"{port.title} ({counted})"
        published.append(
            InterfacePort(
                name=name,
                title=title,
                node_id=open_port.node_id,
                source=port.source,
                contract=_owned_by(port.contract, open_port.node_id),
            )
        )
    return tuple(published)


def _owned_by(contract: PortContract, node_id: str) -> PortContract:
    """``contract`` with the names it shares with sibling ports tied to its node."""
    variable = contract.artifact_type_variable
    group = contract.exclusive_group
    return replace(
        contract,
        artifact_type_variable=(
            None if variable is None else _qualified(variable, node_id)
        ),
        exclusive_group=None if group is None else _qualified(group, node_id),
    )


def _qualified(name: str, node_id: str) -> str:
    """``name@node_id``, with the id escaped so that the last ``@`` ends the name."""
    escaped = node_id.replace("%", "%25").replace("@", "%40")
    return f"{name}@{escaped}"


def _humanised(name: str) -> str:
    text = name.replace("_", " ")
    return text[:1].upper() + text[1:]


def _issues_at(
    canvas: CanvasDocument,
    node: CanvasNode,
    interface: GraphInterface,
) -> list[CallSiteIssue]:
    edges = [edge for edge in canvas.edges if edge.enabled]
    incoming = [edge for edge in edges if edge.to_node == node.id]
    outgoing = [edge for edge in edges if edge.from_node == node.id]
    origins = [origin for origin in canvas.origins if origin.to_node == node.id]

    def issue(
        kind: CallSiteIssueKind,
        port: str,
        *,
        edge_id: str | None = None,
        origin_id: str | None = None,
    ) -> CallSiteIssue:
        return CallSiteIssue(
            node_id=node.id,
            edge_id=edge_id,
            origin_id=origin_id,
            kind=kind,
            port=port,
        )

    satisfied = {edge.to_port for edge in incoming}
    satisfied.update(origin.to_port for origin in origins)
    return [
        *(
            issue("unknown_input_port", edge.to_port, edge_id=edge.id)
            for edge in incoming
            if interface.input(edge.to_port) is None
        ),
        *(
            issue("unknown_input_port", origin.to_port, origin_id=origin.id)
            for origin in origins
            if interface.input(origin.to_port) is None
        ),
        *(
            issue("unknown_output_port", edge.from_port, edge_id=edge.id)
            for edge in outgoing
            if interface.output(edge.from_port) is None
        ),
        *(
            issue("missing_required_input", port.name)
            for port in interface.inputs
            if port.contract.required and port.name not in satisfied
        ),
    ]


__all__ = [
    "PORT_NAME_MAX_LENGTH",
    "CallSiteIssue",
    "CallSiteIssueKind",
    "CallabilityIssue",
    "CallabilityIssueKind",
    "CanvasInterfaces",
    "GraphInterface",
    "GraphInterior",
    "InterfacePort",
    "PortContract",
    "PortResolver",
    "PortSource",
    "ResolvedPorts",
    "call_site_issues",
    "callability_issues",
    "graph_interface",
    "graph_interfaces",
]
