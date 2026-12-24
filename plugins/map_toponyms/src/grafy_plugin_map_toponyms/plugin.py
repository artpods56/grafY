from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS as DECLARED
from grafy_plugin_map_toponyms.evaluation import (
    obb_iou_scorer,
    cyrillic_place_scorer,
    tiff_regions,
    tiff_ocr,
)
from grafy_plugin_map_toponyms.places import georeference
from grafy_plugin_map_toponyms.regions import jev_filter, prepare_labels
from grafy_plugin_map_toponyms.recognition import filter_readings
from grafy_plugin_map_toponyms.places import places_table, collect_places, match_places
from grafy_plugin_map_toponyms.region_postprocess import node
from grafy_plugin_map_toponyms.detection import legacy_windows
from grafy_plugin_map_toponyms.recognition import recognize
from grafy_plugin_map_toponyms import transliteration
from grafy_plugin_map_toponyms.detection import detect_window, split_window

MAP_TOPONYMS = DECLARED.with_operators(
    obb_iou_scorer,
    cyrillic_place_scorer,
    tiff_regions,
    tiff_ocr,
    georeference,
    jev_filter,
    prepare_labels,
    filter_readings,
    places_table,
    collect_places,
    match_places,
    node,
    legacy_windows,
    recognize,
    transliteration,
    detect_window,
    split_window,
)

__all__ = ["MAP_TOPONYMS"]
