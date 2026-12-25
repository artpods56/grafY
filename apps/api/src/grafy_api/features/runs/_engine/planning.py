"""Inputs common to Run planning, temporary calls and instance snapshots."""

from collections.abc import Iterable
from dataclasses import dataclass
from uuid import UUID

from grafy_core.kernel.expansion import broken_connections, expand_graph
from grafy_core.kernel.instances import ExpandedGraph, InstanceKey
from grafy_core.kernel.interface import PortResolver
from grafy_core.kernel.project import (
    ProjectDocument,
    ProjectDocumentError,
    UnknownGraphError,
)

from grafy_api.features.runs.contracts import (
    FingerprintFactsFactory,
    ProjectDocumentSource,
    RunRejectedError,
)


@dataclass(frozen=True, slots=True)
class RunPlanning:
    documents: ProjectDocumentSource
    facts: FingerprintFactsFactory
    service_operators: frozenset[tuple[str, int]]
    ports: PortResolver | None
    """What ports the operators have; ``None`` when there is no node registry."""


def expand_document(
    document: ProjectDocument,
    *,
    graph_id: str,
    project_id: UUID,
    ports: PortResolver | None,
) -> ExpandedGraph:
    try:
        return expand_graph(document, graph_id, project_id=str(project_id), ports=ports)
    except UnknownGraphError as exc:
        raise RunRejectedError("unknown_graph", str(exc)) from exc
    except ProjectDocumentError as exc:
        raise RunRejectedError("invalid_document", str(exc)) from exc


def reject_broken_connections(
    graph: ExpandedGraph, targets: Iterable[InstanceKey]
) -> None:
    """Refuse targets that depend on a connection expansion could not place.

    ``targets`` are instances or placed call nodes. Without this the steps would
    run as if the connection did not exist, and the Run would succeed on inputs
    nobody chose.
    """
    broken = broken_connections(graph, targets)
    if not broken:
        return
    first = broken[0]
    used = (
        "a connection or a held value still feeds it"
        if first.direction == "input"
        else "a connection still reads it"
    )
    raise RunRejectedError(
        "invalid_document",
        f"Node {first.call.node_id!r} of graph {first.call.graph_id!r} has no "
        f"{first.direction} {first.port!r}: graph {first.callee_id!r} does not offer "
        f"it, but {used}. Reconnect or remove it",
        node_id=first.call.node_id,
    )


def describe_key(key: InstanceKey) -> str:
    call_path = "/".join(key.call_path) if key.call_path else "(root)"
    return f"instance node={key.node_id!r} graph={key.graph_id!r} call_path={call_path}"
