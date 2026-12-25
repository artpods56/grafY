"""MCP geo feature patching: patch_geo_features, end to end through the real routes.

Every call is a stateless Streamable HTTP JSON-RPC post with a real personal access
token, served through the real API, storage and REST routes. The patch route stores a
new immutable artifact; the tests read the stored row back through the portal to check
metadata no route returns.
"""

from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast
from uuid import UUID

import pytest
from grafy_api.bootstrap.resources import get_resources
from grafy_core.artifacts import ArtifactObject, JsonObject
from grafy_core.spatial.contracts import GeoFeatureCollection
from grafy_testkit.api.mcp import Stage, stage_for
from grafy_testkit.api.sdk import TestSDK

GEO_TOOLS = {"patch_geo_features", "query_geo_features", "get_geo_render"}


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


def error_text(result: dict[str, Any]) -> str:
    assert result.get("isError") is True, result
    return " ".join(
        block["text"]
        for block in cast(list[dict[str, Any]], result["content"])
        if block["type"] == "text"
    )


@dataclass(frozen=True)
class GeoStage:
    stage: Stage
    api: TestSDK
    base_id: UUID
    base_hash: str

    def stored(self, artifact_id: UUID) -> ArtifactObject:
        """The artifact row, whose metadata no route returns."""
        portal = self.stage.client.portal
        assert portal is not None
        content = get_resources(self.stage.client.app).workbench.artifact_content  # pyright: ignore[reportArgumentType]
        artifact = portal.call(content.get, self.stage.workspace.id, artifact_id)
        assert artifact is not None
        return artifact

    def features(self, artifact_id: UUID) -> list[JsonObject]:
        """The stored feature list, read back through the content route."""
        response = self.api.raw.get(
            f"/v1/workspaces/{self.stage.workspace.id}/artifacts/{artifact_id}/content",
            headers={"Authorization": f"Bearer {self.stage.reader_token}"},
        )
        assert response.status_code == 200, response.text
        payload = response.json()
        return cast(list[JsonObject], payload["features"])

    def properties(self, artifact_id: UUID, index: int) -> JsonObject:
        """The stored properties of one feature."""
        feature = self.features(artifact_id)[index]
        return cast(JsonObject, feature["properties"])


@pytest.fixture
def geo(tmp_path: Path) -> Iterator[GeoStage]:
    with stage_for(tmp_path, "mcp-geo-patch.sqlite3") as stage:
        api = TestSDK(stage.client)
        features = [
            _point(1.0, 1.0, "first"),
            _point(2.0, 2.0, "second"),
            _point(3.0, 3.0, "third"),
        ]
        created = stage.ok(
            "create_artifact",
            {
                "artifact_type": "geo.feature_collection",
                "payload": _collection_payload(*features, source_name="Test points"),
            },
            token=stage.editor_token,
        )
        base_hash = cast(str, created["content_hash"])
        yield GeoStage(
            stage=stage,
            api=api,
            base_id=UUID(created["artifact_id"]),
            base_hash=base_hash,
        )


def test_geo_tools_are_registered_with_expected_hints(geo: GeoStage) -> None:
    listed = geo.stage.rpc("tools/list", {}, token=geo.stage.reader_token)
    tools = {tool["name"]: tool for tool in listed.json()["result"]["tools"]}
    assert GEO_TOOLS <= tools.keys()
    assert tools["patch_geo_features"]["annotations"]["readOnlyHint"] is False
    assert tools["patch_geo_features"]["annotations"]["destructiveHint"] is False
    assert tools["query_geo_features"]["annotations"]["readOnlyHint"] is True


def test_the_patch_schema_lists_every_operation(geo: GeoStage) -> None:
    listed = geo.stage.rpc("tools/list", {}, token=geo.stage.reader_token)

    tools = {tool["name"]: tool for tool in listed.json()["result"]["tools"]}
    schema = tools["patch_geo_features"]["inputSchema"]
    definitions = schema.get("$defs", {})

    def resolved(node: dict[str, Any]) -> dict[str, Any]:
        while "$ref" in node:
            node = definitions[node["$ref"].rpartition("/")[2]]
        return node

    union = resolved(schema["properties"]["ops"]["items"])
    shapes = [resolved(shape) for shape in union["oneOf"]]
    assert [shape["properties"]["op"]["const"] for shape in shapes] == [
        "delete",
        "move_point",
        "set_properties",
        "set_geometry",
        "add",
    ]
    assert all(shape["additionalProperties"] is False for shape in shapes)


@pytest.mark.parametrize(
    ("arguments", "fragments"),
    [
        pytest.param(
            {"ops": [{"op": "rotate", "index": 0}]},
            ["ops.0", "rotate", "move_point"],
            id="unknown-op",
        ),
        pytest.param(
            {"ops": [{"op": "move_point", "index": 0, "lon": 10.0}]},
            ["ops.0.move_point.lat", "Field required"],
            id="missing-lat",
        ),
        pytest.param(
            {"ops": [{"op": "move_point", "index": 0, "lon": 200.0, "lat": 0.0}]},
            ["ops.0.move_point.lon", "less than or equal to 180"],
            id="lon-out-of-range",
        ),
        pytest.param(
            {"ops": [{"op": "set_properties", "index": 0}]},
            ["at least one property"],
            id="empty-set-properties",
        ),
        pytest.param(
            {"ops": [{"op": "delete", "index": 0, "extra": 1}]},
            ["ops.0.delete", "Extra inputs are not permitted"],
            id="unknown-op-key",
        ),
    ],
)
def test_a_malformed_patch_says_what_is_wrong(
    geo: GeoStage, arguments: dict[str, Any], fragments: list[str]
) -> None:
    result = geo.stage.tool(
        "patch_geo_features",
        {"artifact_id": str(geo.base_id), **arguments},
        token=geo.stage.editor_token,
    )

    message = error_text(result)
    for fragment in fragments:
        assert fragment in message


def test_patch_creates_an_immutable_derived_artifact(geo: GeoStage) -> None:
    result = geo.stage.tool(
        "patch_geo_features",
        {
            "artifact_id": str(geo.base_id),
            "ops": [
                {"op": "move_point", "index": 0, "lon": 10.0, "lat": 20.0},
                {
                    "op": "set_properties",
                    "index": 1,
                    "properties": {"name": "edited"},
                },
                {
                    "op": "add",
                    "geometry": {"type": "Point", "coordinates": [5.0, 5.0]},
                    "properties": {"name": "added"},
                },
                {"op": "delete", "index": 2},
            ],
            "expected_content_hash": geo.base_hash,
            "note": "Checked against the source",
            "title": "Patched points",
        },
        token=geo.stage.editor_token,
    )

    assert not result.get("isError"), result
    receipt = cast(dict[str, Any], result["structuredContent"])
    assert receipt["derived_from_artifact_id"] == str(geo.base_id)
    assert receipt["artifact_id"] != str(geo.base_id)
    assert receipt["total_features"] == 3
    assert receipt["bounds"] == [2.0, 2.0, 10.0, 20.0]
    assert receipt["added_indices"] == [2]
    assert receipt["modified_indices"] == [0, 1]
    assert receipt["deleted_base_indices"] == [2]
    assert receipt["op_counts"] == {
        "move_point": 1,
        "set_properties": 1,
        "add": 1,
        "delete": 1,
    }

    created = geo.stored(UUID(receipt["artifact_id"]))
    assert created.metadata["authored_by"] == "agent"
    assert created.metadata["derived_from_artifact_id"] == str(geo.base_id)
    assert created.metadata["title"] == "Patched points"


def test_explicit_nulls_survive_the_round_trip(geo: GeoStage) -> None:
    """``geometry: null`` and a JSON null property survive MCP -> SDK -> REST."""
    result = geo.stage.tool(
        "patch_geo_features",
        {
            "artifact_id": str(geo.base_id),
            "ops": [
                {"op": "set_geometry", "index": 0, "geometry": None},
                {
                    "op": "set_properties",
                    "index": 1,
                    "properties": {"name": "edited", "note": None},
                    "remove": ["obsolete"],
                },
            ],
        },
        token=geo.stage.editor_token,
    )

    assert not result.get("isError"), result
    receipt = cast(dict[str, Any], result["structuredContent"])
    assert receipt["modified_indices"] == [0, 1]

    artifact_id = UUID(receipt["artifact_id"])
    saved = geo.features(artifact_id)
    # Feature 0's geometry was cleared to null.
    assert saved[0]["geometry"] is None
    # Feature 1's properties: "name" set, "note" set to JSON null.
    properties = geo.properties(artifact_id, 1)
    assert properties["name"] == "edited"
    assert "note" in properties
    assert properties["note"] is None


def test_remove_deletes_property_keys(geo: GeoStage) -> None:
    result = geo.stage.tool(
        "patch_geo_features",
        {
            "artifact_id": str(geo.base_id),
            "ops": [
                {
                    "op": "set_properties",
                    "index": 0,
                    "properties": {"extra": "kept"},
                    "remove": ["name"],
                },
            ],
        },
        token=geo.stage.editor_token,
    )

    assert not result.get("isError"), result
    receipt = cast(dict[str, Any], result["structuredContent"])

    properties = geo.properties(UUID(receipt["artifact_id"]), 0)
    assert "name" not in properties
    assert properties["extra"] == "kept"


def test_read_only_token_cannot_patch(geo: GeoStage) -> None:
    result = geo.stage.tool(
        "patch_geo_features",
        {
            "artifact_id": str(geo.base_id),
            "ops": [{"op": "delete", "index": 0}],
        },
        token=geo.stage.reader_token,
    )
    assert "403" in error_text(result)


def test_blind_token_cannot_patch(geo: GeoStage) -> None:
    result = geo.stage.tool(
        "patch_geo_features",
        {
            "artifact_id": str(geo.base_id),
            "ops": [{"op": "delete", "index": 0}],
        },
        token=geo.stage.blind_token,
    )
    assert "403" in error_text(result)


def test_a_stale_content_hash_is_a_conflict(geo: GeoStage) -> None:
    result = geo.stage.tool(
        "patch_geo_features",
        {
            "artifact_id": str(geo.base_id),
            "ops": [{"op": "delete", "index": 0}],
            "expected_content_hash": "0" * 64,
        },
        token=geo.stage.editor_token,
    )
    assert "409" in error_text(result)
