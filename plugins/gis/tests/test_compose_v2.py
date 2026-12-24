"""The variadic map composition and the unlisted v1 it replaces."""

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
from grafy_plugin_gis.artifacts import GEO_FEATURE_COLLECTION, GEO_MAP_LAYER
from grafy_plugin_gis.maps.compose import (
    ComposeMapConfig,
    ComposeMapInput,
    ComposeMapOutput,
)
from grafy_plugin_gis.maps.layer_config import CommonLayerConfig
from grafy_plugin_gis.maps.legacy_compose import (
    ComposeMapConfig as LegacyComposeMapConfig,
)
from grafy_plugin_gis.plugin import GIS
from pydantic import ValidationError

LAYER_TYPES = (GEO_MAP_LAYER, GEO_FEATURE_COLLECTION, TIFF_FILE, VIRTUAL_RASTER)


def artifact_ref(artifact_type: ArtifactTypeSpec) -> ArtifactRef:
    return ArtifactRef.from_key(artifact_id=uuid4(), key=artifact_type.key)


def sequence(
    artifact_type: ArtifactTypeSpec, *refs: ArtifactRef, ordered: bool = True
) -> ArtifactRefSequence:
    return ArtifactRefSequence(
        artifact_type=artifact_type.key.id,
        schema_version=artifact_type.key.schema_version,
        item_refs=list(refs),
        ordered=ordered,
    )


async def compose(
    config: ComposeMapConfig, *entries: ArtifactRef | ArtifactRefSequence
) -> ComposeMapOutput:
    """Run the registered v2 node on what its plugs carry, in plug order."""
    registry = PluginRegistry()
    registry.install(GIS)
    node = registry.node_registration("gis.map.compose", 2).node_class()
    inputs = ComposeMapInput.model_validate(
        {"layers": [entry.model_dump(mode="json") for entry in entries]}
    )
    output = await node.run(
        NodeExecutionContext(workspace_id=uuid4(), node_id="map"), config, inputs
    )
    assert isinstance(output, ComposeMapOutput)
    return output


def test_layers_port_takes_every_drawable_type_through_spare_plugs() -> None:
    port = derive_input_contract(ComposeMapInput).ports["layers"]

    assert {port.accepts, *port.also_accepts} == {spec.key for spec in LAYER_TYPES}
    assert {shape.value for shape in port.accepted_shapes} == {"one", "many"}
    assert port.variadic is True
    assert port.instance_plugs is True
    assert port.spare_plugs is True


def test_only_the_new_version_is_listed() -> None:
    versions = {
        node.key[1]: node.listed
        for node in GIS.nodes
        if node.key[0] == "gis.map.compose"
    }

    assert versions == {1: False, 2: True}


async def test_mixed_inputs_flatten_in_plug_order() -> None:
    sheet = artifact_ref(TIFF_FILE)
    masked = artifact_ref(VIRTUAL_RASTER)
    first = artifact_ref(GEO_MAP_LAYER)
    second = artifact_ref(GEO_MAP_LAYER)
    places = artifact_ref(GEO_FEATURE_COLLECTION)

    output = await compose(
        ComposeMapConfig(basemap="none", initial_bounds=(13.0, 52.0, 14.0, 53.0)),
        sheet,
        masked,
        sequence(GEO_MAP_LAYER, first, second),
        places,
    )

    assert output.map.layers == [sheet, masked, first, second, places]
    assert all(type(ref) is ArtifactRef for ref in output.map.layers)
    assert output.map.basemap == "none"
    assert output.map.initial_bounds == (13.0, 52.0, 14.0, 53.0)


@pytest.mark.parametrize("artifact_type", LAYER_TYPES, ids=lambda spec: spec.key.id)
async def test_every_type_is_accepted_as_a_list(
    artifact_type: ArtifactTypeSpec,
) -> None:
    lower = artifact_ref(artifact_type)
    upper = artifact_ref(artifact_type)

    output = await compose(ComposeMapConfig(), sequence(artifact_type, lower, upper))

    assert output.map.layers == [lower, upper]


async def test_an_artifact_connected_twice_is_refused() -> None:
    places = artifact_ref(GEO_FEATURE_COLLECTION)

    with pytest.raises(UserFacingNodeError, match="connected more than once"):
        await compose(
            ComposeMapConfig(), places, sequence(GEO_FEATURE_COLLECTION, places)
        )


async def test_an_unordered_list_is_refused() -> None:
    layers = sequence(GEO_MAP_LAYER, artifact_ref(GEO_MAP_LAYER), ordered=False)

    with pytest.raises(UserFacingNodeError, match="ordered"):
        await compose(ComposeMapConfig(), layers)


async def test_only_empty_lists_are_refused() -> None:
    with pytest.raises(UserFacingNodeError, match="at least one layer"):
        await compose(ComposeMapConfig(), sequence(GEO_MAP_LAYER))


async def test_no_connection_is_refused() -> None:
    with pytest.raises(ValidationError, match="at least 1 item"):
        await compose(ComposeMapConfig())


@pytest.mark.parametrize("config", [ComposeMapConfig, LegacyComposeMapConfig])
@pytest.mark.parametrize(
    "bounds", [(3, 0, 1, 2), (0, -91, 1, 2), (0, 1, float("inf"), 2)]
)
def test_compose_rejects_invalid_initial_bounds(
    config: type[ComposeMapConfig] | type[LegacyComposeMapConfig],
    bounds: tuple[float, float, float, float],
) -> None:
    with pytest.raises(ValidationError, match="initial_bounds"):
        config(initial_bounds=bounds)


def test_layer_rejects_inverted_zoom_range() -> None:
    with pytest.raises(ValidationError, match="min_zoom.*max_zoom"):
        CommonLayerConfig(title="Places", min_zoom=10, max_zoom=9)
