from grafy_core.plugins import PluginRegistry
from grafy_core.contracts.schema import JSON_DATA, JSON_SCHEMA
from grafy_workbench.schema.plugin import SCHEMAS


def test_schema_plugin_preserves_catalog_identity_and_freezes() -> None:
    registry = PluginRegistry()
    registry.install(SCHEMAS)
    registry.freeze()

    assert SCHEMAS.slug == "schema"
    assert {artifact.key for artifact in SCHEMAS.artifact_types} == {
        JSON_SCHEMA.key,
        JSON_DATA.key,
    }
    assert {node.key for node in registry.nodes} == {
        ("schema.builder", 1),
        ("schema.import", 1),
    }
