"""The ports a Graph offers its callers, derived from what it leaves open (ADR 0040).

Nothing in a document declares an interface. An input port that nothing feeds is
an input of the Graph, and an output port that nothing reads is an output of it.
A call node has the ports of its callee, so a port two levels down that every
level leaves open reaches the outermost caller, with :class:`PortSource` naming
the node that really owns it.

What ports an operator has is a host's knowledge, so it comes in through
:class:`PortResolver`. The Web derives the same interface from its own catalog;
``libs/core/tests/unit/fixtures/graph_interfaces.json`` holds both to one answer.

A public name is opaque. It is looked up in a :class:`GraphInterface` and never
taken apart: splitting one on ``@`` outside this module is a defect.
"""

from collections import Counter
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, replace
from typing import Literal, Protocol

from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.contracts.services import ServiceContractKey
from grafy_core.domain.graph_documents import GraphEdge, GraphNode
from grafy_core.kernel.project import (
    CALL_NODE_KIND,
    GraphCallCycleError,
    GraphDefinition,
    ProjectDocument,
)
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

    def ports_of(self, node: GraphNode) -> ResolvedPorts | None:
        """Ports of one non-call node, or ``None`` when the operator is unknown."""
        ...


@dataclass(frozen=True, slots=True)
class PortSource:
    """The real port behind an exposed one, relative to the exposing Graph.

    ``call_path`` lists the call nodes to descend through, outermost first.
    """

    call_path: tuple[str, ...]
    graph_id: str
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

    graph_id: str
    node_id: str
    edge_id: str | None
    origin_id: str | None
    kind: CallSiteIssueKind
    port: str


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
    project: ProjectDocument,
    graph_id: str,
    ports: PortResolver,
) -> GraphInterface:
    """The interface of one Graph of a Project."""
    return graph_interfaces(project, (graph_id,), ports)[graph_id]


def graph_interfaces(
    project: ProjectDocument,
    graph_ids: Iterable[str],
    ports: PortResolver,
) -> Mapping[str, GraphInterface]:
    """The interfaces of these Graphs and of every Graph they call, callees first.

    Each Graph is derived once. A document already refuses a call cycle; one that
    was built without validation raises :class:`GraphCallCycleError` here.
    """
    derived: dict[str, GraphInterface] = {}
    for graph_id in graph_ids:
        _derive(project, graph_id, ports, (), derived)
    return derived


def call_site_issues(
    project: ProjectDocument,
    ports: PortResolver,
) -> tuple[CallSiteIssue, ...]:
    """Every connection at a call node its callee's interface cannot satisfy.

    An interface change is not a document error, so it is never rejected; it
    reads here as a connection issue, exactly like an edge whose artifact types
    do not line up. Disabled edges neither satisfy a port nor report one.
    """
    interfaces = graph_interfaces(
        project, (graph.id for graph in project.graphs), ports
    )
    issues: list[CallSiteIssue] = []
    for graph in project.graphs:
        for node in graph.document.nodes:
            if node.kind == CALL_NODE_KIND:
                issues.extend(_issues_at(graph, node, interfaces[node.operator_id]))
    return tuple(
        sorted(
            issues,
            key=lambda issue: (
                issue.graph_id,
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


def _derive(
    project: ProjectDocument,
    graph_id: str,
    ports: PortResolver,
    path: tuple[str, ...],
    derived: dict[str, GraphInterface],
) -> None:
    """Add this Graph's interface to ``derived``, after those of its callees."""
    if graph_id in path:
        cycle = (*path[path.index(graph_id) :], graph_id)
        raise GraphCallCycleError("Graph call cycle: " + " -> ".join(cycle))
    if graph_id in derived:
        return
    graph = project.get_graph(graph_id)
    mapped = _mapped_inputs(graph)
    node_ports: dict[str, _NodePorts] = {}
    for node in graph.document.nodes:
        if node.kind == CALL_NODE_KIND:
            _derive(project, node.operator_id, ports, (*path, graph_id), derived)
            callee = project.get_graph(node.operator_id)
            placed = _call_ports(node, callee, derived[callee.id])
            node_ports[node.id] = _run_per_item(placed, mapped.get(node.id, set()))
            continue
        resolved = ports.ports_of(node)
        if resolved is None:
            continue
        placed = _operator_ports(graph, node, resolved)
        if node.id in mapped:
            placed = replace(placed, outputs=tuple(map(_listed, placed.outputs)))
        node_ports[node.id] = placed
    derived[graph_id] = _expose(graph, node_ports)


def _mapped_inputs(graph: GraphDefinition) -> dict[str, set[str]]:
    """The ports of each node that an enabled edge or a held value maps over."""
    mapped: dict[str, set[str]] = {}
    for feed in (*graph.document.edges, *graph.document.origins):
        if feed.collection_mode != "map":
            continue
        if isinstance(feed, GraphEdge) and not feed.enabled:
            continue
        mapped.setdefault(feed.to_node, set()).add(feed.to_port)
    return mapped


def _run_per_item(call: _NodePorts, mapped: set[str]) -> _NodePorts:
    """A call node's ports when a list is mapped over some of its inputs.

    Expansion hands the list to the step that owns the input, so that step runs
    once per item and its outputs become lists. The callee's other steps still run
    once, and their outputs keep their shape.
    """
    steps = {_step(port) for port in call.inputs if port.name in mapped}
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
    graph: GraphDefinition,
    node: GraphNode,
    resolved: ResolvedPorts,
) -> _NodePorts:
    def on_node(contract: PortContract) -> _NodePort:
        return _NodePort(
            name=contract.name,
            title=contract.title or _humanised(contract.name),
            source=PortSource((), graph.id, node.id, contract.name),
            contract=contract,
        )

    return _NodePorts(
        title=resolved.title,
        inputs=tuple(map(on_node, resolved.inputs)),
        outputs=tuple(map(on_node, resolved.outputs)),
    )


def _call_ports(
    node: GraphNode,
    callee: GraphDefinition,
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
    graph: GraphDefinition,
    node_ports: Mapping[str, _NodePorts],
) -> GraphInterface:
    """Keep the ports nothing in the Graph uses, and name them.

    An enabled edge uses both of its ends whether or not the other end is healthy:
    a broken connection is reported where it is, not by a port that reappears.
    """
    document = graph.document
    fed = {(edge.to_node, edge.to_port) for edge in document.edges if edge.enabled}
    fed.update((origin.to_node, origin.to_port) for origin in document.origins)
    read = {(edge.from_node, edge.from_port) for edge in document.edges if edge.enabled}

    inputs: list[_OpenPort] = []
    outputs: list[_OpenPort] = []
    for node in document.nodes:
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
    graph: GraphDefinition,
    node: GraphNode,
    interface: GraphInterface,
) -> list[CallSiteIssue]:
    edges = [edge for edge in graph.document.edges if edge.enabled]
    incoming = [edge for edge in edges if edge.to_node == node.id]
    outgoing = [edge for edge in edges if edge.from_node == node.id]
    origins = [origin for origin in graph.document.origins if origin.to_node == node.id]

    def issue(
        kind: CallSiteIssueKind,
        port: str,
        *,
        edge_id: str | None = None,
        origin_id: str | None = None,
    ) -> CallSiteIssue:
        return CallSiteIssue(
            graph_id=graph.id,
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
    "GraphInterface",
    "InterfacePort",
    "PortContract",
    "PortResolver",
    "PortSource",
    "ResolvedPorts",
    "call_site_issues",
    "graph_interface",
    "graph_interfaces",
]
