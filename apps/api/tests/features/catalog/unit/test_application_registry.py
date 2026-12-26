from pathlib import Path
from uuid import UUID

import pytest
from grafy_api.bootstrap.workbench import build_workbench_components
from grafy_api.features.catalog.packs import CatalogPolicy
from grafy_api.features.catalog.schemas import NodeRegistryResponse
from grafy_api.features.catalog.snapshot import CatalogSnapshot
from grafy_core.kernel.project import CanvasDocument
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_shared.config.catalog import CatalogOverrides
from pydantic import ValidationError

WORKSPACE_ID = UUID(int=7)


def test_static_registry_supplies_the_catalog(
    tmp_path: Path,
) -> None:
    components = build_workbench_components(
        workspace=tmp_path, unit_of_work=InMemoryUnitOfWork()
    )
    policy = CatalogPolicy(components.plugin_registry, CatalogOverrides())
    catalog = NodeRegistryResponse.from_snapshot(
        CatalogSnapshot.from_registry(components.plugin_registry),
        policy,
        frozenset(policy.default_workspace_pack_slugs),
    )
    nodes = {node.operator_id: node for node in catalog.nodes}
    assert "gis.raster_scan.import" not in nodes
    raster_layer = nodes["gis.map.raster_layer"]
    assert raster_layer.pack_slugs == ["maps"]
    assert raster_layer.catalog_visible is False
    assert nodes["llm.structured_extractor.provider"].secret_inputs[0].name == "api_key"
    assert {key for key in nodes if key.startswith(("sql.", "python."))} == {
        "python.execute"
    }
    assert nodes["python.execute"].catalog_visible
    assert nodes["python.execute"].task_slugs == ["run_python"]
    assert nodes["python.execute"].pack_slugs == ["code"]
    assert {"geo.feature_collection", "geo.map_layer", "geo.map_document"} <= {
        artifact.key.id for artifact in catalog.artifact_types
    }
    assert "geo.raster_scan" not in {
        artifact.key.id for artifact in catalog.artifact_types
    }
    assert {plugin.origin for plugin in catalog.plugins} == {"builtin"}
    assert not any(
        slug.startswith("graph.") for slug in {p.slug for p in catalog.plugins}
    )
    assert {node.plugin_slug for node in nodes.values()} <= {
        plugin.slug for plugin in catalog.plugins
    }


def _stored_node(**overrides: object) -> dict[str, object]:
    node: dict[str, object] = {
        "id": "scan",
        "kind": "builtin",
        "operator_id": "gis.geojson.parse",
        "operator_version": 1,
        "config": {},
        "position": {"x": 10, "y": 20},
    }
    node.update(overrides)
    return node


@pytest.mark.parametrize(
    "node",
    [
        _stored_node(kind="plugin"),
        _stored_node(
            plugin_release_pin={
                "scope": "workspace",
                "slug": "gis",
                "revision": 99,
            }
        ),
        _stored_node(
            plugin_release={
                "scope": "system",
                "slug": "gis",
                "revision": 99,
            }
        ),
    ],
)
def test_stored_checkpoint_rejects_plugin_node_identity(
    node: dict[str, object],
) -> None:
    with pytest.raises(ValidationError):
        CanvasDocument.model_validate({"schema_version": 7, "nodes": [node]})
