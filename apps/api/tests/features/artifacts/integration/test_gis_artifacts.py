import asyncio
import json
import socket
from collections.abc import Iterator
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from typing import cast
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from grafy_api.adapters.tiler import HttpTiler
from grafy_api.adapters.wms import WmsTileClient
from grafy_api.features.artifacts.availability import ArtifactAvailability
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.artifacts.dependencies import (
    artifact_geo_service,
    artifact_geo_tile_service,
)
from grafy_api.features.artifacts.geo import feature_data as geo_feature_data
from grafy_api.features.artifacts.geo.service import ArtifactGeoService
from grafy_api.features.artifacts.geo.tiles import ArtifactGeoTileService
from grafy_api.features.artifacts.router import router as artifacts_router
from grafy_api.shared.auth_dependencies import (
    browser_actor,
    identity_service,
    workspace_actor,
)
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.artifacts import ArtifactObject, ArtifactTypeKey, JsonObject
from grafy_core.artifacts.collections import (
    JSON_COLLECTIONS_STORAGE_FORMAT,
    JsonCollection,
    JsonCollectionsManifest,
    save_json_collections,
)
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_core.ports.storage import (
    FileStoragePort,
    FileStreamProtocol,
    SaveFileCommand,
    StoredFile,
    StoredObjectInfo,
)
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.spatial.contracts import GeoFeatureCollection
from grafy_crypto.grants import Grant
from grafy_shared.config.tiler import TilerConfig
from grafy_storage import LocalFileObjectStore
from grafy_testkit.api.sdk import TestSDK
from pydantic import HttpUrl, SecretStr, ValidationError

FEATURE_KEY = ArtifactTypeKey("geo.feature_collection", 1)
LAYER_KEY = ArtifactTypeKey("geo.map_layer", 1)
DOCUMENT_KEY = ArtifactTypeKey("geo.map_document", 1)
WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000007")
TEST_USER_ID = UUID(int=1)
TILER_KEY = "test-key" * 8


def _tiler_response(request: httpx.Request) -> httpx.Response:
    grant = Grant.verify_grant(
        request.headers["X-Grafy-Grant"],
        keys=[TILER_KEY.encode()],
        bucket="test",
        skew_seconds=0,
        max_source_bytes=1024,
    )
    assert grant.page == 0
    assert request.method == "GET"
    if request.url.path == "/info":
        georeferenced = grant.key != "plain.tif"
        return httpx.Response(
            200,
            json={
                "width": 1024,
                "height": 768,
                "page_count": 1,
                "has_alpha": True,
                "tile_size": 256,
                "min_level": 0,
                "max_level": 10,
                "tile_format": "png",
                "georeferenced": georeferenced,
                "bounds_wgs84": [10, 10, 20, 20] if georeferenced else None,
            },
        )
    expected_source = b"tiff"
    assert grant.sha256 == sha256(expected_source).hexdigest()
    assert grant.byte_size == len(expected_source)
    if request.url.path == "/geo/tiles/2/1/1.png":
        return httpx.Response(404)
    if request.url.path == "/geo/tiles/2/2/2.png":
        return httpx.Response(503, headers={"Retry-After": "7"})
    assert request.url.path == "/geo/tiles/2/2/1.png"
    return httpx.Response(
        200,
        content=b"dynamic tile",
        headers={"Content-Type": "image/png", "X-Grafy-Renderer": "1"},
    )


def test_json_collections_manifest_rejects_the_old_storage_format() -> None:
    with pytest.raises(ValidationError, match="format"):
        JsonCollectionsManifest.model_validate(
            {
                "format": "notarius.json-collections.chunked.v1",
                "total_items": 0,
                "collections": [],
            }
        )


class _AllowAllIdentityService:
    async def authorize(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        capability: WorkspaceCapability,
    ) -> WorkspaceAccess:
        del capability
        return WorkspaceAccess(
            actor=actor,
            workspace_id=workspace_id,
            membership=WorkspaceMembership(
                workspace_id=workspace_id,
                user_id=actor.user_id,
                role=WorkspaceRole.OWNER,
            ),
        )


class TrackingStorage(FileStoragePort):
    def __init__(self, storage: FileStoragePort) -> None:
        self._storage = storage
        self.loaded_paths: list[str] = []
        self.range_requests: list[tuple[str, int, int]] = []

    async def save(self, command: SaveFileCommand) -> StoredFile:
        return await self._storage.save(command)

    async def move(
        self,
        bucket: str,
        source_path: str,
        destination_path: str,
    ) -> None:
        await self._storage.move(bucket, source_path, destination_path)

    async def load(self, bucket: str, path: str) -> FileStreamProtocol:
        self.loaded_paths.append(path)
        return await self._storage.load(bucket, path)

    async def open_chunks(self, bucket: str, path: str):
        return await self.load(bucket, path)

    async def stat(self, bucket: str, path: str) -> StoredObjectInfo | None:
        return await self._storage.stat(bucket, path)

    async def load_range(
        self,
        bucket: str,
        path: str,
        start: int,
        end_exclusive: int,
    ) -> bytes:
        self.range_requests.append((path, start, end_exclusive))
        return await self._storage.load_range(bucket, path, start, end_exclusive)

    async def delete(self, bucket: str, path: str) -> None:
        await self._storage.delete(bucket, path)


@pytest.fixture
def geo_artifact_client(
    tmp_path: Path,
    request: pytest.FixtureRequest,
) -> Iterator[tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage]]:
    uow = InMemoryUnitOfWork()
    storage = TrackingStorage(LocalFileObjectStore(tmp_path / "objects"))
    application = FastAPI()
    availability = ArtifactAvailability(uow)
    wms = WmsTileClient()
    config = (
        None
        if getattr(request, "param", True) is False
        else TilerConfig.model_construct(
            tiler_url=HttpUrl("http://tiler"),
            tiler_shared_key=SecretStr(TILER_KEY),
        )
    )
    tiler = (
        None
        if config is None
        else HttpTiler(
            config,
            client=httpx.AsyncClient(transport=httpx.MockTransport(_tiler_response)),
        )
    )
    geo = ArtifactGeoService(
        uow, storage, availability=availability, tiler=tiler, tiler_config=config
    )
    tiles = ArtifactGeoTileService(
        uow,
        storage,
        availability=availability,
        wms=wms,
        tiler=tiler,
        tiler_config=config,
    )
    application.dependency_overrides[artifact_geo_service] = lambda: geo
    application.dependency_overrides[artifact_geo_tile_service] = lambda: tiles
    application.dependency_overrides[identity_service] = (
        lambda: _AllowAllIdentityService()
    )
    application.dependency_overrides[browser_actor] = lambda: ActorContext(
        user_id=TEST_USER_ID,
        credential_reference="test-session",
    )
    application.dependency_overrides[workspace_actor] = lambda: ActorContext(
        user_id=TEST_USER_ID,
        credential_reference="test-session",
    )
    register_http_error_handlers(application)
    application.include_router(artifacts_router, prefix="/v1")
    with TestClient(application) as client:
        yield TestSDK(client), uow, storage
    asyncio.run(wms.close())
    if tiler is not None:
        asyncio.run(tiler.close())


def _point_feature(index: int, x: float, y: float) -> JsonObject:
    return cast(
        JsonObject,
        {
            "type": "Feature",
            "id": index,
            "properties": {"name": f"point-{index}"},
            "geometry": {"type": "Point", "coordinates": [x, y]},
        },
    )


def _vector_style(color: str = "#2563eb") -> JsonObject:
    return cast(
        JsonObject,
        {
            "kind": "vector",
            "fill": {"enabled": True, "color": color, "opacity": 0.4},
            "line": {
                "enabled": True,
                "color": color,
                "opacity": 1.0,
                "width": 2.0,
            },
            "outline": {
                "enabled": True,
                "color": "#111827",
                "opacity": 0.8,
                "width": 1.0,
            },
            "point": {
                "enabled": True,
                "color": "#dc2626",
                "opacity": 0.9,
                "radius": 7.0,
                "stroke_color": "#ffffff",
                "stroke_width": 1.5,
            },
            "label": {
                "property": "name",
                "color": "#111827",
                "size": 12.0,
                "halo_color": "#ffffff",
                "halo_width": 1.0,
            },
        },
    )


def _categorized_point_style() -> JsonObject:
    return cast(
        JsonObject,
        {
            "kind": "categorized_points",
            "category_property": "type",
            "categories": [
                {
                    "id": "cities",
                    "title": "Cities and towns",
                    "values": [1, 2, 3],
                    "point": {
                        "enabled": True,
                        "color": "#b91c1c",
                        "opacity": 1.0,
                        "radius": 7.0,
                        "stroke_color": "#ffffff",
                        "stroke_width": 1.0,
                    },
                    "min_zoom": 6,
                    "max_zoom": 22,
                },
                {
                    "id": "villages",
                    "title": "Villages",
                    "values": [5, 7, 8, 9, 10],
                    "point": {
                        "enabled": True,
                        "color": "#d6a700",
                        "opacity": 0.85,
                        "radius": 4.0,
                        "stroke_color": "#ffffff",
                        "stroke_width": 1.0,
                    },
                    "min_zoom": 10,
                    "max_zoom": 22,
                },
            ],
            "label": {
                "property": "name",
                "color": "#111827",
                "size": 12.0,
                "halo_color": "#ffffff",
                "halo_width": 1.0,
            },
        },
    )


def _raster_style() -> JsonObject:
    return cast(
        JsonObject,
        {
            "kind": "raster",
            "opacity": 0.75,
            "brightness_min": 0.1,
            "brightness_max": 0.9,
            "contrast": 0.2,
            "saturation": -0.1,
            "hue": 5.0,
            "resampling": "linear",
        },
    )


async def _add_artifact(
    unit_of_work: InMemoryUnitOfWork,
    artifact: ArtifactObject,
) -> ArtifactObject:
    async with unit_of_work as uow:
        await uow.artifacts.add(artifact)
        await uow.commit()
    return artifact


async def _feature_artifact(
    unit_of_work: InMemoryUnitOfWork,
    storage: TrackingStorage,
    *,
    source_name: str,
    features: list[JsonObject],
    bounds: tuple[float, float, float, float] | None,
) -> ArtifactObject:
    stored = await save_json_collections(
        storage,
        bucket="test",
        artifact_type=FEATURE_KEY,
        collections=[JsonCollection(id="features", items=features)],
        metadata=cast(
            JsonObject,
            {
                "kind": "geo.feature_collection",
                "crs": "EPSG:4326",
                "source_name": source_name,
                "bounds": bounds,
            },
        ),
        node_id="features",
        workspace_id=WORKSPACE_ID,
    )
    logical_payload = {
        "type": "FeatureCollection",
        "crs": "EPSG:4326",
        "features": features,
        "source_name": source_name,
        "bounds": bounds,
    }
    logical_content = json.dumps(
        logical_payload,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    metadata: JsonObject = {
        "storage_format": JSON_COLLECTIONS_STORAGE_FORMAT,
        "source_name": source_name,
        "feature_count": len(features),
        "manifest_byte_size": stored.manifest_byte_size,
        "manifest_sha256": stored.manifest_sha256,
    }
    if features:
        metadata["property_fields"] = [
            {"id": "name", "title": "name", "value_type": "text"}
        ]
    if bounds is not None:
        metadata["bounds"] = list(bounds)
    return await _add_artifact(
        unit_of_work,
        ArtifactObject(
            workspace_id=WORKSPACE_ID,
            artifact_type=FEATURE_KEY.id,
            schema_version=1,
            content_type="application/geo+json",
            bucket=stored.bucket,
            object_key=stored.manifest_path,
            byte_size=len(logical_content),
            sha256=sha256(logical_content).hexdigest(),
            metadata=metadata,
        ),
    )


async def _tiff_artifact(
    uow: InMemoryUnitOfWork, *, key: str = "georeferenced.tif"
) -> ArtifactObject:
    return await _add_artifact(
        uow,
        ArtifactObject(
            workspace_id=WORKSPACE_ID,
            artifact_type="file.tiff",
            schema_version=1,
            content_type="image/tiff",
            bucket="test",
            object_key=key,
            byte_size=4,
            sha256=sha256(b"tiff").hexdigest(),
            metadata={"original_filename": key},
        ),
    )


async def _inline_artifact(
    unit_of_work: InMemoryUnitOfWork,
    key: ArtifactTypeKey,
    payload: JsonObject,
) -> ArtifactObject:
    content = json.dumps(
        payload,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return await _add_artifact(
        unit_of_work,
        ArtifactObject(
            workspace_id=WORKSPACE_ID,
            artifact_type=key.id,
            schema_version=key.schema_version,
            content_type="application/json",
            storage_backend="inline",
            inline_payload=payload,
            byte_size=len(content),
            sha256=sha256(content).hexdigest(),
        ),
    )


def _ref(artifact: ArtifactObject) -> JsonObject:
    return cast(JsonObject, artifact.ref().model_dump(mode="json"))


def _features_url(artifact: ArtifactObject) -> str:
    return f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{artifact.id}/geo/features.geojson"


async def _geojson_file(
    uow: InMemoryUnitOfWork,
    storage: TrackingStorage,
    content: bytes,
    *,
    filename: str | None = "points.geojson",
    known_size: bool = True,
) -> ArtifactObject:
    stored = await storage.save(
        SaveFileCommand(
            bucket="test",
            path="upload.geojson",
            stream=BytesIO(content),
            content_type="application/geo+json",
            metadata={},
        )
    )
    return await _add_artifact(
        uow,
        ArtifactObject(
            workspace_id=WORKSPACE_ID,
            artifact_type="file.geojson",
            schema_version=1,
            content_type="application/geo+json",
            bucket=stored.bucket,
            object_key=stored.path,
            byte_size=stored.byte_size if known_size else None,
            sha256=stored.sha256,
            metadata={"original_filename": filename} if filename is not None else {},
        ),
    )


@pytest.mark.parametrize(
    ("filename", "title"),
    [("points.geojson", "points.geojson"), (None, "GeoJSON"), ("", "GeoJSON")],
)
def test_geojson_file_renders_as_one_vector_layer(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
    filename: str | None,
    title: str,
) -> None:
    api, uow, storage = geo_artifact_client
    features = [_point_feature(1, 5.0, 25.0), _point_feature(2, 6.0, 26.0)]
    content = json.dumps({"type": "FeatureCollection", "features": features}).encode()
    artifact = asyncio.run(_geojson_file(uow, storage, content, filename=filename))

    descriptor = api.artifacts.get_geo_render_descriptor(
        workspace_id=WORKSPACE_ID, artifact_id=artifact.id
    )

    assert descriptor.status_code == 200
    assert descriptor.data.artifact_id == artifact.id
    assert descriptor.data.kind == "feature_collection"
    assert descriptor.data.basemap == "openstreetmap"
    assert descriptor.data.initial_bounds == (5.0, 25.0, 6.0, 26.0)
    [layer] = descriptor.data.layers
    assert layer.id == str(artifact.id)
    assert layer.title == title
    assert layer.visible and layer.opacity == 1.0
    assert (layer.min_zoom, layer.max_zoom) == (0, 22)
    assert layer.style.kind == "vector"
    assert descriptor.response.json()["layers"][0]["source"] == {
        "kind": "geojson",
        "artifact_id": str(artifact.id),
        "data_url": _features_url(artifact),
        "bounds": [5.0, 25.0, 6.0, 26.0],
        "feature_count": 2,
        "fields": [{"id": "name", "title": "name", "value_type": "text"}],
    }


def test_geojson_file_serves_canonical_bytes(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
) -> None:
    api, uow, storage = geo_artifact_client
    features = [_point_feature(1, 5.0, 25.0)]
    content = json.dumps({"type": "FeatureCollection", "features": features}).encode()
    artifact = asyncio.run(_geojson_file(uow, storage, content))
    expected = GeoFeatureCollection.from_features(features, "points.geojson")

    response = api.artifacts.get_geo_features_geojson(
        workspace_id=WORKSPACE_ID, source_id=artifact.id, include_indices=False
    )

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/geo+json"
    assert response.headers["etag"] == f'"{artifact.sha256}"'
    assert response.content == expected.canonical_json_bytes()


def test_geojson_file_indices_only_appear_in_the_preview(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
) -> None:
    api, uow, storage = geo_artifact_client
    features = [_point_feature(10, 5.0, 25.0), _point_feature(20, 6.0, 26.0)]
    content = json.dumps({"type": "FeatureCollection", "features": features}).encode()
    artifact = asyncio.run(_geojson_file(uow, storage, content))

    response = api.artifacts.get_geo_features_geojson(
        workspace_id=WORKSPACE_ID, source_id=artifact.id, include_indices=True
    )

    assert response.status_code == 200
    assert response.headers["etag"] == f'"{artifact.sha256}-idx"'
    assert response.response.json() == {
        "type": "FeatureCollection",
        "features": [
            {
                **features[0],
                "properties": {"name": "point-10", "__grafy_feature_index": 0},
            },
            {
                **features[1],
                "properties": {"name": "point-20", "__grafy_feature_index": 1},
            },
        ],
    }
    with asyncio.run(storage.load("test", "upload.geojson")) as stream:
        stored = stream.read()
    assert stored == content
    assert artifact.metadata == {"original_filename": "points.geojson"}


@pytest.mark.parametrize("endpoint", ["render", "features.geojson"])
@pytest.mark.parametrize(
    "content",
    [
        b"{}",
        b'{"type":"Feature","properties":{},"geometry":null}',
        b'{"type":"FeatureCollection","features":[{"type":"Feature",'
        b'"geometry":{"type":"Point","coordinates":[10,100]}}]}',
        b'{"type":"FeatureCollection","features":[{"type":"Feature",'
        b'"geometry":{"type":[]}}]}',
        b'{"type":"FeatureCollection","features":[{"type":"Feature",'
        b'"geometry":{"type":"Point","coordinates":[' + b"1" * 330 + b",0]}}]}",
    ],
    ids=[
        "object",
        "single-feature",
        "latitude",
        "geometry-type",
        "coordinate-overflow",
    ],
)
def test_geojson_file_preview_requires_a_wgs84_feature_collection(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
    endpoint: str,
    content: bytes,
) -> None:
    api, uow, storage = geo_artifact_client
    artifact = asyncio.run(_geojson_file(uow, storage, content))

    response = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{artifact.id}/geo/{endpoint}"
    )

    assert response.status_code == 400
    assert error_body(response).detail == (
        f"Artifact {artifact.id} is not a valid WGS84 GeoJSON FeatureCollection"
    )


@pytest.mark.parametrize("endpoint", ["render", "features.geojson"])
@pytest.mark.parametrize("known_size", [True, False])
def test_geojson_file_preview_bounds_storage_reads(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
    endpoint: str,
    known_size: bool,
) -> None:
    api, uow, storage = geo_artifact_client
    limit = 16 * 1024 * 1024
    content = b" " * (limit + 2)
    artifact = asyncio.run(_geojson_file(uow, storage, content, known_size=known_size))

    response = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{artifact.id}/geo/{endpoint}"
    )

    assert response.status_code == 413
    assert error_body(response).code == "artifact.response_too_large"
    assert storage.loaded_paths == []
    assert storage.range_requests == (
        [] if known_size else [("upload.geojson", 0, limit + 1)]
    )


def test_geojson_file_does_not_expose_exact_features(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
) -> None:
    api, uow, storage = geo_artifact_client
    features = [_point_feature(1, 5.0, 25.0)]
    content = json.dumps({"type": "FeatureCollection", "features": features}).encode()
    artifact = asyncio.run(_geojson_file(uow, storage, content))

    response = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{artifact.id}/geo/features/0"
    )

    assert response.status_code == 400
    assert error_body(response).code == "workbench.operation_failed"
    assert storage.range_requests == []


def test_geojson_file_fields_do_not_enable_linked_feature_queries(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
) -> None:
    api, uow, storage = geo_artifact_client
    features = [_point_feature(1, 5.0, 25.0)]
    content = json.dumps({"type": "FeatureCollection", "features": features}).encode()
    artifact = asyncio.run(_geojson_file(uow, storage, content))

    query = api.artifacts.query_geo_features(
        workspace_id=WORKSPACE_ID,
        artifact_id=artifact.id,
        body=wire.GeoFeatureQueryRequest(
            rows=[wire.ArtifactExactMatchRow(values={"name": "point-1"})]
        ),
    )

    assert query.data.source_artifact_ids == []
    assert query.data.matched_feature_count == 0
    assert query.data.bounds is None
    assert storage.range_requests == []


def test_feature_collection_renders_as_one_geojson_layer(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
) -> None:
    """The descriptor names the collection; its features stay readable one by one."""
    api, uow, storage = geo_artifact_client
    artifacts = api.artifacts
    features = [
        _point_feature(index, float(index), float(index)) for index in range(65)
    ]
    artifact = asyncio.run(
        _feature_artifact(
            uow,
            storage,
            source_name="Observation points",
            features=features,
            bounds=(0.0, 0.0, 64.0, 64.0),
        )
    )

    storage.loaded_paths.clear()
    descriptor = artifacts.get_geo_render_descriptor(
        workspace_id=WORKSPACE_ID, artifact_id=artifact.id
    )
    assert descriptor.status_code == 200
    body = descriptor.data
    assert body.kind == "feature_collection"
    assert body.initial_bounds == (0.0, 0.0, 64.0, 64.0)
    [layer] = body.layers
    assert layer.id == str(artifact.id)
    assert layer.title == "Observation points"
    assert layer.style.kind == "vector"
    assert descriptor.response.json()["layers"][0]["source"] == {
        "kind": "geojson",
        "artifact_id": str(artifact.id),
        "data_url": _features_url(artifact),
        "bounds": [0.0, 0.0, 64.0, 64.0],
        "feature_count": 65,
        "fields": [{"id": "name", "title": "name", "value_type": "text"}],
    }
    # Describing the layer reads no feature data; the browser fetches it.
    assert storage.loaded_paths == []

    storage.loaded_paths.clear()
    exact = artifacts.get_geo_exact_feature(
        workspace_id=WORKSPACE_ID, source_id=artifact.id, feature_index=55
    )
    assert exact.status_code == 200
    exact_body = exact.data
    assert exact_body.feature_index == 55
    properties = exact_body.feature["properties"]
    assert isinstance(properties, dict)
    assert properties["name"] == "point-55"
    assert len(storage.loaded_paths) == 2
    assert sum("/chunks/" in path for path in storage.loaded_paths) == 1

    out_of_bounds = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{artifact.id}/geo/features/65"
    )

    assert out_of_bounds.status_code == 404

    query = artifacts.query_geo_features(
        workspace_id=WORKSPACE_ID,
        artifact_id=artifact.id,
        body=wire.GeoFeatureQueryRequest(
            rows=[
                wire.ArtifactExactMatchRow(values={"name": "point-55"}),
                wire.ArtifactExactMatchRow(values={"name": "point-2"}),
            ]
        ),
    )
    assert query.status_code == 200
    assert query.response.json() == {
        "artifact_id": str(artifact.id),
        "bounds": [2.0, 2.0, 55.0, 55.0],
        "matched_feature_count": 2,
        "source_artifact_ids": [str(artifact.id)],
    }

    missing = artifacts.query_geo_features(
        workspace_id=WORKSPACE_ID,
        artifact_id=artifact.id,
        body=wire.GeoFeatureQueryRequest(
            rows=[wire.ArtifactExactMatchRow(values={"name": "not-present"})]
        ),
    )
    assert missing.status_code == 200
    assert missing.data.bounds is None
    assert missing.data.matched_feature_count == 0


def test_features_geojson_serves_the_stored_collection(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    api, uow, storage = geo_artifact_client
    artifacts = api.artifacts
    features = [_point_feature(1, 5.0, 25.0), _point_feature(2, 6.0, 26.0)]
    collection = asyncio.run(
        _feature_artifact(
            uow,
            storage,
            source_name="Volost centres",
            features=features,
            bounds=(5.0, 25.0, 6.0, 26.0),
        )
    )

    response = artifacts.get_geo_features_geojson(
        workspace_id=WORKSPACE_ID, source_id=collection.id
    )

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/geo+json"
    assert response.headers["etag"] == f'"{collection.sha256}"'
    assert sha256(response.content).hexdigest() == collection.sha256
    document = response.response.json()
    assert document["type"] == "FeatureCollection"
    assert document["features"] == features

    other_workspace = api.raw.get(
        f"/v1/workspaces/{UUID(int=90)}/artifacts/{collection.id}/geo/features.geojson"
    )
    assert other_workspace.status_code == 404

    unknown_source = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{UUID(int=91)}/geo/features.geojson"
    )

    assert unknown_source.status_code == 404
    tiff = asyncio.run(_tiff_artifact(uow))

    non_vector = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{tiff.id}/geo/features.geojson"
    )

    assert non_vector.status_code == 400

    # A collection too large to draw whole is refused before a chunk is read.
    monkeypatch.setattr(geo_feature_data, "GEO_FEATURE_DRAW_MAX_BYTES", 10)
    storage.loaded_paths.clear()
    too_large = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{collection.id}/geo/features.geojson"
    )
    assert too_large.status_code == 413
    assert storage.loaded_paths == []


def test_vector_layers_render_from_their_collection_geojson(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
) -> None:
    """A layer draws the collection it references, styled by the layer."""
    api, uow, storage = geo_artifact_client
    artifacts = api.artifacts
    vector = asyncio.run(
        _feature_artifact(
            uow,
            storage,
            source_name="Points",
            features=[_point_feature(1, 5.0, 25.0)],
            bounds=(5.0, 25.0, 5.0, 25.0),
        )
    )
    vector_layer = asyncio.run(
        _inline_artifact(
            uow,
            LAYER_KEY,
            {
                "title": "Points as a layer",
                "visible": True,
                "opacity": 1.0,
                "min_zoom": 0,
                "max_zoom": 22,
                "source": {"kind": "feature_collection", "artifact": _ref(vector)},
                "style": _vector_style(),
            },
        )
    )
    sheet = asyncio.run(_tiff_artifact(uow, key="sheet.tif"))
    raster_layer = asyncio.run(
        _inline_artifact(
            uow,
            LAYER_KEY,
            {
                "title": "Sheet",
                "visible": True,
                "opacity": 1.0,
                "min_zoom": 0,
                "max_zoom": 22,
                "source": {"kind": "raster_scan", "artifact": _ref(sheet)},
                "style": _raster_style(),
            },
        )
    )

    vector_descriptor = artifacts.get_geo_render_descriptor(
        workspace_id=WORKSPACE_ID, artifact_id=vector_layer.id
    )
    assert vector_descriptor.status_code == 200
    vector_body = vector_descriptor.data
    [drawn] = vector_body.layers
    assert drawn.id == str(vector_layer.id)
    assert drawn.title == "Points as a layer"
    assert vector_descriptor.response.json()["layers"][0]["style"] == _vector_style()
    assert drawn.source.artifact_id == vector.id
    assert drawn.source.kind == "geojson"
    assert drawn.source.data_url == _features_url(vector)
    assert vector_body.initial_bounds == (5.0, 25.0, 5.0, 25.0)

    document = asyncio.run(
        _inline_artifact(
            uow,
            DOCUMENT_KEY,
            {
                "layers": [_ref(vector_layer), _ref(raster_layer)],
                "basemap": "openstreetmap",
                "initial_bounds": None,
            },
        )
    )
    mixed = artifacts.get_geo_render_descriptor(
        workspace_id=WORKSPACE_ID, artifact_id=document.id
    )
    assert mixed.status_code == 200
    mixed_body = mixed.data
    assert [layer.title for layer in mixed_body.layers] == [
        "Points as a layer",
        "Sheet",
    ]
    assert [layer.source.kind for layer in mixed_body.layers] == [
        "geojson",
        "raster",
    ]


def test_empty_feature_collection_draws_an_empty_layer(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
) -> None:
    api, uow, storage = geo_artifact_client
    artifacts = api.artifacts
    artifact = asyncio.run(
        _feature_artifact(
            uow,
            storage,
            source_name="Empty source",
            features=[],
            bounds=None,
        )
    )

    response = artifacts.get_geo_render_descriptor(
        workspace_id=WORKSPACE_ID, artifact_id=artifact.id
    )

    assert response.status_code == 200
    body = response.data
    assert body.initial_bounds is None
    [layer] = body.layers
    assert layer.source.kind == "geojson"
    assert layer.source.feature_count == 0
    assert layer.source.bounds is None
    assert response.response.json()["layers"][0]["source"]["fields"] == []
    geojson = artifacts.get_geo_features_geojson(
        workspace_id=WORKSPACE_ID, source_id=artifact.id
    )
    assert geojson.status_code == 200
    assert geojson.response.json()["features"] == []


def test_map_document_resolves_ordered_vector_raster_and_wms_layers(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
) -> None:
    api, uow, storage = geo_artifact_client
    artifacts = api.artifacts
    first_source = asyncio.run(
        _feature_artifact(
            uow,
            storage,
            source_name="First points",
            features=[_point_feature(1, -5.0, -4.0)],
            bounds=(-5.0, -4.0, -5.0, -4.0),
        )
    )
    second_source = asyncio.run(
        _feature_artifact(
            uow,
            storage,
            source_name="Second points",
            features=[_point_feature(2, 5.0, 6.0)],
            bounds=(5.0, 6.0, 5.0, 6.0),
        )
    )
    raster_source = asyncio.run(_tiff_artifact(uow, key="scan.tif"))
    first_layer = asyncio.run(
        _inline_artifact(
            uow,
            LAYER_KEY,
            {
                "title": "First observations",
                "visible": True,
                "opacity": 0.8,
                "min_zoom": 1,
                "max_zoom": 18,
                "source": {
                    "kind": "feature_collection",
                    "artifact": _ref(first_source),
                },
                "style": _vector_style("#22c55e"),
            },
        )
    )
    raster_layer = asyncio.run(
        _inline_artifact(
            uow,
            LAYER_KEY,
            {
                "title": "Historical scan",
                "visible": True,
                "opacity": 0.55,
                "min_zoom": 2,
                "max_zoom": 12,
                "source": {
                    "kind": "raster_scan",
                    "artifact": _ref(raster_source),
                },
                "style": _raster_style(),
            },
        )
    )
    second_layer = asyncio.run(
        _inline_artifact(
            uow,
            LAYER_KEY,
            {
                "title": "Second observations",
                "visible": False,
                "opacity": 1.0,
                "min_zoom": 0,
                "max_zoom": 22,
                "source": {
                    "kind": "feature_collection",
                    "artifact": _ref(second_source),
                },
                "style": _categorized_point_style(),
            },
        )
    )
    wms_layer = asyncio.run(
        _inline_artifact(
            uow,
            LAYER_KEY,
            {
                "title": "Atlas Fontium",
                "visible": True,
                "opacity": 0.7,
                "min_zoom": 3,
                "max_zoom": 16,
                "source": {
                    "kind": "wms",
                    "url": "https://atlasfontium.pl/geoserver/wms",
                    "layer": "atlas:historical",
                    "version": "1.3.0",
                    "format": "image/png",
                    "bounds": [-10.0, -8.0, 30.0, 25.0],
                    "attribution": "Atlas Fontium",
                    "style_name": None,
                },
                "style": _raster_style(),
            },
        )
    )
    document = asyncio.run(
        _inline_artifact(
            uow,
            DOCUMENT_KEY,
            {
                "layers": [
                    _ref(first_layer),
                    _ref(raster_layer),
                    _ref(second_layer),
                    _ref(wms_layer),
                ],
                "basemap": "openstreetmap",
                "initial_bounds": None,
            },
        )
    )

    response = artifacts.get_geo_render_descriptor(
        workspace_id=WORKSPACE_ID, artifact_id=document.id
    )

    assert response.status_code == 200
    descriptor = response.data
    assert descriptor.kind == "map_document"
    assert descriptor.initial_bounds == (-10.0, -8.0, 30.0, 25.0)
    assert [layer.title for layer in descriptor.layers] == [
        "First observations",
        "Historical scan",
        "Second observations",
        "Atlas Fontium",
    ]
    assert [layer.source.kind for layer in descriptor.layers] == [
        "geojson",
        "raster",
        "geojson",
        "raster",
    ]
    first, scan, second, atlas = descriptor.layers
    assert first.source.kind == "geojson"
    assert first.source.data_url == _features_url(first_source)
    assert (first.opacity, first.min_zoom, first.max_zoom) == (0.8, 1, 18)
    assert second.visible is False
    assert response.response.json()["layers"][2]["style"] == _categorized_point_style()
    assert second.source.kind == "geojson"
    assert second.source.data_url == _features_url(second_source)
    assert scan.source.artifact_id == raster_source.id
    assert atlas.source.artifact_id is None
    assert atlas.source.kind == "raster"
    assert atlas.source.attribution == "Atlas Fontium"

    # The `url` query param is not declared by the route (it must be ignored),
    # so the typed client cannot express this request; use the raw client.
    tilejson = api.raw.get(
        f"/v1/workspaces/00000000-0000-0000-0000-000000000007/artifacts/{wms_layer.id}/geo/raster/tilejson.json",
        params={"url": "http://127.0.0.1/private"},
    )
    assert tilejson.status_code == 200
    assert tilejson.json()["tiles"] == [
        f"/api/v1/workspaces/00000000-0000-0000-0000-000000000007/artifacts/{wms_layer.id}/geo/raster/"
        "{z}/{x}/{y}.png"
    ]


async def test_wms_tile_pins_validated_address_against_dns_rebinding(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    dns_lookups: list[str] = []
    requests: list[httpx.Request] = []
    destinations: list[str] = []

    def rebind_host(
        host: str,
        port: int,
        *_args: object,
        **_kwargs: object,
    ) -> list[tuple[object, object, object, str, tuple[str, int]]]:
        dns_lookups.append(host)
        address = "93.184.216.34" if len(dns_lookups) == 1 else "127.0.0.1"
        return [
            (
                socket.AF_INET,
                socket.SOCK_STREAM,
                socket.IPPROTO_TCP,
                "",
                (address, port),
            )
        ]

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        destination = request.url.host
        if destination == "maps.example.com":
            destination = str(
                socket.getaddrinfo(
                    destination,
                    request.url.port or 443,
                    type=socket.SOCK_STREAM,
                )[0][4][0]
            )
        destinations.append(destination)
        return httpx.Response(
            200,
            content=b"png-tile",
            headers={"Content-Type": "image/png"},
        )

    monkeypatch.setattr(socket, "getaddrinfo", rebind_host)
    uow = InMemoryUnitOfWork()
    storage = TrackingStorage(LocalFileObjectStore(tmp_path / "objects"))
    mock_client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    wms = WmsTileClient(client=mock_client)
    tiles = ArtifactGeoTileService(
        uow,
        storage,
        availability=ArtifactAvailability(uow),
        wms=wms,
    )
    try:
        wms_layer = await _inline_artifact(
            uow,
            LAYER_KEY,
            {
                "title": "Public WMS",
                "visible": True,
                "opacity": 1.0,
                "min_zoom": 0,
                "max_zoom": 22,
                "source": {
                    "kind": "wms",
                    "url": "https://maps.example.com/wms",
                    "layer": "public",
                    "version": "1.3.0",
                    "format": "image/png",
                    "bounds": [0.0, 0.0, 1.0, 1.0],
                    "attribution": "Public",
                    "style_name": None,
                },
                "style": _raster_style(),
            },
        )

        tile = await tiles.load_raster_tile(
            wms_layer,
            workspace_id=WORKSPACE_ID,
            z=0,
            x=0,
            y=0,
        )
    finally:
        await wms.close()

    assert tile is not None
    assert tile.content == b"png-tile"
    assert dns_lookups == ["maps.example.com"]
    assert destinations == ["93.184.216.34"]
    assert requests[0].url.host == "93.184.216.34"
    assert requests[0].headers["host"] == "maps.example.com"
    assert requests[0].headers["connection"] == "close"
    assert requests[0].extensions["sni_hostname"] == "maps.example.com"


@pytest.mark.parametrize("kind", ["tiff", "tiff_layer"])
def test_dynamic_raster_tiles_use_signed_stored_source(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
    kind: str,
) -> None:
    api, uow, storage = geo_artifact_client
    artifacts = api.artifacts
    source = asyncio.run(_tiff_artifact(uow))
    artifact = source
    if kind == "tiff_layer":
        artifact = asyncio.run(
            _inline_artifact(
                uow,
                LAYER_KEY,
                {
                    "title": "Scanned map",
                    "visible": True,
                    "opacity": 1.0,
                    "min_zoom": 0,
                    "max_zoom": 22,
                    "source": {"kind": "raster_scan", "artifact": _ref(source)},
                    "style": _raster_style(),
                },
            )
        )
    descriptor = artifacts.get_geo_render_descriptor(
        workspace_id=WORKSPACE_ID, artifact_id=artifact.id
    )
    tilejson = artifacts.get_geo_raster_tilejson(
        workspace_id=WORKSPACE_ID, source_id=artifact.id
    )
    tile = artifacts.get_geo_raster_tile(
        workspace_id=WORKSPACE_ID, source_id=artifact.id, z=2, x=2, y=1
    )
    blank = artifacts.get_geo_raster_tile(
        workspace_id=WORKSPACE_ID, source_id=artifact.id, z=2, x=1, y=1
    )
    busy = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{artifact.id}/geo/raster/2/2/2.png"
    )

    assert descriptor.status_code == tilejson.status_code == 200
    descriptor_body = descriptor.data
    assert descriptor_body.initial_bounds == (10, 10, 20, 20)
    assert descriptor_body.layers[0].source.artifact_id == source.id
    assert (tilejson.data.minzoom, tilejson.data.maxzoom) == (3, 7)
    assert tile.status_code == 200
    assert tile.content == b"dynamic tile"
    assert tile.headers["etag"] == f'"{sha256(tile.content).hexdigest()}"'
    assert tile.headers["cache-control"] == "private, max-age=300"
    assert blank.status_code == 204
    assert blank.content == b""
    assert busy.status_code == 503
    assert busy.headers["retry-after"] == "7"
    assert storage.loaded_paths == storage.range_requests == []


@pytest.mark.parametrize("geo_artifact_client", [True, False], indirect=True)
def test_plain_tiff_cannot_be_rendered_on_a_map(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
) -> None:
    api, uow, _ = geo_artifact_client
    tiff = asyncio.run(_tiff_artifact(uow, key="plain.tif"))

    render = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{tiff.id}/geo/render"
    )
    metadata = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{tiff.id}/geo/raster/tilejson.json"
    )
    tile = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{tiff.id}/geo/raster/2/2/1.png"
    )

    assert render.status_code == 422
    assert metadata.status_code == 422
    assert tile.status_code == 422


def test_combined_render_preserves_layer_order_and_workspace_scope(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
) -> None:
    api, uow, storage = geo_artifact_client
    vector = asyncio.run(
        _feature_artifact(
            uow,
            storage,
            source_name="Points",
            features=[_point_feature(1, 5.0, 25.0)],
            bounds=(5, 25, 5, 25),
        )
    )
    tiff = asyncio.run(_tiff_artifact(uow))
    url = f"/v1/workspaces/{WORKSPACE_ID}/artifacts/geo/render"
    response = api.artifacts.render_geo_artifacts(
        workspace_id=WORKSPACE_ID,
        body=wire.GeoRenderRequest(artifact_ids=[tiff.id, vector.id], basemap="none"),
    )

    assert response.status_code == 200
    descriptor = response.data
    assert descriptor.artifact_id == tiff.id
    assert descriptor.kind == "map_document"
    assert descriptor.basemap == "none"
    assert descriptor.initial_bounds == (5, 10, 20, 25)
    assert [layer.title for layer in descriptor.layers] == [
        "georeferenced.tif",
        "Points",
    ]
    other_workspace = f"/v1/workspaces/{UUID(int=90)}/artifacts/geo/render"

    foreign_render = api.raw.post(
        other_workspace, json={"artifact_ids": [str(tiff.id)]}
    )
    empty = api.raw.post(url, json={"artifact_ids": []})
    oversized = api.raw.post(url, json={"artifact_ids": [str(tiff.id)] * 65})

    assert foreign_render.status_code == 404
    assert empty.status_code == 422
    assert oversized.status_code == 422


@pytest.mark.parametrize("kind", ["feature_collection", "raster_scan"])
def test_invalid_stored_source_ref_reports_unavailable_content(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
    kind: str,
) -> None:
    api, uow, _ = geo_artifact_client
    layer = asyncio.run(
        _inline_artifact(
            uow,
            LAYER_KEY,
            {
                "title": "Invalid reference",
                "visible": True,
                "opacity": 1.0,
                "min_zoom": 0,
                "max_zoom": 22,
                "source": {
                    "kind": kind,
                    "artifact": {
                        "artifact_id": str(UUID(int=1)),
                        "artifact_type": "geo.map_document",
                        "schema_version": 1,
                    },
                },
                "style": _vector_style()
                if kind == "feature_collection"
                else _raster_style(),
            },
        )
    )
    url = f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{layer.id}/geo"

    if kind == "feature_collection":
        result = api.raw.post(
            f"{url}/query", json={"rows": [{"values": {"name": "place"}}]}
        )
    else:
        result = api.raw.get(f"{url}/raster/tilejson.json")

    assert result.status_code == 500
    assert error_body(result).code == "artifact.content_unavailable"


def test_render_rejects_stale_refs_and_private_wms_hosts(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
) -> None:
    api, uow, storage = geo_artifact_client
    source = asyncio.run(
        _feature_artifact(
            uow,
            storage,
            source_name="Points",
            features=[_point_feature(1, 1.0, 1.0)],
            bounds=(1.0, 1.0, 1.0, 1.0),
        )
    )
    stale_ref = _ref(source)
    stale_ref["content_hash"] = "0" * 64
    stale_layer = asyncio.run(
        _inline_artifact(
            uow,
            LAYER_KEY,
            {
                "title": "Stale",
                "visible": True,
                "opacity": 1.0,
                "min_zoom": 0,
                "max_zoom": 22,
                "source": {
                    "kind": "feature_collection",
                    "artifact": stale_ref,
                },
                "style": _vector_style(),
            },
        )
    )
    private_wms = asyncio.run(
        _inline_artifact(
            uow,
            LAYER_KEY,
            {
                "title": "Private WMS",
                "visible": True,
                "opacity": 1.0,
                "min_zoom": 0,
                "max_zoom": 22,
                "source": {
                    "kind": "wms",
                    "url": "http://127.0.0.1/wms",
                    "layer": "private",
                    "version": "1.3.0",
                    "format": "image/png",
                    "bounds": [0.0, 0.0, 1.0, 1.0],
                    "attribution": "Private",
                    "style_name": None,
                },
                "style": _raster_style(),
            },
        )
    )

    stale = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{stale_layer.id}/geo/render"
    )
    private = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{private_wms.id}/geo/render"
    )

    assert stale.status_code == 500
    detail = error_body(stale).detail
    assert isinstance(detail, str)
    assert "does not match" in detail
    assert private.status_code == 500
    detail = error_body(private).detail
    assert isinstance(detail, str)
    assert "render descriptor" in detail


def test_geo_page_route_is_removed(
    geo_artifact_client: tuple[TestSDK, InMemoryUnitOfWork, TrackingStorage],
) -> None:
    api, _, _ = geo_artifact_client

    response = api.raw.get(
        "/v1/workspaces/00000000-0000-0000-0000-000000000007/artifacts/00000000-0000-0000-0000-000000000000/geo/page"
    )

    assert response.status_code == 404
