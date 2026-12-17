from grafy_core.artifact_contracts import MARKDOWN
from grafy_core.plugins import Plugin
from grafy_core.schema_contracts import JSON_DATA, JSON_SCHEMA


TABLES = Plugin(slug="table", title="Table")
TABLES.register_artifact_type_dependency(MARKDOWN)
TABLES.register_artifact_type_dependency(JSON_DATA)
TABLES.register_artifact_type_dependency(JSON_SCHEMA)
