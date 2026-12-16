from grafy_plugin_map_toponyms import (
    eval_nodes,
    georeference,
    jev_filter,
    label_nodes,
    label_studio,
    place_matching,
    region_postprocess,
    text_regions,
    tiff_recognition,
    transliteration,
    window_preprocess,
)
from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS

# Importing the node modules registers their operators.
_ = (
    eval_nodes,
    georeference,
    jev_filter,
    label_nodes,
    label_studio,
    place_matching,
    region_postprocess,
    text_regions,
    tiff_recognition,
    transliteration,
    window_preprocess,
)

__all__ = ["MAP_TOPONYMS"]
