"""Raster mosaics built from TIFFs and virtual rasters."""

from uuid import uuid4

import pytest
from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeSpec
from grafy_core.contracts.files import TIFF_FILE
from grafy_core.nodes import (
    NodeExecutionContext,
    UserFacingNodeError,
    derive_input_contract,
)
from grafy_core.plugins import PluginRegistry
from grafy_core.raster.transforms import VIRTUAL_RASTER
from grafy_core.spatial.contracts import GeoRasterMosaicSource
from grafy_plugin_gis.maps.layer_config import MapLayerOutput
from grafy_plugin_gis.maps.raster_mosaic import RasterMosaicConfig, RasterMosaicInput
from grafy_plugin_gis.plugin import GIS


def artifact_ref(artifact_type: ArtifactTypeSpec) -> ArtifactRef:
    return ArtifactRef.from_key(artifact_id=uuid4(), key=artifact_type.key)


async def mosaic(*entries: ArtifactRef | ArtifactRefSequence) -> MapLayerOutput:
    """Run the registered node on what its plugs carry, in plug order."""
    registry = PluginRegistry()
    registry.install(GIS)
    node = registry.node_registration("gis.map.raster_mosaic", 1).node_class()
    inputs = RasterMosaicInput.model_validate(
        {"rasters": [entry.model_dump(mode="json") for entry in entries]}
    )
    output = await node.run(
        NodeExecutionContext(workspace_id=uuid4(), node_id="mosaic"),
        RasterMosaicConfig(),
        inputs,
    )
    assert isinstance(output, MapLayerOutput)
    return output


def test_rasters_port_takes_virtual_rasters_and_keeps_its_plugs() -> None:
    port = derive_input_contract(RasterMosaicInput).ports["rasters"]

    assert port.accepts == TIFF_FILE.key
    assert port.also_accepts == (VIRTUAL_RASTER.key,)
    assert port.variadic is True
    assert port.instance_plugs is True
    assert port.spare_plugs is False


async def test_tiffs_and_virtual_rasters_stack_in_plug_order() -> None:
    sheet = artifact_ref(TIFF_FILE)
    masked = artifact_ref(VIRTUAL_RASTER)
    first = artifact_ref(VIRTUAL_RASTER)
    second = artifact_ref(VIRTUAL_RASTER)

    output = await mosaic(
        sheet,
        masked,
        ArtifactRefSequence.from_key(key=VIRTUAL_RASTER.key, item_refs=[first, second]),
    )

    source = output.layer.source
    assert isinstance(source, GeoRasterMosaicSource)
    assert source.artifacts == [sheet, masked, first, second]
    assert all(type(ref) is ArtifactRef for ref in source.artifacts)


async def test_a_virtual_raster_connected_twice_is_refused() -> None:
    masked = artifact_ref(VIRTUAL_RASTER)

    with pytest.raises(UserFacingNodeError, match="connected more than once"):
        await mosaic(masked, masked)
