"""Fold every Graph of a Project onto one canvas (ADR 0041).

A Project held several Graphs, each with its own nodes, edges and presentation. Now
it has one canvas, and a Graph is a named frame on it. Documents are rewritten as
stored JSON, head and checkpoints alike, and so are the rows that name a node by the
Graph it was in.

**Ids.** Two Graphs could each have a node ``read``. One map per Project, built from
the head, every checkpoint and every table row, gives an id to one Graph only: the
first in the head's order, then the Graphs that are gone, by id. The others get
``read-1f0c3a``, a suffix made from the Graph and the old id. An input plug keeps its
id, because it enters the fingerprint of a step. No other changed id does, so every
stored result still answers for its step.

**Port names.** ADR 0040 names a port of a called Graph ``name@node_id`` when two
nodes have it, and a call nests that name again. Wherever such a name is stored, the
node ids in it follow the map. A name that grows past the stored limit is replaced by
one that matches no port, as revision 0015 does, so the call reports it.

**Graphs.** The first Graph of a document was its main canvas. Unless something calls
it, its steps stand free and each section on it becomes a Graph. Every other Graph
becomes a frame around its own steps, and the sections inside it are dissolved. The
frames are set side by side.

**Instances.** A pointer named the Graph its node was in and the calls on the way
there, but not the Graph the Run started from. The calls are found again in the head,
then in the newest checkpoint that still has them. A pointer nothing explains goes,
with its history. ``node_results`` and ``map_item_results`` are not touched.

Command receipts are cleared and every room gets a new epoch, because a command
signed against the old document means nothing for the new one. The tables of the
retired canvas Agents are dropped.

These keep the ids they were written with, as records of what was true then:
``artifact_objects.library_provenance``, ``feedback_reports``, and the error details
in ``instance_pointers`` and ``project_runs``.

A downgrade restores the empty schema only. The previous release cannot read one
canvas whose wires cross its Graphs, so with a Project in the database the downgrade
refuses, and a backup is the way back.
"""

import json
import logging
import math
from collections import defaultdict
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from hashlib import sha256
from typing import Any, Literal, NamedTuple, cast
from uuid import UUID, uuid4

import sqlalchemy as sa
from alembic import op

from grafy_persistence.column_types import UTCDateTime

revision = "0016_single_project_canvas"
down_revision = "0015_derived_graph_ports"
branch_labels = None
depends_on = None

logger = logging.getLogger(__name__)

_SCHEMA_VERSION = 8
#: Every stored id and port name, in Unicode code points.
_IDENTIFIER_MAX_LENGTH = 255
_VIEWS_MAX_COUNT = 100

_UNTITLED = "Untitled graph"
#: Leaves room for a number behind a repeated title, whose limit is 160.
_TITLE_MAX_LENGTH = 150
_DEFAULT_COLOR = "#475569"

_GRID = 25
#: Between two Graphs. A frame is drawn up to 75 px outside its members.
_GRAPH_GAP = 200
#: The width to reserve for a box that was never resized.
_NODE_WIDTH = 300
_CARD_WIDTH = 500

_PAGE_SIZE = 100

type _Json = dict[str, Any]
type _Category = Literal[
    "graph", "node", "edge", "origin", "card", "binding", "note", "view"
]
#: Per Graph, its node ids. A call node maps to the Graph it calls.
type _Calls = dict[str, dict[str, str | None]]


# --- Reading stored JSON ----------------------------------------------------------


def _object(value: object) -> _Json:
    """The stored object, or an empty one for any other shape."""
    return cast(_Json, value) if isinstance(value, dict) else {}


def _objects(value: object) -> list[_Json]:
    """The objects in a stored list."""
    if not isinstance(value, list):
        return []
    items = cast(list[object], value)
    return [cast(_Json, item) for item in items if isinstance(item, dict)]


def _text(item: _Json, key: str) -> str | None:
    value = item.get(key)
    return value if isinstance(value, str) else None


def _strings(value: object) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item for item in cast(list[object], value) if isinstance(item, str)]


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return value


class _Definition(NamedTuple):
    """One Graph of a stored Project document."""

    id: str
    stored: _Json
    document: _Json
    presentation: _Json


def _definitions(project: object) -> list[_Definition] | None:
    """The Graphs of a stored document, or ``None`` when it does not hold any list."""
    graphs = _object(project).get("graphs")
    if not isinstance(graphs, list):
        return None
    found: list[_Definition] = []
    for graph in _objects(cast(object, graphs)):
        graph_id = _text(graph, "id")
        if graph_id is None:
            continue
        document = _object(graph.get("document"))
        presentation = _object(document.get("presentation"))
        found.append(_Definition(graph_id, graph, document, presentation))
    return found


def _calls_in(definitions: Iterable[_Definition]) -> _Calls:
    calls: _Calls = {}
    for graph in definitions:
        nodes = calls.setdefault(graph.id, {})
        for node in _objects(graph.document.get("nodes")):
            node_id = _text(node, "id")
            if node_id is not None:
                is_call = node.get("kind") == "call"
                nodes[node_id] = _text(node, "operator_id") if is_call else None
    return calls


# --- One id map per Project -------------------------------------------------------


@dataclass
class _Ids:
    """The new id of everything a Project ever stored, by the Graph it was in."""

    #: Per category, the ids each Graph used. A dict keeps them in the order read.
    _seen: defaultdict[_Category, defaultdict[str, dict[str, None]]] = field(
        default_factory=lambda: defaultdict(lambda: defaultdict(dict))
    )
    _new: dict[tuple[_Category, str, str], str] = field(
        default_factory=dict[tuple[_Category, str, str], str]
    )

    def add(self, category: _Category, graph_id: str, old_id: str | None) -> None:
        if old_id is not None:
            self._seen[category][graph_id][old_id] = None

    def add_document(self, definitions: Iterable[_Definition]) -> None:
        for graph in definitions:
            document, presentation = graph.document, graph.presentation
            stored: tuple[tuple[_Category, object], ...] = (
                ("node", document.get("nodes")),
                ("edge", document.get("edges")),
                ("origin", document.get("origins")),
                ("card", presentation.get("cards")),
                ("binding", presentation.get("bindings")),
                ("view", presentation.get("views")),
            )
            for category, items in stored:
                for item in _objects(items):
                    self.add(category, graph.id, _text(item, "id"))
            for annotation in _objects(presentation.get("annotations")):
                is_section = annotation.get("kind") == "section"
                category = "graph" if is_section else "note"
                self.add(category, graph.id, _text(annotation, "id"))

    def settle(self, graph_order: list[str]) -> None:
        """Decide every new id. The first Graph in order to use an id keeps it."""
        for category, by_graph in self._seen.items():
            rank = {graph_id: index for index, graph_id in enumerate(graph_order)}
            ordered = sorted(
                by_graph, key=lambda graph_id: (rank.get(graph_id, len(rank)), graph_id)
            )
            # A new id also stays clear of every old one, whoever keeps that.
            reserved = {old_id for ids in by_graph.values() for old_id in ids}
            kept: set[str] = set()
            if category == "graph":
                # A Graph keeps its own id, so a section can never take it.
                kept.update(graph_order)
                reserved.update(graph_order)
            for graph_id in ordered:
                for old_id in by_graph[graph_id]:
                    new_id = old_id
                    if old_id in kept:
                        new_id = _suffixed_id(graph_id, old_id, reserved)
                        reserved.add(new_id)
                    kept.add(new_id)
                    self._new[category, graph_id, old_id] = new_id

    def of(
        self, category: _Category, graph_id: str, item: _Json, key: str = "id"
    ) -> str | None:
        """The new id for the one ``item`` holds under ``key``."""
        old_id = _text(item, key)
        if old_id is None:
            return None
        return self._new.get((category, graph_id, old_id), old_id)

    def of_node(self, graph_id: str, old_id: str) -> str:
        return self._new.get(("node", graph_id, old_id), old_id)


def _digest(text: str) -> str:
    return sha256(text.encode("utf-8", "surrogatepass")).hexdigest()


def _suffixed_id(graph_id: str, old_id: str, taken: set[str]) -> str:
    """``old_id`` with a short hash behind it, so that a required prefix stays."""
    ending = suffix = f"-{_digest(f'{graph_id}\0{old_id}')[:6]}"
    attempt = 2
    while True:
        candidate = old_id[: _IDENTIFIER_MAX_LENGTH - len(ending)] + ending
        if candidate not in taken:
            return candidate
        ending = f"{suffix}-{attempt}"
        attempt += 1


# --- Port names that carry node ids -----------------------------------------------


def _escape(identifier: str) -> str:
    """The ADR 0040 escape: ``%`` first, then ``@``, so the last ``@`` splits a name."""
    return identifier.replace("%", "%25").replace("@", "%40")


class _PortNames:
    """Rewrites the node ids inside the port names of one document."""

    def __init__(self, calls: _Calls, ids: _Ids) -> None:
        self._calls = calls
        self._ids = ids
        self._by_segment = {
            graph_id: {_escape(node_id): node_id for node_id in nodes}
            for graph_id, nodes in calls.items()
        }

    def on_node(
        self, graph_id: str, node_id: str | None, name: str | None
    ) -> str | None:
        """A port or type variable of one node. Only a call has derived names."""
        callee = self._calls.get(graph_id, {}).get(node_id or "")
        if callee is None or name is None:
            return name
        return self.of_graph(callee, name)

    def of_graph(self, graph_id: str, name: str) -> str:
        """A name a Graph exposes. One that names no node of it stays as it is."""
        inner_name, at, segment = name.rpartition("@")
        node_id = self._by_segment.get(graph_id, {}).get(segment) if at else None
        if node_id is None:
            return name
        callee = self._calls[graph_id][node_id]
        new_inner = inner_name if callee is None else self.of_graph(callee, inner_name)
        new_name = f"{new_inner}@{_escape(self._ids.of_node(graph_id, node_id))}"
        if len(new_name) <= _IDENTIFIER_MAX_LENGTH:
            return new_name
        # An escaped id has ``%`` only in ``%25`` and ``%40``, so this matches no port.
        ending = f"@%~{_digest(new_name)[:16]}"
        return inner_name[: _IDENTIFIER_MAX_LENGTH - len(ending)] + ending


# --- Views ------------------------------------------------------------------------


def _is_orphaned_live_tool(source: _Json, graph_id: str, calls: _Calls) -> bool:
    """Whether a live tool runs a Graph or a step that is not in the document."""
    if source.get("kind") != "live-tool":
        return False
    nodes = calls.get(_text(source, "graph_id") or graph_id)
    if nodes is None:
        return True
    node_id = _text(source, "node_id")
    return node_id is not None and node_id not in nodes


def _without_panes(node: object, dropped: set[str | None]) -> object:
    """The split tree without its dropped panes, collapsing empty branches."""
    stored = _object(node)
    if stored.get("kind") == "leaf":
        return None if _text(stored, "pane_id") in dropped else node
    if stored.get("kind") != "split":
        return node
    first = _without_panes(stored.get("first"), dropped)
    second = _without_panes(stored.get("second"), dropped)
    if first is None:
        return second
    if second is None:
        return first
    return {**stored, "first": first, "second": second}


def _surviving_views(graph: _Definition, calls: _Calls) -> list[_Json]:
    """The Views without panes that run something gone, and without empty Views."""
    surviving: list[_Json] = []
    for view in _objects(graph.presentation.get("views")):
        panes = _objects(view.get("panes"))
        dropped = {
            _text(pane, "id")
            for pane in panes
            if _is_orphaned_live_tool(_object(pane.get("source")), graph.id, calls)
        }
        if not dropped:
            surviving.append(view)
            continue
        root = _without_panes(view.get("root"), dropped)
        if root is None:
            continue
        kept: list[_Json] = []
        for pane in panes:
            if _text(pane, "id") in dropped:
                continue
            source = _object(pane.get("source"))
            targets = source.get("target_map_pane_ids")
            if isinstance(targets, list):
                left = [item for item in _strings(targets) if item not in dropped]
                pane = {**pane, "source": {**source, "target_map_pane_ids": left}}
            kept.append(pane)
        surviving.append({**view, "root": root, "panes": kept})
    return surviving


# --- One document -----------------------------------------------------------------


class _Offset(NamedTuple):
    dx: float
    dy: float

    def move(self, position: Any) -> Any:
        x, y = _number(_object(position).get("x")), _number(_object(position).get("y"))
        if x is None or y is None:
            return position
        return {"x": x + self.dx, "y": y + self.dy}


class _Bounds(NamedTuple):
    left: float
    top: float
    right: float


def _bounds(graph: _Definition) -> _Bounds | None:
    """The space one Graph takes on its own canvas, or ``None`` for an empty one."""
    boxes: list[tuple[_Json, float]] = [
        *((node, _NODE_WIDTH) for node in _objects(graph.document.get("nodes"))),
        *((card, _CARD_WIDTH) for card in _objects(graph.presentation.get("cards"))),
        *((note, 0) for note in _objects(graph.presentation.get("annotations"))),
    ]
    found: list[_Bounds] = []
    for item, usual_width in boxes:
        position = _object(item.get("position"))
        x, y = _number(position.get("x")), _number(position.get("y"))
        if x is None or y is None:
            continue
        width = _number(_object(item.get("layout")).get("width")) or usual_width
        found.append(_Bounds(x, y, x + width))
    if not found:
        return None
    return _Bounds(
        left=min(box.left for box in found),
        top=min(box.top for box in found),
        right=max(box.right for box in found),
    )


def _unique_title(title: object, taken: set[str]) -> str:
    """A section's title as a Graph name no other Graph of the Project has."""
    text = title.strip()[:_TITLE_MAX_LENGTH].strip() if isinstance(title, str) else ""
    base = name = text or _UNTITLED
    number = 2
    while name.casefold() in taken:
        name = f"{base} ({number})"
        number += 1
    taken.add(name.casefold())
    return name


@dataclass(frozen=True, slots=True)
class _Members:
    """Which Graph each step, card and note of one old Graph goes into."""

    #: The one Graph all of it goes into, or ``None`` when its sections decide.
    whole: str | None = None
    by_section: Mapping[str, str] = field(default_factory=dict[str, str])

    def graph_of(self, item: _Json) -> str | None:
        if self.whole is not None:
            return self.whole
        return self.by_section.get(_text(item, "id") or "")


@dataclass
class _Canvas:
    """The one document being built, in the order the Graphs are read."""

    ids: _Ids
    names: _PortNames
    graphs: list[_Json] = field(default_factory=list[_Json])
    nodes: list[_Json] = field(default_factory=list[_Json])
    edges: list[_Json] = field(default_factory=list[_Json])
    cards: list[_Json] = field(default_factory=list[_Json])
    origins: list[_Json] = field(default_factory=list[_Json])
    bindings: list[_Json] = field(default_factory=list[_Json])
    notes: list[_Json] = field(default_factory=list[_Json])
    views: list[_Json] = field(default_factory=list[_Json])

    def add_nodes(self, graph: _Definition, offset: _Offset, members: _Members) -> None:
        generations = _object(graph.stored.get("refresh_generations"))
        for stored in _objects(graph.document.get("nodes")):
            node_id = _text(stored, "id")
            node = {
                **stored,
                "id": self.ids.of("node", graph.id, stored),
                "graph_id": members.graph_of(stored),
                "position": offset.move(stored.get("position")),
                "refresh_generation": generations.get(node_id or "", 0),
            }
            # Only a call has names in these that carry a node id.
            for key, name in (
                ("input_plugs", "port"),
                ("artifact_type_bindings", "variable"),
            ):
                if stored.get("kind") == "call" and key in stored:
                    node[key] = [
                        {
                            **item,
                            name: self.names.on_node(
                                graph.id, node_id, _text(item, name)
                            ),
                        }
                        for item in _objects(stored.get(key))
                    ]
            self.nodes.append(node)

    def _port(self, graph: _Definition, item: _Json, node: str, port: str) -> _Json:
        """The two keys of ``item`` that name a node and one of its ports."""
        return {
            node: self.ids.of("node", graph.id, item, node),
            port: self.names.on_node(graph.id, _text(item, node), _text(item, port)),
        }

    def add_edges(self, graph: _Definition) -> None:
        for edge in _objects(graph.document.get("edges")):
            self.edges.append(
                {
                    **edge,
                    "id": self.ids.of("edge", graph.id, edge),
                    **self._port(graph, edge, "from_node", "from_port"),
                    **self._port(graph, edge, "to_node", "to_port"),
                }
            )

    def add_origins(self, graph: _Definition) -> None:
        """Held values stay exact. Only an owner card that is gone is forgotten."""
        cards = {
            _text(card, "id"): self.ids.of("card", graph.id, card)
            for card in _objects(graph.presentation.get("cards"))
        }
        for stored in _objects(graph.document.get("origins")):
            origin = {
                **stored,
                "id": self.ids.of("origin", graph.id, stored),
                **self._port(graph, stored, "to_node", "to_port"),
                "role": "constant",
            }
            owners = stored.get("source_card_ids")
            if isinstance(owners, list):
                origin["source_card_ids"] = [
                    cards.get(owner) if isinstance(owner, str) else None
                    for owner in cast(list[object], owners)
                ]
            self.origins.append(origin)

    def add_cards(self, graph: _Definition, offset: _Offset, members: _Members) -> None:
        """A card's link moves into the card, beside the artifact it may show."""
        links = {
            _text(link, "target_card_id"): link
            for link in _objects(graph.presentation.get("links"))
        }
        for stored in _objects(graph.presentation.get("cards")):
            card = {
                **stored,
                "id": self.ids.of("card", graph.id, stored),
                "graph_id": members.graph_of(stored),
                "position": offset.move(stored.get("position")),
                "source": None,
            }
            artifact = card.pop("artifact_ref", None)
            link = links.get(_text(stored, "id"))
            if artifact is not None:
                card["source"] = {"kind": "artifact", "artifact_ref": artifact}
            elif link is not None:
                source = self._port(graph, link, "source_node_id", "source_port_name")
                card["source"] = {
                    "kind": "output",
                    "node_id": source["source_node_id"],
                    "port": source["source_port_name"],
                    "projection": link.get("projection"),
                    "route_offset": link.get("route_offset"),
                }
            self.cards.append(card)
        for binding in _objects(graph.presentation.get("bindings")):
            ends = {
                key: self.ids.of("card", graph.id, binding, key)
                for key in ("source_card_id", "target_card_id")
            }
            binding_id = self.ids.of("binding", graph.id, binding)
            self.bindings.append({**binding, "id": binding_id, **ends})

    def add_notes(self, graph: _Definition, offset: _Offset, members: _Members) -> None:
        for note in _objects(graph.presentation.get("annotations")):
            if note.get("kind") != "text":
                continue
            self.notes.append(
                {
                    "id": self.ids.of("note", graph.id, note),
                    "graph_id": members.graph_of(note),
                    "position": offset.move(note.get("position")),
                    "layout": note.get("layout"),
                    "text": note.get("text", ""),
                    "color": note.get("color", _DEFAULT_COLOR),
                }
            )

    def add_views(self, graph: _Definition, views: Iterable[_Json]) -> None:
        for view in views:
            panes = [
                {**pane, "source": self._pane_source(graph, pane)}
                for pane in _objects(view.get("panes"))
            ]
            self.views.append(
                {
                    **view,
                    "id": self.ids.of("view", graph.id, view),
                    "panes": panes,
                    **self._port(
                        graph, view, "coordinator_node_id", "coordinator_port"
                    ),
                }
            )

    def _pane_source(self, graph: _Definition, pane: _Json) -> _Json:
        source = _object(pane.get("source"))
        kind = source.get("kind")
        if kind == "card":
            return {
                **source,
                "card_id": self.ids.of("card", graph.id, source, "card_id"),
            }
        if kind == "output":
            return {**source, **self._port(graph, source, "node_id", "port")}
        if kind != "live-tool":
            if "node_id" not in source:
                return source
            return {
                **source,
                "node_id": self.ids.of("node", graph.id, source, "node_id"),
            }
        # A live tool runs a whole Graph, or one step of the Graph it names.
        target = _text(source, "graph_id") or graph.id
        node_id, port = _text(source, "node_id"), _text(source, "output_port")
        if node_id is not None:
            port = self.names.on_node(target, node_id, port)
        elif port is not None:
            port = self.names.of_graph(target, port)
        return {
            **source,
            "node_id": self.ids.of("node", target, source, "node_id"),
            "output_port": port,
        }

    def stored(self) -> _Json:
        return {
            "schema_version": _SCHEMA_VERSION,
            "graphs": self.graphs,
            "nodes": self.nodes,
            "edges": self.edges,
            "cards": self.cards,
            "origins": self.origins,
            "bindings": self.bindings,
            "notes": self.notes,
            "views": self.views[:_VIEWS_MAX_COUNT],
        }


def _is_loose(
    definitions: list[_Definition], calls: _Calls, views: Mapping[str, list[_Json]]
) -> bool:
    """Whether the first Graph is only a canvas: no call and no live tool runs it."""
    first_id = definitions[0].id
    if any(first_id in nodes.values() for nodes in calls.values()):
        return False
    sources = (
        _object(pane.get("source"))
        for of_graph in views.values()
        for view in of_graph
        for pane in _objects(view.get("panes"))
    )
    return not any(
        source.get("kind") == "live-tool" and source.get("graph_id") == first_id
        for source in sources
    )


def _one_canvas(definitions: list[_Definition], calls: _Calls, ids: _Ids) -> _Canvas:
    """All Graphs of one stored document on one canvas, side by side."""
    canvas = _Canvas(ids, _PortNames(calls, ids))
    if not definitions:
        return canvas
    views = {graph.id: _surviving_views(graph, calls) for graph in definitions}
    main = definitions[0] if _is_loose(definitions, calls, views) else None
    titles = {
        name.strip().casefold()
        for graph in definitions
        if graph is not main and (name := _text(graph.stored, "name")) is not None
    }

    placed: _Bounds | None = None
    for graph in definitions:
        bounds = _bounds(graph)
        offset = _Offset(0, 0)
        if bounds is None and graph is not main:
            # An empty frame still needs a place that the next Graph leaves free.
            bounds = _Bounds(0, 0, _NODE_WIDTH)
        if bounds is not None and placed is not None:
            gap = placed.right + _GRAPH_GAP - bounds.left
            offset = _Offset(
                dx=math.ceil(gap / _GRID) * _GRID,
                dy=round((placed.top - bounds.top) / _GRID) * _GRID,
            )
        if bounds is not None:
            top = bounds.top if placed is None else placed.top
            placed = _Bounds(bounds.left, top, bounds.right + offset.dx)

        if graph is main:
            members = _open_sections(canvas, graph, titles)
        else:
            members = _Members(whole=graph.id)
            is_empty = _bounds(graph) is None
            canvas.graphs.append(
                {
                    "id": graph.id,
                    "name": graph.stored.get("name"),
                    "color": _DEFAULT_COLOR,
                    "empty_position": (
                        offset.move({"x": 0, "y": 0}) if is_empty else None
                    ),
                }
            )
        canvas.add_nodes(graph, offset, members)
        canvas.add_edges(graph)
        canvas.add_origins(graph)
        canvas.add_cards(graph, offset, members)
        canvas.add_notes(graph, offset, members)
        canvas.add_views(graph, views[graph.id])
    return canvas


def _open_sections(canvas: _Canvas, graph: _Definition, titles: set[str]) -> _Members:
    """Turn the sections of the main canvas into Graphs."""
    present = {
        _text(item, "id")
        for items in (
            graph.document.get("nodes"),
            graph.presentation.get("cards"),
            graph.presentation.get("annotations"),
        )
        for item in _objects(items)
    }
    by_section: dict[str, str] = {}
    for section in _objects(graph.presentation.get("annotations")):
        graph_id = canvas.ids.of("graph", graph.id, section)
        if section.get("kind") != "section" or graph_id is None:
            continue
        # An Agent could be a member too, and it is gone.
        members = [
            member
            for member in _strings(section.get("member_ids"))
            if member in present
        ]
        by_section.update(dict.fromkeys(members, graph_id))
        canvas.graphs.append(
            {
                "id": graph_id,
                "name": _unique_title(section.get("title"), titles),
                "color": section.get("color", _DEFAULT_COLOR),
                "empty_position": None if members else section.get("position"),
            }
        )
    return _Members(by_section=by_section)


# --- The rows that name a node ----------------------------------------------------


def _project_table(name: str, *columns: sa.ColumnClause[Any]) -> sa.TableClause:
    return sa.table(
        name,
        sa.column("workspace_id", sa.Uuid()),
        sa.column("project_id", sa.Uuid()),
        *columns,
    )


_PROJECTS = sa.table(
    "projects", sa.column("workspace_id", sa.Uuid()), sa.column("id", sa.Uuid())
)
_HEADS = _project_table(
    "project_heads",
    sa.column("room_epoch", sa.Uuid()),
    sa.column("checkpoint_sequence", sa.BigInteger()),
    sa.column("document", sa.JSON()),
)
_CHECKPOINTS = _project_table(
    "project_checkpoints",
    sa.column("revision", sa.Integer()),
    sa.column("document", sa.JSON()),
)
_CHECKPOINT_MAPPINGS = _project_table(
    "project_checkpoint_mappings",
    sa.column("room_epoch", sa.Uuid()),
    sa.column("collaboration_sequence", sa.BigInteger()),
)
_POINTERS = _project_table(
    "instance_pointers",
    sa.column("instance_digest", sa.String()),
    sa.column("graph_id", sa.String()),
    sa.column("call_path", sa.JSON()),
    sa.column("node_id", sa.String()),
    sa.column("map_index", sa.Integer()),
)
_HISTORY = _project_table(
    "instance_result_history", sa.column("instance_digest", sa.String())
)
_RUNS = _project_table(
    "project_runs",
    sa.column("id", sa.Uuid()),
    sa.column("scope_graph_id", sa.String()),
    sa.column("targets", sa.JSON()),
)
_CHECKS = _project_table(
    "output_checks",
    sa.column("graph_id", sa.String()),
    sa.column("node_id", sa.String()),
    sa.column("port", sa.String()),
)
_CREDENTIAL_BINDINGS = _project_table(
    "node_shared_credential_bindings",
    sa.column("graph_id", sa.String()),
    sa.column("node_id", sa.String()),
)


class _Instance(NamedTuple):
    """A step at its call path, under its new ids, and the old Graph it was in."""

    graph_id: str
    call_path: list[str]
    node_id: str


def _instance_at(
    calls: _Calls, ids: _Ids, root: str, call_path: Iterable[str], node_id: str
) -> _Instance | None:
    """Follow the calls from ``root``, or ``None`` when this document lacks one."""
    graph_id = root
    new_path: list[str] = []
    for call_id in call_path:
        callee = calls.get(graph_id, {}).get(call_id)
        if callee is None:
            return None
        new_path.append(ids.of_node(graph_id, call_id))
        graph_id = callee
    if node_id not in calls.get(graph_id, {}):
        return None
    return _Instance(graph_id, new_path, ids.of_node(graph_id, node_id))


class _Pointer(NamedTuple):
    digest: str
    graph_id: str
    call_path: list[str]
    node_id: str
    map_index: int | None

    def placed_in(self, calls: _Calls, ids: _Ids) -> _Instance | None:
        """The instance, from the first Graph a Run could have started in.

        Two of them reaching the same step shared one row, and one keeps it.
        """
        for root in calls:
            found = _instance_at(calls, ids, root, self.call_path, self.node_id)
            if found is not None and found.graph_id == self.graph_id:
                return found
        return None


class _Run(NamedTuple):
    id: UUID
    graph_id: str
    targets: list[_Json]


class _Check(NamedTuple):
    graph_id: str
    node_id: str
    port: str


class _Rows:
    """What the tables of one Project say about its nodes, old ids and new.

    A new instance key can never meet another one: the map gives one id to one node
    of one Graph, so two rows that named different steps still do.
    """

    def __init__(
        self, connection: sa.Connection, workspace_id: UUID, project_id: UUID
    ) -> None:
        self._connection = connection
        self._workspace_id = workspace_id
        self._project_id = project_id
        self._pointers = [
            _Pointer(row[0], row[1], _strings(row[2]), row[3], row[4])
            for row in self._read(
                _POINTERS,
                "instance_digest",
                "graph_id",
                "call_path",
                "node_id",
                "map_index",
            )
        ]
        self._runs = [
            _Run(row[0], row[1], _objects(row[2]))
            for row in self._read(_RUNS, "id", "scope_graph_id", "targets")
        ]
        self._checks = {
            _Check(*row) for row in self._read(_CHECKS, "graph_id", "node_id", "port")
        }
        self._bindings = {
            (row[0], row[1])
            for row in self._read(_CREDENTIAL_BINDINGS, "graph_id", "node_id")
        }
        self._placed: dict[str, _Instance] = {}
        self._targets: dict[tuple[UUID, int], _Instance] = {}
        self._ports: dict[_Check, str | None] = {}

    def _of_project(self, table: sa.TableClause) -> sa.ColumnElement[bool]:
        return sa.and_(
            table.c.workspace_id == self._workspace_id,
            table.c.project_id == self._project_id,
        )

    def _read(self, table: sa.TableClause, *columns: str) -> Iterable[Any]:
        query = sa.select(*(table.c[name] for name in columns))
        return self._connection.execute(query.where(self._of_project(table))).all()

    def nodes(self) -> Iterator[tuple[str, str]]:
        """Every ``(old Graph id, old node id)`` the rows name."""
        for pointer in self._pointers:
            yield pointer.graph_id, pointer.node_id
        for run in self._runs:
            for target in run.targets:
                # Only the first step of the path is in the Graph the Run names.
                path = _strings(target.get("call_path"))
                node_id = path[0] if path else _text(target, "node_id")
                if node_id is not None:
                    yield run.graph_id, node_id
        for check in self._checks:
            yield check.graph_id, check.node_id
        yield from self._bindings

    def look_up(self, calls: _Calls, ids: _Ids) -> None:
        """Settle what this document explains. The first document to do so decides."""
        names = _PortNames(calls, ids)
        for pointer in self._pointers:
            if pointer.digest in self._placed:
                continue
            found = pointer.placed_in(calls, ids)
            if found is not None:
                self._placed[pointer.digest] = found
        for run in self._runs:
            for index, target in enumerate(run.targets):
                node_id = _text(target, "node_id")
                if (run.id, index) in self._targets or node_id is None:
                    continue
                path = _strings(target.get("call_path"))
                found = _instance_at(calls, ids, run.graph_id, path, node_id)
                if found is not None:
                    self._targets[run.id, index] = found
        for check in self._checks:
            in_document = check.node_id in calls.get(check.graph_id, {})
            if in_document and check not in self._ports:
                self._ports[check] = names.on_node(*check)

    def store(self, ids: _Ids, loose_graph_id: str | None) -> dict[str, int]:
        """Write the new ids and return how many rows had to go."""
        removed = self._store_pointers(ids)
        for run in self._runs:
            targets = [
                self._target(run, index, target, ids)
                for index, target in enumerate(run.targets)
            ]
            scope = None if run.graph_id == loose_graph_id else run.graph_id
            if targets != run.targets or scope != run.graph_id:
                self._connection.execute(
                    _RUNS.update()
                    .where(_RUNS.c.id == run.id)
                    .values(targets=targets, scope_graph_id=scope)
                )
        for check in self._checks:
            new_id = ids.of_node(check.graph_id, check.node_id)
            new_port = self._ports.get(check) or check.port
            if (new_id, new_port) != (check.node_id, check.port):
                self._connection.execute(
                    _CHECKS.update()
                    .where(
                        self._of_project(_CHECKS),
                        _CHECKS.c.graph_id == check.graph_id,
                        _CHECKS.c.node_id == check.node_id,
                        _CHECKS.c.port == check.port,
                    )
                    .values(node_id=new_id, port=new_port)
                )
        for graph_id, node_id in self._bindings:
            new_id = ids.of_node(graph_id, node_id)
            if new_id != node_id:
                self._connection.execute(
                    _CREDENTIAL_BINDINGS.update()
                    .where(
                        self._of_project(_CREDENTIAL_BINDINGS),
                        _CREDENTIAL_BINDINGS.c.graph_id == graph_id,
                        _CREDENTIAL_BINDINGS.c.node_id == node_id,
                    )
                    .values(node_id=new_id)
                )
        return removed

    def _target(self, run: _Run, index: int, target: _Json, ids: _Ids) -> _Json:
        """One target of a finished Run. A path nothing explains stays as written."""
        found = self._targets.get((run.id, index))
        if found is not None:
            return {**target, "node_id": found.node_id, "call_path": found.call_path}
        node_id = _text(target, "node_id")
        if node_id is None or target.get("call_path"):
            return target
        return {**target, "node_id": ids.of_node(run.graph_id, node_id)}

    def _store_pointers(self, ids: _Ids) -> dict[str, int]:
        new_digests: dict[str, str] = {}
        orphans = 0
        for pointer in self._pointers:
            row = sa.and_(
                _POINTERS.c.workspace_id == self._workspace_id,
                _POINTERS.c.instance_digest == pointer.digest,
            )
            found = self._placed.get(pointer.digest)
            if found is None and not pointer.call_path:
                node_id = ids.of_node(pointer.graph_id, pointer.node_id)
                found = _Instance(pointer.graph_id, [], node_id)
            if found is None:
                orphans += 1
                self._connection.execute(_POINTERS.delete().where(row))
                continue
            digest = self._instance_digest(found, pointer.map_index)
            new_digests[pointer.digest] = digest
            self._connection.execute(
                _POINTERS.update()
                .where(row)
                .values(
                    instance_digest=digest,
                    call_path=found.call_path,
                    node_id=found.node_id,
                )
            )

        digests = sa.select(_HISTORY.c.instance_digest).distinct()
        entries = 0
        for (old_digest,) in self._connection.execute(
            digests.where(self._of_project(_HISTORY))
        ).all():
            of_instance = sa.and_(
                self._of_project(_HISTORY), _HISTORY.c.instance_digest == old_digest
            )
            if old_digest in new_digests:
                self._connection.execute(
                    _HISTORY.update()
                    .where(of_instance)
                    .values(instance_digest=new_digests[old_digest])
                )
            else:
                result = self._connection.execute(_HISTORY.delete().where(of_instance))
                entries += result.rowcount
        return {"instance pointers": orphans, "history entries": entries}

    def _instance_digest(self, instance: _Instance, map_index: int | None) -> str:
        """The key of a pointer row, as the repository computes it from now on."""
        canonical = json.dumps(
            {
                "project_id": str(self._project_id),
                "call_path": instance.call_path,
                "node_id": instance.node_id,
                "map_index": map_index,
            },
            sort_keys=True,
            separators=(",", ":"),
        )
        return sha256(canonical.encode("utf-8")).hexdigest()


# --- One Project ------------------------------------------------------------------


def _project_ids(connection: sa.Connection) -> Iterator[tuple[UUID, UUID]]:
    keys = (_PROJECTS.c.workspace_id, _PROJECTS.c.id)
    page = sa.select(*keys).order_by(*keys).limit(_PAGE_SIZE)
    query = page
    while rows := connection.execute(query).all():
        for workspace_id, project_id in rows:
            yield workspace_id, project_id
        query = page.where(sa.tuple_(*keys) > tuple(rows[-1]))


@dataclass(frozen=True, slots=True)
class _Documents:
    """The stored documents of one Project, the head first and then newest first."""

    connection: sa.Connection
    workspace_id: UUID
    project_id: UUID

    def rows(self) -> Iterator[tuple[sa.TableClause, sa.ColumnElement[bool], object]]:
        for table in (_HEADS, _CHECKPOINTS):
            of_project = sa.and_(
                table.c.workspace_id == self.workspace_id,
                table.c.project_id == self.project_id,
            )
            if table is _HEADS:
                query = sa.select(_HEADS.c.document).where(of_project)
                for (document,) in self.connection.execute(query).all():
                    yield table, of_project, document
                continue
            # A page at a time, so that a long history never sits in memory.
            page = (
                sa.select(_CHECKPOINTS.c.revision, _CHECKPOINTS.c.document)
                .where(of_project)
                .order_by(_CHECKPOINTS.c.revision.desc())
                .limit(_PAGE_SIZE)
            )
            query = page
            while rows := self.connection.execute(query).all():
                for revision_number, document in rows:
                    row = sa.and_(of_project, table.c.revision == revision_number)
                    yield table, row, document
                query = page.where(table.c.revision < rows[-1][0])


def _migrate_project(
    connection: sa.Connection, workspace_id: UUID, project_id: UUID
) -> None:
    documents = _Documents(connection, workspace_id, project_id)
    rows = _Rows(connection, workspace_id, project_id)

    ids = _Ids()
    head_order: list[str] = []
    graph_ids: set[str] = set()
    for table, _row, document in documents.rows():
        definitions = _definitions(document) or []
        ids.add_document(definitions)
        graph_ids.update(graph.id for graph in definitions)
        if table is _HEADS:
            head_order = [graph.id for graph in definitions]
    for graph_id, node_id in rows.nodes():
        ids.add("node", graph_id, node_id)
        graph_ids.add(graph_id)
    ids.settle([*head_order, *sorted(graph_ids.difference(head_order))])

    loose_graph_id: str | None = None
    views_over_limit = 0
    for table, row, document in documents.rows():
        definitions = _definitions(document)
        if definitions is None:
            logger.warning(
                "project %s: a stored document has no list of Graphs and stays as it is",
                project_id,
            )
            continue
        calls = _calls_in(definitions)
        canvas = _one_canvas(definitions, calls, ids)
        connection.execute(table.update().where(row).values(document=canvas.stored()))
        rows.look_up(calls, ids)
        views_over_limit += max(0, len(canvas.views) - _VIEWS_MAX_COUNT)
        if table is _HEADS and definitions:
            framed = {graph["id"] for graph in canvas.graphs}
            first_id = definitions[0].id
            loose_graph_id = None if first_id in framed else first_id

    removed = rows.store(ids, loose_graph_id)
    removed["views over the limit"] = views_over_limit
    for what, count in removed.items():
        if count:
            logger.warning("project %s: %d %s removed", project_id, count, what)
    _open_new_room(connection, workspace_id, project_id)


def _open_new_room(
    connection: sa.Connection, workspace_id: UUID, project_id: UUID
) -> None:
    """Rotate the epoch, and keep only the mapping the head's own state needs."""
    head = sa.and_(
        _HEADS.c.workspace_id == workspace_id, _HEADS.c.project_id == project_id
    )
    stored = connection.execute(
        sa.select(_HEADS.c.room_epoch, _HEADS.c.checkpoint_sequence).where(head)
    ).one_or_none()
    if stored is None:
        return
    new_epoch = uuid4()
    mappings = _CHECKPOINT_MAPPINGS
    of_project = sa.and_(
        mappings.c.workspace_id == workspace_id, mappings.c.project_id == project_id
    )
    current = sa.and_(
        mappings.c.room_epoch == stored.room_epoch,
        mappings.c.collaboration_sequence == stored.checkpoint_sequence,
    )
    connection.execute(mappings.delete().where(of_project, sa.not_(current)))
    connection.execute(mappings.update().where(of_project).values(room_epoch=new_epoch))
    connection.execute(_HEADS.update().where(head).values(room_epoch=new_epoch))


# --- The schema -------------------------------------------------------------------


def upgrade() -> None:
    # A Run on the main canvas has no Graph to name, so the column opens up first.
    with op.batch_alter_table("project_runs") as batch:
        batch.alter_column(
            "graph_id",
            new_column_name="scope_graph_id",
            existing_type=sa.String(length=255),
            nullable=True,
        )

    connection = op.get_bind()
    for workspace_id, project_id in _project_ids(connection):
        _migrate_project(connection, workspace_id, project_id)
    op.execute("DELETE FROM project_command_receipts")

    with op.batch_alter_table("instance_pointers") as batch:
        batch.drop_column("graph_id")
    with op.batch_alter_table("output_checks") as batch:
        batch.drop_constraint(op.f("pk_output_checks"), type_="primary")
        batch.drop_column("graph_id")
        batch.create_primary_key(
            op.f("pk_output_checks"),
            ["workspace_id", "project_id", "node_id", "port", "item_key"],
        )
    with op.batch_alter_table("node_shared_credential_bindings") as batch:
        batch.drop_index("ix_node_shared_credential_bindings_graph")
        batch.drop_constraint(
            op.f("pk_node_shared_credential_bindings"), type_="primary"
        )
        batch.drop_column("graph_id")
        batch.create_primary_key(
            op.f("pk_node_shared_credential_bindings"),
            ["workspace_id", "project_id", "node_id", "name"],
        )

    op.drop_table("agent_turns")
    op.drop_table("agent_conversation_events")
    op.drop_table("agent_conversations")
    op.drop_table("agent_keys")


def downgrade() -> None:
    connection = op.get_bind()
    if connection.execute(sa.select(_PROJECTS.c.id).limit(1)).first() is not None:
        raise RuntimeError(
            "Revision 0016 put every Project on one canvas, which the previous "
            "release cannot read. Restore the backup taken before the upgrade."
        )

    with op.batch_alter_table("node_shared_credential_bindings") as batch:
        batch.drop_constraint(
            op.f("pk_node_shared_credential_bindings"), type_="primary"
        )
        batch.add_column(_graph_id_column())
        batch.create_primary_key(
            op.f("pk_node_shared_credential_bindings"),
            ["workspace_id", "project_id", "graph_id", "node_id", "name"],
        )
        batch.create_index(
            "ix_node_shared_credential_bindings_graph",
            ["workspace_id", "project_id", "graph_id"],
        )
    with op.batch_alter_table("output_checks") as batch:
        batch.drop_constraint(op.f("pk_output_checks"), type_="primary")
        batch.add_column(_graph_id_column())
        batch.create_primary_key(
            op.f("pk_output_checks"),
            ["workspace_id", "project_id", "graph_id", "node_id", "port", "item_key"],
        )
    with op.batch_alter_table("instance_pointers") as batch:
        batch.add_column(_graph_id_column())
    with op.batch_alter_table("project_runs") as batch:
        batch.alter_column(
            "scope_graph_id",
            new_column_name="graph_id",
            existing_type=sa.String(length=255),
            nullable=False,
        )
    _create_agent_tables()


def _graph_id_column() -> sa.Column[str]:
    return sa.Column("graph_id", sa.String(length=255), nullable=False)


def _create_agent_tables() -> None:
    op.create_table(
        "agent_conversations",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("graph_id", sa.String(length=255), nullable=False),
        sa.Column("agent_id", sa.String(length=255), nullable=False),
        sa.Column("author_user_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(length=500), nullable=False),
        sa.Column("source_conversation_id", sa.Uuid(), nullable=True),
        sa.Column("source_sequence", sa.Integer(), nullable=True),
        sa.Column("next_sequence", sa.BigInteger(), nullable=False),
        sa.Column("created_at", UTCDateTime(), nullable=False),
        sa.Column("updated_at", UTCDateTime(), nullable=False),
        sa.CheckConstraint(
            "(source_conversation_id IS NULL) = (source_sequence IS NULL)",
            name=op.f(
                "ck_agent_conversations_ck_agent_conversations_fork_records_source_and_sequence"
            ),
        ),
        sa.CheckConstraint(
            "next_sequence >= 1",
            name=op.f(
                "ck_agent_conversations_ck_agent_conversations_next_sequence_positive"
            ),
        ),
        sa.CheckConstraint(
            "source_sequence IS NULL OR source_sequence >= 1",
            name=op.f(
                "ck_agent_conversations_ck_agent_conversations_source_sequence_positive"
            ),
        ),
        sa.ForeignKeyConstraint(
            ["source_conversation_id"],
            ["agent_conversations.id"],
            name=op.f(
                "fk_agent_conversations_source_conversation_id_agent_conversations"
            ),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "project_id"],
            ["projects.workspace_id", "projects.id"],
            name=op.f("fk_agent_conversations_workspace_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_conversations")),
        sa.UniqueConstraint(
            "workspace_id",
            "id",
            name=op.f("uq_agent_conversations_workspace_id_id"),
        ),
    )
    op.create_index(
        "ix_agent_conversations_workspace_project_graph_agent",
        "agent_conversations",
        ["workspace_id", "project_id", "graph_id", "agent_id"],
        unique=False,
    )
    op.create_table(
        "agent_conversation_events",
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("conversation_id", sa.Uuid(), nullable=False),
        sa.Column("sequence", sa.BigInteger(), nullable=False),
        sa.Column("turn_id", sa.Uuid(), nullable=False),
        sa.Column("kind", sa.String(length=32), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.Column("created_at", UTCDateTime(), nullable=False),
        sa.CheckConstraint(
            "sequence >= 1",
            name=op.f(
                "ck_agent_conversation_events_ck_agent_conversation_events_sequence_positive"
            ),
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "conversation_id"],
            ["agent_conversations.workspace_id", "agent_conversations.id"],
            name=op.f("fk_agent_conversation_events_workspace_id_agent_conversations"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "workspace_id",
            "conversation_id",
            "sequence",
            name=op.f("pk_agent_conversation_events"),
        ),
    )
    op.create_index(
        "ix_agent_conversation_events_conversation_turn",
        "agent_conversation_events",
        ["conversation_id", "turn_id"],
        unique=False,
    )
    op.create_table(
        "agent_keys",
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("graph_id", sa.String(length=255), nullable=False),
        sa.Column("agent_id", sa.String(length=255), nullable=False),
        sa.Column("key_id", sa.String(length=64), nullable=False),
        sa.Column("aad_version", sa.Integer(), nullable=False),
        sa.Column("nonce", sa.LargeBinary(length=12), nullable=False),
        sa.Column("ciphertext", sa.LargeBinary(), nullable=False),
        sa.Column("set_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", UTCDateTime(), nullable=False),
        sa.Column("updated_at", UTCDateTime(), nullable=False),
        sa.CheckConstraint(
            "aad_version = 1", name=op.f("ck_agent_keys_ck_agent_keys_aad_version")
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "project_id"],
            ["projects.workspace_id", "projects.id"],
            name=op.f("fk_agent_keys_workspace_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "workspace_id",
            "project_id",
            "graph_id",
            "agent_id",
            name=op.f("pk_agent_keys"),
        ),
    )
    op.create_index(
        "ix_agent_keys_workspace_project_graph",
        "agent_keys",
        ["workspace_id", "project_id", "graph_id"],
        unique=False,
    )
    op.create_table(
        "agent_turns",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("graph_id", sa.String(length=255), nullable=False),
        sa.Column("agent_id", sa.String(length=255), nullable=False),
        sa.Column("conversation_id", sa.Uuid(), nullable=False),
        # The client's own id for this send, unique per conversation: the idempotency key.
        sa.Column("client_turn_id", sa.String(length=200), nullable=False),
        sa.Column("requested_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False),
        # SHA-256 of the admitted user text.
        sa.Column("request_digest", sa.String(length=64), nullable=False),
        sa.Column("user_message_sequence", sa.BigInteger(), nullable=False),
        # The Agent as it was when the turn was accepted, so history stays explicable
        # after the canvas moves. No key material and no endpoint URL.
        sa.Column("instructions", sa.Text(), nullable=False),
        sa.Column("model_source", sa.String(length=16), nullable=False),
        sa.Column("model_name", sa.String(length=255), nullable=False),
        sa.Column("outcome_detail", sa.Text(), nullable=True),
        sa.Column("created_at", UTCDateTime(), nullable=False),
        sa.Column("finished_at", UTCDateTime(), nullable=True),
        sa.CheckConstraint(
            "length(request_digest) = 64",
            name=op.f("ck_agent_turns_ck_agent_turns_request_digest_is_a_digest"),
        ),
        sa.CheckConstraint(
            "user_message_sequence >= 1",
            name=op.f("ck_agent_turns_ck_agent_turns_user_message_sequence_positive"),
        ),
        sa.CheckConstraint(
            "model_source IN ('deployment', 'agent')",
            name=op.f("ck_agent_turns_ck_agent_turns_model_source_known"),
        ),
        sa.CheckConstraint(
            "status IN ('running', 'completed', 'cancelled', 'failed', 'interrupted')",
            name=op.f("ck_agent_turns_ck_agent_turns_status_known"),
        ),
        # A turn is running exactly while it has no finish stamp.
        sa.CheckConstraint(
            "(status = 'running') = (finished_at IS NULL)",
            name=op.f("ck_agent_turns_ck_agent_turns_running_iff_unfinished"),
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "project_id"],
            ["projects.workspace_id", "projects.id"],
            name=op.f("fk_agent_turns_workspace_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "conversation_id"],
            ["agent_conversations.workspace_id", "agent_conversations.id"],
            name=op.f("fk_agent_turns_workspace_id_agent_conversations"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_turns")),
        sa.UniqueConstraint(
            "workspace_id",
            "conversation_id",
            "client_turn_id",
            name="uq_agent_turns_conversation_client_turn",
        ),
    )
    op.create_index(
        "ix_agent_turns_workspace_conversation_created",
        "agent_turns",
        ["workspace_id", "conversation_id", "created_at"],
        unique=False,
    )
    # Exactly one live turn per conversation, and any number of finished ones.
    op.create_index(
        "uq_agent_turns_one_running_per_conversation",
        "agent_turns",
        ["workspace_id", "conversation_id"],
        unique=True,
        sqlite_where=sa.text("status = 'running'"),
        postgresql_where=sa.text("status = 'running'"),
    )
