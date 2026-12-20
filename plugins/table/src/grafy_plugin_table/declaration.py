from grafy_core.contracts.table import TABLE_DATA
from grafy_core.contracts.files import CSV_FILE, XLSX_FILE
from grafy_core.plugins import Plugin


TABLES = Plugin(
    slug="external.table",
    title="Table",
)
TABLES.register_artifact_type_dependency(CSV_FILE)
TABLES.register_artifact_type_dependency(XLSX_FILE)


__all__ = ["TABLES"]

TABLES.register_artifact_type_dependency(TABLE_DATA)
