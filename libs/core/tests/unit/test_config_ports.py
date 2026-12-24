"""Config settings an edge or an origin may set, derived from the config model."""

from typing import Literal, final, override

import pytest
from pydantic import BaseModel, Field, SecretStr, StrictBool, StrictFloat, StrictInt

from grafy_core.contracts.artifacts import (
    BOOLEAN_VALUE,
    RASTER_IMAGE,
    INTEGER_VALUE,
    NUMBER_VALUE,
    TEXT_VALUE,
    BooleanValuePayload,
    NumberValuePayload,
)
from grafy_core.artifacts import ArtifactTypeKey, NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ports import (
    config_input_ports,
    config_port_name,
    is_config_port_name,
    parse_config_port_name,
    scalar_artifact_type,
)
from grafy_core.nodes.config_ui import field_ui
from grafy_core.nodes import (
    InputContract,
    InputPortSpec,
    Node,
    NodeExecutionContext,
    PortShape,
)
from grafy_core.plugins import (
    NodeHttpEgressContract,
    NodeHttpEgressInput,
    NodeRegistration,
    NodeSecretInput,
    PluginRegistry,
)
from grafy_workbench.value.plugin import VALUE


class Nested(BaseModel):
    depth: int = 0


class EveryKindConfig(NodeConfig):
    name: str = "a"
    note: str | None = None
    mode: Literal["fast", "slow"] = "fast"
    count: StrictInt = Field(default=1, ge=0, title="Item count")
    scale: StrictFloat = 1.0
    ratio: float | int = 0.5
    enabled: StrictBool = False
    maybe_count: int | None = None
    tags: list[str] = Field(default_factory=list)
    nested: Nested = Field(default_factory=Nested)
    token: SecretStr | None = None
    mixed: str | int = "x"
    hidden_id: str = Field(default="h", json_schema_extra=field_ui(hidden=True))
    auto_id: str = Field(default="i", json_schema_extra=field_ui(auto_id=True))


def _ports(**kwargs: object) -> dict[str, ArtifactTypeKey]:
    return {
        port.config_field: port.accepts
        for port in config_input_ports(EveryKindConfig, **kwargs)  # type: ignore[arg-type]
    }


def test_port_names_live_under_the_config_namespace() -> None:
    assert config_port_name("label") == "config.label"
    assert parse_config_port_name("config.label") == "label"
    assert is_config_port_name("config.label")
    assert not is_config_port_name("label")
    assert parse_config_port_name("label") is None
    assert parse_config_port_name("config.") is None
    with pytest.raises(ValueError):
        config_port_name(" ")


def test_scalar_fields_become_single_value_ports_of_their_type() -> None:
    assert _ports() == {
        "name": TEXT_VALUE.key,
        "note": TEXT_VALUE.key,
        "mode": TEXT_VALUE.key,
        "count": INTEGER_VALUE.key,
        "scale": NUMBER_VALUE.key,
        "ratio": NUMBER_VALUE.key,
        "enabled": BOOLEAN_VALUE.key,
        "maybe_count": INTEGER_VALUE.key,
    }


def test_excluded_fields_stay_typed_in() -> None:
    assert "name" not in _ports(excluded_fields=("name",))


def test_every_config_port_is_optional_single_and_named_for_its_field() -> None:
    ports = {port.config_field: port for port in config_input_ports(EveryKindConfig)}
    count = ports["count"].port
    assert count.name == "config.count"
    assert count.title == "Item count"
    assert ports["scale"].port.title == "Scale"
    for port in ports.values():
        assert port.port.required is False
        assert port.port.shape is PortShape.ONE
        assert port.port.accepted_shapes == (PortShape.ONE,)
        assert port.port.kind == "artifact"
        assert port.port.variadic is False
        assert port.port.instance_plugs is False


@pytest.mark.parametrize(
    ("annotation", "expected"),
    [
        (bool, BOOLEAN_VALUE.key),
        (bool | None, BOOLEAN_VALUE.key),
        (int, INTEGER_VALUE.key),
        (Literal[1, 2], INTEGER_VALUE.key),
        (float, NUMBER_VALUE.key),
        (int | float, NUMBER_VALUE.key),
        (str, TEXT_VALUE.key),
        (Literal["a"] | None, TEXT_VALUE.key),
        (bool | int, None),
        (list[int], None),
        (dict[str, str], None),
        (SecretStr, None),
        (type(None), None),
    ],
)
def test_scalar_artifact_type_never_reads_a_bool_as_an_integer(
    annotation: object, expected: ArtifactTypeKey | None
) -> None:
    assert scalar_artifact_type(annotation) == expected


# A node whose credential, egress origin and port shape each read one setting.
API_KEY = NodeSecretInput(
    name="api_key", title="API key", config_dependencies=("base_url",)
)


class GuardedConfig(NodeConfig):
    base_url: str = "https://example.test"
    endpoint: str = "https://example.test/v1"
    pages: Literal["one", "many"] = "one"
    prompt: str = ""


class GuardedInput(NodeInput):
    pass


class GuardedOutput(NodeOutput):
    pass


@final
class GuardedNode(Node[GuardedConfig, GuardedInput, GuardedOutput]):
    """Read one page."""

    operator_id = "test.guarded"
    operator_version = 1
    plugin_slug = "test.config_ports"
    title = "Guarded"
    description = "Read one page."

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: GuardedConfig,
        inputs: GuardedInput,
        /,
    ) -> GuardedOutput:
        del context, config, inputs
        return GuardedOutput()


# No annotation derives a ``shape_field``, so the port is installed by hand.
GuardedNode.input_contract = InputContract(
    model=GuardedInput,
    ports={
        "page": InputPortSpec(
            name="page", accepts=RASTER_IMAGE.key, shape_field="pages"
        )
    },
)


def test_settings_a_credential_egress_or_shape_reads_are_never_bindable() -> None:
    registration = NodeRegistration(
        node_class=GuardedNode,
        factory=None,
        secret_inputs=(API_KEY,),
        http_egress=NodeHttpEgressContract(
            configured_inputs=(NodeHttpEgressInput(config_field="endpoint"),)
        ),
    )
    assert [port.config_field for port in registration.config_input_ports] == ["prompt"]


def test_value_family_registers_number_and_boolean_scalars() -> None:
    registry = PluginRegistry()
    registry.install(VALUE)
    registry.freeze()
    by_key = {spec.key: spec for spec in registry.artifact_types}
    assert by_key[NUMBER_VALUE.key].materialized_json_type == "number"
    assert by_key[BOOLEAN_VALUE.key].materialized_json_type == "boolean"
    assert by_key[NUMBER_VALUE.key].payload_schema["properties"] == {
        "value": {"title": "Value", "type": "number"}
    }
    assert by_key[BOOLEAN_VALUE.key].payload_schema["properties"] == {
        "value": {"title": "Value", "type": "boolean"}
    }


def test_number_payload_reads_a_whole_number_as_a_float() -> None:
    assert NumberValuePayload.model_validate({"value": 3}).value == 3.0
    with pytest.raises(ValueError):
        NumberValuePayload.model_validate({"value": True})
    with pytest.raises(ValueError):
        NumberValuePayload.model_validate({"value": float("nan")})
    with pytest.raises(ValueError):
        BooleanValuePayload.model_validate({"value": 1})
