from grafy_core.contracts.artifacts import MARKDOWN, TEXT_VALUE
from grafy_core.contracts.eval import RegionDetectionScorer, TextScorer
from grafy_core.contracts.files import TIFF_FILE
from grafy_core.contracts.metrics import EVAL_ITEM_RESULT
from grafy_core.contracts.ocr import CropTextReader, TextBoxDetector
from grafy_core.contracts.table import TABLE_DATA
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.plugins import Plugin
from grafy_core.raster.transforms import VIRTUAL_RASTER

from grafy_plugin_map_toponyms.contracts import TIFF_RECOGNIZED_TEXT, TIFF_TEXT_REGIONS

MAP_TOPONYMS = Plugin(
    slug="external.map_toponyms",
    title="Historical Map Toponyms",
    capabilities=(
        PluginRuntimeCapability.NETWORK_EGRESS,
        PluginRuntimeCapability.NODE_SECRETS,
    ),
)
MAP_TOPONYMS.register_service_contract_dependency(TextBoxDetector)
MAP_TOPONYMS.register_service_contract_dependency(CropTextReader)
MAP_TOPONYMS.register_artifact_type_dependency(TIFF_FILE)
MAP_TOPONYMS.register_artifact_type_dependency(VIRTUAL_RASTER)
MAP_TOPONYMS.register_artifact_type_dependency(TABLE_DATA)
MAP_TOPONYMS.register_artifact_type_dependency(MARKDOWN)
MAP_TOPONYMS.register_artifact_type_dependency(TEXT_VALUE)
MAP_TOPONYMS.register_artifact_type_dependency(EVAL_ITEM_RESULT)
MAP_TOPONYMS.register_service_contract_dependency(RegionDetectionScorer)
MAP_TOPONYMS.register_service_contract_dependency(TextScorer)

MAP_TOPONYMS.register(TIFF_TEXT_REGIONS)
MAP_TOPONYMS.register(TIFF_RECOGNIZED_TEXT)
