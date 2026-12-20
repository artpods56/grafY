from grafy_core.contracts.artifacts import TEXT_VALUE
from grafy_core.contracts.eval import GeoPointScorer
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.contracts.metrics import EVAL_ITEM_RESULT
from grafy_core.contracts.files import GEOJSON_FILE, JSON_FILE, TIFF_FILE
from grafy_core.plugins import Plugin
from grafy_core.raster.transforms import VIRTUAL_RASTER
from grafy_core.contracts.table import TABLE_DATA

GIS = Plugin(
    slug="external.gis",
    title="Maps",
    capabilities=(
        PluginRuntimeCapability.NETWORK_EGRESS,
        PluginRuntimeCapability.NODE_SECRETS,
    ),
)
GIS.register_artifact_type_dependency(TABLE_DATA)
GIS.register_artifact_type_dependency(TEXT_VALUE)
GIS.register_artifact_type_dependency(GEOJSON_FILE)
GIS.register_artifact_type_dependency(JSON_FILE)
GIS.register_artifact_type_dependency(TIFF_FILE)
GIS.register_artifact_type_dependency(VIRTUAL_RASTER)
GIS.register_artifact_type_dependency(EVAL_ITEM_RESULT)
GIS.register_service_contract_dependency(GeoPointScorer)
