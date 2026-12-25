"""Integration tests for map feature labels on pane renders."""

import asyncio
import json
from hashlib import sha256
from pathlib import Path
from typing import cast
from uuid import UUID

from fastapi import FastAPI
from fastapi.testclient import TestClient
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.renders.dependencies import (
    collaboration_service,
    project_room_hub,
    render_service,
    run_service,
)
from grafy_api.features.renders.models import PaneRenderMeta
from grafy_api.features.renders.router import router as renders_router
from grafy_api.features.view_sessions.contracts import SessionMissing, ViewInspection
from grafy_api.shared.auth_dependencies import identity_service, workspace_actor
from grafy_core.artifacts import ArtifactObject, ArtifactTypeKey, JsonObject
from grafy_core.artifacts.collections import (
    JSON_COLLECTIONS_STORAGE_FORMAT,
    JsonCollection,
    save_json_collections,
)
from grafy_core.domain.collaboration import ProjectHead
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceMembership,
    WorkspaceRole,
)

from apps.api.tests.features.renders.integration.render_support import (
    FakeRuns,
    Harness,
    add_artifact,
    decode,
    make_service,
    non_uniform,
    pane_of,
    seed_table,
    view_of,
)
from apps.api.tests.features.renders.render_documents import (
    GEO_ID,
    GRAPH_ID,
    OWNER_ACCESS,
    PROJECT_ID,
    USER_ID,
    WORKSPACE_ID,
)

_GEO_TYPE_KEY = ArtifactTypeKey("geo.feature_collection", 1)


def _feature(
    lon: float,
    lat: float,
    name: str,
    *,
    feature_id: str | int | None = None,
) -> JsonObject:
    feature: dict[str, object] = {
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [lon, lat]},
        "properties": {"name": name},
    }
    if feature_id is not None:
        feature["id"] = feature_id
    return cast(JsonObject, feature)


async def _seed_geo_with_ids(
    harness: Harness,
    features: list[JsonObject],
    *,
    bounds: tuple[float, float, float, float],
) -> ArtifactObject:
    """Seed a geo feature collection whose features carry explicit ``id`` fields."""
    stored = await save_json_collections(
        harness.storage,
        bucket="test",
        artifact_type=_GEO_TYPE_KEY,
        collections=[JsonCollection(id="features", items=features)],
        metadata=cast(
            JsonObject,
            {
                "kind": "geo.feature_collection",
                "crs": "EPSG:4326",
                "source_name": "points",
                "bounds": list(bounds),
            },
        ),
        node_id="features",
        workspace_id=WORKSPACE_ID,
    )
    logical_content = json.dumps(
        {
            "type": "FeatureCollection",
            "crs": "EPSG:4326",
            "features": features,
            "source_name": "points",
            "bounds": bounds,
        },
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="geo.feature_collection",
        schema_version=1,
        content_type="application/geo+json",
        bucket=stored.bucket,
        object_key=stored.manifest_path,
        byte_size=len(logical_content),
        sha256=sha256(logical_content).hexdigest(),
        metadata=cast(
            JsonObject,
            {
                "storage_format": JSON_COLLECTIONS_STORAGE_FORMAT,
                "feature_count": len(features),
                "manifest_byte_size": stored.manifest_byte_size,
                "manifest_sha256": stored.manifest_sha256,
                "bounds": list(bounds),
                "source_name": "points",
            },
        ),
        id=GEO_ID,
    )
    await add_artifact(harness.uow, artifact)
    return artifact


# ---------------------------------------------------------------------------
# Service-level tests
# ---------------------------------------------------------------------------


async def test_label_features_none_is_byte_identical_to_default(
    tmp_path: Path,
) -> None:
    harness = make_service(tmp_path)
    await _seed_geo_with_ids(
        harness,
        [
            _feature(2.0, 48.0, "a", feature_id="alpha"),
            _feature(2.1, 48.1, "b", feature_id="beta"),
            _feature(2.2, 48.2, "c"),
        ],
        bounds=(2.0, 48.0, 2.2, 48.2),
    )
    view = view_of(harness.document, "view-main")
    map_pane = pane_of(view, "map-pane")

    default_render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=map_pane,
        width=640,
        height=480,
    )
    none_render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=map_pane,
        width=640,
        height=480,
        label_features="none",
    )

    assert default_render.png == none_render.png


async def test_label_features_index_draws_label_pixels(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    await _seed_geo_with_ids(
        harness,
        [
            _feature(2.0, 48.0, "a", feature_id="alpha"),
            _feature(2.1, 48.1, "b", feature_id="beta"),
            _feature(2.2, 48.2, "c"),
        ],
        bounds=(2.0, 48.0, 2.2, 48.2),
    )
    view = view_of(harness.document, "view-main")
    map_pane = pane_of(view, "map-pane")

    baseline = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=map_pane,
        width=640,
        height=480,
    )
    labeled = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=map_pane,
        width=640,
        height=480,
        label_features="index",
    )

    assert labeled.png != baseline.png
    meta = cast(PaneRenderMeta, labeled.meta)
    assert meta.content_kind == "map"
    image = decode(labeled.png)
    assert non_uniform(image)


async def test_label_features_id_renders_ids_with_index_fallback(
    tmp_path: Path,
) -> None:
    harness = make_service(tmp_path)
    await _seed_geo_with_ids(
        harness,
        [
            _feature(2.0, 48.0, "a", feature_id="alpha"),
            _feature(2.1, 48.1, "b", feature_id=42),
            _feature(2.2, 48.2, "c"),
        ],
        bounds=(2.0, 48.0, 2.2, 48.2),
    )
    view = view_of(harness.document, "view-main")
    map_pane = pane_of(view, "map-pane")

    baseline = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=map_pane,
        width=640,
        height=480,
    )
    labeled = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=map_pane,
        width=640,
        height=480,
        label_features="id",
    )

    assert labeled.png != baseline.png
    assert non_uniform(decode(labeled.png))


async def test_non_map_pane_ignores_label_features(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    await seed_table(harness.uow, harness.storage, rows=5)
    view = view_of(harness.document, "view-main")
    table_pane = pane_of(view, "table-pane")

    baseline = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=table_pane,
        width=320,
        height=256,
    )
    labeled = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=table_pane,
        width=320,
        height=256,
        label_features="index",
    )

    assert labeled.png == baseline.png
    meta = cast(PaneRenderMeta, labeled.meta)
    assert meta.content_kind == "table"


# ---------------------------------------------------------------------------
# HTTP-level test: invalid query value returns 422
# ---------------------------------------------------------------------------


class _FakeIdentity:
    async def authorize(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        capability: object,
    ) -> WorkspaceAccess:
        if workspace_id != WORKSPACE_ID:
            raise NotFoundError("workspace", str(workspace_id))
        return WorkspaceAccess(
            actor=actor,
            workspace_id=workspace_id,
            membership=WorkspaceMembership(
                workspace_id=workspace_id,
                user_id=actor.user_id,
                role=WorkspaceRole.OWNER,
            ),
        )


class _FakeCollaboration:
    def __init__(self, head: ProjectHead | None) -> None:
        self._head = head

    async def get_head(
        self, *, actor: ActorContext, workspace_id: UUID, project_id: UUID
    ) -> ProjectHead:
        del actor
        if (
            workspace_id != WORKSPACE_ID
            or project_id != PROJECT_ID
            or self._head is None
        ):
            raise NotFoundError("project", str(project_id))
        return self._head


class _FakeHub:
    async def view_inspection(
        self,
        workspace_id: UUID,
        project_id: UUID,
        session_id: UUID,
        *,
        credential_reference: str | None,
    ) -> ViewInspection:
        del workspace_id, project_id, session_id, credential_reference
        raise SessionMissing


def _route_client(tmp_path: Path, harness: Harness) -> TestClient:
    app = FastAPI()
    register_http_error_handlers(app)
    app.include_router(renders_router, prefix="/v1")
    app.dependency_overrides[identity_service] = lambda: _FakeIdentity()
    app.dependency_overrides[workspace_actor] = lambda: ActorContext(
        user_id=USER_ID, credential_reference="test-session"
    )
    app.dependency_overrides[collaboration_service] = lambda: _FakeCollaboration(
        harness.head
    )
    app.dependency_overrides[project_room_hub] = lambda: _FakeHub()
    app.dependency_overrides[render_service] = lambda: harness.service
    app.dependency_overrides[run_service] = lambda: FakeRuns({})
    return TestClient(app)


def _pane_url(view_id: str, pane_id: str) -> str:
    return (
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}/graphs/{GRAPH_ID}"
        f"/views/{view_id}/panes/{pane_id}/render"
    )


def test_label_features_invalid_value_returns_422(tmp_path: Path) -> None:
    harness = make_service(tmp_path)

    async def seed() -> None:
        await _seed_geo_with_ids(
            harness,
            [_feature(2.0, 48.0, "a", feature_id="alpha")],
            bounds=(2.0, 48.0, 2.0, 48.0),
        )

    asyncio.run(seed())
    client = _route_client(tmp_path, harness)

    response = client.get(
        _pane_url("view-main", "map-pane"),
        params={"label_features": "bogus"},
    )

    assert response.status_code == 422


def test_label_features_valid_values_return_200(tmp_path: Path) -> None:
    harness = make_service(tmp_path)

    async def seed() -> None:
        await _seed_geo_with_ids(
            harness,
            [_feature(2.0, 48.0, "a", feature_id="alpha")],
            bounds=(2.0, 48.0, 2.0, 48.0),
        )

    asyncio.run(seed())
    client = _route_client(tmp_path, harness)

    for value in ("none", "index", "id"):
        response = client.get(
            _pane_url("view-main", "map-pane"),
            params={"label_features": value, "width": 320, "height": 256},
        )
        assert response.status_code == 200, (value, response.text)
        assert response.headers["content-type"] == "image/png"
