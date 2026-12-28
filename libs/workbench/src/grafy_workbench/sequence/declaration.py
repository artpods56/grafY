from grafy_core.contracts.artifacts import INTEGER_VALUE
from grafy_core.contracts.table import TABLE_DATA
from grafy_core.plugins import Plugin


SEQUENCES = Plugin(
    slug="sequence",
    title="Lists",
)
SEQUENCES.register_artifact_type_dependency(INTEGER_VALUE)
SEQUENCES.register_artifact_type_dependency(TABLE_DATA)
