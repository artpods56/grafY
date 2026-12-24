"""The catalog names every setting a connection can set, apart from the inputs."""

from grafy_api.bootstrap.families import build_application_registry
from grafy_api.features.catalog.schemas import NodeSpecResponse
from grafy_core.plugins import PluginRegistry
from grafy_workbench.value.plugin import VALUE


def _integer_spec() -> NodeSpecResponse:
    registry = PluginRegistry()
    registry.install(VALUE)
    registry.freeze()
    return NodeSpecResponse.from_registration(
        registry.node_registration("value.integer", 1),
        pack_slugs=(),
        catalog_visible=True,
    )


def test_config_input_ports_are_listed_beside_the_inputs() -> None:
    spec = _integer_spec()

    assert spec.inputs == []
    dumped = [port.model_dump(mode="json") for port in spec.config_input_ports]
    assert dumped == [
        {
            "name": "config.value",
            "title": "Value",
            "description": "Integer emitted by the node.",
            "direction": "input",
            "kind": "artifact",
            "artifact_type": {"id": "scalar.integer", "schema_version": 1},
            "artifact_type_variable": None,
            "also_accepts": [],
            "service_contracts": [],
            "service_features": [],
            "requires_service_feature": None,
            "requires_input": None,
            "review": None,
            "exclusive_group": None,
            "shape": "one",
            "accepted_shapes": ["one"],
            "instance_plugs": False,
            "variadic": False,
            "required": False,
            "shape_field": None,
            "agent_default": "hidden",
            "config_field": "value",
        }
    ]


def test_an_ordinary_input_carries_no_config_field() -> None:
    registry = PluginRegistry()
    registry.install(VALUE)
    registry.freeze()
    spec = NodeSpecResponse.from_registration(
        registry.node_registration("value.apply_correction", 1),
        pack_slugs=(),
        catalog_visible=True,
    )

    assert spec.inputs
    assert all(port.config_field is None for port in spec.inputs)
    # A hidden setting (the stored correction) is never offered as a connection.
    assert spec.config_input_ports == []


def test_catalog_identifies_operators_with_http_egress() -> None:
    registry = build_application_registry()
    spec = NodeSpecResponse.from_registration(
        registry.node_registration("gis.geonames.lookup", 1),
        pack_slugs=(),
        catalog_visible=True,
    )
    assert spec.has_http_egress
    assert not _integer_spec().has_http_egress
