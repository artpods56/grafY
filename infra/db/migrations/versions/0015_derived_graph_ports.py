"""Remove ``graph.input``/``graph.output`` boundary nodes and rewire their references.

A Graph's ports are derived from what its nodes leave open (ADR 0040), so the
boundary nodes that declared them by hand are removed and every reference to
their public names is rewritten to the derived name of the inner port that
replaces it. The naming rule of ADR 0040 is frozen here: a port name that is
unique in its direction stays bare, otherwise every colliding port becomes
``name@node_id`` with the id escaped (``%`` then ``@``), and a name over 255
characters is not exposed at all.

Graphs are rewritten callees first. By the time a Graph's own boundary nodes are
read, the calls inside it already use derived names, so a boundary wired to a
call resolves like one wired to any other step, however deep the calls go.

When no inner port can replace a public name — a pass-through, an output also
read inside, a partly fed list, a config setting, a transport one stored edge
cannot hold — the reference is kept under ``name@boundary-node-id``. That node no
longer exists, so the name matches no real port and the call site reports it
instead of silently reading another port. Each such Graph is logged with its
Project and a count.

A value held on a boundary input was a default a caller could override. It moves
to every call that does not feed that input, and into the Graph itself when the
Graph has no callers or cannot expose the port. One that fits neither place is
logged with its artifact.

Every rewritten field stays inside the limits the stored document is validated
against. A document that no longer validates could not be opened at all.

Downgrading changes nothing in the documents. A document without boundary
nodes is valid in the previous release, but its callable Graphs have no ports
there, and only a backup restores the removed boundary nodes.
"""

import logging
from collections import Counter
from collections.abc import Callable, Container, Iterable, Mapping
from copy import deepcopy
from dataclasses import dataclass, field
from hashlib import sha256
from typing import Any, NamedTuple, cast

import sqlalchemy as sa
from alembic import op

revision = "0015_derived_graph_ports"
down_revision = "0014_presentation_cards"
branch_labels = None
depends_on = None

logger = logging.getLogger(__name__)

_GRAPH_INPUT = "graph.input"
_GRAPH_OUTPUT = "graph.output"
_BOUNDARY_OPERATORS = frozenset({_GRAPH_INPUT, _GRAPH_OUTPUT})
#: The single port a boundary node reads or writes inside its own Graph.
_BOUNDARY_PORT = "value"
#: Ports with this prefix set a config field and are never exposed (ADR 0040).
_CONFIG_PORT_PREFIX = "config."

# The limits of the stored document, in Unicode code points and list items.
#: Every stored identifier: port names, plug ids, edge and origin ids.
_IDENTIFIER_MAX_LENGTH = 255
#: ``AgentContextLink.port`` is shorter than the other port names.
_AGENT_PORT_MAX_LENGTH = 128
_CONVERSION_PATH_MAX_ITEMS = 8

#: The steps a place lookup Graph was generated around, and their optional point.
_PLACE_LOOKUP_OPERATORS = frozenset({"gis.geonames.lookup", "gis.sgkp.lookup"})
_LOOKUP_POINT_PORT = "near"

#: One port of one node.
type _Port = tuple[str, str]


class _Transport(NamedTuple):
    """The raw value-carrying fields of one stored edge."""

    projection: Any
    conversion_path: Any
    collection_mode: Any


class _Consumer(NamedTuple):
    """One inner input port a boundary input fed, with its edge's transport."""

    node_id: str
    port: str
    plug: str | None
    #: Position of ``plug`` in the inner node's list for this port.
    order: int
    transport: _Transport
    #: False for a config setting or a call port that is not exposed.
    exposable: bool


class _BoundaryInput(NamedTuple):
    node_id: str
    public_name: str | None
    consumers: list[_Consumer]
    #: A reader that has no port of its own, such as a pass-through.
    passes_through: bool


class _BoundaryOutput(NamedTuple):
    node_id: str
    public_name: str | None
    port: _Port | None
    transport: _Transport


class _Target(NamedTuple):
    """One exposed input an old public input stands for."""

    name: str
    plug: str | None
    order: int
    transport: _Transport


class _Source(NamedTuple):
    """The exposed output an old public output stands for."""

    name: str
    transport: _Transport


@dataclass(frozen=True, slots=True)
class _GraphPlan:
    """What the callers of one rewritten Graph need to know about it."""

    graph_id: str
    #: The boundary node behind each old public name.
    input_nodes: Mapping[str, str]
    output_nodes: Mapping[str, str]
    #: Public names that derived ports replace. A name missing here is unresolved.
    targets: Mapping[str, tuple[_Target, ...]]
    sources: Mapping[str, _Source]
    #: Held origins each call that leaves the public input open receives.
    defaults: Mapping[str, list[dict[str, Any]]]
    first_output: str | None
    #: The derived names known to be exposed. Ports of steps that no boundary
    #: touched are missing, because operators' contracts are not known here.
    open_inputs: frozenset[str]
    open_outputs: frozenset[str]
    #: The exposed inputs that take a place lookup's point.
    point_inputs: frozenset[str]
    #: The Graph looked places up by name alone and now exposes a point as well.
    name_only_lookup: bool

    def unresolved_input(self, name: str) -> str:
        return _unresolved_name(name, self.input_nodes.get(name, ""))

    def unresolved_output(self, name: str, limit: int = _IDENTIFIER_MAX_LENGTH) -> str:
        return _unresolved_name(name, self.output_nodes.get(name, ""), limit)


@dataclass(slots=True)
class _CallSite:
    """One placed call of a rewritten Graph while its connections are rewritten."""

    node_id: str
    node: dict[str, Any]
    plan: _GraphPlan
    taken_plugs: set[str]
    #: Public names an enabled edge or an origin supplies.
    fed: set[str] = field(default_factory=set[str])
    #: New plugs with their position in the inner node's list.
    plugs: list[tuple[int, dict[str, str]]] = field(
        default_factory=list[tuple[int, dict[str, str]]]
    )
    #: Inner plugs, by derived name and inner plug id, that already have a feed.
    claimed: set[tuple[str, str]] = field(default_factory=set[tuple[str, str]])

    def add_plug(self, base_id: str, port: str, order: int) -> str:
        plug_id = _fresh_id(base_id, self.taken_plugs)
        self.plugs.append((order, {"id": plug_id, "port": port}))
        return plug_id

    def claim(self, target: _Target) -> str | None:
        """The call node's plug for one feed of ``target``."""
        if target.plug is None:
            return None
        self.claimed.add((target.name, target.plug))
        return self.add_plug(target.plug, target.name, target.order)

    def store_plugs(self) -> None:
        """Keep the inner list's order, which is the order the values are read in.

        The old call node had no list ports, so any plug saved on it is dead.
        """
        if self.plugs or self.node.get("input_plugs"):
            ordered = sorted(self.plugs, key=lambda item: item[0])
            self.node["input_plugs"] = [plug for _order, plug in ordered]


class _LostDefault(NamedTuple):
    graph_id: str
    public_name: str | None
    origin: dict[str, Any]


@dataclass(slots=True)
class _Report:
    """What one Project could not carry over."""

    unresolved: Counter[str] = field(default_factory=Counter[str])
    lost_defaults: list[_LostDefault] = field(default_factory=list[_LostDefault])
    #: The defaults at least one call received, by Graph and public name.
    kept_defaults: set[tuple[str, str]] = field(default_factory=set[tuple[str, str]])

    def log(self, project_id: str) -> None:
        for graph_id, count in sorted(self.unresolved.items()):
            logger.warning(
                "project %s graph %s: %d reference(s) kept under removed boundary "
                "node names",
                project_id,
                graph_id,
                count,
                extra={
                    "project_id": project_id,
                    "graph_id": graph_id,
                    "unresolved_references": count,
                },
            )
        for lost in self.lost_defaults:
            value = _object(lost.origin.get("value"))
            artifact = value.get("artifact_id") or value.get("sequence_id")
            logger.warning(
                "project %s graph %s: held value %s (artifact %s) on input %s was "
                "not kept everywhere it was read",
                project_id,
                lost.graph_id,
                lost.origin.get("id"),
                artifact,
                lost.public_name,
                extra={
                    "project_id": project_id,
                    "graph_id": lost.graph_id,
                    "origin_id": lost.origin.get("id"),
                    "artifact_id": artifact,
                    "public_name": lost.public_name,
                },
            )


def _object(value: object) -> dict[str, Any]:
    """The stored object, or an empty one for any other shape."""
    return cast(dict[str, Any], value) if isinstance(value, dict) else {}


def _objects(value: object) -> list[dict[str, Any]]:
    """The objects in a stored list. Any other shape is left as it is."""
    if not isinstance(value, list):
        return []
    items = cast(list[object], value)
    return [cast(dict[str, Any], item) for item in items if isinstance(item, dict)]


def _items(value: object) -> list[object]:
    """The raw items of a stored list, whatever their shape."""
    return cast(list[object], value) if isinstance(value, list) else []


def _in_names(value: object, names: Container[str]) -> bool:
    """Whether a stored value is one of the known names; malformed values are not.

    Membership is only ever tested on strings: hashing an unhashable stored
    value (a list used as an id) would raise instead of leaving the shape alone.
    """
    return isinstance(value, str) and value in names


def _is_boundary_operator(value: object) -> bool:
    return _in_names(value, _BOUNDARY_OPERATORS)


def _enabled(item: dict[str, Any]) -> bool:
    """Only a literal ``false`` disables a stored edge; an absent flag means true."""
    return item.get("enabled") is not False


def _escape(identifier: str) -> str:
    """The ADR 0040 escape: ``%`` first, then ``@``, so the last ``@`` splits a name."""
    return identifier.replace("%", "%25").replace("@", "%40")


def _qualified(name: str, node_id: str) -> str:
    return f"{name}@{_escape(node_id)}"


def _unresolved_name(
    port: str, node_id: str, limit: int = _IDENTIFIER_MAX_LENGTH
) -> str:
    """A name for a lost port that matches no real one and fits ``limit``.

    ``node_id`` is a removed boundary node, or empty for a name the Graph never
    had. An escaped id has ``%`` only in ``%25`` and ``%40``, so a shortened name
    cannot equal a derived one either.
    """
    name = _qualified(port, node_id)
    if len(name) <= limit:
        return name
    digest = sha256(name.encode("utf-8", "surrogatepass")).hexdigest()[:16]
    ending = f"@%~{digest}"
    return port[: limit - len(ending)] + ending


def _fresh_id(base: str, taken: set[str]) -> str:
    """``base`` when free, else ``base#2``, ``base#3`` …, recorded in ``taken``."""
    candidate = base
    suffix = 2
    while candidate in taken:
        ending = f"#{suffix}"
        candidate = base[: _IDENTIFIER_MAX_LENGTH - len(ending)] + ending
        suffix += 1
    taken.add(candidate)
    return candidate


def _copy_id(item: dict[str, Any], index: int, taken: set[str], fallback: str) -> str:
    """The id of one replacement copy: the original for the first, fresh after."""
    base = item.get("id")
    if index == 0 and isinstance(base, str):
        return base
    return _fresh_id(base if isinstance(base, str) else fallback, taken)


def _string_ids(items: Iterable[object]) -> set[str]:
    """The string ``id`` values of the objects in a raw stored list."""
    taken: set[str] = set()
    for item in items:
        if isinstance(item, dict):
            item_id = cast(dict[str, Any], item).get("id")
            if isinstance(item_id, str):
                taken.add(item_id)
    return taken


def _derive_names(ports: set[_Port]) -> dict[_Port, str]:
    """The frozen ADR 0040 naming rule over the ports known to be open.

    The migration has no operator contracts, so it cannot see unrelated open
    ports. If one collides with a freed port, the bare name resolves to nothing
    and the call site shows an issue. The one gap is a port re-exposed through a
    second call: when it is qualified there, a step beside that call may hold the
    bare name instead.
    """
    occurrences = Counter(port for _node_id, port in ports)
    names: dict[_Port, str] = {}
    for node_id, port in ports:
        bare = occurrences[port] == 1 and "@" not in port
        name = port if bare else _qualified(port, node_id)
        if len(name) <= _IDENTIFIER_MAX_LENGTH:
            names[(node_id, port)] = name
    return names


def _transport_of(item: dict[str, Any]) -> _Transport:
    return _Transport(
        projection=item.get("projection"),
        conversion_path=item.get("conversion_path"),
        collection_mode=item.get("collection_mode"),
    )


def _is_plain(transport: _Transport) -> bool:
    """Whether the value arrives as it left, so a bare port name can stand for it."""
    return (
        transport.projection is None
        and not transport.conversion_path
        and transport.collection_mode != "map"
    )


def _compose(first: _Transport, second: _Transport) -> _Transport | None:
    """One transport for two edges in flow order, or None when no edge can hold it.

    An edge applies its one projection before its conversions, so a projection in
    ``second`` fits only when ``first`` neither projects nor converts.
    """
    if second.projection is not None and (
        first.projection is not None or first.conversion_path
    ):
        return None
    path: list[Any] = []
    for value in (first.conversion_path, second.conversion_path):
        path.extend(_items(value))
    if len(path) > _CONVERSION_PATH_MAX_ITEMS:
        return None
    modes = (first.collection_mode, second.collection_mode)
    return _Transport(
        projection=(
            second.projection if first.projection is None else first.projection
        ),
        conversion_path=path,
        collection_mode="map" if "map" in modes else "direct",
    )


def _store_transport(item: dict[str, Any], transport: _Transport) -> None:
    """Write the fields that differ, so an untouched edge gains no new keys."""
    defaults = _Transport(projection=None, conversion_path=[], collection_mode="direct")
    for key, value in transport._asdict().items():
        if item.get(key, getattr(defaults, key)) != value:
            item[key] = value


def _taken_slots(items: Iterable[dict[str, Any]]) -> set[_Port]:
    """The input positions edges or origins satisfy, as the document counts them."""
    slots: set[_Port] = set()
    for item in items:
        plug = item.get("to_plug")
        node_id, slot = item.get("to_node"), item.get("to_port")
        slot = slot if plug is None else plug
        if isinstance(node_id, str) and isinstance(slot, str):
            slots.add((node_id, slot))
    return slots


# --- Reading a Graph's boundary ---------------------------------------------------


def _plug_order(node: dict[str, Any], port: str, plug: str | None) -> int:
    """Where ``plug`` stands in the node's list for ``port``."""
    listed = [
        item.get("id")
        for item in _objects(node.get("input_plugs"))
        if item.get("port") == port
    ]
    return listed.index(plug) if plug in listed else len(listed)


def _read_input(
    document: dict[str, Any],
    boundary: dict[str, Any],
    nodes: Mapping[str, dict[str, Any]],
    sites: Mapping[str, _CallSite],
) -> _BoundaryInput:
    """The enabled inner ports a boundary input fed.

    An edge to a missing node was inert in the old expansion and is ignored.
    """
    node_id = cast(str, boundary.get("id"))
    consumers: list[_Consumer] = []
    passes_through = False
    for edge in _objects(document.get("edges")):
        if not _enabled(edge) or edge.get("from_node") != node_id:
            continue
        if edge.get("from_port") != _BOUNDARY_PORT:
            continue
        to_node, port = edge.get("to_node"), edge.get("to_port")
        if not isinstance(to_node, str) or not isinstance(port, str) or not port:
            passes_through = True
            continue
        target = nodes.get(to_node)
        if target is None:
            continue
        if _is_boundary_operator(target.get("operator_id")):
            passes_through = True
            continue
        if target.get("kind") == "call":
            site = sites.get(to_node)
            exposable = site is not None and port in site.plan.open_inputs
        else:
            exposable = not port.startswith(_CONFIG_PORT_PREFIX)
        plug = edge.get("to_plug")
        plug = plug if isinstance(plug, str) else None
        consumers.append(
            _Consumer(
                node_id=to_node,
                port=port,
                plug=plug,
                order=_plug_order(target, port, plug),
                transport=_transport_of(edge),
                exposable=exposable,
            )
        )
    return _BoundaryInput(node_id, _public_name(boundary), consumers, passes_through)


def _read_output(
    document: dict[str, Any],
    boundary: dict[str, Any],
    nodes: Mapping[str, dict[str, Any]],
    sites: Mapping[str, _CallSite],
) -> _BoundaryOutput:
    """The inner port a boundary output published, if a derived port can replace it."""
    node_id = cast(str, boundary.get("id"))
    port: _Port | None = None
    transport = _Transport(None, None, None)
    for edge in _objects(document.get("edges")):
        if not _enabled(edge) or edge.get("to_node") != node_id:
            continue
        if edge.get("to_port") != _BOUNDARY_PORT:
            continue
        from_node, from_port = edge.get("from_node"), edge.get("from_port")
        if isinstance(from_node, str) and isinstance(from_port, str) and from_port:
            producer = nodes.get(from_node, boundary)
            site = sites.get(from_node)
            if producer.get("kind") == "call":
                exposable = site is not None and from_port in site.plan.open_outputs
            else:
                exposable = not _is_boundary_operator(producer.get("operator_id"))
            if exposable:
                port = (from_node, from_port)
                transport = _transport_of(edge)
        break
    return _BoundaryOutput(node_id, _public_name(boundary), port, transport)


def _public_name(boundary: dict[str, Any]) -> str | None:
    name = _object(boundary.get("config")).get("public_name")
    return name if isinstance(name, str) and name else None


def _used_ports(
    document: dict[str, Any], removed_ids: frozenset[str]
) -> tuple[set[_Port], set[_Port]]:
    """What still feeds and reads each port once the boundary nodes are gone."""
    fed: set[_Port] = set()
    read: set[_Port] = set()
    for edge in _objects(document.get("edges")):
        if (
            not _enabled(edge)
            or _in_names(edge.get("from_node"), removed_ids)
            or _in_names(edge.get("to_node"), removed_ids)
        ):
            continue
        to_node, to_port = edge.get("to_node"), edge.get("to_port")
        if isinstance(to_node, str) and isinstance(to_port, str):
            fed.add((to_node, to_port))
        from_node, from_port = edge.get("from_node"), edge.get("from_port")
        if isinstance(from_node, str) and isinstance(from_port, str):
            read.add((from_node, from_port))
    for origin in _objects(document.get("origins")):
        to_node, to_port = origin.get("to_node"), origin.get("to_port")
        if isinstance(to_node, str) and isinstance(to_port, str):
            fed.add((to_node, to_port))
    return fed, read


def _targets(
    boundary: _BoundaryInput, names: Mapping[_Port, str]
) -> tuple[_Target, ...]:
    """The exposed inputs that replace a boundary input, or none if one is missing."""
    if boundary.passes_through:
        return ()
    targets: list[_Target] = []
    for consumer in boundary.consumers:
        name = names.get((consumer.node_id, consumer.port))
        if name is None or not consumer.exposable:
            return ()
        targets.append(_Target(name, consumer.plug, consumer.order, consumer.transport))
    return tuple(targets)


def _settle_defaults(
    graph_id: str,
    document: dict[str, Any],
    removed_ids: frozenset[str],
    inputs: Mapping[str, _BoundaryInput],
    handed_over: Container[str],
    report: _Report,
) -> dict[str, list[dict[str, Any]]]:
    """Take the held values off the boundary nodes.

    Those whose public name is in ``handed_over`` are returned for the call sites.
    The others move to the steps that read them, in place.
    """
    stored = document.get("origins")
    if not isinstance(stored, list):
        return {}
    origins = cast(list[object], stored)
    taken_ids = _string_ids(origins)
    slots = _taken_slots(
        edge
        for edge in _objects(document.get("edges"))
        if _enabled(edge) and not _in_names(edge.get("from_node"), removed_ids)
    )
    slots |= _taken_slots(_objects(document.get("origins")))

    defaults: dict[str, list[dict[str, Any]]] = {}
    kept: list[object] = []
    for item in origins:
        if not isinstance(item, dict):
            kept.append(item)
            continue
        origin = cast(dict[str, Any], item)
        to_node = origin.get("to_node")
        if not _in_names(to_node, removed_ids):
            kept.append(origin)
            continue
        boundary = inputs.get(cast(str, to_node))
        public_name = None if boundary is None else boundary.public_name
        if boundary is None or origin.get("to_port") != _BOUNDARY_PORT:
            report.lost_defaults.append(_LostDefault(graph_id, public_name, origin))
            continue
        if public_name is not None and public_name in handed_over:
            defaults.setdefault(public_name, []).append(origin)
            continue
        moved: list[dict[str, Any]] = []
        for consumer in boundary.consumers:
            transport = _compose(_transport_of(origin), consumer.transport)
            slot = (consumer.node_id, consumer.plug or consumer.port)
            if transport is None or transport.projection is not None or slot in slots:
                continue
            slots.add(slot)
            copy = dict(origin)
            copy["id"] = _copy_id(origin, len(moved), taken_ids, "origin")
            copy["to_node"] = consumer.node_id
            copy["to_port"] = consumer.port
            copy["to_plug"] = consumer.plug
            _store_transport(copy, transport)
            moved.append(copy)
        kept.extend(moved)
        if boundary.passes_through or not moved or len(moved) < len(boundary.consumers):
            report.lost_defaults.append(_LostDefault(graph_id, public_name, origin))
    document["origins"] = kept
    return defaults


def _lift_boundary(
    graph_id: str,
    graph: dict[str, Any],
    document: dict[str, Any],
    sites: Mapping[str, _CallSite],
    report: _Report,
    *,
    has_callers: bool,
) -> _GraphPlan:
    """Replace one Graph's boundary nodes with the ports its steps leave open."""
    stored_nodes = _objects(document.get("nodes"))
    nodes = {
        node_id: node
        for node in stored_nodes
        if isinstance((node_id := node.get("id")), str)
    }
    boundary_nodes = {
        node_id: node
        for node_id, node in nodes.items()
        if _is_boundary_operator(node.get("operator_id"))
    }
    removed_ids = frozenset(boundary_nodes)
    inputs = {
        node_id: _read_input(document, node, nodes, sites)
        for node_id, node in boundary_nodes.items()
        if node.get("operator_id") == _GRAPH_INPUT
    }
    outputs = [
        _read_output(document, node, nodes, sites)
        for node in boundary_nodes.values()
        if node.get("operator_id") == _GRAPH_OUTPUT
    ]

    consumers = [
        consumer for boundary in inputs.values() for consumer in boundary.consumers
    ]
    supplied = {(consumer.node_id, consumer.port) for consumer in consumers}
    point_ports = {
        (node_id, _LOOKUP_POINT_PORT)
        for node_id, node in nodes.items()
        if _in_names(node.get("operator_id"), _PLACE_LOOKUP_OPERATORS)
    }
    for site in sites.values():
        point_ports.update((site.node_id, name) for name in site.plan.point_inputs)
    candidates = point_ports | {
        (consumer.node_id, consumer.port)
        for consumer in consumers
        if consumer.exposable
    }
    for site in sites.values():
        candidates.update((site.node_id, name) for name in site.plan.open_inputs)

    fed, read = _used_ports(document, removed_ids)
    names = _derive_names(candidates - fed)
    handed_over = {
        boundary.public_name
        for boundary in inputs.values()
        if has_callers
        and boundary.public_name is not None
        and _targets(boundary, names)
    }
    defaults = _settle_defaults(
        graph_id, document, removed_ids, inputs, handed_over, report
    )
    # A value now held inside hides its port, so the names are derived again.
    fed, read = _used_ports(document, removed_ids)
    names = _derive_names(candidates - fed)

    published = {boundary.port for boundary in outputs if boundary.port is not None}
    for site in sites.values():
        published.update((site.node_id, name) for name in site.plan.open_outputs)
    output_names = _derive_names(published - read)

    input_nodes: dict[str, str] = {}
    targets: dict[str, tuple[_Target, ...]] = {}
    for boundary in inputs.values():
        if boundary.public_name is None or boundary.public_name in input_nodes:
            continue
        input_nodes[boundary.public_name] = boundary.node_id
        if replacements := _targets(boundary, names):
            targets[boundary.public_name] = replacements
    output_nodes: dict[str, str] = {}
    sources: dict[str, _Source] = {}
    for boundary in outputs:
        if boundary.public_name is None or boundary.public_name in output_nodes:
            continue
        output_nodes[boundary.public_name] = boundary.node_id
        if boundary.port is not None and boundary.port in output_names:
            sources[boundary.public_name] = _Source(
                output_names[boundary.port], boundary.transport
            )

    _remove_boundary(graph, document, removed_ids)
    return _GraphPlan(
        graph_id=graph_id,
        input_nodes=input_nodes,
        output_nodes=output_nodes,
        targets=targets,
        sources=sources,
        defaults=defaults,
        first_output=next(iter(output_nodes), None),
        open_inputs=frozenset(names.values()),
        open_outputs=frozenset(output_names.values()),
        point_inputs=frozenset(names[port] for port in point_ports if port in names),
        name_only_lookup=(
            bool(input_nodes)
            and bool(point_ports - fed - supplied)
            and point_ports.isdisjoint(supplied)
        ),
    )


# --- Removing the boundary nodes --------------------------------------------------


def _remove_where(
    container: dict[str, Any],
    key: str,
    predicate: Callable[[object], bool],
) -> None:
    """Drop the list items matching ``predicate``; other shapes are left as they are."""
    items = container.get(key)
    if isinstance(items, list):
        raw = cast(list[object], items)
        container[key] = [item for item in raw if not predicate(item)]


def _pane_source_node_id(source: dict[str, Any]) -> str | None:
    """The node a pane addresses in its own Graph, as the live model reads it."""
    kind = source.get("kind")
    if kind in ("output", "node", "decision-queue"):
        node_id = source.get("node_id")
        return node_id if isinstance(node_id, str) else None
    if kind == "live-tool" and source.get("graph_id") is None:
        node_id = source.get("node_id")
        return node_id if isinstance(node_id, str) else None
    return None


def _prune_split(node: object, dropped: set[str]) -> object:
    """The split tree without its dropped panes, collapsing empty branches."""
    if not isinstance(node, dict):
        return node
    stored = cast(dict[str, Any], node)
    kind = stored.get("kind")
    if kind == "leaf":
        return None if _in_names(stored.get("pane_id"), dropped) else stored
    if kind != "split":
        return stored
    first = _prune_split(stored.get("first"), dropped)
    second = _prune_split(stored.get("second"), dropped)
    if first is None:
        return second
    if second is None:
        return first
    if first is stored.get("first") and second is stored.get("second"):
        return stored
    branch = dict(stored)
    branch["first"] = first
    branch["second"] = second
    return branch


def _prune_map_targets(pane: dict[str, Any], dropped: set[str]) -> dict[str, Any]:
    source = pane.get("source")
    if not isinstance(source, dict):
        return pane
    stored_source = cast(dict[str, Any], source)
    if stored_source.get("kind") != "live-tool":
        return pane
    targets = stored_source.get("target_map_pane_ids")
    if not isinstance(targets, list):
        return pane
    raw_targets = cast(list[object], targets)
    kept = [target for target in raw_targets if not _in_names(target, dropped)]
    if kept == raw_targets:
        return pane
    new_source = dict(stored_source)
    new_source["target_map_pane_ids"] = kept
    new_pane = dict(pane)
    new_pane["source"] = new_source
    return new_pane


def _prune_view(
    view: dict[str, Any], removed_ids: frozenset[str]
) -> dict[str, Any] | None:
    """One View without the panes addressing removed nodes; None drops the View."""
    panes = view.get("panes")
    if not isinstance(panes, list):
        return view
    raw_panes = cast(list[object], panes)
    coordinator_node = view.get("coordinator_node_id")
    lost_coordinator = (
        isinstance(coordinator_node, str) and coordinator_node in removed_ids
    )
    dropped: set[str] = set()
    for pane in raw_panes:
        if not isinstance(pane, dict):
            continue
        stored_pane = cast(dict[str, Any], pane)
        source = stored_pane.get("source")
        if not isinstance(source, dict):
            continue
        stored_source = cast(dict[str, Any], source)
        pane_id = stored_pane.get("id")
        if stored_source.get("kind") == "review-slot" and lost_coordinator:
            if isinstance(pane_id, str):
                dropped.add(pane_id)
            continue
        node_id = _pane_source_node_id(stored_source)
        if node_id is not None and node_id in removed_ids and isinstance(pane_id, str):
            dropped.add(pane_id)
    if not dropped and not lost_coordinator:
        return view
    root = _prune_split(view.get("root"), dropped)
    surviving = [
        _prune_map_targets(cast(dict[str, Any], pane), dropped)
        for pane in raw_panes
        if isinstance(pane, dict)
        and not _in_names(cast(dict[str, Any], pane).get("id"), dropped)
    ]
    if root is None or not surviving:
        return None
    new_view = dict(view)
    if lost_coordinator:
        new_view["coordinator_kind"] = "none"
        new_view["coordinator_node_id"] = None
        new_view["coordinator_port"] = None
    new_view["root"] = root
    new_view["panes"] = surviving
    return new_view


def _prune_views(presentation: dict[str, Any], removed_ids: frozenset[str]) -> None:
    views = presentation.get("views")
    if not isinstance(views, list):
        return
    kept: list[object] = []
    for view in cast(list[object], views):
        if not isinstance(view, dict):
            kept.append(view)
            continue
        pruned = _prune_view(cast(dict[str, Any], view), removed_ids)
        if pruned is not None:
            kept.append(pruned)
    presentation["views"] = kept


def _remove_boundary(
    graph: dict[str, Any],
    document: dict[str, Any],
    removed_ids: frozenset[str],
) -> None:
    """Remove one Graph's boundary nodes and everything that addressed them."""

    def addresses_removed(*keys: str) -> Callable[[object], bool]:
        return lambda item: isinstance(item, dict) and any(
            _in_names(cast(dict[str, Any], item).get(key), removed_ids) for key in keys
        )

    _remove_where(
        document,
        "nodes",
        lambda item: _is_boundary_operator(_object(item).get("operator_id")),
    )
    _remove_where(document, "edges", addresses_removed("from_node", "to_node"))
    _remove_where(document, "origins", addresses_removed("to_node"))
    generations = graph.get("refresh_generations")
    if isinstance(generations, dict):
        graph["refresh_generations"] = {
            key: value
            for key, value in cast(dict[str, Any], generations).items()
            if key not in removed_ids
        }
    presentation = _object(document.get("presentation"))
    _remove_where(presentation, "links", addresses_removed("source_node_id"))
    for annotation in _objects(presentation.get("annotations")):
        _remove_where(
            annotation, "member_ids", lambda member: _in_names(member, removed_ids)
        )
    for agent in _objects(document.get("agents")):
        _remove_where(agent, "context", addresses_removed("node_id"))
        _remove_where(agent, "tools", addresses_removed("node_id"))
    _prune_views(presentation, removed_ids)


# --- Rewriting the calls of rewritten Graphs --------------------------------------


def _call_sites(
    document: dict[str, Any], plans: Mapping[str, _GraphPlan]
) -> dict[str, _CallSite]:
    """The placed calls of rewritten Graphs and the public inputs each one is fed."""
    sites: dict[str, _CallSite] = {}
    for node in _objects(document.get("nodes")):
        callee, node_id = node.get("operator_id"), node.get("id")
        if node.get("kind") != "call" or not isinstance(node_id, str):
            continue
        plan = plans.get(callee) if isinstance(callee, str) else None
        if plan is None:
            continue
        # A plug id equal to a port name would occupy the same input position.
        port_names = set(plan.open_inputs)
        port_names.update(plan.unresolved_input(name) for name in plan.input_nodes)
        sites[node_id] = _CallSite(node_id, node, plan, taken_plugs=port_names)
    feeds = [edge for edge in _objects(document.get("edges")) if _enabled(edge)]
    for item in (*feeds, *_objects(document.get("origins"))):
        node_id, port = item.get("to_node"), item.get("to_port")
        if isinstance(node_id, str) and isinstance(port, str) and node_id in sites:
            sites[node_id].fed.add(port)
    return sites


def _hops(
    plan: _GraphPlan, public_name: str, transport: _Transport
) -> list[tuple[_Target, _Transport]]:
    """Every exposed input behind a public one, or none if one cannot be reached."""
    hops: list[tuple[_Target, _Transport]] = []
    for target in plan.targets.get(public_name, ()):
        composed = _compose(transport, target.transport)
        if composed is None:
            return []
        hops.append((target, composed))
    return hops


def _rewrite_edge_source(
    edge: dict[str, Any], site: _CallSite, public_name: str, report: _Report
) -> dict[str, Any]:
    """One caller edge out of an old output name, with the inner transport in front."""
    rewritten = dict(edge)
    source = site.plan.sources.get(public_name)
    transport = (
        None if source is None else _compose(source.transport, _transport_of(edge))
    )
    if source is None or transport is None:
        rewritten["from_port"] = site.plan.unresolved_output(public_name)
        report.unresolved[site.plan.graph_id] += 1
        return rewritten
    rewritten["from_port"] = source.name
    _store_transport(rewritten, transport)
    return rewritten


def _rewrite_edge_target(
    edge: dict[str, Any],
    site: _CallSite,
    public_name: str,
    taken_ids: set[str],
    report: _Report,
) -> list[dict[str, Any]]:
    """One caller edge into an old input name, as one edge per exposed input.

    A disabled edge gets a plug only while nothing else fills that place of the
    list, because an extra empty plug would block the Run.
    """
    hops = _hops(site.plan, public_name, _transport_of(edge))
    if not hops:
        rewritten = dict(edge)
        rewritten["to_port"] = site.plan.unresolved_input(public_name)
        rewritten["to_plug"] = None
        report.unresolved[site.plan.graph_id] += 1
        return [rewritten]
    copies: list[dict[str, Any]] = []
    for index, (target, transport) in enumerate(hops):
        copy = dict(edge)
        copy["id"] = _copy_id(edge, index, taken_ids, "edge")
        copy["to_port"] = target.name
        spare = not _enabled(edge) and (target.name, target.plug) in site.claimed
        copy["to_plug"] = None if spare else site.claim(target)
        _store_transport(copy, transport)
        copies.append(copy)
    return copies


def _rewrite_edges(
    document: dict[str, Any],
    sites: Mapping[str, _CallSite],
    report: _Report,
    *,
    enabled: bool,
) -> None:
    """Rewrite the edges at call nodes that are enabled, or those that are not."""
    edges = document.get("edges")
    if not isinstance(edges, list):
        return
    raw_edges = cast(list[object], edges)
    taken_ids = _string_ids(raw_edges)
    rewritten: list[object] = []
    for item in raw_edges:
        if not isinstance(item, dict):
            rewritten.append(item)
            continue
        edge = cast(dict[str, Any], item)
        if _enabled(edge) is not enabled:
            rewritten.append(edge)
            continue
        from_node, from_port = edge.get("from_node"), edge.get("from_port")
        if isinstance(from_node, str) and isinstance(from_port, str):
            if from_node in sites:
                edge = _rewrite_edge_source(edge, sites[from_node], from_port, report)
        to_node, to_port = edge.get("to_node"), edge.get("to_port")
        if (
            isinstance(to_node, str)
            and isinstance(to_port, str)
            and (site := sites.get(to_node)) is not None
        ):
            rewritten.extend(
                _rewrite_edge_target(edge, site, to_port, taken_ids, report)
            )
        else:
            rewritten.append(edge)
    document["edges"] = rewritten


def _place_origin(
    origin: dict[str, Any],
    site: _CallSite,
    public_name: str,
    taken_ids: set[str],
    slots: set[_Port],
) -> tuple[list[dict[str, Any]], bool]:
    """One held value as an origin per exposed input, and whether that worked.

    An origin has no projection, and it cannot share an input with anything else.
    Otherwise the value stays under the unresolved name.
    """
    hops = _hops(site.plan, public_name, _transport_of(origin))
    plain = [(site.node_id, target.name) for target, _ in hops if target.plug is None]
    placeable = (
        bool(hops)
        and all(transport.projection is None for _target, transport in hops)
        and len(plain) == len(set(plain))
        and slots.isdisjoint(plain)
    )
    if not placeable:
        name = site.plan.unresolved_input(public_name)
        taken = (site.node_id, name) in slots
        kept = dict(origin)
        kept["to_node"] = site.node_id
        kept["to_port"] = name
        kept["to_plug"] = site.add_plug("plug", name, 0) if taken else None
        slots |= _taken_slots([kept])
        return [kept], False
    copies: list[dict[str, Any]] = []
    for index, (target, transport) in enumerate(hops):
        copy = dict(origin)
        copy["id"] = _copy_id(origin, index, taken_ids, "origin")
        copy["to_node"] = site.node_id
        copy["to_port"] = target.name
        copy["to_plug"] = site.claim(target)
        _store_transport(copy, transport)
        slots |= _taken_slots([copy])
        copies.append(copy)
    return copies, True


def _rewrite_origins(
    document: dict[str, Any], sites: Mapping[str, _CallSite], report: _Report
) -> None:
    """Rewrite the values held at call nodes and add the defaults callees gave up."""
    raw_origins = _items(document.get("origins"))
    taken_ids = _string_ids(raw_origins)
    slots = _taken_slots(
        edge for edge in _objects(document.get("edges")) if _enabled(edge)
    )
    rewritten: list[object] = []
    for item in raw_origins:
        origin = _object(item)
        node_id, port = origin.get("to_node"), origin.get("to_port")
        site = sites.get(node_id) if isinstance(node_id, str) else None
        if site is None or not isinstance(port, str):
            rewritten.append(item)
            continue
        placed, resolved = _place_origin(origin, site, port, taken_ids, slots)
        rewritten.extend(placed)
        if not resolved:
            report.unresolved[site.plan.graph_id] += 1
    for site in sites.values():
        for public_name, defaults in site.plan.defaults.items():
            if public_name in site.fed:
                continue
            report.kept_defaults.add((site.plan.graph_id, public_name))
            for default in defaults:
                copy = deepcopy(default)
                copy["id"] = _copy_id(default, 1, taken_ids, "origin")
                # The cards it came from are on the callee's canvas, not this one.
                owners = copy.get("source_card_ids")
                if isinstance(owners, list):
                    copy["source_card_ids"] = [None] * len(cast(list[object], owners))
                placed, resolved = _place_origin(
                    copy, site, public_name, taken_ids, slots
                )
                rewritten.extend(placed)
                if not resolved:
                    report.unresolved[site.plan.graph_id] += 1
                    report.lost_defaults.append(
                        _LostDefault(site.plan.graph_id, public_name, default)
                    )
    if rewritten or isinstance(document.get("origins"), list):
        document["origins"] = rewritten


def _output_name(
    plan: _GraphPlan,
    public_name: str,
    report: _Report,
    limit: int = _IDENTIFIER_MAX_LENGTH,
) -> str:
    """The name for a reference that has nothing but a port name.

    It cannot carry what the inner edge did to the value, so such an output is
    unresolved here instead of quietly showing the value before the change.
    """
    source = plan.sources.get(public_name)
    if source is not None and _is_plain(source.transport) and len(source.name) <= limit:
        return source.name
    report.unresolved[plan.graph_id] += 1
    return plan.unresolved_output(public_name, limit)


def _rewrite_card_links(
    presentation: dict[str, Any], sites: Mapping[str, _CallSite], report: _Report
) -> None:
    """A card link can project a field but neither convert nor map."""
    for link in _objects(presentation.get("links")):
        node_id, port = link.get("source_node_id"), link.get("source_port_name")
        site = sites.get(node_id) if isinstance(node_id, str) else None
        if site is None or not isinstance(port, str):
            continue
        source = site.plan.sources.get(port)
        if source is not None and _is_plain(source.transport._replace(projection=None)):
            transport = _compose(source.transport, _transport_of(link))
            if transport is not None:
                link["source_port_name"] = source.name
                if transport.projection != link.get("projection"):
                    link["projection"] = transport.projection
                continue
        link["source_port_name"] = site.plan.unresolved_output(port)
        report.unresolved[site.plan.graph_id] += 1


def _rewrite_port_references(
    document: dict[str, Any], sites: Mapping[str, _CallSite], report: _Report
) -> None:
    """Rewrite what names an output of a call node without an edge.

    Live tools are left for later: they may address a Graph not rewritten yet.
    """

    def rewrite(
        item: dict[str, Any],
        node_key: str,
        port_key: str,
        limit: int = _IDENTIFIER_MAX_LENGTH,
    ) -> None:
        node_id, port = item.get(node_key), item.get(port_key)
        site = sites.get(node_id) if isinstance(node_id, str) else None
        if site is not None and isinstance(port, str):
            item[port_key] = _output_name(site.plan, port, report, limit)

    presentation = _object(document.get("presentation"))
    _rewrite_card_links(presentation, sites, report)
    for view in _objects(presentation.get("views")):
        rewrite(view, "coordinator_node_id", "coordinator_port")
        for pane in _objects(view.get("panes")):
            source = _object(pane.get("source"))
            if source.get("kind") == "output":
                rewrite(source, "node_id", "port")
    for agent in _objects(document.get("agents")):
        for link in _objects(agent.get("context")):
            rewrite(link, "node_id", "port", _AGENT_PORT_MAX_LENGTH)


def _rewrite_calls(
    document: dict[str, Any], plans: Mapping[str, _GraphPlan], report: _Report
) -> dict[str, _CallSite]:
    """Make every call of a rewritten Graph in this document use derived names."""
    sites = _call_sites(document, plans)
    if not sites:
        return sites
    _rewrite_edges(document, sites, report, enabled=True)
    _rewrite_origins(document, sites, report)
    _rewrite_edges(document, sites, report, enabled=False)
    for site in sites.values():
        site.store_plugs()
    _rewrite_port_references(document, sites, report)
    return sites


def _rewrite_live_tools(
    graph_id: str,
    document: dict[str, Any],
    plans: Mapping[str, _GraphPlan],
    callees: Mapping[tuple[str, str], str],
    report: _Report,
) -> None:
    """Rewrite the live-tool panes that call a rewritten Graph.

    A pane calls a whole Graph, or one node of its own or a sibling Graph, and
    that node may be a call. A pane that names no output gets the first old one,
    because the Graph may expose more outputs than it published.
    """
    presentation = _object(document.get("presentation"))
    for view in _objects(presentation.get("views")):
        for pane in _objects(view.get("panes")):
            source = _object(pane.get("source"))
            if source.get("kind") != "live-tool":
                continue
            target = source.get("graph_id")
            target = graph_id if target is None else target
            if not isinstance(target, str):
                continue
            node_id = source.get("node_id")
            if isinstance(node_id, str):
                target = callees.get((target, node_id), "")
            elif node_id is not None:
                continue
            plan = plans.get(target)
            if plan is None:
                continue
            port = source.get("output_port")
            port = plan.first_output if port is None else port
            if isinstance(port, str):
                source["output_port"] = _output_name(plan, port, report)
            # The lookup never took a point. Its derived interface does, and the
            # pane would start sending the item's own coordinates.
            if (
                plan.name_only_lookup
                and source.get("query_lon_column") is None
                and source.get("query_lat_column") is None
            ):
                source["query_ignore_coordinates"] = True


# --- One Project ------------------------------------------------------------------


def _callees_first(calls: Mapping[str, list[str]]) -> list[str]:
    """Every Graph after the Graphs it calls.

    A cycle has no such order and no valid document holds one; the walk then
    leaves one of its calls unordered instead of running forever.
    """
    order: list[str] = []
    entered: set[str] = set()
    done: set[str] = set()
    for root in calls:
        stack = [root]
        while stack:
            graph_id = stack[-1]
            if graph_id not in entered:
                entered.add(graph_id)
                stack.extend(
                    callee
                    for callee in calls[graph_id]
                    if callee in calls and callee not in entered
                )
                continue
            stack.pop()
            if graph_id not in done:
                done.add(graph_id)
                order.append(graph_id)
    return order


def _upgrade_document(project_id: str, project: object) -> bool:
    """Rewrite one stored Project document; return whether anything changed."""
    if not isinstance(project, dict):
        return False
    graphs: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
    calls: dict[str, list[str]] = {}
    callees: dict[tuple[str, str], str] = {}
    with_boundary: set[str] = set()
    for graph in _objects(cast(dict[str, Any], project).get("graphs")):
        graph_id = graph.get("id")
        if not isinstance(graph_id, str):
            continue
        document = _object(graph.get("document"))
        graphs[graph_id] = (graph, document)
        calls[graph_id] = []
        for node in _objects(document.get("nodes")):
            node_id, operator_id = node.get("id"), node.get("operator_id")
            if _is_boundary_operator(operator_id):
                with_boundary.add(graph_id)
            elif node.get("kind") == "call" and isinstance(operator_id, str):
                calls[graph_id].append(operator_id)
                if isinstance(node_id, str):
                    callees[(graph_id, node_id)] = operator_id
    if not with_boundary:
        return False

    called = {callee for graph_calls in calls.values() for callee in graph_calls}
    report = _Report()
    plans: dict[str, _GraphPlan] = {}
    for graph_id in _callees_first(calls):
        graph, document = graphs[graph_id]
        sites = _rewrite_calls(document, plans, report)
        if graph_id in with_boundary:
            plans[graph_id] = _lift_boundary(
                graph_id,
                graph,
                document,
                sites,
                report,
                has_callers=graph_id in called,
            )
    for graph_id, (_graph, document) in graphs.items():
        _rewrite_live_tools(graph_id, document, plans, callees, report)
    for plan in plans.values():
        for public_name, defaults in plan.defaults.items():
            if (plan.graph_id, public_name) not in report.kept_defaults:
                # Every call feeds the input, so the value has no call to move to.
                report.lost_defaults.extend(
                    _LostDefault(plan.graph_id, public_name, origin)
                    for origin in defaults
                )
    report.log(project_id)
    return True


def _rewrite(
    name: str,
    column: str,
    change: Callable[[str, object], bool],
    primary_key: Mapping[str, sa.types.TypeEngine[Any]],
) -> None:
    connection = op.get_bind()
    keys = [sa.column(key, type_) for key, type_ in primary_key.items()]
    table = sa.table(name, *keys, sa.column(column, sa.JSON()))
    # Page by the full primary key so we never buffer an entire checkpoint history.
    page = sa.select(table).order_by(*keys).limit(100)
    query = page
    while rows := connection.execute(query).mappings().all():
        for row in rows:
            value = row[column]
            if change(str(row["project_id"]), value):
                connection.execute(
                    table.update()
                    .where(*(key == row[key] for key in keys))
                    .values({column: value})
                )
        last_key = tuple(rows[-1][key] for key in keys)
        query = page.where(sa.tuple_(*keys) > last_key)


def _rewrite_all(change: Callable[[str, object], bool]) -> None:
    project = {"workspace_id": sa.Uuid(), "project_id": sa.Uuid()}
    checkpoint = {**project, "revision": sa.Integer()}
    _rewrite("project_heads", "document", change, project)
    _rewrite("project_checkpoints", "document", change, checkpoint)


def upgrade() -> None:
    _rewrite_all(_upgrade_document)


def downgrade() -> None:
    """Change nothing in the documents.

    A document without boundary nodes already validates in the previous release,
    but its callable Graphs have no ports there: the derived names this migration
    wrote cannot be mapped back to the removed boundary nodes. Only a backup
    restores them, so the downgrade leaves every document exactly as it is.
    """
