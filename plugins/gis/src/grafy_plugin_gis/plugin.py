import grafy_plugin_gis.eval_nodes as eval_nodes
import grafy_plugin_gis.geonames as geonames
import grafy_plugin_gis.legacy_mask as legacy_mask
import grafy_plugin_gis.mask as mask
import grafy_plugin_gis.nodes as nodes
import grafy_plugin_gis.sgkp as sgkp
from grafy_plugin_gis.declaration import GIS

_ = (
    eval_nodes.__name__,
    geonames.__name__,
    legacy_mask.__name__,
    mask.__name__,
    nodes.__name__,
    sgkp.__name__,
)

__all__ = ["GIS"]
