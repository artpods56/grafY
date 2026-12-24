"""Workspace-scoped artifact and record lineage queries (ADR 0031).

The service closes the caller's seed artifacts over the Workspace's stored
artifact graph -- ``metadata["provenance"]`` edges, record-lineage sidecar
sources, and the vector/raster sources unpacked from ``geo.map_document`` and
``geo.map_layer`` containers -- loads each record-lineage sidecar, and hands
the assembled :class:`grafy_core.artifacts.lineage.LineageArtifactNode` graph to the
pure core engine. Everything is read through ``uow.artifacts`` under the
caller's ``workspace_id``, so artifacts of another Workspace never enter the
graph.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.artifacts.lineage import (
    ItemLocator,
    LineageArtifactNode,
    RecordLineageDescriptor,
    RecordLineageDocument,
    RelatedArtifactEntry,
    ResolvedTargetLineage,
    extract_artifact_provenance_parents,
    find_related_artifacts,
    load_record_lineage,
    parse_record_lineage_descriptor,
    resolve_lineage,
)
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.spatial.contracts import GeoLayerSource, GeoMapDocument, GeoMapLayer
from pydantic import ValidationError

from grafy_api.features.artifacts.geo.sources import (
    GEO_MAP_DOCUMENT_ARTIFACT_TYPE,
    GEO_MAP_LAYER_ARTIFACT_TYPE,
)
from grafy_api.shared.failures import ArtifactContentUnavailableError

MAX_CLOSED_ARTIFACTS = 512
"""How many artifacts one lineage query may load from the Workspace."""

_MAP_DOCUMENT_LAYERS_PORT = "layers"


@dataclass(frozen=True, slots=True)
class _ClosedArtifact:
    """One artifact of the loaded closure, with its unpacked layer sources."""

    artifact: ArtifactObject
    lineage_descriptor: RecordLineageDescriptor | None
    map_layer_sources: tuple[tuple[str, UUID], ...] = ()
    container_layer_ids: tuple[UUID, ...] = ()


def _layer_source_ids(source: GeoLayerSource) -> list[UUID]:
    if source.kind == "feature_collection":
        return [source.artifact.artifact_id]
    if source.kind == "raster_scan":
        return [source.artifact.artifact_id]
    if source.kind == "raster_mosaic":
        return [ref.artifact_id for ref in source.artifacts]
    return []


def _layer_sources(
    layer_artifact_id: UUID,
    source: GeoLayerSource,
) -> tuple[tuple[str, UUID], ...]:
    """``(layer_id, source_artifact_id)`` pairs for one map layer's source.

    The layer id is the map layer artifact's id, the same id the render
    descriptor gives the layer, so a resolved match names the layer the map
    actually draws.
    """

    layer_id = str(layer_artifact_id)
    return tuple((layer_id, source_id) for source_id in _layer_source_ids(source))


class ArtifactLineageService:
    """Resolves selected items and related artifacts across the stored graph."""

    def __init__(self, uow: UnitOfWorkPort, storage: FileStoragePort) -> None:
        self._uow = uow
        self._storage = storage

    async def resolve(
        self,
        workspace_id: UUID,
        *,
        source_artifact_id: UUID,
        items: Sequence[ItemLocator],
        target_artifact_ids: Sequence[UUID],
        graph_artifact_ids: Sequence[UUID],
        max_hops: int = 8,
    ) -> dict[UUID, ResolvedTargetLineage] | None:
        """Propagate selected items onto the requested target artifacts.

        Returns ``None`` when the source artifact does not exist in the
        Workspace; a target that does not exist there resolves as
        ``"unrelated"`` with an ``"unknown"`` artifact type.
        """

        seeds = [source_artifact_id, *target_artifact_ids, *graph_artifact_ids]
        loaded = await self._load_closure(workspace_id, seeds, max_hops)
        if source_artifact_id not in loaded:
            return None
        nodes = await self._build_nodes(loaded)
        resolved = resolve_lineage(
            nodes,
            source_artifact_id=source_artifact_id,
            items=items,
            target_artifact_ids=target_artifact_ids,
            max_hops=max_hops,
        )
        results: dict[UUID, ResolvedTargetLineage] = {}
        for target_id in dict.fromkeys(target_artifact_ids):
            if target_id in loaded:
                results[target_id] = resolved[target_id]
            else:
                results[target_id] = ResolvedTargetLineage(
                    artifact_id=target_id,
                    artifact_type="unknown",
                    status="unrelated",
                    relationship="unrelated",
                    hops=None,
                    matches=(),
                )
        return results

    async def related(
        self,
        workspace_id: UUID,
        *,
        artifact_id: UUID,
        candidate_artifact_ids: Sequence[UUID],
        max_hops: int = 8,
    ) -> list[RelatedArtifactEntry] | None:
        """Rank the candidate artifacts by how they relate to one artifact.

        Returns ``None`` when the artifact does not exist in the Workspace; a
        candidate of another Workspace is simply not related and is omitted.
        """

        seeds = [artifact_id, *candidate_artifact_ids]
        loaded = await self._load_closure(workspace_id, seeds, max_hops)
        if artifact_id not in loaded:
            return None
        nodes = await self._build_nodes(loaded)
        return find_related_artifacts(
            nodes,
            artifact_id=artifact_id,
            candidate_artifact_ids=candidate_artifact_ids,
            max_hops=max_hops,
        )

    async def _load_closure(
        self,
        workspace_id: UUID,
        seed_ids: Sequence[UUID],
        max_hops: int,
    ) -> dict[UUID, _ClosedArtifact]:
        """Breadth-first load of every artifact reachable from the seeds.

        Each generation reads one batch through ``uow.artifacts.get_many`` and
        queues the parents the loaded artifacts name: provenance entries,
        record-lineage sources, unpacked map layer sources, and the layer
        artifacts a map document composes. The closure is bounded by
        ``max_hops`` generations and :data:`MAX_CLOSED_ARTIFACTS` artifacts.
        """

        requested: set[UUID] = set()
        loaded: dict[UUID, _ClosedArtifact] = {}
        documents: dict[UUID, tuple[UUID, ...]] = {}
        frontier = list(dict.fromkeys(seed_ids))
        depth = 0
        while frontier and depth <= max_hops:
            budget = MAX_CLOSED_ARTIFACTS - len(loaded)
            if budget <= 0:
                break
            batch = [
                artifact_id for artifact_id in frontier if artifact_id not in requested
            ][:budget]
            requested.update(batch)
            if not batch:
                break
            async with self._uow as uow:
                found = await uow.artifacts.get_many(workspace_id, batch)
            discovered: list[UUID] = []
            for artifact_id in batch:
                artifact = found.get(artifact_id)
                if artifact is None:
                    continue
                closed = self._close_artifact(artifact)
                loaded[artifact.id] = closed
                if closed.container_layer_ids:
                    documents[artifact.id] = closed.container_layer_ids
                for parent_id in _parent_ids(closed):
                    if parent_id not in requested:
                        discovered.append(parent_id)
            frontier = list(dict.fromkeys(discovered))
            depth += 1
        # A map document's layer sources become readable only once its map
        # layer artifacts have loaded; attach them in the document's own
        # layer order so downstream answers stay deterministic. Features and
        # rasters composed directly are both the layer and its source, and the
        # render descriptor gives such a layer the artifact's own id.
        for document_id, layer_ids in documents.items():
            sources: list[tuple[str, UUID]] = []
            for layer_id in layer_ids:
                layer = loaded.get(layer_id)
                if layer is None:
                    continue
                if layer.artifact.artifact_type == GEO_MAP_LAYER_ARTIFACT_TYPE:
                    sources.extend(layer.map_layer_sources)
                else:
                    sources.append((str(layer_id), layer_id))
            loaded[document_id] = replace(
                loaded[document_id],
                map_layer_sources=tuple(sources),
            )
        return loaded

    async def _build_nodes(
        self,
        loaded: Mapping[UUID, _ClosedArtifact],
    ) -> dict[UUID, LineageArtifactNode]:
        """Combine the closure into the core lineage graph nodes."""

        nodes: dict[UUID, LineageArtifactNode] = {}
        for closed in loaded.values():
            artifact = closed.artifact
            parent_edges = tuple(extract_artifact_provenance_parents(artifact.metadata))
            if closed.container_layer_ids:
                parent_edges = (
                    *parent_edges,
                    *(
                        (_MAP_DOCUMENT_LAYERS_PORT, layer_id)
                        for layer_id in closed.container_layer_ids
                    ),
                )
            nodes[artifact.id] = LineageArtifactNode(
                artifact_id=artifact.id,
                artifact_type=artifact.artifact_type,
                schema_version=artifact.schema_version,
                parent_edges=parent_edges,
                record_lineage=await self._record_lineage(closed),
                map_layer_sources=closed.map_layer_sources,
            )
        return nodes

    def _close_artifact(self, artifact: ArtifactObject) -> _ClosedArtifact:
        descriptor = self._lineage_descriptor(artifact)
        map_layer_sources: tuple[tuple[str, UUID], ...] = ()
        container_layer_ids: tuple[UUID, ...] = ()
        if artifact.artifact_type == GEO_MAP_LAYER_ARTIFACT_TYPE:
            layer = self._map_layer_payload(artifact)
            map_layer_sources = _layer_sources(artifact.id, layer.source)
        elif artifact.artifact_type == GEO_MAP_DOCUMENT_ARTIFACT_TYPE:
            document = self._map_document_payload(artifact)
            container_layer_ids = tuple(ref.artifact_id for ref in document.layers)
        return _ClosedArtifact(
            artifact=artifact,
            lineage_descriptor=descriptor,
            map_layer_sources=map_layer_sources,
            container_layer_ids=container_layer_ids,
        )

    def _lineage_descriptor(
        self,
        artifact: ArtifactObject,
    ) -> RecordLineageDescriptor | None:
        """Read the artifact's record-lineage descriptor, if it carries one.

        A present-but-corrupt descriptor, or one naming an unparseable source
        id, is a broken stored contract: it raises rather than silently
        reading as ``"no lineage"``.
        """

        try:
            descriptor = parse_record_lineage_descriptor(artifact.metadata)
            if descriptor is not None:
                for source_id in descriptor.source_artifact_ids:
                    UUID(source_id)
        except ValueError as exc:
            raise ArtifactContentUnavailableError(
                f"Artifact {artifact.id} carries an invalid record-lineage descriptor"
            ) from exc
        return descriptor

    def _map_layer_payload(self, artifact: ArtifactObject) -> GeoMapLayer:
        try:
            return GeoMapLayer.model_validate(artifact.inline_payload)
        except ValidationError as exc:
            raise ArtifactContentUnavailableError(
                f"Could not read map layer artifact {artifact.id}"
            ) from exc

    def _map_document_payload(
        self,
        artifact: ArtifactObject,
    ) -> GeoMapDocument:
        try:
            return GeoMapDocument.model_validate(artifact.inline_payload)
        except ValidationError as exc:
            raise ArtifactContentUnavailableError(
                f"Could not read map document artifact {artifact.id}"
            ) from exc

    async def _record_lineage(
        self,
        closed: _ClosedArtifact,
    ) -> RecordLineageDocument | None:
        if closed.lineage_descriptor is None:
            return None
        try:
            return await load_record_lineage(closed.artifact, self._storage)
        except Exception as exc:
            raise ArtifactContentUnavailableError(
                f"Could not load the record-lineage sidecar of artifact "
                f"{closed.artifact.id}"
            ) from exc


def _parent_ids(closed: _ClosedArtifact) -> list[UUID]:
    """Every artifact id the closure should load next for this artifact."""

    parent_ids = [
        parent_id
        for _input_port, parent_id in extract_artifact_provenance_parents(
            closed.artifact.metadata
        )
    ]
    descriptor = closed.lineage_descriptor
    if descriptor is not None:
        parent_ids.extend(
            UUID(source_id) for source_id in descriptor.source_artifact_ids
        )
    parent_ids.extend(source_id for _layer_id, source_id in closed.map_layer_sources)
    parent_ids.extend(closed.container_layer_ids)
    return list(dict.fromkeys(parent_ids))


__all__ = [
    "ArtifactLineageService",
    "MAX_CLOSED_ARTIFACTS",
]
