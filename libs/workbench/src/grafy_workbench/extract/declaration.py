from grafy_core.contracts.artifacts import MARKDOWN, RASTER_IMAGE, TEXT_VALUE
from grafy_core.contracts.extract import StructuredExtractor
from grafy_core.contracts.files import PDF_FILE
from grafy_core.plugins import Plugin
from grafy_core.contracts.schema import JSON_DATA, JSON_SCHEMA
from grafy_core.contracts.table import TABLE_DATA

EXTRACT = Plugin(slug="extract", title="Structured extraction")
EXTRACT.register_service_contract(StructuredExtractor)
EXTRACT.register_artifact_type_dependency(TEXT_VALUE)
EXTRACT.register_artifact_type_dependency(MARKDOWN)
EXTRACT.register_artifact_type_dependency(RASTER_IMAGE)
EXTRACT.register_artifact_type_dependency(PDF_FILE)
EXTRACT.register_artifact_type_dependency(JSON_SCHEMA)
EXTRACT.register_artifact_type_dependency(JSON_DATA)
EXTRACT.register_artifact_type_dependency(TABLE_DATA)
