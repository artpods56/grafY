"""Run planning: the stale part of the upstream closure of a Run's targets.

ADR 0020: a Run is a demand for its targets to become fresh, so it schedules
nothing more than what must be recomputed. Starting at the targets, the walk
follows ``connections[*].source`` upstream. An instance whose current
fingerprint already has a result in the store is fresh: it is not planned and
the walk stops there, because a fresh result needs nothing upstream of it.
Every other reached instance is stale and is planned.

Planned instances are grouped by fingerprint into one ``ComputationPlan`` per
fingerprint, so two calls of the same Graph with the same inputs share one
computation and one result. ``instances`` holds *every* instance of the graph
whose fingerprint is that one, in ``graph.order`` order, so all of them get
their result pointer recorded; ``representative`` is the first of those.
``upstream_fingerprints`` comes from the representative's connections, and
``depends_on`` lists only the upstream fingerprints that are themselves
planned computations: fresh upstreams are already satisfied by the store and
never enter it, and neither does the computation's own fingerprint.

``canvas_run_targets`` picks what a Run of the whole canvas asks for.
"""

from collections import deque
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from uuid import UUID

from grafy_core.domain.graph_documents import CanvasNode
from grafy_core.kernel.instances import ExpandedGraph, ExpandedInstance, InstanceKey
from grafy_core.kernel.interface import CanvasInterfaces, PortResolver
from grafy_core.kernel.project import (
    CanvasDocument,
    GraphCallCycleError,
    UnknownGraphError,
    is_call_node,
)
from grafy_core.kernel.results import ResultStore
from grafy_core.kernel.scheduler import ComputationPlan, RunPlan


def _describe(key: InstanceKey) -> str:
    """Name one instance in an error message."""
    call_path = "/".join(key.call_path) if key.call_path else "(root)"
    map_index = "" if key.map_index is None else f" map_index={key.map_index}"
    return f"instance node={key.node_id!r} call_path={call_path}{map_index}"


async def plan_run(
    *,
    graph: ExpandedGraph,
    fingerprints: Mapping[InstanceKey, str],
    targets: Sequence[InstanceKey],
    store: ResultStore,
    service_operators: Collection[tuple[str, int]] = (),
    actor_user_id: UUID | None = None,
    map_base_fingerprints: Mapping[InstanceKey, str] | None = None,
) -> RunPlan:
    """Plan the stale computations a Run needs for ``targets``.

    ``fingerprints`` must cover the targets and every instance the walk can
    reach; a target or a reached instance without one is a ``ValueError``
    naming the key, never a silently skipped dependency. The store is queried
    once per distinct fingerprint. A fully fresh target set yields a plan with
    no computations.

    A service operator is not a computation: it gets no store lookup and no
    plan entry. Its fingerprint still reaches a consumer through that
    consumer's ``upstream_fingerprints``, and the connected instance is
    recorded on the consumer's ``service_sources`` so the runner can build the
    object from that instance. The walk does continue through it, because a
    stored output may feed one of its settings (``config.<field>``): that
    upstream is planned when stale, and every consumer of the service waits on
    it and is handed its fingerprint.

    ``map_base_fingerprints`` holds the item base of each mapped instance
    (``map_item_base_fingerprints``); a computation carries its
    representative's, so its finished items are remembered (ADR 0027). Every
    instance of one fingerprint has the same base, because the base is derived
    from the same document.
    """
    deduped_targets: list[InstanceKey] = []
    seen_targets: set[InstanceKey] = set()
    for target in targets:
        if target not in graph.instances:
            raise ValueError(
                f"target {_describe(target)} is not an instance of this expanded graph"
            )
        if target not in fingerprints:
            raise ValueError(f"target {_describe(target)} has no fingerprint")
        if target not in seen_targets:
            seen_targets.add(target)
            deduped_targets.append(target)

    # Freshness is a property of the fingerprint, so one store query per
    # distinct fingerprint answers every instance that shares it. The walk
    # itself is per instance: a second instance of one stale fingerprint is
    # reached by a different path and its own edges must be followed too.
    fresh: set[str] = set()
    stale: set[str] = set()
    expanded: set[InstanceKey] = set()
    service_operator_keys = set(service_operators)
    frontier = deque(deduped_targets)
    while frontier:
        key = frontier.popleft()
        if key in expanded:
            continue
        expanded.add(key)
        fingerprint = fingerprints.get(key)
        if fingerprint is None:
            raise ValueError(
                f"{_describe(key)}, reached upstream of a target, has no "
                "fingerprint: every reachable instance must be fingerprinted"
            )
        reached = graph.instances[key].node
        reached_service = (
            reached.operator_id,
            reached.operator_version,
        ) in service_operator_keys
        # A service node has no stored result and nothing of its own to run, but
        # what feeds its settings is built before the consumer runs.
        if not reached_service:
            if fingerprint in fresh:
                continue
            if fingerprint not in stale:
                if await store.get_result(fingerprint) is not None:
                    # Fresh: not planned, and nothing above it is reached.
                    fresh.add(fingerprint)
                    continue
                stale.add(fingerprint)
        for connection in graph.instances[key].connections:
            source = connection.source
            if source not in graph.instances:
                raise ValueError(
                    f"{_describe(key)} is fed by {_describe(source)}, which is "
                    "not an instance of this expanded graph"
                )
            frontier.append(source)

    # Group by fingerprint over the whole graph in one pass over ``order``:
    # an instance that shares a planned fingerprint shares its computation,
    # whoever reached it. The first fingerprint sighting fixes both the
    # representative and the dict position, so the plan is deterministic.
    members: dict[str, list[InstanceKey]] = {}
    for key in graph.order:
        fingerprint = fingerprints.get(key)
        if fingerprint is None or fingerprint not in stale:
            continue
        bucket = members.get(fingerprint)
        if bucket is None:
            members[fingerprint] = [key]
        else:
            bucket.append(key)

    def fingerprint_of(key: InstanceKey) -> str:
        fingerprint = fingerprints.get(key)
        if fingerprint is None:
            raise ValueError(
                f"{_describe(key)}, upstream of a planned computation, has no "
                "fingerprint"
            )
        return fingerprint

    def is_service(key: InstanceKey) -> bool:
        node = graph.instances[key].node
        return (node.operator_id, node.operator_version) in service_operator_keys

    def read_sources(key: InstanceKey) -> list[InstanceKey]:
        """What ``key`` reads: its own sources, and those its services read."""
        sources: list[InstanceKey] = []
        for connection in graph.instances[key].connections:
            sources.append(connection.source)
            if not is_service(connection.source):
                continue
            for service_connection in graph.instances[connection.source].connections:
                sources.append(service_connection.source)
        return sources

    computations: dict[str, ComputationPlan] = {}
    for fingerprint, group in members.items():
        representative = graph.instances[group[0]]
        upstream_fingerprints = {
            source: fingerprint_of(source)
            for source in read_sources(representative.key)
        }
        depends_on: set[str] = set()
        for member_key in group:
            for source in read_sources(member_key):
                source_fingerprint = fingerprint_of(source)
                if source_fingerprint == fingerprint:
                    continue
                if source_fingerprint in stale:
                    depends_on.add(source_fingerprint)
        service_sources: dict[InstanceKey, ExpandedInstance] = {}
        for connection in representative.connections:
            if not is_service(connection.source):
                continue
            service_sources[connection.source] = graph.instances[connection.source]
        computations[fingerprint] = ComputationPlan(
            fingerprint=fingerprint,
            representative=representative,
            instances=tuple(group),
            depends_on=frozenset(depends_on),
            upstream_fingerprints=upstream_fingerprints,
            service_sources=service_sources,
            actor_user_id=actor_user_id,
            map_base_fingerprint=(
                None
                if map_base_fingerprints is None
                else map_base_fingerprints.get(representative.key)
            ),
        )

    for fingerprint, computation in computations.items():
        unresolved = computation.depends_on - computations.keys()
        if unresolved or fingerprint in computation.depends_on:
            named = ", ".join(sorted(unresolved)) or fingerprint
            raise RuntimeError(
                f"Computation {fingerprint!r} depends on {named!r}, which is "
                "not a computation of this plan: a plan must be closed under "
                "its dependencies"
            )

    return RunPlan(targets=tuple(deduped_targets), computations=computations)


@dataclass(frozen=True, slots=True)
class CanvasRunTargets:
    """What a Run of a canvas asks for, and the steps it leaves out on purpose."""

    targets: tuple[InstanceKey, ...]
    skipped_node_ids: tuple[str, ...]


def canvas_run_targets(
    canvas: CanvasDocument,
    *,
    project_id: str,
    ports: PortResolver,
    scope_graph_id: str | None = None,
) -> CanvasRunTargets:
    """The steps and call nodes a Run of the canvas, or of one Graph on it, asks for.

    A Graph drawn only to be called leaves its inputs open, so running its steps
    where they stand must fail. A Run of the whole canvas leaves those steps out,
    with every step of the same Graph that reads them, and names them. A loose step
    with an open input is still asked for, because there it is a mistake to report.
    Asking for one Graph by name asks for all of it.
    """
    if scope_graph_id is not None:
        asked = canvas.members_of(scope_graph_id).nodes
        skipped: set[str] = set()
    else:
        asked = canvas.nodes
        skipped = _template_steps(canvas, ports)
    return CanvasRunTargets(
        targets=tuple(
            InstanceKey(project_id, (), node.id)
            for node in asked
            if node.id not in skipped
        ),
        skipped_node_ids=tuple(node.id for node in asked if node.id in skipped),
    )


def _template_steps(canvas: CanvasDocument, ports: PortResolver) -> set[str]:
    """Steps of a Graph with a required input open, and those there that read them."""
    fed: dict[str, set[str]] = {}
    readers: dict[str, list[str]] = {}
    for edge in canvas.edges:
        if edge.enabled:
            fed.setdefault(edge.to_node, set()).add(edge.to_port)
            readers.setdefault(edge.from_node, []).append(edge.to_node)
    for origin in canvas.origins:
        fed.setdefault(origin.to_node, set()).add(origin.to_port)

    graph_of = {node.id: node.graph_id for node in canvas.nodes}
    interfaces = CanvasInterfaces(canvas, ports)
    frontier: deque[str] = deque()
    for node in canvas.nodes:
        if node.graph_id is None:
            continue
        settled = fed.get(node.id, set())
        if _has_open_required_input(node, settled, ports, interfaces):
            frontier.append(node.id)
    skipped: set[str] = set()
    while frontier:
        node_id = frontier.popleft()
        if node_id in skipped:
            continue
        skipped.add(node_id)
        frontier.extend(
            reader
            for reader in readers.get(node_id, ())
            if graph_of[reader] == graph_of[node_id]
        )
    return skipped


def _has_open_required_input(
    node: CanvasNode,
    settled: set[str],
    ports: PortResolver,
    interfaces: CanvasInterfaces,
) -> bool:
    if is_call_node(node):
        try:
            derived = interfaces.interface(node.operator_id)
        except (GraphCallCycleError, UnknownGraphError):
            return False
        return any(
            port.contract.required and port.name not in settled
            for port in derived.inputs
        )
    resolved = ports.ports_of(node)
    if resolved is None:
        return False
    return any(port.required and port.name not in settled for port in resolved.inputs)


__all__ = ["CanvasRunTargets", "canvas_run_targets", "plan_run"]
