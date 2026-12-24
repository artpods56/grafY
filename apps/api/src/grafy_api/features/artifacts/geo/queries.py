"""Match exact rows against collections in map order."""

from typing import cast
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.artifacts.collections import load_json_collections_page
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.spatial.contracts import (
    MAP_DOCUMENT_LAYER_ARTIFACT_TYPES,
    GeoBounds,
    GeoMapDocument,
    GeoMapLayer,
)
from pydantic import ValidationError

from grafy_api.features.artifacts.availability import (
    ArtifactAvailability,
)
from grafy_api.features.artifacts.contracts import (
    ArtifactExactMatchRow,
    interaction_values_equal,
)
from grafy_api.features.artifacts.geo.contracts import GeoFeatureQueryResponse
from grafy_api.shared.failures import (
    ArtifactContentUnavailableError,
    WorkbenchOperationError,
)

from grafy_api.features.artifacts.geo.sources import (
    GEO_FEATURE_COLLECTION_ARTIFACT_TYPE,
    GEO_MAP_DOCUMENT_ARTIFACT_TYPE,
    GEO_MAP_LAYER_ARTIFACT_TYPE,
    bounds_union,
    feature_count,
    resolve_exact_artifacts,
)

GEO_INTERACTION_FEATURE_LIMIT = 250_000


def _coordinate_bounds(coordinates: object) -> GeoBounds | None:
    if not isinstance(coordinates, list):
        return None
    values = cast(list[object], coordinates)
    if (
        len(values) >= 2
        and isinstance(values[0], int | float)
        and not isinstance(values[0], bool)
        and isinstance(values[1], int | float)
        and not isinstance(values[1], bool)
    ):
        longitude = float(values[0])
        latitude = float(values[1])
        return (longitude, latitude, longitude, latitude)
    nested = [
        bounds for value in values if (bounds := _coordinate_bounds(value)) is not None
    ]
    return bounds_union(nested)


def _geometry_bounds(geometry: object) -> GeoBounds | None:
    if not isinstance(geometry, dict):
        return None
    typed_geometry = cast(dict[str, object], geometry)
    if typed_geometry.get("type") == "GeometryCollection":
        geometries = typed_geometry.get("geometries")
        if not isinstance(geometries, list):
            return None
        typed_geometries = cast(list[object], geometries)
        return bounds_union(
            [
                bounds
                for value in typed_geometries
                if (bounds := _geometry_bounds(value)) is not None
            ]
        )
    return _coordinate_bounds(typed_geometry.get("coordinates"))


class FeatureQueries:
    def __init__(
        self,
        uow: UnitOfWorkPort,
        storage: FileStoragePort,
        availability: ArtifactAvailability,
    ) -> None:
        self._uow = uow
        self._storage = storage
        self._availability = availability

    async def feature_source_ids(
        self,
        artifact: ArtifactObject,
        *,
        workspace_id: UUID,
    ) -> list[UUID]:
        """Feature collections one geo artifact reads, in draw order."""
        if artifact.artifact_type == GEO_FEATURE_COLLECTION_ARTIFACT_TYPE:
            return [artifact.id]
        if artifact.artifact_type == GEO_MAP_LAYER_ARTIFACT_TYPE:
            layer = GeoMapLayer.model_validate(artifact.inline_payload)
            if layer.source.kind != "feature_collection":
                return []
            _ = await resolve_exact_artifacts(
                self._availability,
                [layer.source.artifact],
                expected_type=GEO_FEATURE_COLLECTION_ARTIFACT_TYPE,
                context=f"Map layer artifact {artifact.id}",
                workspace_id=workspace_id,
            )
            return [layer.source.artifact.artifact_id]
        if artifact.artifact_type == GEO_MAP_DOCUMENT_ARTIFACT_TYPE:
            document = GeoMapDocument.model_validate(artifact.inline_payload)
            layer_artifacts = await resolve_exact_artifacts(
                self._availability,
                document.layers,
                expected_type=MAP_DOCUMENT_LAYER_ARTIFACT_TYPES,
                context=f"Map document artifact {artifact.id}",
                workspace_id=workspace_id,
            )
            ordered: list[UUID] = []
            for layer_artifact in layer_artifacts:
                for source_id in await self.feature_source_ids(
                    layer_artifact,
                    workspace_id=workspace_id,
                ):
                    if source_id not in ordered:
                        ordered.append(source_id)
            return ordered
        return []

    async def query_geo_features(
        self,
        artifact: ArtifactObject,
        rows: list[ArtifactExactMatchRow],
        *,
        workspace_id: UUID,
    ) -> GeoFeatureQueryResponse:
        try:
            source_ids = await self.feature_source_ids(
                artifact,
                workspace_id=workspace_id,
            )
        except ValidationError as exc:
            raise ArtifactContentUnavailableError(
                f"Could not read feature sources for geo artifact {artifact.id}"
            ) from exc
        if not source_ids:
            return GeoFeatureQueryResponse(
                artifact_id=artifact.id,
                bounds=None,
                matched_feature_count=0,
                source_artifact_ids=[],
            )
        async with self._uow as uow:
            source_artifacts = await uow.artifacts.get_many(
                workspace_id,
                source_ids,
            )
        total_features = 0
        ordered_sources: list[ArtifactObject] = []
        for source_id in source_ids:
            source_artifact = source_artifacts.get(source_id)
            if (
                source_artifact is None
                or source_artifact.artifact_type != GEO_FEATURE_COLLECTION_ARTIFACT_TYPE
                or source_artifact.schema_version != 1
            ):
                raise ArtifactContentUnavailableError(
                    f"Geo render artifact {artifact.id} references invalid "
                    f"feature source {source_id}"
                )
            total_features += feature_count(source_artifact)
            ordered_sources.append(source_artifact)
        if total_features > GEO_INTERACTION_FEATURE_LIMIT:
            raise WorkbenchOperationError(
                f"Linked map focus supports at most "
                f"{GEO_INTERACTION_FEATURE_LIMIT} source features; artifact "
                f"{artifact.id} resolves to {total_features}"
            )

        matched_bounds: list[GeoBounds] = []
        matched_feature_count = 0
        try:
            for source_artifact in ordered_sources:
                page = await load_json_collections_page(
                    source_artifact,
                    self._storage,
                    offset=0,
                    limit=max(1, feature_count(source_artifact)),
                )
                if len(page.collections) != 1 or page.collections[0].id != "features":
                    raise ValueError(
                        "Geo feature collection manifest must contain one "
                        "'features' collection"
                    )
                for feature in page.collections[0].items:
                    properties = feature.get("properties")
                    typed_properties = (
                        cast(dict[str, object], properties)
                        if isinstance(properties, dict)
                        else None
                    )
                    if typed_properties is None or not any(
                        all(
                            field_name in typed_properties
                            and interaction_values_equal(
                                typed_properties[field_name], expected
                            )
                            for field_name, expected in row.values.items()
                        )
                        for row in rows
                    ):
                        continue
                    matched_feature_count += 1
                    bounds = _geometry_bounds(feature.get("geometry"))
                    if bounds is not None:
                        matched_bounds.append(bounds)
        except (ArtifactContentUnavailableError, WorkbenchOperationError):
            raise
        except Exception as exc:
            raise ArtifactContentUnavailableError(
                f"Could not query linked features for geo artifact {artifact.id}"
            ) from exc
        return GeoFeatureQueryResponse(
            artifact_id=artifact.id,
            bounds=bounds_union(matched_bounds),
            matched_feature_count=matched_feature_count,
            source_artifact_ids=source_ids,
        )
