"""Remove ``graph.input``/``graph.output`` boundary nodes and rewire their references.

A Graph's ports are derived from what its nodes leave open (ADR 0040), so the
boundary nodes that declared them by hand are removed and every reference to
their public names is rewritten to the derived name of the inner port that
replaces it. The naming rule of ADR 0040 is frozen here: a port name that is
unique in its direction stays bare, otherwise every colliding port becomes
``name@node_id`` with the id escaped (``%`` then ``@``), and a name over 255
characters is not exposed at all.

When no inner port can replace a public name — a pass-through, an output also
read inside, a partly fed list, a conflicting projection — the reference is
kept under ``name@boundary-node-id``. That node no longer exists, so the name
matches no real port and the call site reports it instead of silently reading
another port. Each such Graph is logged with its Project and a count.

Downgrading changes nothing in the documents. A document without boundary
nodes is valid in the previous release, but its callable Graphs have no ports
there, and only a backup restores the removed boundary nodes.
"""

import logging
from collections import Counter
from collections.abc import Callable, Container, Mapping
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
#: The longest port name an edge can store, in Unicode code points (ADR 0040).
_PORT_NAME_MAX_LENGTH = 255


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
    transport: _Transport


class _Producer(NamedTuple):
    """The inner output port a boundary output published, with its transport."""

    node_id: str
    port: str
    transport: _Transport


class _BoundaryInput(NamedTuple):
    node_id: str
    public_name: str | None
    consumers: list[_Consumer]
    #: A consumer no derived port can replace (pass-through, call node, malformed).
    broken: bool


class _BoundaryOutput(NamedTuple):
    node_id: str
    public_name: str | None
    producer: _Producer | None


class _InputPlan(NamedTuple):
    """How one old input public name maps to derived ports."""

    boundary_node_id: str
    unresolved_name: str
    consumers: tuple[_Consumer, ...]
    broken: bool


class _OutputPlan(NamedTuple):
    """How one old output public name maps to a derived port."""

    boundary_node_id: str
    unresolved_name: str
    producer: _Producer | None
    #: The derived name, or None when no inner port can replace the public name.
    new_name: str | None


class _GraphPlan(NamedTuple):
    """Everything one changed Graph needs, computed before any document is edited."""

    graph_id: str
    removed_node_ids: frozenset[str]
    inputs: Mapping[str, _InputPlan]
    outputs: Mapping[str, _OutputPlan]
    input_names: Mapping[tuple[str, str], str]
    #: Origins on removed nodes, by list index, replaced with their moved copies.
    origin_replacements: Mapping[int, list[dict[str, Any]]]
    first_output_name: str | None
    first_output_unresolved: bool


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


def _fresh_id(base: str, taken: set[str]) -> str:
    """``base`` when free, else ``base#2``, ``base#3`` …, recorded in ``taken``."""
    candidate = base
    suffix = 2
    while candidate in taken:
        candidate = f"{base}#{suffix}"
        suffix += 1
    taken.add(candidate)
    return candidate


def _transport_of(edge: dict[str, Any]) -> _Transport:
    return _Transport(
        projection=edge.get("projection"),
        conversion_path=edge.get("conversion_path"),
        collection_mode=edge.get("collection_mode"),
    )


def _derive_names(ports: set[tuple[str, str]]) -> dict[tuple[str, str], str]:
    """The frozen ADR 0040 naming rule over the ports a removal frees.

    The migration has no operator contracts, so it cannot see unrelated open
    ports. If one collides with a freed port, the bare name resolves to nothing
    and the call site shows an issue; it can never reach the wrong port.
    """
    occurrences = Counter(port for _node_id, port in ports)
    names: dict[tuple[str, str], str] = {}
    for node_id, port in ports:
        bare = occurrences[port] == 1 and "@" not in port
        name = port if bare else _qualified(port, node_id)
        if len(name) > _PORT_NAME_MAX_LENGTH:
            continue
        names[(node_id, port)] = name
    return names


def _classify_consumers(
    document: dict[str, Any],
    boundary_node_id: str,
    nodes_by_id: Mapping[str, dict[str, Any]],
    removed_ids: frozenset[str],
    call_node_ids: frozenset[str],
) -> tuple[list[_Consumer], bool]:
    """The enabled inner ports a boundary input fed, and whether any is broken.

    An edge to a missing node was inert in the old expansion and is ignored. An
    edge to another boundary node (a pass-through) or to a call node had real
    semantics no derived port can carry, so it marks the input broken.
    """
    consumers: list[_Consumer] = []
    broken = False
    for edge in _objects(document.get("edges")):
        if not _enabled(edge):
            continue
        if edge.get("from_node") != boundary_node_id:
            continue
        if edge.get("from_port") != _BOUNDARY_PORT:
            continue
        to_node = edge.get("to_node")
        to_port = edge.get("to_port")
        if not isinstance(to_node, str) or not isinstance(to_port, str) or not to_port:
            broken = True
            continue
        if to_node not in nodes_by_id:
            continue
        if to_node in removed_ids or to_node in call_node_ids:
            broken = True
            continue
        plug = edge.get("to_plug")
        consumers.append(
            _Consumer(
                node_id=to_node,
                port=to_port,
                plug=plug if isinstance(plug, str) else None,
                transport=_transport_of(edge),
            )
        )
    return consumers, broken


def _classify_producer(
    document: dict[str, Any],
    boundary_node_id: str,
    nodes_by_id: Mapping[str, dict[str, Any]],
    removed_ids: frozenset[str],
    call_node_ids: frozenset[str],
) -> _Producer | None:
    """The inner port a boundary output published; None when there is no equivalent."""
    for edge in _objects(document.get("edges")):
        if not _enabled(edge):
            continue
        if edge.get("to_node") != boundary_node_id:
            continue
        if edge.get("to_port") != _BOUNDARY_PORT:
            continue
        from_node = edge.get("from_node")
        from_port = edge.get("from_port")
        if (
            not isinstance(from_node, str)
            or not isinstance(from_port, str)
            or not from_port
        ):
            return None
        if from_node not in nodes_by_id:
            return None
        if from_node in removed_ids or from_node in call_node_ids:
            return None
        return _Producer(from_node, from_port, _transport_of(edge))
    return None


def _call_site_fed_names(
    entries: list[tuple[str, dict[str, Any], dict[str, Any]]],
    changed_graph_ids: frozenset[str],
) -> dict[str, set[str]]:
    """The public names some call site feeds, per changed Graph.

    A caller-supplied input beats a callee default, so a held value on a boundary
    input is dropped when any call node is fed at that public name.
    """
    fed: dict[str, set[str]] = {graph_id: set() for graph_id in changed_graph_ids}
    for _graph_id, _graph, document in entries:
        edges = _objects(document.get("edges"))
        origins = _objects(document.get("origins"))
        for node in _objects(document.get("nodes")):
            if node.get("kind") != "call":
                continue
            callee = node.get("operator_id")
            node_id = node.get("id")
            if not isinstance(callee, str) or callee not in fed:
                continue
            if not isinstance(node_id, str):
                continue
            for edge in edges:
                if not _enabled(edge) or edge.get("to_node") != node_id:
                    continue
                to_port = edge.get("to_port")
                if isinstance(to_port, str):
                    fed[callee].add(to_port)
            for origin in origins:
                if origin.get("to_node") != node_id:
                    continue
                to_port = origin.get("to_port")
                if isinstance(to_port, str):
                    fed[callee].add(to_port)
    return fed


def _plan_graph(
    graph_id: str,
    document: dict[str, Any],
    fed_names: set[str],
) -> _GraphPlan | None:
    """Analyse one Graph with boundary nodes, before anything is rewritten."""
    nodes = _objects(document.get("nodes"))
    boundary = [
        node for node in nodes if _is_boundary_operator(node.get("operator_id"))
    ]
    if not boundary:
        return None
    removed_ids = frozenset(
        node_id for node in boundary if isinstance((node_id := node.get("id")), str)
    )
    nodes_by_id = {
        node_id: node for node in nodes if isinstance((node_id := node.get("id")), str)
    }
    call_node_ids = frozenset(
        node_id
        for node in nodes
        if node.get("kind") == "call"
        and isinstance((node_id := node.get("id")), str)
        and node_id not in removed_ids
    )

    boundary_inputs: list[_BoundaryInput] = []
    boundary_outputs: list[_BoundaryOutput] = []
    for node in boundary:
        node_id = node.get("id")
        if not isinstance(node_id, str):
            continue
        config = _object(node.get("config"))
        public_name = config.get("public_name")
        if not isinstance(public_name, str) or not public_name:
            public_name = None
        if node.get("operator_id") == _GRAPH_INPUT:
            consumers, broken = _classify_consumers(
                document, node_id, nodes_by_id, removed_ids, call_node_ids
            )
            boundary_inputs.append(
                _BoundaryInput(node_id, public_name, consumers, broken)
            )
        else:
            producer = _classify_producer(
                document, node_id, nodes_by_id, removed_ids, call_node_ids
            )
            boundary_outputs.append(_BoundaryOutput(node_id, public_name, producer))

    # What still feeds or reads each port once the boundary nodes and their
    # edges are gone. A held value moves to its consumers unless a call site
    # feeds that public name, and then counts as a feeder itself.
    fed: set[tuple[str, str]] = set()
    read: set[tuple[str, str]] = set()
    for edge in _objects(document.get("edges")):
        if _in_names(edge.get("from_node"), removed_ids) or _in_names(
            edge.get("to_node"), removed_ids
        ):
            continue
        if not _enabled(edge):
            continue
        to_node, to_port = edge.get("to_node"), edge.get("to_port")
        if isinstance(to_node, str) and isinstance(to_port, str):
            fed.add((to_node, to_port))
        from_node, from_port = edge.get("from_node"), edge.get("from_port")
        if isinstance(from_node, str) and isinstance(from_port, str):
            read.add((from_node, from_port))

    inputs_by_node = {item.node_id: item for item in boundary_inputs}
    origin_replacements: dict[int, list[dict[str, Any]]] = {}
    origin_list = _items(document.get("origins"))
    taken_origin_ids = {
        origin_id
        for item in _objects(document.get("origins"))
        if isinstance((origin_id := item.get("id")), str)
    }
    for index, item in enumerate(origin_list):
        if not isinstance(item, dict):
            continue
        stored = cast(dict[str, Any], item)
        to_node = stored.get("to_node")
        if not _in_names(to_node, removed_ids):
            continue
        boundary_input = (
            inputs_by_node.get(to_node) if isinstance(to_node, str) else None
        )
        if (
            boundary_input is not None
            and boundary_input.public_name is not None
            and stored.get("to_port") == _BOUNDARY_PORT
            and boundary_input.public_name not in fed_names
            and boundary_input.consumers
        ):
            copies: list[dict[str, Any]] = []
            claimed: set[tuple[str, str]] = set()
            base_id = stored.get("id")
            if isinstance(base_id, str):
                taken_origin_ids.discard(base_id)
            for consumer in boundary_input.consumers:
                slot = (
                    consumer.node_id,
                    consumer.plug if consumer.plug is not None else consumer.port,
                )
                if slot in claimed:
                    continue
                claimed.add(slot)
                copy = dict(stored)
                copy["to_node"] = consumer.node_id
                copy["to_port"] = consumer.port
                copy["to_plug"] = consumer.plug
                if not copies and isinstance(base_id, str):
                    copy["id"] = base_id
                    taken_origin_ids.add(base_id)
                else:
                    copy["id"] = _fresh_id(
                        base_id if isinstance(base_id, str) else "origin",
                        taken_origin_ids,
                    )
                copies.append(copy)
            origin_replacements[index] = copies
        else:
            origin_replacements[index] = []

    for index, item in enumerate(origin_list):
        if not isinstance(item, dict):
            continue
        stored = cast(dict[str, Any], item)
        candidates = origin_replacements.get(index)
        if candidates is None:
            candidates = [stored]
        for candidate in candidates:
            to_node, to_port = candidate.get("to_node"), candidate.get("to_port")
            if isinstance(to_node, str) and isinstance(to_port, str):
                fed.add((to_node, to_port))

    exposed_inputs = {
        (consumer.node_id, consumer.port)
        for item in boundary_inputs
        for consumer in item.consumers
    } - fed
    exposed_outputs = {
        (item.producer.node_id, item.producer.port)
        for item in boundary_outputs
        if item.producer is not None
    } - read
    input_names = _derive_names(exposed_inputs)
    output_names = _derive_names(exposed_outputs)

    inputs: dict[str, _InputPlan] = {}
    for item in boundary_inputs:
        if item.public_name is None or item.public_name in inputs:
            continue
        inputs[item.public_name] = _InputPlan(
            boundary_node_id=item.node_id,
            unresolved_name=_qualified(item.public_name, item.node_id),
            consumers=tuple(item.consumers),
            broken=item.broken,
        )
    outputs: dict[str, _OutputPlan] = {}
    first_output_name: str | None = None
    first_output_unresolved = False
    for item in boundary_outputs:
        if item.public_name is None or item.public_name in outputs:
            continue
        unresolved_name = _qualified(item.public_name, item.node_id)
        new_name = (
            output_names.get((item.producer.node_id, item.producer.port))
            if item.producer is not None
            else None
        )
        outputs[item.public_name] = _OutputPlan(
            boundary_node_id=item.node_id,
            unresolved_name=unresolved_name,
            producer=item.producer,
            new_name=new_name,
        )
        if first_output_name is None:
            first_output_name = new_name if new_name is not None else unresolved_name
            first_output_unresolved = new_name is None

    return _GraphPlan(
        graph_id=graph_id,
        removed_node_ids=removed_ids,
        inputs=inputs,
        outputs=outputs,
        input_names=input_names,
        origin_replacements=origin_replacements,
        first_output_name=first_output_name,
        first_output_unresolved=first_output_unresolved,
    )


def _remove_where(
    container: dict[str, Any],
    key: str,
    predicate: Callable[[object], bool],
) -> bool:
    """Drop the list items matching ``predicate``; other shapes are left as they are."""
    items = container.get(key)
    if not isinstance(items, list):
        return False
    raw = cast(list[object], items)
    kept = [item for item in raw if not predicate(item)]
    if len(kept) == len(raw):
        return False
    container[key] = kept
    return True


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
) -> tuple[dict[str, Any], bool] | None:
    """One View without the panes addressing removed nodes; None drops the View."""
    panes = view.get("panes")
    if not isinstance(panes, list):
        return view, False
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
        return view, False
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
    return new_view, True


def _prune_views(presentation: dict[str, Any], removed_ids: frozenset[str]) -> bool:
    views = presentation.get("views")
    if not isinstance(views, list):
        return False
    raw_views = cast(list[object], views)
    changed = False
    kept: list[object] = []
    for view in raw_views:
        if not isinstance(view, dict):
            kept.append(view)
            continue
        result = _prune_view(cast(dict[str, Any], view), removed_ids)
        if result is None:
            changed = True
            continue
        new_view, view_changed = result
        kept.append(new_view)
        changed |= view_changed
    if changed:
        presentation["views"] = kept
    return changed


def _remove_boundary(
    graph: dict[str, Any],
    document: dict[str, Any],
    plan: _GraphPlan,
) -> bool:
    """Remove one Graph's boundary nodes and everything that addressed them."""
    removed_ids = plan.removed_node_ids
    changed = _remove_where(
        document,
        "nodes",
        lambda item: isinstance(item, dict)
        and _is_boundary_operator(cast(dict[str, Any], item).get("operator_id")),
    )
    changed |= _remove_where(
        document,
        "edges",
        lambda item: isinstance(item, dict)
        and (
            _in_names(cast(dict[str, Any], item).get("from_node"), removed_ids)
            or _in_names(cast(dict[str, Any], item).get("to_node"), removed_ids)
        ),
    )
    origins = document.get("origins")
    if isinstance(origins, list) and plan.origin_replacements:
        raw_origins = cast(list[object], origins)
        new_origins: list[object] = []
        for index, item in enumerate(raw_origins):
            replacement = plan.origin_replacements.get(index)
            if replacement is None:
                new_origins.append(item)
            else:
                new_origins.extend(replacement)
        if new_origins != raw_origins:
            document["origins"] = new_origins
            changed = True
    generations = graph.get("refresh_generations")
    if isinstance(generations, dict):
        stored_generations = cast(dict[str, Any], generations)
        kept_generations = {
            key: value
            for key, value in stored_generations.items()
            if key not in removed_ids
        }
        if kept_generations != stored_generations:
            graph["refresh_generations"] = kept_generations
            changed = True
    presentation = _object(document.get("presentation"))
    changed |= _remove_where(
        presentation,
        "links",
        lambda item: isinstance(item, dict)
        and _in_names(cast(dict[str, Any], item).get("source_node_id"), removed_ids),
    )
    for annotation in _objects(presentation.get("annotations")):
        members = annotation.get("member_ids")
        if isinstance(members, list):
            raw_members = cast(list[object], members)
            kept_members = [
                member for member in raw_members if not _in_names(member, removed_ids)
            ]
            if kept_members != raw_members:
                annotation["member_ids"] = kept_members
                changed = True
    for agent in _objects(document.get("agents")):
        changed |= _remove_where(
            agent,
            "context",
            lambda item: isinstance(item, dict)
            and _in_names(cast(dict[str, Any], item).get("node_id"), removed_ids),
        )
        changed |= _remove_where(
            agent,
            "tools",
            lambda item: isinstance(item, dict)
            and _in_names(cast(dict[str, Any], item).get("node_id"), removed_ids),
        )
    changed |= _prune_views(presentation, removed_ids)
    return changed


def _concat_paths(first: Any, second: Any) -> list[Any]:
    """Two raw conversion paths in flow order; malformed values contribute nothing."""
    combined: list[Any] = []
    for value in (first, second):
        if isinstance(value, list):
            combined.extend(cast(list[Any], value))
    return combined


def _map_mode(first: Any, second: Any) -> str:
    return "map" if "map" in (first, second) else "direct"


def _set_if_changed(item: dict[str, Any], key: str, value: Any, default: Any) -> bool:
    if item.get(key, default) == value:
        return False
    item[key] = value
    return True


def _input_conflict(source: dict[str, Any], consumer: _Consumer) -> bool:
    """Whether a caller edge and an inner edge cannot share one stored edge.

    An edge applies its projection before its conversions, so a caller transport
    followed by an inner projection has no equivalent and stays unresolved.
    """
    if consumer.transport.projection is None:
        return False
    return source.get("projection") is not None or bool(source.get("conversion_path"))


def _origin_conflict(consumer: _Consumer) -> bool:
    """An origin carries no projection, so an inner projection has no equivalent."""
    return consumer.transport.projection is not None


def _input_resolvable(
    source: dict[str, Any],
    input_plan: _InputPlan,
    plan: _GraphPlan,
    *,
    origin: bool,
) -> bool:
    consumers = input_plan.consumers
    if not consumers or input_plan.broken:
        return False
    for consumer in consumers:
        if (consumer.node_id, consumer.port) not in plan.input_names:
            return False
        if origin:
            if _origin_conflict(consumer):
                return False
        elif _input_conflict(source, consumer):
            return False
    return True


def _register_plug(
    node: dict[str, Any],
    node_id: str,
    base_id: str,
    port: str,
    taken_by_node: dict[str, set[str]],
) -> str:
    """Give a call node a plug for a derived name and return its id."""
    taken = taken_by_node.get(node_id)
    if taken is None:
        taken = {
            plug_id
            for plug in _objects(node.get("input_plugs"))
            if isinstance((plug_id := plug.get("id")), str)
        }
        taken_by_node[node_id] = taken
    plug_id = _fresh_id(base_id, taken)
    plugs = node.get("input_plugs")
    if not isinstance(plugs, list):
        plugs = []
        node["input_plugs"] = plugs
    cast(list[Any], plugs).append({"id": plug_id, "port": port})
    return plug_id


def _copy_id(item: dict[str, Any], index: int, taken: set[str], fallback: str) -> str:
    """The id of one replacement copy: the original for the first, fresh after."""
    base = item.get("id")
    if index == 0 and isinstance(base, str):
        taken.discard(base)
        taken.add(base)
        return base
    return _fresh_id(base if isinstance(base, str) else fallback, taken)


def _rewrite_input_connection(
    item: dict[str, Any],
    node: dict[str, Any],
    node_id: str,
    plan: _GraphPlan,
    public_name: str,
    taken_ids: set[str],
    taken_plugs: dict[str, set[str]],
    unresolved: Counter[str],
    *,
    origin: bool,
) -> list[dict[str, Any]]:
    """One caller connection into an old input name, as one connection per consumer."""
    input_plan = plan.inputs[public_name]
    if not _input_resolvable(item, input_plan, plan, origin=origin):
        rewritten = dict(item)
        rewritten["to_port"] = input_plan.unresolved_name
        rewritten["to_plug"] = None
        unresolved[plan.graph_id] += 1
        return [rewritten]
    copies: list[dict[str, Any]] = []
    for index, consumer in enumerate(input_plan.consumers):
        copy = dict(item)
        copy["id"] = _copy_id(item, index, taken_ids, "origin" if origin else "edge")
        copy["to_port"] = plan.input_names[(consumer.node_id, consumer.port)]
        if consumer.plug is not None:
            copy["to_plug"] = _register_plug(
                node, node_id, consumer.plug, copy["to_port"], taken_plugs
            )
        else:
            copy["to_plug"] = None
        _set_if_changed(
            copy,
            "collection_mode",
            _map_mode(item.get("collection_mode"), consumer.transport.collection_mode),
            "direct",
        )
        _set_if_changed(
            copy,
            "conversion_path",
            _concat_paths(
                item.get("conversion_path"), consumer.transport.conversion_path
            ),
            [],
        )
        if not origin:
            projection = consumer.transport.projection
            if projection is None:
                projection = item.get("projection")
            _set_if_changed(copy, "projection", projection, None)
        copies.append(copy)
    return copies


def _rewrite_output_edge(
    edge: dict[str, Any],
    plan: _GraphPlan,
    public_name: str,
    unresolved: Counter[str],
) -> dict[str, Any]:
    """One caller edge out of an old output name, with the inner transport in front."""
    output_plan = plan.outputs[public_name]
    producer = output_plan.producer
    conflict = (
        edge.get("projection") is not None
        and producer is not None
        and (
            producer.transport.projection is not None
            or bool(producer.transport.conversion_path)
        )
    )
    if output_plan.new_name is not None and producer is not None and not conflict:
        rewritten = dict(edge)
        rewritten["from_port"] = output_plan.new_name
        projection = producer.transport.projection
        if projection is None:
            projection = edge.get("projection")
        _set_if_changed(rewritten, "projection", projection, None)
        _set_if_changed(
            rewritten,
            "conversion_path",
            _concat_paths(
                producer.transport.conversion_path, edge.get("conversion_path")
            ),
            [],
        )
        _set_if_changed(
            rewritten,
            "collection_mode",
            _map_mode(producer.transport.collection_mode, edge.get("collection_mode")),
            "direct",
        )
        return rewritten
    rewritten = dict(edge)
    rewritten["from_port"] = output_plan.unresolved_name
    unresolved[plan.graph_id] += 1
    return rewritten


def _string_ids(items: list[object]) -> set[str]:
    """The string ``id`` values of the objects in a raw stored list."""
    taken: set[str] = set()
    for item in items:
        if isinstance(item, dict):
            item_id = cast(dict[str, Any], item).get("id")
            if isinstance(item_id, str):
                taken.add(item_id)
    return taken


def _rewrite_call_edges(
    document: dict[str, Any],
    calls: Mapping[str, tuple[dict[str, Any], _GraphPlan]],
    unresolved: Counter[str],
) -> bool:
    edges = document.get("edges")
    if not isinstance(edges, list) or not calls:
        return False
    raw_edges = cast(list[object], edges)
    taken_ids = _string_ids(raw_edges)
    taken_plugs: dict[str, set[str]] = {}
    new_edges: list[object] = []
    for item in raw_edges:
        if not isinstance(item, dict):
            new_edges.append(item)
            continue
        stored = cast(dict[str, Any], item)
        if not _enabled(stored):
            new_edges.append(stored)
            continue
        replacements = [stored]
        from_node = stored.get("from_node")
        if isinstance(from_node, str) and from_node in calls:
            _node, plan = calls[from_node]
            public_name = stored.get("from_port")
            if isinstance(public_name, str) and public_name in plan.outputs:
                replacements = [
                    _rewrite_output_edge(edge, plan, public_name, unresolved)
                    for edge in replacements
                ]
        to_node = stored.get("to_node")
        if isinstance(to_node, str) and to_node in calls:
            node, plan = calls[to_node]
            public_name = stored.get("to_port")
            if isinstance(public_name, str) and public_name in plan.inputs:
                rewritten: list[dict[str, Any]] = []
                for edge in replacements:
                    rewritten.extend(
                        _rewrite_input_connection(
                            edge,
                            node,
                            to_node,
                            plan,
                            public_name,
                            taken_ids,
                            taken_plugs,
                            unresolved,
                            origin=False,
                        )
                    )
                replacements = rewritten
        new_edges.extend(replacements)
    if new_edges == raw_edges:
        return False
    document["edges"] = new_edges
    return True


def _rewrite_call_origins(
    document: dict[str, Any],
    calls: Mapping[str, tuple[dict[str, Any], _GraphPlan]],
    unresolved: Counter[str],
) -> bool:
    origins = document.get("origins")
    if not isinstance(origins, list) or not calls:
        return False
    raw_origins = cast(list[object], origins)
    taken_ids = _string_ids(raw_origins)
    taken_plugs: dict[str, set[str]] = {}
    new_origins: list[object] = []
    for item in raw_origins:
        if not isinstance(item, dict):
            new_origins.append(item)
            continue
        stored = cast(dict[str, Any], item)
        to_node = stored.get("to_node")
        if not isinstance(to_node, str) or to_node not in calls:
            new_origins.append(stored)
            continue
        node, plan = calls[to_node]
        public_name = stored.get("to_port")
        if not isinstance(public_name, str) or public_name not in plan.inputs:
            new_origins.append(stored)
            continue
        new_origins.extend(
            _rewrite_input_connection(
                stored,
                node,
                to_node,
                plan,
                public_name,
                taken_ids,
                taken_plugs,
                unresolved,
                origin=True,
            )
        )
    if new_origins == raw_origins:
        return False
    document["origins"] = new_origins
    return True


def _output_name_for(
    plan: _GraphPlan,
    public_name: str,
    unresolved: Counter[str],
) -> str:
    output_plan = plan.outputs[public_name]
    if output_plan.new_name is not None:
        return output_plan.new_name
    unresolved[plan.graph_id] += 1
    return output_plan.unresolved_name


def _rewrite_call_links(
    document: dict[str, Any],
    calls: Mapping[str, tuple[dict[str, Any], _GraphPlan]],
    unresolved: Counter[str],
) -> bool:
    presentation = _object(document.get("presentation"))
    links = presentation.get("links")
    if not isinstance(links, list) or not calls:
        return False
    changed = False
    for item in cast(list[object], links):
        if not isinstance(item, dict):
            continue
        link = cast(dict[str, Any], item)
        source_node = link.get("source_node_id")
        if not isinstance(source_node, str) or source_node not in calls:
            continue
        _node, plan = calls[source_node]
        port_name = link.get("source_port_name")
        if not isinstance(port_name, str) or port_name not in plan.outputs:
            continue
        new_name = _output_name_for(plan, port_name, unresolved)
        if new_name != port_name:
            link["source_port_name"] = new_name
            changed = True
    return changed


def _rewrite_call_agent_context(
    document: dict[str, Any],
    calls: Mapping[str, tuple[dict[str, Any], _GraphPlan]],
    unresolved: Counter[str],
) -> bool:
    agents = document.get("agents")
    if not isinstance(agents, list) or not calls:
        return False
    changed = False
    for item in cast(list[object], agents):
        if not isinstance(item, dict):
            continue
        agent = cast(dict[str, Any], item)
        context = agent.get("context")
        if not isinstance(context, list):
            continue
        for entry in cast(list[object], context):
            if not isinstance(entry, dict):
                continue
            link = cast(dict[str, Any], entry)
            node_id = link.get("node_id")
            if not isinstance(node_id, str) or node_id not in calls:
                continue
            _node, plan = calls[node_id]
            port = link.get("port")
            if not isinstance(port, str) or port not in plan.outputs:
                continue
            new_name = _output_name_for(plan, port, unresolved)
            if new_name != port:
                link["port"] = new_name
                changed = True
    return changed


def _rewrite_live_tool_panes(
    document: dict[str, Any],
    plans: Mapping[str, _GraphPlan],
    unresolved: Counter[str],
) -> bool:
    presentation = _object(document.get("presentation"))
    views = presentation.get("views")
    if not isinstance(views, list) or not plans:
        return False
    changed = False
    for item in cast(list[object], views):
        if not isinstance(item, dict):
            continue
        view = cast(dict[str, Any], item)
        panes = view.get("panes")
        if not isinstance(panes, list):
            continue
        for entry in cast(list[object], panes):
            if not isinstance(entry, dict):
                continue
            pane = cast(dict[str, Any], entry)
            source = pane.get("source")
            if not isinstance(source, dict):
                continue
            stored_source = cast(dict[str, Any], source)
            if stored_source.get("kind") != "live-tool":
                continue
            graph_id = stored_source.get("graph_id")
            if not isinstance(graph_id, str) or graph_id not in plans:
                continue
            if stored_source.get("node_id") is not None:
                continue
            plan = plans[graph_id]
            output_port = stored_source.get("output_port")
            if isinstance(output_port, str) and output_port in plan.outputs:
                new_name = _output_name_for(plan, output_port, unresolved)
                if new_name != output_port:
                    stored_source["output_port"] = new_name
                    changed = True
            elif output_port is None and plan.first_output_name is not None:
                stored_source["output_port"] = plan.first_output_name
                changed = True
                if plan.first_output_unresolved:
                    unresolved[graph_id] += 1
    return changed


def _rewrite_references(
    document: dict[str, Any],
    plans: Mapping[str, _GraphPlan],
    unresolved: Counter[str],
) -> bool:
    """Rewrite every reference to a changed Graph inside this Graph."""
    calls: dict[str, tuple[dict[str, Any], _GraphPlan]] = {}
    for node in _objects(document.get("nodes")):
        if node.get("kind") != "call":
            continue
        callee = node.get("operator_id")
        node_id = node.get("id")
        if isinstance(callee, str) and callee in plans and isinstance(node_id, str):
            calls[node_id] = (node, plans[callee])
    changed = _rewrite_call_edges(document, calls, unresolved)
    changed |= _rewrite_call_origins(document, calls, unresolved)
    changed |= _rewrite_call_links(document, calls, unresolved)
    changed |= _rewrite_call_agent_context(document, calls, unresolved)
    changed |= _rewrite_live_tool_panes(document, plans, unresolved)
    return changed


def _upgrade_document(project_id: str, project: object) -> bool:
    """Rewrite one stored Project document; return whether anything changed."""
    if not isinstance(project, dict):
        return False
    stored = cast(dict[str, Any], project)
    entries: list[tuple[str, dict[str, Any], dict[str, Any]]] = []
    for graph in _objects(stored.get("graphs")):
        graph_id = graph.get("id")
        if isinstance(graph_id, str):
            entries.append((graph_id, graph, _object(graph.get("document"))))
    changed_graph_ids = frozenset(
        graph_id
        for graph_id, _graph, document in entries
        if any(
            _is_boundary_operator(node.get("operator_id"))
            for node in _objects(document.get("nodes"))
        )
    )
    if not changed_graph_ids:
        return False
    fed_names = _call_site_fed_names(entries, changed_graph_ids)
    plans: dict[str, _GraphPlan] = {}
    for graph_id, _graph, document in entries:
        if graph_id not in changed_graph_ids:
            continue
        plan = _plan_graph(graph_id, document, fed_names.get(graph_id, set()))
        if plan is not None:
            plans[graph_id] = plan
    if not plans:
        return False
    unresolved: Counter[str] = Counter()
    changed = False
    for graph_id, graph, document in entries:
        plan = plans.get(graph_id)
        if plan is not None:
            changed |= _remove_boundary(graph, document, plan)
        changed |= _rewrite_references(document, plans, unresolved)
    for graph_id, count in sorted(unresolved.items()):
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
    return changed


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
