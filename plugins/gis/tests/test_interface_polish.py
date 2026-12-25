"""Tests for the non-breaking GIS interface polish (blueprint §2.2)."""

from typing import Any, cast

import pytest
from grafy_core.plugins import NodeCachePolicy, PluginRegistry
from grafy_plugin_gis.features.parse_geojson import ParseGeoJsonNode
from grafy_plugin_gis.features.wfs_import import WfsImportConfig
from grafy_plugin_gis.maps.compose import ComposeMapConfig
from grafy_plugin_gis.maps.layer_config import CommonLayerConfig
from grafy_plugin_gis.maps.raster_layer import RasterLayerConfig
from grafy_plugin_gis.maps.vector_layer import VectorLayerConfig
from grafy_plugin_gis.maps.wms_layer import WmsLayerConfig
from grafy_plugin_gis.plugin import GIS
from pydantic import ValidationError

_WMS_VALID = {
    "url": "https://example.com/wms",
    "layer": "example",
    "bounds": (0.0, 0.0, 1.0, 1.0),
    "attribution": "Example",
}


def _properties(config: type[CommonLayerConfig]) -> dict[str, Any]:
    schema = config.model_json_schema()
    return cast(dict[str, Any], schema["properties"])


def test_layer_configs_carry_human_titles() -> None:
    properties = _properties(CommonLayerConfig)
    for field in ("title", "visible", "opacity", "min_zoom", "max_zoom"):
        assert properties[field]["title"]


def test_layer_configs_default_their_titles() -> None:
    assert VectorLayerConfig().title == "Vector layer"
    assert RasterLayerConfig().title == "Raster layer"
    assert WmsLayerConfig.model_validate(_WMS_VALID).title == "WMS layer"


def test_compose_config_carries_human_titles() -> None:
    properties = cast(
        dict[str, Any], ComposeMapConfig.model_json_schema()["properties"]
    )
    assert properties["basemap"]["title"]
    assert properties["initial_bounds"]["title"]


@pytest.mark.parametrize(
    "bounds",
    [
        (3.0, 0.0, 1.0, 2.0),
        (0.0, -91.0, 1.0, 2.0),
        (0.0, 0.0, float("inf"), 2.0),
        (0.0, 0.0, 1.0, -2.0),
    ],
)
def test_wms_bounds_are_validated(bounds: tuple[float, float, float, float]) -> None:
    with pytest.raises(ValidationError, match="bounds"):
        WmsLayerConfig.model_validate({**_WMS_VALID, "bounds": bounds})


@pytest.mark.parametrize("field", ["layer", "attribution", "style_name"])
def test_wms_text_fields_reject_surrounding_whitespace(field: str) -> None:
    with pytest.raises(ValidationError, match="whitespace"):
        WmsLayerConfig.model_validate({**_WMS_VALID, field: " padded "})


@pytest.mark.parametrize("field", ["version", "format", "style_name"])
def test_wms_option_fields_are_advanced(field: str) -> None:
    properties = _properties(WmsLayerConfig)
    assert properties[field].get("x-grafy-advanced") is True


@pytest.mark.parametrize(
    "field",
    ["sort_by", "page_size", "max_features", "max_page_bytes", "timeout_seconds"],
)
def test_wfs_paging_and_limit_fields_are_advanced(field: str) -> None:
    properties = cast(dict[str, Any], WfsImportConfig.model_json_schema()["properties"])
    assert properties[field].get("x-grafy-advanced") is True


def test_wfs_feature_limit_wording_is_plain() -> None:
    properties = cast(dict[str, Any], WfsImportConfig.model_json_schema()["properties"])
    description = properties["max_features"].get("description", "")
    assert "first-release" not in description


def test_parse_geojson_cache_policy_is_explicit_exact() -> None:
    registry = PluginRegistry()
    registry.install(GIS)
    registration = registry.node_registration("gis.geojson.parse", 1)
    assert registration.cache_policy is NodeCachePolicy.EXACT
    assert registration.node_class is ParseGeoJsonNode


def test_gpkg_read_is_registered_exact_and_listed() -> None:
    registry = PluginRegistry()
    registry.install(GIS)
    registration = registry.node_registration("gis.gpkg.read", 1)
    assert registration.cache_policy is NodeCachePolicy.EXACT
    assert registration.listed is True
