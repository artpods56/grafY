"""The geo patch route with real sessions and personal access tokens.

Happy paths call the typed ``GrafyClient`` endpoints; ``.raw`` stays for invalid
payloads and expected HTTP errors.
"""

import json
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import cast
from uuid import UUID

import httpx
import pytest
from grafy_api.bootstrap.resources import get_resources
from grafy_api.features.artifacts.geo import patch_service
from grafy_api.features.auth.contracts import CSRF_COOKIE, SESSION_COOKIE
from grafy_client import ApiResponse, wire
from grafy_client.errors import error_body
from grafy_core.artifacts import ArtifactObject, JsonObject
from grafy_core.domain.identity import WorkspaceCapability
from grafy_core.spatial.contracts import GeoFeatureCollection
from grafy_testkit.api.mcp import Stage, stage_for
from grafy_testkit.api.sdk import TestSDK


def _point(lon: float, lat: float, name: str) -> JsonObject:
    return cast(
        JsonObject,
        {
            "type": "Feature",
            "properties": {"name": name},
            "geometry": {"type": "Point", "coordinates": [lon, lat]},
        },
    )


def _collection_payload(*features: JsonObject, source_name: str) -> dict[str, object]:
    collection = GeoFeatureCollection.from_features(list(features), source_name)
    return cast(dict[str, object], collection.model_dump(mode="json"))


@dataclass(frozen=True)
class GeoPatchStage:
    stage: Stage
    api: TestSDK
    base_id: UUID
    base_hash: str

    def post(
        self,
        body: Mapping[str, object],
        *,
        token: str | None = None,
        artifact_id: UUID | None = None,
        workspace_id: UUID | None = None,
    ) -> httpx.Response:
        """Post as a token, or as the signed-in owner when there is none."""
        headers = {"Authorization": f"Bearer {token}"}
        if token is None:
            headers = {
                "Origin": "http://testserver",
                "X-CSRF-Token": self.stage.csrf_value,
            }
            self.api.raw.cookies.set(SESSION_COOKIE, self.stage.session_cookie)
            self.api.raw.cookies.set(CSRF_COOKIE, self.stage.csrf_value)
        try:
            return self.api.raw.post(
                f"/v1/workspaces/{workspace_id or self.stage.workspace.id}"
                f"/artifacts/{artifact_id or self.base_id}/geo/patch",
                json=dict(body),
                headers=headers,
            )
        finally:
            self.api.raw.cookies.clear()

    def post_escaped(self, body: Mapping[str, object]) -> httpx.Response:
        """Post as the editor with non-ASCII escaped, lone surrogates included."""
        return self.api.raw.post(
            f"/v1/workspaces/{self.stage.workspace.id}"
            f"/artifacts/{self.base_id}/geo/patch",
            content=json.dumps(dict(body)).encode("ascii"),
            headers={
                "Authorization": f"Bearer {self.stage.editor_token}",
                "Content-Type": "application/json",
            },
        )

    def patch(
        self,
        request: wire.PatchGeoFeaturesRequest,
        *,
        token: str | None = None,
        artifact_id: UUID | None = None,
    ) -> ApiResponse[wire.GeoPatchReceipt]:
        """Patch as a token actor, or as the signed-in owner when there is none."""
        headers = {"Authorization": f"Bearer {token}"}
        if token is None:
            headers = {
                "Origin": "http://testserver",
                "X-CSRF-Token": self.stage.csrf_value,
            }
            self.api.raw.cookies.set(SESSION_COOKIE, self.stage.session_cookie)
            self.api.raw.cookies.set(CSRF_COOKIE, self.stage.csrf_value)
        try:
            return self.api.artifacts.patch_geo_features(
                workspace_id=self.stage.workspace.id,
                artifact_id=artifact_id or self.base_id,
                body=request,
                headers=headers,
            )
        finally:
            self.api.raw.cookies.clear()

    def stored(self, artifact_id: UUID) -> ArtifactObject:
        """The artifact row, whose metadata no route returns."""
        portal = self.stage.client.portal
        assert portal is not None
        content = get_resources(self.stage.client.app).workbench.artifact_content  # pyright: ignore[reportArgumentType]
        artifact = portal.call(content.get, self.stage.workspace.id, artifact_id)
        assert artifact is not None
        return artifact


@pytest.fixture
def geo_patch(tmp_path: Path) -> Iterator[GeoPatchStage]:
    with stage_for(tmp_path, "geo-patch.sqlite3") as stage:
        api = TestSDK(stage.client)
        features = [
            _point(1.0, 1.0, "first"),
            _point(2.0, 2.0, "second"),
            _point(3.0, 3.0, "third"),
        ]
        base = api.artifacts.create_artifact(
            workspace_id=stage.workspace.id,
            headers={"Authorization": f"Bearer {stage.editor_token}"},
            body=wire.CreateArtifactRequest(
                artifact_type="geo.feature_collection",
                payload=_collection_payload(*features, source_name="Test points"),  # pyright: ignore[reportArgumentType]
            ),
        ).data
        assert base.content_hash is not None
        yield GeoPatchStage(
            stage=stage,
            api=api,
            base_id=base.artifact_id,
            base_hash=base.content_hash,
        )


def test_an_agent_patch_creates_an_immutable_derived_artifact(
    geo_patch: GeoPatchStage,
) -> None:
    result = geo_patch.patch(
        wire.PatchGeoFeaturesRequest(
            expected_content_hash=geo_patch.base_hash,
            ops=[
                wire.MovePointOp(op="move_point", index=0, lon=10.0, lat=20.0),
                wire.SetPropertiesOp(
                    op="set_properties", index=1, properties={"name": "edited"}
                ),
                wire.AddFeatureOp(
                    op="add",
                    geometry={"type": "Point", "coordinates": [5.0, 5.0]},
                    properties={"name": "added"},
                ),
                wire.DeleteFeatureOp(op="delete", index=2),
            ],
            note="Checked against the source",
            title="Patched points",
        ),
        token=geo_patch.stage.editor_token,
    )

    assert result.status_code == 201
    receipt = result.data
    assert receipt.derived_from_artifact_id == geo_patch.base_id
    assert receipt.total_features == 3
    assert receipt.bounds == (2.0, 2.0, 10.0, 20.0)
    assert receipt.added_indices == [2]
    assert receipt.modified_indices == [0, 1]
    assert receipt.deleted_base_indices == [2]
    assert receipt.op_counts == {
        "move_point": 1,
        "set_properties": 1,
        "add": 1,
        "delete": 1,
    }
    assert result.response.json()["created_at"].endswith("Z")

    created = geo_patch.stored(receipt.artifact_id)
    assert created.metadata["authored_by"] == "agent"
    assert created.metadata["derived_from_artifact_id"] == str(geo_patch.base_id)
    assert created.metadata["title"] == "Patched points"
    assert created.metadata["geo_patch"] == {
        "base_artifact_id": str(geo_patch.base_id),
        "op_counts": {
            "move_point": 1,
            "set_properties": 1,
            "add": 1,
            "delete": 1,
        },
        "added_indices": [2],
        "modified_indices": [0, 1],
        "deleted_base_indices": [2],
        "note": "Checked against the source",
    }


def test_a_browser_patch_is_the_users_own(geo_patch: GeoPatchStage) -> None:
    result = geo_patch.patch(
        wire.PatchGeoFeaturesRequest(
            ops=[wire.DeleteFeatureOp(op="delete", index=0)],
        ),
    )

    assert result.status_code == 201
    created = geo_patch.stored(result.data.artifact_id)
    assert created.metadata["authored_by"] == "user"


def test_patch_needs_edit_project(geo_patch: GeoPatchStage) -> None:
    response = geo_patch.post(
        {"ops": [{"op": "delete", "index": 0}]},
        token=geo_patch.stage.reader_token,
    )

    assert response.status_code == 403


def test_patch_needs_view_artifacts(geo_patch: GeoPatchStage) -> None:
    stage = geo_patch.stage
    geo_patch.api.raw.cookies.set(SESSION_COOKIE, stage.session_cookie)
    geo_patch.api.raw.cookies.set(CSRF_COOKIE, stage.csrf_value)
    issued = geo_patch.api.workspaces.create_personal_access_token(
        workspace_id=stage.workspace.id,
        headers={"Origin": "http://testserver", "X-CSRF-Token": stage.csrf_value},
        body=wire.PersonalAccessTokenCreateRequest(
            label="edit only",
            scopes=[WorkspaceCapability.EDIT_PROJECT.value],  # pyright: ignore[reportArgumentType]
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    ).data
    geo_patch.api.raw.cookies.clear()

    response = geo_patch.post(
        {"ops": [{"op": "delete", "index": 0}]},
        token=issued.token,
    )

    assert response.status_code == 403


def test_another_workspace_does_not_see_the_artifact(
    geo_patch: GeoPatchStage,
) -> None:
    response = geo_patch.post(
        {"ops": [{"op": "delete", "index": 0}]},
        workspace_id=geo_patch.stage.other_workspace.id,
    )

    assert response.status_code == 404
    assert error_body(response).code == "resource.not_found"


def test_a_stale_content_hash_is_a_conflict(geo_patch: GeoPatchStage) -> None:
    response = geo_patch.post(
        {
            "expected_content_hash": "0" * 64,
            "ops": [{"op": "delete", "index": 0}],
        },
        token=geo_patch.stage.editor_token,
    )

    assert response.status_code == 409
    assert error_body(response).code == "artifact.geo_content_conflict"


def test_a_non_feature_collection_artifact_is_refused(
    geo_patch: GeoPatchStage,
) -> None:
    other = geo_patch.api.artifacts.create_artifact(
        workspace_id=geo_patch.stage.workspace.id,
        headers={"Authorization": f"Bearer {geo_patch.stage.editor_token}"},
        body=wire.CreateArtifactRequest(
            artifact_type="geo.map_layer",
            payload={
                "title": "Layer",
                "visible": True,
                "opacity": 1.0,
                "min_zoom": 0,
                "max_zoom": 22,
                "source": {
                    "kind": "feature_collection",
                    "artifact": {
                        "artifact_id": str(geo_patch.base_id),
                        "artifact_type": "geo.feature_collection",
                        "schema_version": 1,
                    },
                },
                "style": {"kind": "vector"},
            },
        ),
    ).data

    response = geo_patch.post(
        {"ops": [{"op": "delete", "index": 0}]},
        token=geo_patch.stage.editor_token,
        artifact_id=other.artifact_id,
    )

    assert response.status_code == 422
    assert error_body(response).code == "artifact.invalid_geo_patch"


@pytest.mark.parametrize(
    ("ops", "detail"),
    [
        pytest.param(
            [{"op": "delete", "index": 10}],
            "there is no feature 10",
            id="out-of-range",
        ),
        pytest.param(
            [
                {"op": "delete", "index": 0},
                {"op": "move_point", "index": 0, "lon": 1.0, "lat": 1.0},
            ],
            "conflicts with ops[0]",
            id="delete-move-conflict",
        ),
        pytest.param(
            [
                {"op": "move_point", "index": 0, "lon": 1.0, "lat": 1.0},
                {
                    "op": "set_geometry",
                    "index": 0,
                    "geometry": {"type": "Point", "coordinates": [2.0, 2.0]},
                },
            ],
            "conflicts with ops[0]",
            id="shape-conflict",
        ),
        pytest.param(
            [
                {
                    "op": "set_geometry",
                    "index": 0,
                    "geometry": {"type": "Point", "coordinates": [200.0, 0.0]},
                }
            ],
            "outside WGS84",
            id="bad-wgs84",
        ),
    ],
)
def test_a_patch_that_does_not_fit_explains_why(
    geo_patch: GeoPatchStage, ops: list[object], detail: str
) -> None:
    response = geo_patch.post(
        {"ops": ops},
        token=geo_patch.stage.editor_token,
    )

    assert response.status_code == 422
    error = error_body(response)
    assert error.code == "artifact.invalid_geo_patch"
    assert detail in error.detail


def test_a_malformed_operation_is_refused_by_the_schema(
    geo_patch: GeoPatchStage,
) -> None:
    response = geo_patch.post(
        {"ops": [{"index": 0}]},
        token=geo_patch.stage.editor_token,
    )

    assert response.status_code == 422
    assert error_body(response).code == "request.validation_failed"


def test_an_oversized_base_is_refused_before_loading(
    geo_patch: GeoPatchStage, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(patch_service, "GEO_FEATURE_DRAW_MAX_BYTES", 10)

    response = geo_patch.post(
        {"ops": [{"op": "delete", "index": 0}]},
        token=geo_patch.stage.editor_token,
    )

    assert response.status_code == 413
    assert error_body(response).code == "artifact.geo_patch_limit_exceeded"


@pytest.mark.parametrize(
    "op",
    [
        pytest.param({"op": "delete", "index": False}, id="boolean-index"),
        pytest.param({"op": "delete", "index": "0"}, id="string-index"),
        pytest.param(
            {"op": "move_point", "index": 0, "lon": True, "lat": 1},
            id="boolean-lon",
        ),
        pytest.param(
            {"op": "move_point", "index": 0, "lon": "10", "lat": 1}, id="string-lon"
        ),
        pytest.param(
            {"op": "move_point", "index": 0, "lon": 1, "lat": "10"}, id="string-lat"
        ),
    ],
)
def test_a_number_is_not_coerced_from_another_json_type(
    geo_patch: GeoPatchStage, op: dict[str, object]
) -> None:
    response = geo_patch.post({"ops": [op]}, token=geo_patch.stage.editor_token)

    assert response.status_code == 422
    assert error_body(response).code == "request.validation_failed"


def test_whole_number_coordinates_are_accepted(geo_patch: GeoPatchStage) -> None:
    response = geo_patch.post(
        {"ops": [{"op": "move_point", "index": 0, "lon": 10, "lat": 50}]},
        token=geo_patch.stage.editor_token,
    )

    assert response.status_code == 201
    assert response.json()["bounds"] == [2.0, 2.0, 10.0, 50.0]


def test_extra_geometry_members_do_not_reach_the_stored_features(
    geo_patch: GeoPatchStage,
) -> None:
    deep: object = "bottom"
    for _ in range(100):
        deep = {"foo": deep}
    geometry = {
        "type": "Point",
        "coordinates": [5.0, 5.0],
        "bbox": [0.0, 0.0, 9.0, 9.0],
        "foo": deep,
        "bar": "\ud800",
    }

    response = geo_patch.post_escaped({"ops": [{"op": "add", "geometry": geometry}]})

    assert response.status_code == 201
    content = geo_patch.api.raw.get(
        f"/v1/workspaces/{geo_patch.stage.workspace.id}"
        f"/artifacts/{response.json()['artifact_id']}/geo/features.geojson",
        headers={"Authorization": f"Bearer {geo_patch.stage.editor_token}"},
    )
    assert content.json()["features"][-1]["geometry"] == {
        "type": "Point",
        "coordinates": [5.0, 5.0],
    }


def test_a_property_that_is_not_valid_unicode_is_refused(
    geo_patch: GeoPatchStage,
) -> None:
    response = geo_patch.post_escaped(
        {"ops": [{"op": "set_properties", "index": 0, "properties": {"a": "\ud800"}}]}
    )

    assert response.status_code == 422
    assert error_body(response).code == "request.validation_failed"


def test_a_patched_collection_over_the_output_limit_is_refused(
    geo_patch: GeoPatchStage, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(patch_service, "MAX_PATCHED_GEO_PAYLOAD_BYTES", 10)

    response = geo_patch.post(
        {"ops": [{"op": "delete", "index": 0}]},
        token=geo_patch.stage.editor_token,
    )

    assert response.status_code == 413
    assert error_body(response).code == "artifact.geo_patch_limit_exceeded"


def test_unreadable_base_content_is_reported_as_unavailable(
    geo_patch: GeoPatchStage, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fail(*args: object, **kwargs: object) -> None:
        raise OSError("disk gone")

    monkeypatch.setattr(patch_service, "load_feature_collection", fail)

    response = geo_patch.post(
        {"ops": [{"op": "delete", "index": 0}]},
        token=geo_patch.stage.editor_token,
    )

    assert response.status_code == 500
    assert error_body(response).code == "artifact.content_unavailable"
    assert "disk gone" not in response.text
