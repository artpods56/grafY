"""The GIS family manifest: the declaration plus its operator modules."""

from grafy_plugin_gis.declaration import GIS as DECLARED
from grafy_plugin_gis.evaluation import geo_distance_scorer, geo_points
from grafy_plugin_gis.features import from_table, parse_geojson, to_table, wfs_import
from grafy_plugin_gis.join import spatial_join
from grafy_plugin_gis.lookup import geonames, sgkp
from grafy_plugin_gis.maps import (
    compose,
    legacy_compose,
    raster_layer,
    raster_mosaic,
    vector_layer,
    wms_layer,
)
from grafy_plugin_gis.raster import mask

GIS = DECLARED.with_operators(
    geo_distance_scorer,
    geo_points,
    geonames,
    mask,
    to_table,
    from_table,
    parse_geojson,
    wfs_import,
    vector_layer,
    raster_layer,
    raster_mosaic,
    wms_layer,
    legacy_compose,
    compose,
    sgkp,
    spatial_join,
)

__all__ = ["GIS"]
