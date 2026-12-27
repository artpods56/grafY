"""Instance ports from authoring through one runtime invocation."""

from pathlib import Path
from typing import ClassVar, override
from uuid import uuid4

import pytest
from pydantic import AliasChoices, AliasPath, Field, ValidationError

from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    ArtifactTypeKey,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.artifacts.declared_values import declared_value_type, note_declaration
from grafy_core.contracts.artifacts import INTEGER_VALUE, TEXT_VALUE
from grafy_core.nodes import (
    DynamicPortDeclaration,
    DynamicPortManifest,
    Node,
    NodeContractError,
    NodeContractResolutionError,
    NodeExecutionContext,
    PortShape,
    derive_input_contract,
    derive_output_contract,
    resolve_node_contracts,
)
from grafy_core.nodes.dynamic_ports import dynamic_model, read_dynamic_ports
from grafy_core.plugins import Plugin
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.execution import NodeRuntime
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.invocation import (
    InvocationMode,
    NodeInvocation,
    ResolvedNodeContractView,
    effective_output_shape,
)
from grafy_core.runtime.materialization import (
    InputMaterializer,
    MaterializationError,
    MaterializationProvenance,
)
from grafy_core.runtime.persistence import (
    ArtifactWriteContext,
    OutputPersister,
    PersistedNodeOutput,
)
from grafy_storage import LocalFileObjectStore
from grafy_workbench.text.nodes import TEXT

KEY = {"id": TEXT_VALUE.key.id, "schema_version": 1}
ITEM = {"name": "item", "artifact_type": KEY}


class Config(NodeConfig):
    ports: DynamicPortManifest | None = None


class Inputs(NodeInput):
    prefix: str | None = None


class Outputs(NodeOutput):
    summary: str | None = None


class Echo(Node[Config, Inputs, Outputs]):
    """Echo one dynamic port and record what the operator received."""

    operator_id: ClassVar[str] = "test.dynamic"
    operator_version: ClassVar[int] = 1
    dynamic_ports_config_field = "ports"

    def __init__(self) -> None:
        self.received: object = None

    @override
    async def run(
        self, context: NodeExecutionContext, config: Config, inputs: Inputs, /
    ) -> Outputs:
        self.received = getattr(inputs, "item")
        contracts = resolve_node_contracts(self, {}, config.model_dump(mode="json"))
        return contracts.output_contract.model.model_validate({"result": self.received})


class EchoRefs(Echo):
    dynamic_ports_preserve_refs = True


@pytest.mark.parametrize(
    "name",
    [
        "",
        " ",
        " item",
        "item ",
        "\x85item",
        "item\x85",
        "\ufeffitem",
        "item\ufeff",
        "a@b",
        "config.ports",
        "x" * 256,
        3,
    ],
)
def test_invalid_port_names_are_refused(name: object) -> None:
    raw = {**ITEM, "name": name}

    with pytest.raises(ValidationError):
        DynamicPortDeclaration.model_validate(raw)


@pytest.mark.parametrize(
    "key",
    [
        {"id": "", "schema_version": 1},
        {"id": " x", "schema_version": 1},
        {"id": "x ", "schema_version": 1},
        {"id": "\x85x", "schema_version": 1},
        {"id": "x\x85", "schema_version": 1},
        {"id": "\ufeffx", "schema_version": 1},
        {"id": "x\ufeff", "schema_version": 1},
        {"id": "x" * 256, "schema_version": 1},
        {"id": 8, "schema_version": 1},
        {"id": "x", "schema_version": 0},
        {"id": "x", "schema_version": 2**53},
        {"id": "x", "schema_version": True},
        {"id": "x", "schema_version": 1.0},
        {"id": "x", "schema_version": "1"},
        {"id": "x", "schema_version": 1, "other": 1},
        {"id": "x"},
        ArtifactTypeKey("x", True),
        "scalar.text",
    ],
)
def test_invalid_keys_are_refused_before_coercion(key: object) -> None:
    raw = {**ITEM, "artifact_type": key}

    with pytest.raises(ValidationError):
        DynamicPortDeclaration.model_validate(raw)


def test_largest_safe_schema_version_is_valid() -> None:
    key = ArtifactTypeKey("x", 2**53 - 1)

    declaration = DynamicPortDeclaration(name="item", artifact_type=key)

    assert declaration.artifact_type == key


@pytest.mark.parametrize("direction", ["inputs", "outputs"])
def test_strict_resolution_limits_each_direction_to_256_ports(direction: str) -> None:
    ports = [{**ITEM, "name": f"p{i}"} for i in range(257)]

    with pytest.raises(NodeContractResolutionError, match=f"{direction}.*256"):
        resolve_node_contracts(Echo(), {}, {"ports": {direction: ports}})


def test_lenient_reader_counts_only_valid_unique_ports_toward_each_limit() -> None:
    ports = [{**ITEM, "name": f"p{i}"} for i in range(257)]
    raw = {"inputs": [None, ports[0], *ports], "outputs": ports}

    manifest = read_dynamic_ports(raw, set(), set())

    expected = [f"p{i}" for i in range(256)]
    assert [port.name for port in manifest.inputs] == expected
    assert [port.name for port in manifest.outputs] == expected


@pytest.mark.parametrize(
    "manifest",
    [
        "ports",
        {"extra": []},
        {"inputs": "item"},
        {"outputs": [None]},
        {"inputs": [{**ITEM, "required": 1}]},
        {"outputs": [{**ITEM, "shape": "both"}]},
        {"inputs": [{**ITEM, "title": False}]},
        {"outputs": [{**ITEM, "description": 1}]},
        {"inputs": [{**ITEM, "extra": 1}]},
        {"inputs": [ITEM, ITEM]},
        {"outputs": [ITEM, ITEM]},
        {"inputs": [{**ITEM, "name": "prefix"}]},
        {"outputs": [{**ITEM, "name": "summary"}]},
    ],
)
def test_strict_resolution_rejects_bad_manifests(manifest: object) -> None:
    node = Echo()

    with pytest.raises(NodeContractResolutionError, match="(?i)dynamic"):
        resolve_node_contracts(node, {}, {"ports": manifest})


@pytest.mark.parametrize("config", [{}, {"ports": None}, {"ports": {}}])
def test_empty_manifest_keeps_the_static_models(config: dict[str, object]) -> None:
    node = Echo()

    resolved = resolve_node_contracts(node, {}, config)

    assert resolved.input_contract.model is Inputs
    assert resolved.output_contract.model is Outputs


def test_dynamic_ports_keep_static_fields_and_allow_the_same_name_in_both_directions() -> (
    None
):
    config = {"ports": {"inputs": [ITEM], "outputs": [ITEM]}}

    resolved = resolve_node_contracts(Echo(), {}, config)

    assert list(resolved.input_contract.ports) == ["prefix", "item"]
    assert list(resolved.output_contract.ports) == ["summary", "item"]
    assert resolved.output_contract.ports["item"].value_type is str
    assert resolved.input_contract.ports["item"].value_types == (str,)
    assert resolved.input_contract.model.model_fields["prefix"].default is None
    assert resolved.output_contract.model.model_fields["summary"].default is None
    assert list(Inputs.model_fields) == ["prefix"]
    assert list(Outputs.model_fields) == ["summary"]
    with pytest.raises(ValidationError, match="extra_forbidden"):
        resolved.input_contract.model.model_validate({"item": "ok", "unknown": 1})


@pytest.mark.parametrize(
    "value", [None, 42, [], {"inputs": "item", "outputs": (ITEM,)}]
)
def test_lenient_reader_ignores_non_list_directions(value: object) -> None:
    manifest = read_dynamic_ports(value, set(), set())

    assert manifest == DynamicPortManifest()


def test_lenient_reader_keeps_first_valid_entry_per_direction() -> None:
    raw = {
        "inputs": [None, {**ITEM, "required": "yes"}, ITEM, {**ITEM, "title": "lost"}],
        "outputs": [ITEM, {**ITEM, "name": "other"}],
        "extra": True,
    }

    manifest = read_dynamic_ports(raw, set(), {"item"})

    assert [port.name for port in manifest.inputs] == ["item"]
    assert manifest.inputs[0].title is None
    assert [port.name for port in manifest.outputs] == ["other"]


def test_model_cache_reuses_equivalent_manifests_and_separates_ref_inputs() -> None:
    config = {"ports": {"inputs": [ITEM], "outputs": [ITEM]}}
    explicit = {**ITEM, "shape": "one", "required": True}
    equivalent = {"ports": {"inputs": [explicit], "outputs": [explicit]}}

    first = resolve_node_contracts(Echo(), {}, config)
    second = resolve_node_contracts(Echo(), {}, equivalent)
    refs = resolve_node_contracts(EchoRefs(), {}, config)

    assert first.input_contract.model is second.input_contract.model
    assert first.output_contract.model is second.output_contract.model
    assert refs.input_contract.model is not first.input_contract.model
    assert refs.input_contract.model.model_fields["item"].annotation is ArtifactRef
    assert dynamic_model.cache_info().maxsize == 256


def test_unknown_then_ambiguous_value_types_use_refs_without_stale_models() -> None:
    class First:
        pass

    class Second:
        pass

    key = ArtifactTypeKey("test.dynamic.multiple", 1)
    config = {"ports": {"inputs": [{**ITEM, "artifact_type": key}]}}

    unknown = resolve_node_contracts(Echo(), {}, config)

    assert unknown.input_contract.ports["item"].preserves_ref_container

    note_declaration(First, key)
    note_declaration(First, key)
    unique = resolve_node_contracts(Echo(), {}, config)

    assert unique.input_contract.model.model_fields["item"].annotation is First

    note_declaration(Second, key)
    ambiguous = resolve_node_contracts(Echo(), {}, config)

    assert declared_value_type(key) is None
    assert ambiguous.input_contract.model.model_fields["item"].annotation is ArtifactRef


def test_registration_requires_an_existing_manifest_field() -> None:
    class MissingField(Echo):
        """Declares a missing setting."""

        dynamic_ports_config_field = "absent"

    plugin = Plugin(slug="missing", title="Missing")

    with pytest.raises(NodeContractError, match="absent"):
        plugin.node(operator_id="missing.field", version=1, title="Missing")(
            MissingField
        )


class _ExtraInput(Inputs):
    metadata: object = None


class _ExtraOutput(Outputs):
    metadata: object = None


class _AliasedInput(Inputs):
    query: str = Field(alias="prompt")


class _ValidationAlias(Inputs):
    query: str = Field(validation_alias=AliasChoices("query", AliasPath("data", "q")))


class _SerializationAlias(Outputs):
    result: str = Field(serialization_alias="serialized")


@pytest.mark.parametrize(
    ("inputs", "outputs", "error"),
    [
        (_ExtraInput, Outputs, "input.*non-port field 'metadata'"),
        (Inputs, _ExtraOutput, "output.*non-port field 'metadata'"),
        (_AliasedInput, Outputs, "input.*'query'.*alias"),
        (_ValidationAlias, Outputs, "input.*'query'.*alias"),
        (Inputs, _SerializationAlias, "output.*'result'.*alias"),
    ],
)
def test_dynamic_registration_requires_catalog_visible_model_fields(
    inputs: type[Inputs], outputs: type[Outputs], error: str
) -> None:
    class Invalid(Echo):
        """Declare a model the catalog cannot fully describe."""

    Invalid.input_contract = derive_input_contract(inputs)
    Invalid.output_contract = derive_output_contract(outputs)
    plugin = Plugin(slug="test", title="Test")

    with pytest.raises(NodeContractError, match=error):
        plugin.node(operator_id="test.invalid", version=1, title="Invalid")(Invalid)

    assert plugin.nodes == ()


@pytest.mark.parametrize("node_type", [Echo, EchoRefs])
@pytest.mark.parametrize("shape", [PortShape.ONE, PortShape.MANY])
@pytest.mark.parametrize("index", [None, 2])
async def test_runtime_round_trips_values_or_preserves_refs(
    tmp_path: Path, node_type: type[Echo], shape: PortShape, index: int | None
) -> None:
    values = ArtifactValues(
        TEXT.artifacts,
        uow=InMemoryUnitOfWork(),
        storage=LocalFileObjectStore(tmp_path / "objects"),
        bucket="artifacts",
        storage_backend="local",
    )
    runtime = NodeRuntime(
        materializer=InputMaterializer(values), persister=OutputPersister(values)
    )
    context = NodeExecutionContext(
        workspace_id=uuid4(), node_id="echo", invocation_index=index
    )
    write = ArtifactWriteContext(
        node_context=context, provenance=MaterializationProvenance(refs_by_input={})
    )
    refs = [await values.write(TEXT_VALUE.key, text, write) for text in ("one", "two")]
    source = (
        refs[0]
        if shape is PortShape.ONE
        else ArtifactRefSequence.from_key(key=TEXT_VALUE.key, item_refs=refs)
    )
    node = node_type()
    item = {**ITEM, "shape": shape.value}
    optional = {**ITEM, "name": "extra", "required": False}
    config: dict[str, object] = {
        "ports": {
            "inputs": [item, optional],
            "outputs": [{**item, "name": "result"}, optional],
        }
    }

    result = await runtime.run_node(node, context, {"item": source}, config)

    assert isinstance(result, PersistedNodeOutput)
    assert list(result.values) == ["result"]
    output = result.values["result"]
    if node.dynamic_ports_preserve_refs:
        assert node.received is source
        assert output == source
    else:
        assert node.received == ("one" if shape is PortShape.ONE else ["one", "two"])
        assert isinstance(output, ArtifactRef | ArtifactRefSequence)
        written = [output] if isinstance(output, ArtifactRef) else output.item_refs
        stored = [await values.resolve(ref, context.workspace_id) for ref in written]
        assert stored == (["one"] if shape is PortShape.ONE else ["one", "two"])


async def test_materializer_requires_the_configured_input() -> None:
    contract = resolve_node_contracts(Echo(), {}, {"ports": {"inputs": [ITEM]}})

    with pytest.raises(MaterializationError, match="item.*required"):
        await InputMaterializer().materialize(contract.input_contract, {}, uuid4())


async def test_runtime_accepts_recreated_output_model_after_cache_eviction() -> None:
    class EvictingEcho(EchoRefs):
        @override
        async def run(
            self, context: NodeExecutionContext, config: Config, inputs: Inputs, /
        ) -> Outputs:
            for index in range(257):
                port = {**ITEM, "name": f"other{index}"}
                resolve_node_contracts(self, {}, {"ports": {"outputs": [port]}})
            return await super().run(context, config, inputs)

    runtime = NodeRuntime(materializer=InputMaterializer(), persister=OutputPersister())
    node = EvictingEcho()
    context = NodeExecutionContext(workspace_id=uuid4(), node_id="echo")
    ref = ArtifactRef.from_key(artifact_id=uuid4(), key=TEXT_VALUE.key)
    config: dict[str, object] = {
        "ports": {"inputs": [ITEM], "outputs": [{**ITEM, "name": "result"}]}
    }

    result = await runtime.run_node(node, context, {"item": ref}, config)

    assert isinstance(result, PersistedNodeOutput)
    assert result.values == {"result": ref}


async def test_persister_revalidates_recreated_aliased_output_by_graph_name() -> None:
    node = EchoRefs()
    config = {"ports": {"outputs": [{**ITEM, "name": "_result"}]}}
    contract = resolve_node_contracts(node, {}, config).output_contract
    dynamic_model.cache_clear()
    recreated = resolve_node_contracts(node, {}, config).output_contract
    ref = ArtifactRef.from_key(artifact_id=uuid4(), key=TEXT_VALUE.key)
    output = recreated.model.model_validate({"_result": ref})

    result = await OutputPersister().persist(
        contract,
        NodeExecutionContext(workspace_id=uuid4()),
        output,
        MaterializationProvenance(refs_by_input={}),
    )

    assert recreated.model is not contract.model
    assert isinstance(result, PersistedNodeOutput)
    assert result.values == {"_result": ref}


@pytest.mark.parametrize("other_name", ["dynamic_0", "_other"])
def test_generated_field_name_cannot_substitute_for_another_graph_port(
    other_name: str,
) -> None:
    node = EchoRefs()
    expected = {"ports": {"outputs": [{**ITEM, "name": "_result"}]}}
    other = {"ports": {"outputs": [{**ITEM, "name": other_name}]}}
    contract = resolve_node_contracts(node, {}, expected).output_contract
    other_contract = resolve_node_contracts(node, {}, other).output_contract
    ref = ArtifactRef.from_key(artifact_id=uuid4(), key=TEXT_VALUE.key)
    output = other_contract.model.model_validate({other_name: ref})

    with pytest.raises(ValidationError):
        contract.validate_output(output)


@pytest.mark.parametrize("name", ["__base__", "model_dump", "_private", "result"])
async def test_graph_names_survive_output_validation_and_map_widening(
    name: str,
) -> None:
    node = Echo()
    config = {"ports": {"inputs": [ITEM], "outputs": [{**ITEM, "name": name}]}}
    contracts = resolve_node_contracts(node, {}, config)
    ref = ArtifactRef.from_key(artifact_id=uuid4(), key=TEXT_VALUE.key)
    view = ResolvedNodeContractView.of(node.operator_id, contracts)
    invocation = NodeInvocation(mode=InvocationMode.MAP, map_inputs=("item",))

    shape = effective_output_shape(view, invocation, name)
    result = await OutputPersister().persist(
        contracts.output_contract,
        NodeExecutionContext(workspace_id=uuid4()),
        {name: ref},
        MaterializationProvenance(refs_by_input={}),
    )

    assert shape is PortShape.MANY
    assert isinstance(result, PersistedNodeOutput)
    assert result.values == {name: ref}


@pytest.mark.parametrize(
    "shape,key", [("one", INTEGER_VALUE.key), ("many", TEXT_VALUE.key)]
)
async def test_output_refs_still_require_the_declared_type_and_shape(
    shape: str, key: ArtifactTypeKey
) -> None:
    config = {"ports": {"outputs": [{**ITEM, "shape": shape}]}}
    contract = resolve_node_contracts(Echo(), {}, config)
    ref = ArtifactRef.from_key(artifact_id=uuid4(), key=key)

    with pytest.raises(RuntimeError, match="item.*expected"):
        await OutputPersister().persist(
            contract.output_contract,
            NodeExecutionContext(workspace_id=uuid4()),
            {"item": ref},
            MaterializationProvenance(refs_by_input={}),
        )
