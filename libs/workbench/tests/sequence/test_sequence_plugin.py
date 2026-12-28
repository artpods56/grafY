from grafy_core.contracts.artifacts import INTEGER_VALUE
from grafy_core.contracts.table import TABLE_DATA
from grafy_core.plugins import PluginRegistry
from grafy_workbench.sequence.plugin import SEQUENCES


def test_sequence_plugin_preserves_catalog_identity_and_freezes() -> None:
    registry = PluginRegistry()
    registry.install(SEQUENCES)
    registry.freeze()

    assert SEQUENCES.slug == "sequence"
    assert SEQUENCES.artifact_types == ()
    assert SEQUENCES.artifact_type_dependencies == (INTEGER_VALUE, TABLE_DATA)
    assert {node.key for node in registry.nodes} == {
        ("sequence.collect", 1),
        ("sequence.count", 1),
        ("sequence.slice", 1),
        ("sequence.item_at", 1),
        ("sequence.to_table", 1),
        ("sequence.apply_corrections", 1),
    }
