"""Resolve the wired tables and build evidence from one result per producer."""

from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

from grafy_core.artifacts import ArtifactRef
from grafy_core.domain.graph_documents import (
    GraphEdge,
    GraphNode,
    GraphOrigin,
)
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import GraphDefinition
from grafy_core.kernel.results import StoredResult
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.ports.storage import FileStoragePort
from grafy_core.runtime.table_storage import load_table_artifact
from grafy_core.contracts.table import (
    TABLE_DATA,
    Table,
)
from grafy_workbench.table.decisions import (
    ApplyTableDecisionsConfig,
    ReviewEvidence,
)
from pydantic import ValidationError

from grafy_api.features.runs.contracts import InstanceStateSnapshot

from grafy_api.features.reviews.contracts import (
    ArtifactTableReader,
    ReviewDecisionRecord,
)
from grafy_api.features.reviews.errors import ReviewConflictError
from grafy_api.features.reviews._engine.decisions import records_for_merge

ITEMS_PORT = "items"


class RunResults(Protocol):
    """The two Run-service reads needed to resolve a wired items table."""

    async def instance_states(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str | None = None,
    ) -> list[InstanceStateSnapshot]: ...

    async def instance_result(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        key: InstanceKey,
    ) -> tuple[InstanceStateSnapshot, StoredResult | None]: ...


@dataclass(frozen=True)
class ReviewInputs:
    items_id: UUID | None
    candidates_id: UUID | None
    items: Table | None
    evidence: ReviewEvidence | None

    def require_evidence(self) -> ReviewEvidence:
        if self.evidence is None:
            raise ReviewConflictError("Cannot read the current review inputs")
        return self.evidence


def _input_origin(
    graph: GraphDefinition, node_id: str, port: str
) -> GraphOrigin | None:
    for origin in graph.document.origins:
        if origin.to_node == node_id and origin.to_port == port:
            return origin
    return None


def _input_edge(graph: GraphDefinition, node_id: str, port: str) -> GraphEdge | None:
    for edge in graph.document.edges:
        if edge.to_node == node_id and edge.to_port == port and edge.enabled:
            return edge
    return None


@dataclass(frozen=True, slots=True)
class ReviewReader:
    tables: ArtifactTableReader
    storage: FileStoragePort

    async def decisions(
        self,
        workspace_id: UUID,
        origin: GraphOrigin | None,
    ) -> tuple[UUID | None, dict[str, ReviewDecisionRecord]]:
        if origin is None:
            return None, {}
        if (
            not isinstance(origin.value, ArtifactRef)
            or origin.value.key() != TABLE_DATA.key
        ):
            raise ReviewConflictError("Invalid decisions input")
        artifact_id = origin.value.artifact_id
        artifact = await self.tables.get(workspace_id, artifact_id)
        if artifact is None:
            raise ReviewConflictError("Missing decisions artifact")
        try:
            table = await load_table_artifact(artifact, self.storage)
        except Exception as exc:
            raise ReviewConflictError(
                "Cannot read the current decisions table"
            ) from exc
        return artifact_id, records_for_merge(table)

    async def inputs(
        self,
        *,
        runs: RunResults,
        workspace_id: UUID,
        project_id: UUID,
        graph: GraphDefinition,
        node: GraphNode,
    ) -> ReviewInputs:
        # Paired ports on one producer must come from the same materialization,
        # even if a rerun finishes while the first artifact is being loaded.
        results: dict[str, StoredResult | None] = {}

        async def read(port: str) -> tuple[UUID | None, Table | None]:
            origin = _input_origin(graph, node.id, port)
            edge = _input_edge(graph, node.id, port)
            if origin is not None:
                value = origin.value
            elif edge is not None:
                if edge.from_node not in results:
                    results[edge.from_node] = await self._upstream_result(
                        runs,
                        workspace_id=workspace_id,
                        project_id=project_id,
                        graph_id=graph.id,
                        from_node=edge.from_node,
                    )
                result = results[edge.from_node]
                value = (
                    result.outputs.get(edge.from_port) if result is not None else None
                )
            else:
                return None, None
            if not isinstance(value, ArtifactRef) or value.key() != TABLE_DATA.key:
                return None, None
            artifact = await self.tables.get(workspace_id, value.artifact_id)
            if (
                artifact is None
                or artifact.artifact_type != TABLE_DATA.key.id
                or artifact.schema_version != TABLE_DATA.key.schema_version
            ):
                raise ReviewConflictError(f"Missing {port} artifact")
            try:
                return value.artifact_id, await load_table_artifact(
                    artifact, self.storage
                )
            except Exception as exc:
                raise ReviewConflictError(
                    f"Cannot read the current {port} table"
                ) from exc

        items_id, items = await read(ITEMS_PORT)
        candidates_id, candidates = await read("candidates")
        if items is None:
            return ReviewInputs(items_id, candidates_id, None, None)
        if candidates is None and (
            _input_origin(graph, node.id, "candidates") is not None
            or _input_edge(graph, node.id, "candidates") is not None
        ):
            raise ReviewConflictError("Cannot read the current candidates table")
        try:
            config = ApplyTableDecisionsConfig.model_validate(node.config_dict())
            evidence = ReviewEvidence(config, items, candidates)
        except ValidationError as exc:
            raise ReviewConflictError("Invalid Review configuration") from exc
        except UserFacingNodeError as exc:
            raise ReviewConflictError(str(exc)) from exc
        return ReviewInputs(items_id, candidates_id, items, evidence)

    async def _upstream_result(
        self,
        runs: RunResults,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        from_node: str,
    ) -> StoredResult | None:
        snapshots = await runs.instance_states(
            workspace_id=workspace_id, project_id=project_id, graph_id=graph_id
        )
        key = next(
            (
                snapshot.key
                for snapshot in snapshots
                if snapshot.key.node_id == from_node and snapshot.key.map_index is None
            ),
            None,
        )
        if key is None:
            return None
        _, result = await runs.instance_result(
            workspace_id=workspace_id, project_id=project_id, key=key
        )
        return result
