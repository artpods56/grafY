"""The GIS family declaration: the plugin, its dependencies, and its artifacts.

This module never imports an operator. Operator modules import ``GIS`` from
here and register their nodes against it; ``plugin.py`` lists those modules in
``with_operators``.
"""

from grafy_core.contracts.artifacts import TEXT_VALUE
from grafy_core.contracts.eval import GeoPointScorer
from grafy_core.contracts.files import GEOJSON_FILE, JSON_FILE, TIFF_FILE
from grafy_core.contracts.metrics import EVAL_ITEM_RESULT
from grafy_core.contracts.table import TABLE_DATA
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.plugins import Plugin
from grafy_core.raster.transforms import VIRTUAL_RASTER
from grafy_core.runtime.artifact_values import inline_model_artifact
from grafy_core.spatial.artifacts import feature_collection_artifact
from grafy_core.spatial.contracts import GeoMapDocument, GeoMapLayer

from grafy_plugin_gis.artifacts import (
    GEO_MAP_DOCUMENT,
    GEO_MAP_LAYER,
    GEO_PLACE_CANDIDATES,
    GEO_POINT,
)
from grafy_plugin_gis.place_contracts import GeoPlaceCandidates, GeoPoint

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

GIS.register(feature_collection_artifact())
GIS.register(inline_model_artifact(GEO_MAP_LAYER, GeoMapLayer))
GIS.register(inline_model_artifact(GEO_MAP_DOCUMENT, GeoMapDocument))
GIS.register(inline_model_artifact(GEO_POINT, GeoPoint))
GIS.register(inline_model_artifact(GEO_PLACE_CANDIDATES, GeoPlaceCandidates))
