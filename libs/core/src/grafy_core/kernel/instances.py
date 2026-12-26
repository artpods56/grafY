"""Node instances: the unit that owns a fingerprint and a state (ADR 0020)."""

from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType
from typing import Literal

from grafy_core.domain.graph_documents import (
    CanvasEdge,
    CanvasNode,
    CanvasOrigin,
    GraphInputPlug,
)
from grafy_core.kernel.interface import CallabilityIssue


@dataclass(frozen=True, slots=True)
class InstanceKey:
    """``(project, call path, node id[, map index])``.

    ``call_path`` lists the ids of the call nodes entered to reach the node,
    outermost first. It is empty for a step that runs where it stands on the
    canvas. The Graph a step belongs to is not part of its identity, so naming a
    Graph around it keeps its result. ``map_index`` is reserved for MAP items and
    stays ``None`` until that decision is made.
    """

    project_id: str
    call_path: tuple[str, ...]
    node_id: str
    map_index: int | None = None

    @property
    def sort_key(self) -> tuple[str, tuple[str, ...], str, int]:
        return (
            self.project_id,
            self.call_path,
            self.node_id,
            -1 if self.map_index is None else self.map_index,
        )


@dataclass(frozen=True, slots=True)
class Connection:
    """One enabled incoming edge, resolved to the upstream instance it reads.

    ``edge`` carries the transport (ports, plug, collection mode, projection,
    conversion path). Its ``from_node`` / ``to_node`` ids are those the edge was
    written with, not of the expanded instances; ``source`` is the authoritative
    upstream.
    """

    source: InstanceKey
    edge: CanvasEdge


@dataclass(frozen=True, slots=True)
class ExpandedInstance:
    """A node placed at a call path, with its incoming connections and origins.

    ``connections`` are the enabled incoming edges in a stable order (sorted by
    ``(to_port, to_plug or "")``, ties keep document edge order). ``origins``
    are the artifacts held on inputs that have no incoming edge.
    ``refresh_generation`` is the document's refresh counter for this node.
    """

    key: InstanceKey
    node: CanvasNode
    connections: tuple[Connection, ...]
    origins: tuple[CanvasOrigin, ...]
    refresh_generation: int = 0
    service_revision: str | None = None


@dataclass(frozen=True, slots=True)
class InstanceInput:
    """One input of one instance, down to the plug a connection lands on."""

    key: InstanceKey
    port: str
    plug: str | None


@dataclass(frozen=True, slots=True)
class BrokenConnection:
    """One enabled edge or origin that names a port a call node no longer has.

    ``call`` is the call node that lacks ``port`` and ``callee_id`` the Graph it
    calls. ``target`` is the node the value was meant for: ``call`` itself for a
    lost input, the reader for a lost output. When only the source end is lost,
    ``slot`` is the input left without its value.
    """

    call: InstanceKey
    callee_id: str
    direction: Literal["input", "output"]
    port: str
    target: InstanceKey
    slot: InstanceInput | None


@dataclass(frozen=True, slots=True)
class UninvocableCall:
    """A placed call node whose Graph cannot run as one step."""

    call: InstanceKey
    callee_id: str
    issues: tuple[CallabilityIssue, ...]


@dataclass(frozen=True, slots=True)
class ExpandedGraph:
    """Every instance of a canvas or of one called Graph, call nodes inlined.

    ``order`` is a deterministic topological order over ``connections``.
    Call nodes are not instances: an edge into a call connects straight to the
    inner node that holds the port open, and an edge out of one reads straight
    from the inner node that produces it. ``calls`` keeps the address of every
    placed call node with the distinct instances behind its exposed artifact
    outputs, so a Run can target a call.

    ``broken`` lists the connections expansion could not place. The instances are
    wired as if those did not exist, so nothing that depends on one may run
    (``broken_connections`` in ``kernel/expansion.py``).

    A tolerant expansion also leaves out what it cannot place and says so:
    ``uninvocable`` holds the calls it did not enter, and ``cyclic`` the instances
    and calls in, or downstream of, a dependency cycle.
    """

    project_id: str
    instances: Mapping[InstanceKey, ExpandedInstance]
    order: tuple[InstanceKey, ...]
    calls: Mapping[InstanceKey, tuple[InstanceKey, ...]] = MappingProxyType({})
    broken: tuple[BrokenConnection, ...] = ()
    uninvocable: tuple[UninvocableCall, ...] = ()
    cyclic: tuple[InstanceKey, ...] = ()


def numbered_plug_id(port: str, position: int) -> str:
    """The id of the ``position``-th plug (from 1) a caller supplies for ``port``.

    A caller's own plug ids mean nothing on the inner node and may clash there.
    Counting them also gives two callers with equal lists equal fingerprints.
    """
    return f"{port}#{position}"


def with_numbered_plugs(node: CanvasNode, port: str, count: int) -> CanvasNode:
    """``node`` with ``count`` numbered plugs in place of its own on ``port``."""
    kept = tuple(plug for plug in node.input_plugs if plug.port != port)
    supplied = tuple(
        GraphInputPlug(id=numbered_plug_id(port, position), port=port)
        for position in range(1, count + 1)
    )
    return node.model_copy(update={"input_plugs": (*kept, *supplied)})
