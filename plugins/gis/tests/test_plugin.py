from importlib.metadata import requires

from grafy_core.plugins import Plugin, PluginRegistry
from grafy_plugin_gis.plugin import GIS
from grafy_plugin_gis.raster.mask import SHAPELY_RASTER_MASK_COMPILER


def test_manifest_loader_target_preserves_system_identity_and_freezes() -> None:
    registry = PluginRegistry()
    registry.install(GIS)
    registry.freeze()

    assert isinstance(GIS, Plugin)
    assert GIS.raster_mask_compiler is SHAPELY_RASTER_MASK_COMPILER
    assert not GIS.raster_transforms
    assert GIS.slug == "external.gis"
    assert GIS.title == "Maps"
    assert {registration.key for registration in GIS.nodes} == {
        ("gis.features.to_table", 1),
        ("gis.table.to_features", 1),
        ("gis.geojson.parse", 1),
        ("gis.wfs.import", 1),
        ("gis.geonames.lookup", 1),
        ("gis.sgkp.lookup", 1),
        ("gis.spatial_join", 1),
        ("gis.map.vector_layer", 1),
        ("gis.map.raster_layer", 1),
        ("gis.map.raster_mosaic", 1),
        ("gis.map.wms_layer", 1),
        ("gis.map.compose", 1),
        ("gis.map.compose", 2),
        ("gis.raster.mask", 1),
        ("eval.geo_points", 1),
        ("eval.scorer.geo_distance", 1),
    }
    by_id = {registration.key[0]: registration for registration in GIS.nodes}
    assert by_id["eval.scorer.geo_distance"].role == "provider"
    assert by_id["eval.geo_points"].role == "operator"
    assert "grafy-core==0.1.0" in (requires("grafy-plugin-gis") or [])
