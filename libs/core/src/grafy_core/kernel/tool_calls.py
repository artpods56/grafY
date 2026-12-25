"""A tool call is a computation with no instance to record (ADR 0021).

An Agent calls a node as a tool by giving some of its inputs a value. The kernel
treats that as a temporary copy of the node's instance whose argument ports hold
the model's values as origins instead of whatever fed them in the document. The
copy is fingerprinted like any instance, so a repeated call with the same
arguments finds its result in the store, and it is planned and scheduled like any
other computation, so it is single-flight with canvas Runs and shares the
Project's concurrency budget.

What a tool call must never do is move an instance pointer: the node keeps
showing its own result, not the model's. The computation is therefore planned with
no instances to record, while the upstream computations it needs (the inputs the
document wires to it) keep theirs, because those results *are* what those nodes
currently compute.
"""

from collections.abc import Mapping, Sequence
from dataclasses import replace
from types import MappingProxyType

from grafy_core.domain.graph_documents import GraphOrigin
from grafy_core.kernel.instances import (
    BrokenConnection,
    ExpandedGraph,
    ExpandedInstance,
    InstanceKey,
    numbered_plug_id,
    with_numbered_plugs,
)
from grafy_core.kernel.scheduler import RunPlan


class UnknownToolInstanceError(ValueError):
    """The instance a tool call names is not in the expanded graph."""


def with_arguments(
    graph: ExpandedGraph,
    key: InstanceKey,
    arguments: Sequence[GraphOrigin],
    *,
    config_overrides: Mapping[str, object] = MappingProxyType({}),
) -> ExpandedGraph:
    """The graph with ``key``'s instance reading ``arguments`` on their ports.

    An argument replaces whatever fed its ``(to_port, to_plug)`` slot: an incoming
    connection, a broken one, or an origin the document held. Every other slot is untouched, so
    inputs wired from upstream stay fixed. Removing a connection cannot break the
    topological order, so ``order`` is kept as it is.

    ``config_overrides`` is merged onto a copy of the node's config. An empty
    mapping leaves the node object itself in place.
    """
    instance = _instance(graph, key)
    slots = {(origin.to_port, origin.to_plug) for origin in arguments}
    kept_connections = tuple(
        connection
        for connection in instance.connections
        if (connection.edge.to_port, connection.edge.to_plug) not in slots
    )
    kept_origins = tuple(
        origin
        for origin in instance.origins
        if (origin.to_port, origin.to_plug) not in slots
    )
    node = instance.node
    if config_overrides:
        node = node.model_copy(
            update={"config": {**node.config_dict(), **config_overrides}}
        )
    called: ExpandedInstance = replace(
        instance,
        node=node,
        connections=kept_connections,
        origins=(*kept_origins, *arguments),
    )
    return _with_instance(
        graph,
        called,
        broken=tuple(
            broken
            for broken in graph.broken
            if broken.slot is None
            or broken.slot.key != key
            or (broken.slot.port, broken.slot.plug) not in slots
        ),
    )


def with_port_arguments(
    graph: ExpandedGraph,
    key: InstanceKey,
    port: str,
    arguments: Sequence[GraphOrigin],
    *,
    instance_plugs: bool,
) -> ExpandedGraph:
    """The graph with ``arguments`` in place of everything that fed one port.

    This is how a Graph call fills an exposed input: the arguments are written
    against the exposed name, so each is re-addressed to ``key``'s ``port``.
    A port that takes ``instance_plugs`` gets one numbered plug per argument, in
    the order given, the same ids expansion gives a placed call's list. A plug
    named on an argument is ignored either way.
    """
    instance = _instance(graph, key)
    placed = tuple(
        argument.model_copy(
            update={
                "to_node": key.node_id,
                "to_port": port,
                "to_plug": numbered_plug_id(port, position) if instance_plugs else None,
            }
        )
        for position, argument in enumerate(arguments, start=1)
    )
    node = instance.node
    if instance_plugs:
        node = with_numbered_plugs(node, port, len(placed))
    called = replace(
        instance,
        node=node,
        connections=tuple(
            connection
            for connection in instance.connections
            if connection.edge.to_port != port
        ),
        origins=(
            *(origin for origin in instance.origins if origin.to_port != port),
            *placed,
        ),
    )
    return _with_instance(
        graph,
        called,
        broken=tuple(
            broken
            for broken in graph.broken
            if broken.slot is None or (broken.slot.key, broken.slot.port) != (key, port)
        ),
    )


def _instance(graph: ExpandedGraph, key: InstanceKey) -> ExpandedInstance:
    instance = graph.instances.get(key)
    if instance is None:
        raise UnknownToolInstanceError(
            f"node {key.node_id!r} of graph {key.graph_id!r} is not an instance "
            f"at call path {'/'.join(key.call_path) or '(root)'}"
        )
    return instance


def _with_instance(
    graph: ExpandedGraph,
    called: ExpandedInstance,
    *,
    broken: tuple[BrokenConnection, ...],
) -> ExpandedGraph:
    return replace(
        graph,
        instances=MappingProxyType({**graph.instances, called.key: called}),
        broken=broken,
    )


def without_pointer(plan: RunPlan, fingerprint: str) -> RunPlan:
    """``plan`` with the computation for ``fingerprint`` recording no instance."""
    computations = dict(plan.computations)
    computation = computations.get(fingerprint)
    if computation is not None:
        computations[fingerprint] = replace(computation, instances=())
    return RunPlan(targets=plan.targets, computations=computations)


__all__ = [
    "UnknownToolInstanceError",
    "with_arguments",
    "with_port_arguments",
    "without_pointer",
]
