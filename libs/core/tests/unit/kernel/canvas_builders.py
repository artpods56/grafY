"""Hand-built canvases and expanded graphs for the kernel tests.

``grafy_testkit.kernel.builders`` still builds the nodes, wires and fakes. What it
cannot build any more is an instance key and an expanded graph, which stopped
naming a Graph in ADR 0041.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from types import MappingProxyType

from grafy_core.domain.graph_documents import (
    CanvasEdge,
    CanvasGraph,
    CanvasNode,
    CanvasOrigin,
    GraphPoint,
)
from grafy_core.kernel.instances import (
    Connection,
    ExpandedGraph,
    ExpandedInstance,
    InstanceKey,
)
from grafy_core.kernel.project import CALL_NODE_KIND
from grafy_testkit.kernel.builders import (
    DEFAULT_PROJECT_ID,
    CollectionMode,
    incoming_order,
    make_edge,
    make_node,
)


def make_graph(
    graph_id: str,
    *,
    name: str | None = None,
    empty_position: tuple[float, float] | None = None,
) -> CanvasGraph:
    return CanvasGraph(
        id=graph_id,
        name=graph_id if name is None else name,
        color="#4A7DFF",
        empty_position=(
            None
            if empty_position is None
            else GraphPoint(x=empty_position[0], y=empty_position[1])
        ),
    )


def in_graph(graph_id: str, *nodes: CanvasNode) -> tuple[CanvasNode, ...]:
    return tuple(node.model_copy(update={"graph_id": graph_id}) for node in nodes)


def make_call(
    node_id: str,
    callee: str,
    *,
    plugs: Sequence[tuple[str, str]] = (),
    position: tuple[float, float] = (0.0, 0.0),
) -> CanvasNode:
    return make_node(
        node_id,
        kind=CALL_NODE_KIND,
        operator_id=callee,
        plugs=plugs,
        position=position,
    )


def _topological_order(
    keys: Sequence[InstanceKey],
    connections: Mapping[InstanceKey, Sequence[Connection]],
) -> tuple[InstanceKey, ...]:
    """Deterministic topological order; keys no feeder set can place come last."""
    remaining = {key.sort_key: key for key in keys}
    placed: set[InstanceKey] = set()
    order: list[InstanceKey] = []
    while remaining:
        ready = sorted(
            sort_key
            for sort_key, key in remaining.items()
            if all(
                connection.source in placed for connection in connections.get(key, ())
            )
        )
        if not ready:
            break
        key = remaining.pop(ready[0])
        placed.add(key)
        order.append(key)
    order.extend(remaining[sort_key] for sort_key in sorted(remaining))
    return tuple(order)


@dataclass
class ExpandedGraphBuilder:
    """Places instances under explicit keys, then wires them key to key.

    Unlike a saved canvas, a builder can hold two instances of one node content at
    two call paths, which is what the shared-computation rule of ADR 0020 is about.
    """

    project_id: str = DEFAULT_PROJECT_ID
    instances: dict[InstanceKey, ExpandedInstance] = field(default_factory=dict)
    feeders: dict[InstanceKey, list[Connection]] = field(default_factory=dict)

    def add_instance(
        self,
        node: CanvasNode,
        *,
        node_id: str | None = None,
        call_path: tuple[str, ...] = (),
        map_index: int | None = None,
        refresh_generation: int = 0,
    ) -> InstanceKey:
        key = InstanceKey(
            project_id=self.project_id,
            call_path=call_path,
            node_id=node.id if node_id is None else node_id,
            map_index=map_index,
        )
        if key in self.instances:
            raise ValueError(f"Duplicate instance key for node {node.id}")
        self.instances[key] = ExpandedInstance(
            key=key,
            node=node,
            connections=(),
            origins=(),
            refresh_generation=refresh_generation,
        )
        self.feeders[key] = []
        return key

    def add_connection(self, target: InstanceKey, connection: Connection) -> None:
        self.feeders[target].append(connection)
        self.instances[target] = replace(
            self.instances[target],
            connections=tuple(self.feeders[target]),
        )

    def connect(
        self,
        source: InstanceKey,
        target: InstanceKey,
        *,
        edge_id: str | None = None,
        from_port: str = "result",
        to_port: str = "value",
        to_plug: str | None = None,
        collection_mode: CollectionMode = "direct",
        projection: Sequence[str] | None = None,
        conversion: Sequence[tuple[str, int]] = (),
    ) -> Connection:
        connection = Connection(
            source=source,
            edge=make_edge(
                f"{source.node_id}->{target.node_id}" if edge_id is None else edge_id,
                source.node_id,
                target.node_id,
                from_port=from_port,
                to_port=to_port,
                to_plug=to_plug,
                collection_mode=collection_mode,
                projection=projection,
                conversion=conversion,
            ),
        )
        self.add_connection(target, connection)
        return connection

    def attach_origin(self, target: InstanceKey, origin: CanvasOrigin) -> None:
        instance = self.instances[target]
        self.instances[target] = replace(instance, origins=(*instance.origins, origin))

    def set_refresh_generation(self, target: InstanceKey, generation: int) -> None:
        self.instances[target] = replace(
            self.instances[target],
            refresh_generation=generation,
        )

    def build(self, order: Sequence[InstanceKey] | None = None) -> ExpandedGraph:
        """Freeze the graph. ``order`` overrides the computed topological order."""
        return ExpandedGraph(
            project_id=self.project_id,
            instances=dict(self.instances),
            order=(
                tuple(order)
                if order is not None
                else _topological_order(list(self.instances), self.feeders)
            ),
        )


def expand_document(
    nodes: Sequence[CanvasNode],
    edges: Sequence[CanvasEdge] = (),
    origins: Sequence[CanvasOrigin] = (),
    *,
    project_id: str = DEFAULT_PROJECT_ID,
    call_path: tuple[str, ...] = (),
    refresh_generations: Mapping[str, int] = MappingProxyType({}),
    order: Sequence[InstanceKey] | None = None,
) -> ExpandedGraph:
    """Expand a node, edge and origin set the way the kernel would.

    One instance per node at one call path, enabled connections in
    ``(to_port, to_plug or "")`` order with document order breaking ties, and
    origins in the order they were written.
    """
    builder = ExpandedGraphBuilder(project_id=project_id)
    keys = {node.id: builder.add_instance(node, call_path=call_path) for node in nodes}
    for edge in sorted(
        (edge for edge in edges if edge.enabled),
        key=incoming_order,
    ):
        builder.add_connection(
            keys[edge.to_node],
            Connection(source=keys[edge.from_node], edge=edge),
        )
    for origin in origins:
        builder.attach_origin(keys[origin.to_node], origin)
    for node_id, generation in refresh_generations.items():
        builder.set_refresh_generation(keys[node_id], generation)
    return builder.build(order)
