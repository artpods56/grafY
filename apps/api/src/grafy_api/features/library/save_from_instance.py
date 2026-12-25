from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from uuid import UUID

from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    LibraryProvenance,
)
from grafy_core.domain.errors import NotFoundError
from grafy_core.kernel.expansion import expand_graph
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.interface import PortResolver
from grafy_core.kernel.project import ProjectDocumentError
from grafy_core.ports.library import LibraryUnitOfWorkPort

from grafy_api.features.library.contracts import LibraryItemResponse
from grafy_api.shared.failures import WorkbenchOperationError

type RecordLibraryArtifact = Callable[
    [UUID, UUID, LibraryProvenance], Awaitable[LibraryItemResponse]
]


async def save_from_instance(
    uow: LibraryUnitOfWorkPort,
    *,
    record: RecordLibraryArtifact,
    ports: PortResolver | None,
    workspace_id: UUID,
    project_id: UUID,
    graph_id: str,
    node_id: str,
    result_fingerprint: str,
    output_port: str,
    name: str,
    call_path: tuple[str, ...] = (),
    map_index: int | None = None,
    item_index: int | None = None,
) -> LibraryItemResponse:
    key = InstanceKey(str(project_id), graph_id, call_path, node_id, map_index)
    async with uow:
        head = await uow.collaboration.get_head(workspace_id, project_id)
        if head is None:
            raise NotFoundError("Project", str(project_id))
        try:
            graph = head.document.get_graph(graph_id)
        except ProjectDocumentError as exc:
            raise NotFoundError("Graph", graph_id) from exc
        instance = None
        for root in head.document.graphs:
            expanded = expand_graph(
                head.document, root.id, project_id=str(project_id), ports=ports
            )
            instance = expanded.instances.get(key)
            if instance is not None:
                break
        if instance is None:
            raise NotFoundError("Node instance", node_id)
        result = await uow.results.get_result(workspace_id, result_fingerprint)
        if result is None:
            raise NotFoundError("Node result", result_fingerprint)
        output = result.outputs.get(output_port)
        if isinstance(output, ArtifactRefSequence):
            if item_index is None or item_index >= len(output.item_refs):
                raise WorkbenchOperationError(
                    "Select an existing sequence item to save"
                )
            selected = output.item_refs[item_index]
        elif isinstance(output, ArtifactRef):
            if item_index is not None:
                raise WorkbenchOperationError("A scalar output has no sequence item")
            selected = output
        else:
            raise WorkbenchOperationError(f"Result has no output {output_port!r}")
        artifact = await uow.artifacts.get(workspace_id, selected.artifact_id)
        if artifact is None or artifact.ref() != selected:
            raise NotFoundError("Result artifact", str(selected.artifact_id))
        provenance = LibraryProvenance.from_instance(
            saved_at=datetime.now(UTC),
            project_id=project_id,
            project_title=head.name,
            graph_id=graph_id,
            graph_title=graph.name,
            node_id=node_id,
            node_title=instance.node.operator_id,
            call_path=call_path,
            map_index=map_index,
            result_fingerprint=result.fingerprint,
            output_port=output_port,
            item_index=item_index,
            name=name,
        )
    return await record(workspace_id, selected.artifact_id, provenance)


__all__ = ["save_from_instance"]
