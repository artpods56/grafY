from grafy_core.contracts.artifacts import TEXT_VALUE
from grafy_core.contracts.files import JSON_FILE
from grafy_core.plugins import Plugin

from grafy_workbench.schema.values import json_data_artifact, json_schema_artifact


SCHEMAS = Plugin(
    slug="schema",
    title="Schema",
)
SCHEMAS.register(json_schema_artifact())
SCHEMAS.register(json_data_artifact())
SCHEMAS.register_artifact_type_dependency(TEXT_VALUE)
SCHEMAS.register_artifact_type_dependency(JSON_FILE)
