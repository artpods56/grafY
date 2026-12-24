"""Tests for splitting large TIFF pages into mapped detection windows."""

from __future__ import annotations

import pytest
from grafy_plugin_map_toponyms.detection.window_grid import WindowGridConfig
from grafy_plugin_map_toponyms.detection.window_types import MAX_READS
from grafy_workbench.implementation_identity import import_closure
from pydantic import ValidationError


@pytest.mark.parametrize("config", [WindowGridConfig])
def test_split_config_rejects_window_exceeding_detector_read_limit(
    config: type[WindowGridConfig],
) -> None:
    with pytest.raises(ValidationError, match=str(MAX_READS)):
        config(tile_width=24_000, tile_height=24_000)


def test_split_window_import_closure_excludes_the_detector_scan() -> None:
    closure = import_closure("grafy_plugin_map_toponyms.detection.split_window")

    assert "grafy_plugin_map_toponyms.detection.window_types" in closure
    assert "grafy_plugin_map_toponyms.detection.tiff_scan" not in closure
