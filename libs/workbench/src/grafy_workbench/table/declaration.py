from grafy_core.contracts.artifacts import MARKDOWN
from grafy_core.contracts.files import CSV_FILE, XLSX_FILE
from grafy_core.plugins import Plugin
from grafy_core.contracts.schema import JSON_DATA, JSON_SCHEMA

from grafy_workbench.table.persistence import table_artifact


TABLES = Plugin(slug="table", title="Table")
TABLES.register_artifact_type_dependency(CSV_FILE)
TABLES.register_artifact_type_dependency(XLSX_FILE)
TABLES.register_artifact_type_dependency(MARKDOWN)
TABLES.register_artifact_type_dependency(JSON_DATA)
TABLES.register_artifact_type_dependency(JSON_SCHEMA)

# Port derivation needs the artifact before any node class is defined.
TABLES.register(table_artifact())
