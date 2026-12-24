from grafy_core.contracts.artifacts import BOOLEAN_VALUE, INTEGER_VALUE, NUMBER_VALUE
from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.plugins import PluginRegistry
from grafy_workbench.value.plugin import VALUE


def test_value_plugin_preserves_catalog_identity_and_freezes() -> None:
    registry = PluginRegistry()
    registry.install(VALUE)
    registry.freeze()

    assert VALUE.slug == "value"
    assert VALUE.artifact_type_dependencies == ()
    assert {artifact.key for artifact in VALUE.artifact_types} == {
        INTEGER_VALUE.key,
        NUMBER_VALUE.key,
        BOOLEAN_VALUE.key,
        ArtifactTypeKey("json.raw", 1),
    }
    assert {node.key for node in registry.nodes} == {
        ("value.integer", 1),
        ("value.apply_correction", 1),
    }
