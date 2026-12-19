"""Inputs common to Run planning, temporary calls and instance snapshots."""

from dataclasses import dataclass
from uuid import UUID

from grafy_core.kernel.expansion import expand_graph
from grafy_core.kernel.instances import ExpandedGraph, InstanceKey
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


def expand_document(
    document: ProjectDocument,
    *,
    graph_id: str,
    project_id: UUID,
) -> ExpandedGraph:
    try:
        return expand_graph(document, graph_id, project_id=str(project_id))
    except UnknownGraphError as exc:
        raise RunRejectedError("unknown_graph", str(exc)) from exc
    except ProjectDocumentError as exc:
        raise RunRejectedError("invalid_document", str(exc)) from exc


def describe_key(key: InstanceKey) -> str:
    call_path = "/".join(key.call_path) if key.call_path else "(root)"
    return f"instance node={key.node_id!r} graph={key.graph_id!r} call_path={call_path}"
