"""Ports read from registered operators, without building a node."""

from typing import Literal

import pytest
from grafy_core.artifacts import ArtifactTypeKey, NodeConfig, NodeInput, NodeOutput
from grafy_core.contracts.artifacts import INTEGER_VALUE, TEXT_VALUE
from grafy_core.kernel.interface import ResolvedPorts
from grafy_core.kernel.registry_ports import RegistryPortResolver
from grafy_core.nodes import (
    ArtifactTypeVariable,
    InputContract,
    InputPortSpec,
    Node,
    NodeExecutionContext,
    OutputContract,
    OutputPortSpec,
    PortShape,
)
from grafy_core.plugins import Plugin, PluginRegistry, PluginRuntimeContext
from grafy_testkit.kernel.builders import make_node

TEXT = TEXT_VALUE.key
INTEGER = INTEGER_VALUE.key


class _Config(NodeConfig):
    pages: Literal["one", "many"] = "many"
    language: str = "en"


class _Input(NodeInput):
    pass


class _Output(NodeOutput):
    pass


class _ReadPages(Node[_Config, _Input, _Output]):
    """Read pages into values of a chosen type."""

    async def run(
        self,
        context: NodeExecutionContext,
        config: _Config,
        inputs: _Input,
        /,
    ) -> _Output:
        raise AssertionError("a port reader never runs a node")


# No annotation derives a ``shape_field``, so these ports are installed by hand.
_ReadPages.input_contract = InputContract(
    model=_Input,
    ports={
        "scan": InputPortSpec(
            name="scan", accepts=TEXT, title="Scan", shape_field="pages"
        ),
        "extra": InputPortSpec(
            name="extra",
            accepts=ArtifactTypeVariable("T"),
            variadic=True,
            instance_plugs=True,
            spare_plugs=True,
            required=False,
        ),
    },
)
_ReadPages.output_contract = OutputContract(
    model=_Output,
    ports={
        "values": OutputPortSpec(
            name="values",
            produces=ArtifactTypeVariable("T"),
            description="One value per page.",
            shape_field="pages",
        )
    },
)


def _refuse_to_build(context: PluginRuntimeContext) -> _ReadPages:
    raise AssertionError("a port reader never builds a node")


@pytest.fixture
def ports() -> RegistryPortResolver:
    plugin = Plugin(slug="reading", title="Reading")
    plugin.node(
        operator_id="reading.pages",
        version=2,
        title="Read pages",
        factory=_refuse_to_build,
    )(_ReadPages)
    registry = PluginRegistry()
    registry.install(plugin)
    return RegistryPortResolver(registry)


def _resolve(
    ports: RegistryPortResolver,
    *,
    config: dict[str, object] | None = None,
    bindings: tuple[tuple[str, str, int], ...] = (),
) -> ResolvedPorts:
    node = make_node(
        "n",
        operator_id="reading.pages",
        operator_version=2,
        config=config,
        bindings=bindings,
    )
    resolved = ports.ports_of(node)
    assert resolved is not None
    return resolved


def test_ports_follow_the_contract_and_leave_config_ports_out(
    ports: RegistryPortResolver,
) -> None:
    resolved = _resolve(ports)

    assert resolved.title == "Read pages"
    assert [port.name for port in resolved.inputs] == ["scan", "extra"]
    assert [port.name for port in resolved.outputs] == ["values"]
    scan, extra = resolved.inputs
    assert (scan.title, scan.artifact_type, scan.required) == ("Scan", TEXT, True)
    assert (extra.variadic, extra.instance_plugs, extra.spare_plugs) == (
        True,
        True,
        True,
    )
    assert resolved.outputs[0].description == "One value per page."


def test_an_unbound_type_variable_is_named_and_not_refused(
    ports: RegistryPortResolver,
) -> None:
    resolved = _resolve(ports)

    for port in (resolved.inputs[1], resolved.outputs[0]):
        assert port.artifact_type is None
        assert port.artifact_type_variable == "T"


def test_a_bound_type_variable_becomes_its_type(ports: RegistryPortResolver) -> None:
    resolved = _resolve(ports, bindings=(("T", INTEGER.id, INTEGER.schema_version),))

    for port in (resolved.inputs[1], resolved.outputs[0]):
        assert port.artifact_type == ArtifactTypeKey(
            id=INTEGER.id, schema_version=INTEGER.schema_version
        )
        assert port.artifact_type_variable is None


@pytest.mark.parametrize(
    ("config", "shape"),
    [
        pytest.param({}, PortShape.MANY, id="config default"),
        pytest.param({"pages": "one"}, PortShape.ONE, id="configured"),
        pytest.param({"pages": "both"}, PortShape.ONE, id="no shape, so declared"),
    ],
)
def test_a_shape_field_resolves_from_the_config(
    ports: RegistryPortResolver,
    config: dict[str, object],
    shape: PortShape,
) -> None:
    resolved = _resolve(ports, config=config)

    for port in (resolved.inputs[0], resolved.outputs[0]):
        assert port.shape is shape
        assert port.accepted_shapes == (shape,)


@pytest.mark.parametrize(
    ("operator_id", "version"), [("reading.gone", 2), ("reading.pages", 1)]
)
def test_an_unknown_operator_or_version_has_no_ports(
    ports: RegistryPortResolver, operator_id: str, version: int
) -> None:
    node = make_node("n", operator_id=operator_id, operator_version=version)

    resolved = ports.ports_of(node)

    assert resolved is None
