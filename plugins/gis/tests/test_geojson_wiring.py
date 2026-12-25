"""Regression tests: file.geojson@1 wires directly into the GIS map ports.

The run engine resolves a connection from a GeoJSON file card to a port that
accepts ``geo.feature_collection@1`` through the canonical conversion
``builtin.file.geojson_to_feature_collection@1``. These tests pin the three
facts that make that wiring work.
"""

from grafy_core.artifacts.conversion_types import ArtifactConversionKey
from grafy_core.artifacts.conversions import CANONICAL_ARTIFACT_CONVERSIONS_BY_KEY
from grafy_core.contracts.files import GEOJSON_FILE
from grafy_core.nodes import derive_input_contract
from grafy_core.spatial.artifacts import GEO_FEATURE_COLLECTION
from grafy_plugin_gis.maps.compose import ComposeMapInput
from grafy_plugin_gis.maps.vector_layer import VectorLayerInput

GEOJSON_TO_FEATURES = ArtifactConversionKey(
    id="builtin.file.geojson_to_feature_collection", version=1
)


def test_geojson_file_converts_canonically_to_a_feature_collection() -> None:
    conversion = CANONICAL_ARTIFACT_CONVERSIONS_BY_KEY[GEOJSON_TO_FEATURES]
    assert conversion.source.spec.key == GEOJSON_FILE.key
    assert conversion.target.spec.key == GEO_FEATURE_COLLECTION.key


def test_vector_layer_features_port_accepts_the_conversion_target() -> None:
    port = derive_input_contract(VectorLayerInput).ports["features"]
    assert GEO_FEATURE_COLLECTION.key in port.accepted_types


def test_compose_layers_port_accepts_the_conversion_target() -> None:
    port = derive_input_contract(ComposeMapInput).ports["layers"]
    assert GEO_FEATURE_COLLECTION.key in port.accepted_types
