"""The node computation runner: one instance, computed from stored upstream results.

The operators are the workbench's own -- ``schema.builder`` and ``value.integer``,
with their real artifact declarations over an in-memory unit of work -- and
the instances come from the kernel's own expansion of a Project document, so what
the runner is handed is what the scheduler will hand it: one ``ExpandedInstance``,
the fingerprint to store under, and the fingerprint of each instance it reads
from. The one operator the suite adds is ``test.echo_text``, because the workbench
has no operator that consumes a text value.
"""

import asyncio
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import final, override
from uuid import UUID

import pytest
from grafy_api.features.runs._engine.node_execution import NodeExecutionService
from grafy_api.features.runs.errors import NodeComputationError
from grafy_api.features.runs.node_runner import NodeComputationRunnerFactory
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.preview_stream import NodePreviewHub, ProjectNodePreview
from grafy_api.realtime.protocol import InstanceStateEntry
from grafy_api.realtime.run_events import ProjectNodeProgress
from grafy_core.artifacts import (
    ArtifactObject,
    ArtifactRef,
    ArtifactRefSequence,
    ArtifactTypeKey,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.artifacts.conversions import (
    INTEGER_TO_TEXT,
    PNG_FILE_TO_RASTER,
    TEXT_FILE_TO_TEXT,
)
from grafy_core.artifacts.documents import (
    FILE_ARTIFACTS,
    RASTER_IMAGE_ARTIFACT,
    PngFile,
    RasterImage,
    TxtFile,
)
from grafy_core.contracts.artifacts import INTEGER_VALUE, RASTER_IMAGE, TEXT_VALUE
from grafy_core.contracts.files import PNG_FILE, TXT_FILE
from grafy_core.contracts.schema import JSON_SCHEMA
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import (
    CanvasEdge,
    CanvasNode,
    CanvasOrigin,
    GraphArtifactTypeBinding,
    GraphConversion,
    GraphInputPlug,
    GraphPoint,
    GraphProjection,
)
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.kernel.expansion import expand_canvas
from grafy_core.kernel.instances import ExpandedGraph, InstanceKey
from grafy_core.kernel.memory_results import InMemoryResultStore
from grafy_core.kernel.project import (
    CALL_NODE_KIND,
    CanvasDocument,
)
from grafy_core.kernel.registry_ports import RegistryPortResolver
from grafy_core.kernel.scheduler import ComputationRequest, ComputationRunner
from grafy_core.nodes import (
    DynamicPortManifest,
    Node,
    NodeExecutionContext,
    RefSequence,
    resolve_node_contracts,
)
from grafy_core.plugins import (
    NodeSecretInput,
    Plugin,
    PluginRegistry,
    PluginRuntimeContext,
)
from grafy_core.ports.node_secrets import (
    NodeSecretUnavailableError,
    ResolvedNodeSecret,
)
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.execution import NodeRunError, NodeRuntime
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import (
    InputMaterializer,
    MaterializationProvenance,
)
from grafy_core.runtime.persistence import (
    ArtifactWriteContext,
    OutputPersister,
)
from grafy_storage import LocalFileObjectStore
from grafy_testkit.kernel.builders import in_graph, make_graph
from grafy_workbench.schema.plugin import SCHEMAS
from grafy_workbench.schema.values import JsonSchemaText
from grafy_workbench.sequence.plugin import SEQUENCES
from grafy_workbench.text.plugin import TEXT
from grafy_workbench.value.plugin import VALUE
from PIL import Image
from pydantic import Field, SecretStr, StrictStr

WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000941")
PROJECT_ID = UUID("00000000-0000-0000-0000-000000000942")
PROJECT_KEY = str(PROJECT_ID)
GRAPH_ID = "main"

#: The context each ``test.echo_text`` run was handed, in run order.
ECHO_RUNS: list[NodeExecutionContext] = []
#: The node and the key each ``test.read_secret`` run resolved, in run order.
SECRET_RUNS: list[tuple[str | None, str]] = []
JOINED: list[list[str]] = []
RASTER_HANDLES: list[RasterImage] = []
RASTER_SEQUENCES: list[RefSequence[RasterImage]] = []


ECHO = Plugin(slug="test.runs", title="Runner fixtures")
ECHO.register_artifact_type_dependency(TEXT_VALUE)
ECHO.register_artifact_type_dependency(RASTER_IMAGE)


class DynamicConfig(NodeConfig):
    ports: DynamicPortManifest


@ECHO.node(operator_id="test.dynamic", version=1, title="Dynamic text")
class DynamicText(Node[DynamicConfig, NodeInput, NodeOutput]):
    """Uppercase the supplied text or pass through an existing reference."""

    dynamic_ports_config_field = "ports"

    @override
    async def run(
        self, context: NodeExecutionContext, config: DynamicConfig, inputs: NodeInput, /
    ) -> NodeOutput:
        value: object = getattr(inputs, "source")
        if isinstance(value, str):
            value = value.upper()
        contracts = resolve_node_contracts(self, {}, config.model_dump(mode="json"))
        return contracts.output_contract.model.model_validate({"result": value})


@ECHO.node(operator_id="test.dynamic_refs", version=1, title="Dynamic refs")
class DynamicRefs(DynamicText):
    """Pass through the stored reference for the configured input."""

    dynamic_ports_preserve_refs = True


class EchoConfig(NodeConfig):
    prefix: StrictStr = Field(default="", description="Text put before the input.")


class EchoInput(NodeInput):
    text: str


class EchoOutput(NodeOutput):
    text: str


@ECHO.node(operator_id="test.echo_text", version=1, title="Echo text")
@final
class EchoTextNode(Node[EchoConfig, EchoInput, EchoOutput]):
    """Returns its input with a prefix, recording the context it ran with."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: EchoConfig,
        inputs: EchoInput,
        /,
    ) -> EchoOutput:
        ECHO_RUNS.append(context)
        return EchoOutput(text=f"{config.prefix}{inputs.text}")


#: A key declared against the origin it belongs to, so a saved base URL moves it.
API_KEY = NodeSecretInput(
    name="api_key",
    title="API key",
    config_dependencies=("base_url",),
)


class SecretConfig(NodeConfig):
    base_url: StrictStr = Field(
        default="https://api.example.test",
        description="Origin the key belongs to.",
    )


class SecretInput(NodeInput):
    pass


class SecretOutput(NodeOutput):
    text: str


@ECHO.node(
    operator_id="test.read_secret",
    version=1,
    title="Read secret",
    secret_inputs=(API_KEY,),
    required_capabilities=(PluginRuntimeCapability.NODE_SECRETS,),
)
@final
class ReadSecretNode(Node[SecretConfig, SecretInput, SecretOutput]):
    """Reads its own API key off its execution context and returns it as text."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: SecretConfig,
        inputs: SecretInput,
        /,
    ) -> SecretOutput:
        del config, inputs
        api_key = await context.secrets.require(API_KEY.name)
        SECRET_RUNS.append((context.node_id, api_key.get_secret_value()))
        return SecretOutput(text=api_key.get_secret_value())


class EachSecretInput(NodeInput):
    text: str


@ECHO.node(
    operator_id="test.read_secret_each",
    version=1,
    title="Read secret per item",
    secret_inputs=(API_KEY,),
    required_capabilities=(PluginRuntimeCapability.NODE_SECRETS,),
)
@final
class ReadSecretEachNode(Node[SecretConfig, EachSecretInput, SecretOutput]):
    """Reads its API key once per item, so a mapped run can lack it."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: SecretConfig,
        inputs: EachSecretInput,
        /,
    ) -> SecretOutput:
        del config
        api_key = await context.secrets.require(API_KEY.name)
        return SecretOutput(text=f"{inputs.text}:{api_key.get_secret_value()}")


class NoteConfig(NodeConfig):
    pass


class NoteInput(NodeInput):
    note: str | None = None


class NoteOutput(NodeOutput):
    text: str


@ECHO.node(operator_id="test.read_note", version=1, title="Read note")
@final
class ReadNoteNode(Node[NoteConfig, NoteInput, NoteOutput]):
    """Says whether its optional note arrived."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: NoteConfig,
        inputs: NoteInput,
        /,
    ) -> NoteOutput:
        del context, config
        return NoteOutput(text="no note" if inputs.note is None else inputs.note)


class RecordingNodeSecrets:
    """A secret store holding one key per node, looked up by where the node sits."""

    def __init__(self, keys: Mapping[str, str] | None = None) -> None:
        self.keys: dict[str, str] = dict(keys or {})
        self.lookups: list[dict[str, object]] = []

    async def resolve_secret(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
        actor_user_id: UUID | None = None,
    ) -> SecretStr:
        self.lookups.append(
            {
                "workspace_id": workspace_id,
                "project_id": project_id,
                "graph_id": graph_id,
                "node_id": node_id,
                "name": name,
                "dependencies": dict(dependencies),
            }
        )
        key = self.keys.get(str(node_id))
        if key is None:
            raise NodeSecretUnavailableError("Required node secret is not configured")
        return SecretStr(key)

    async def resolve_secret_with_config(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
        actor_user_id: UUID | None = None,
    ) -> ResolvedNodeSecret:
        value = await self.resolve_secret(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            name=name,
            dependencies=dependencies,
            actor_user_id=actor_user_id,
        )
        return ResolvedNodeSecret(value=value)

    async def cache_revision(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
    ) -> str:
        del workspace_id, project_id, graph_id, node_id, name, dependencies
        return "revision"


class JoinConfig(NodeConfig):
    pass


class JoinInput(NodeInput):
    items: list[str]


class JoinOutput(NodeOutput):
    text: str


@ECHO.node(operator_id="test.join_text", version=1, title="Join text")
@final
class JoinTextNode(Node[JoinConfig, JoinInput, JoinOutput]):
    """Joins each sequence item with a bar, in the order the sequence carries."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: JoinConfig,
        inputs: JoinInput,
        /,
    ) -> JoinOutput:
        del context, config
        JOINED.append(list(inputs.items))
        return JoinOutput(text="|".join(inputs.items))


class RasterConfig(NodeConfig):
    pass


class RasterInput(NodeInput):
    image: RasterImage


class RasterOutput(NodeOutput):
    text: str


@ECHO.node(operator_id="test.take_raster", version=1, title="Take raster")
@final
class TakeRasterNode(Node[RasterConfig, RasterInput, RasterOutput]):
    """Records the raster handle a value port receives."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: RasterConfig,
        inputs: RasterInput,
        /,
    ) -> RasterOutput:
        del context, config
        RASTER_HANDLES.append(inputs.image)
        return RasterOutput(text="handle")


class RasterSequenceInput(NodeInput):
    images: RefSequence[RasterImage]


@ECHO.node(operator_id="test.take_rasters", version=1, title="Take rasters")
@final
class TakeRastersNode(Node[RasterConfig, RasterSequenceInput, RasterOutput]):
    """Records the stored sequence a ref-sequence port receives."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: RasterConfig,
        inputs: RasterSequenceInput,
        /,
    ) -> RasterOutput:
        del context, config
        RASTER_SEQUENCES.append(inputs.images)
        return RasterOutput(text="images")


@dataclass
class Harness:
    """One project's runner, wired with the workbench's artifact declarations."""

    unit_of_work: InMemoryUnitOfWork
    store: InMemoryResultStore
    values: ArtifactValues
    runner: ComputationRunner
    object_root: Path
    secrets: RecordingNodeSecrets
    ports: RegistryPortResolver
    #: The same runner built with ``map_item_memo`` off.
    runner_without_memo: ComputationRunner | None = None

    def stored_object_count(self) -> int:
        root = self.object_root
        if not root.exists():
            return 0
        return sum(
            1 for path in root.rglob("*") if path.is_file() and ".tmp-" not in path.name
        )

    async def write(self, artifact_type: ArtifactTypeKey, value: object) -> ArtifactRef:
        context = ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=WORKSPACE_ID,
                project_id=PROJECT_ID,
                node_id="seed",
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        )
        return await self.values.write(artifact_type, value, context)

    async def write_sequence(
        self,
        artifact_type: ArtifactTypeKey,
        values: Sequence[object],
    ) -> ArtifactRefSequence:
        refs = [await self.write(artifact_type, value) for value in values]
        return ArtifactRefSequence.from_key(key=artifact_type, item_refs=refs)

    async def store_result(
        self,
        fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
    ) -> None:
        """Record what an upstream instance produced, as the scheduler would."""

        _ = await self.store.put_result(fingerprint, dict(outputs))

    async def text_of(self, ref: ArtifactRef) -> str:
        async with self.unit_of_work as uow:
            artifact = await uow.artifacts.get(WORKSPACE_ID, ref.artifact_id)
        assert artifact is not None
        payload = artifact.inline_payload
        assert isinstance(payload, dict)
        value = payload["value"]
        assert isinstance(value, str)
        return value

    async def artifacts_of(self, key: ArtifactTypeKey) -> list[ArtifactObject]:
        async with self.unit_of_work as uow:
            return await uow.artifacts.list_by_type(WORKSPACE_ID, key)

    async def compute_node(
        self,
        graph: ExpandedGraph,
        node_id: str,
        upstream: Mapping[str, str] | None = None,
        *,
        map_base_fingerprint: str | None = None,
        runner: ComputationRunner | None = None,
    ) -> Mapping[str, ArtifactOutputValue]:
        """Compute one instance, reading each named feeder's result from the store."""

        keys = {key.node_id: key for key in graph.instances}
        if node_id not in keys:
            raise AssertionError(f"Expanded graph has no node {node_id!r}")
        instance = graph.instances[keys[node_id]]
        fingerprints: dict[InstanceKey, str] = {
            keys[feeder]: fingerprint
            for feeder, fingerprint in (upstream or {}).items()
        }
        return await (runner or self.runner)(
            ComputationRequest(
                fingerprint=f"fingerprint-{node_id}",
                instance=instance,
                upstream_fingerprints=fingerprints,
                map_base_fingerprint=map_base_fingerprint,
            )
        )


def _node(
    node_id: str,
    operator_id: str,
    *,
    version: int = 1,
    config: Mapping[str, object] | None = None,
    plugs: Sequence[tuple[str, str]] = (),
    bindings: Sequence[tuple[str, ArtifactTypeKey]] = (),
) -> CanvasNode:
    return CanvasNode(
        kind="builtin",
        id=node_id,
        operator_id=operator_id,
        operator_version=version,
        config=dict(config or {}),
        position=GraphPoint(x=0, y=0),
        input_plugs=tuple(
            GraphInputPlug(id=plug_id, port=port) for plug_id, port in plugs
        ),
        artifact_type_bindings=tuple(
            GraphArtifactTypeBinding(variable=variable, artifact_type=artifact_type)
            for variable, artifact_type in bindings
        ),
    )


def _edge(
    from_node: str,
    from_port: str,
    to_node: str,
    to_port: str,
    *,
    edge_id: str | None = None,
    to_plug: str | None = None,
    collection_mode: str = "direct",
    projection: Sequence[str] | None = None,
    conversions: Sequence[tuple[str, int]] = (),
) -> CanvasEdge:
    return CanvasEdge(
        id=edge_id or f"{from_node}-{to_node}",
        from_node=from_node,
        from_port=from_port,
        to_node=to_node,
        to_port=to_port,
        to_plug=to_plug,
        collection_mode=collection_mode,  # type: ignore[arg-type]
        projection=(
            None if projection is None else GraphProjection(path=tuple(projection))
        ),
        conversion_path=tuple(
            GraphConversion(id=conversion_id, version=version)
            for conversion_id, version in conversions
        ),
    )


def _origin(
    to_node: str,
    to_port: str,
    value: ArtifactRef | ArtifactRefSequence,
    *,
    origin_id: str | None = None,
    collection_mode: str = "direct",
    conversions: Sequence[tuple[str, int]] = (),
) -> CanvasOrigin:
    return CanvasOrigin(
        id=origin_id or f"origin-{to_node}",
        to_node=to_node,
        to_port=to_port,
        value=value,
        collection_mode=collection_mode,  # type: ignore[arg-type]
        conversion_path=tuple(
            GraphConversion(id=conversion_id, version=version)
            for conversion_id, version in conversions
        ),
    )


def _expand(
    *nodes: CanvasNode,
    edges: Sequence[CanvasEdge] = (),
    origins: Sequence[CanvasOrigin] = (),
) -> ExpandedGraph:
    canvas = CanvasDocument(
        graphs=(make_graph(GRAPH_ID),),
        nodes=in_graph(GRAPH_ID, *nodes),
        edges=tuple(edges),
        origins=tuple(origins),
    )
    return expand_canvas(canvas, project_id=PROJECT_KEY)


def _expand_call(
    ports: RegistryPortResolver,
    *template: CanvasNode,
    template_edges: Sequence[CanvasEdge] = (),
    origins: Sequence[CanvasOrigin] = (),
) -> ExpandedGraph:
    """``main`` placing the call node ``place`` of a Graph made of ``template``."""
    place = CanvasNode(
        kind=CALL_NODE_KIND,
        id="place",
        operator_id="template",
        operator_version=1,
        position=GraphPoint(x=0, y=0),
    )
    canvas = CanvasDocument(
        graphs=(make_graph(GRAPH_ID), make_graph("template")),
        nodes=(*in_graph(GRAPH_ID, place), *in_graph("template", *template)),
        edges=tuple(template_edges),
        origins=tuple(origins),
    )
    return expand_canvas(canvas, project_id=PROJECT_KEY, ports=ports)


def _field(field_id: str, name: str, kind: str) -> dict[str, object]:
    return {"id": field_id, "name": name, "kind": kind}


@pytest.fixture(autouse=True)
def clear_echo_runs() -> None:
    ECHO_RUNS.clear()
    SECRET_RUNS.clear()
    JOINED.clear()
    RASTER_HANDLES.clear()
    RASTER_SEQUENCES.clear()


@pytest.fixture
def harness(tmp_path: Path) -> Harness:
    uow = InMemoryUnitOfWork()
    object_root = tmp_path / "objects"
    storage = LocalFileObjectStore(object_root)
    registry = PluginRegistry()
    for family in (VALUE, TEXT, SCHEMAS, SEQUENCES, ECHO):
        registry.install(family)
    registry.freeze()
    secrets = RecordingNodeSecrets()
    values = ArtifactValues(
        (*registry.artifacts, *FILE_ARTIFACTS, RASTER_IMAGE_ARTIFACT),
        uow=uow,
        storage=storage,
        bucket="artifacts",
        storage_backend="local",
    )
    runtime_context = PluginRuntimeContext(
        workspace=tmp_path,
        storage=storage,
        uow=uow,
        bucket="artifacts",
        values=values,
    )
    runtime = NodeRuntime(
        materializer=InputMaterializer(values),
        persister=OutputPersister(values),
    )
    factory = NodeComputationRunnerFactory(
        registry=registry,
        runtime=runtime,
        node_secrets=secrets,
        values=values,
        max_map_concurrency=2,
        plugin_context=runtime_context,
        map_item_memo=True,
    )
    store = InMemoryResultStore()
    without_memo = NodeComputationRunnerFactory(
        registry=registry,
        runtime=runtime,
        node_secrets=secrets,
        values=values,
        max_map_concurrency=2,
        plugin_context=runtime_context,
        map_item_memo=False,
    )
    return Harness(
        unit_of_work=uow,
        store=store,
        values=values,
        object_root=object_root,
        secrets=secrets,
        ports=RegistryPortResolver(registry),
        runner=factory.for_project(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            store=store,
        ),
        runner_without_memo=without_memo.for_project(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            store=store,
        ),
    )


async def test_computes_a_node_from_the_result_its_upstream_stored(
    harness: Harness,
) -> None:
    """A child schema reaches its parent through the store, not through memory."""

    graph = _expand(
        _node(
            "child",
            "schema.builder",
            config={"fields": [_field("amount", "Amount", "integer")]},
        ),
        _node(
            "parent",
            "schema.builder",
            config={"fields": [_field("line", "Line", "schema")]},
            plugs=(("line", "schemas"),),
        ),
        edges=(_edge("child", "json_schema", "parent", "schemas", to_plug="line"),),
    )

    child_outputs = await harness.compute_node(graph, "child")
    child_ref = child_outputs["json_schema"]
    assert isinstance(child_ref, ArtifactRef)
    await harness.store_result("child", child_outputs)

    parent_outputs = await harness.compute_node(graph, "parent", {"child": "child"})
    parent_ref = parent_outputs["json_schema"]
    assert isinstance(parent_ref, ArtifactRef)
    assert parent_ref.key() == JSON_SCHEMA.key
    parent_schema = await harness.text_of(parent_ref)

    assert parent_schema == (
        '{"type":"object","properties":{"Line":{"type":"object","properties":'
        '{"Amount":{"type":"integer"}},"additionalProperties":false}},'
        '"additionalProperties":false}'
    )
    # The child ran once: the parent read its stored output rather than re-running it.
    assert len([item for item in await harness.artifacts_of(JSON_SCHEMA.key)]) == 2


async def test_collect_ignores_the_spare_plug_nothing_feeds(harness: Harness) -> None:
    """The canvas keeps an empty plug on a collection for its next member."""

    first = await harness.write(
        JSON_SCHEMA.key, JsonSchemaText(value='{"type":"object"}')
    )
    second = await harness.write(
        JSON_SCHEMA.key,
        JsonSchemaText(value='{"type":"object","properties":{}}'),
    )
    graph = _expand(
        _node("first", "schema.builder", config={"fields": []}),
        _node("second", "schema.builder", config={"fields": []}),
        _node(
            "collect",
            "sequence.collect",
            plugs=(("one", "items"), ("two", "items"), ("spare", "items")),
            bindings=(("T", JSON_SCHEMA.key),),
        ),
        edges=(
            _edge("first", "json_schema", "collect", "items", to_plug="one"),
            _edge("second", "json_schema", "collect", "items", to_plug="two"),
        ),
    )
    await harness.store_result("first", {"json_schema": first})
    await harness.store_result("second", {"json_schema": second})

    outputs = await harness.compute_node(
        graph, "collect", {"first": "first", "second": "second"}
    )

    sequence = outputs["items"]
    assert isinstance(sequence, ArtifactRefSequence)
    assert [ref.artifact_id for ref in sequence.item_refs] == [
        first.artifact_id,
        second.artifact_id,
    ]


async def test_collect_with_only_a_spare_plug_has_no_input(harness: Harness) -> None:
    graph = _expand(
        _node(
            "collect",
            "sequence.collect",
            plugs=(("spare", "items"),),
            bindings=(("T", JSON_SCHEMA.key),),
        ),
    )

    with pytest.raises(
        NodeComputationError, match=r"required input 'items' has no"
    ) as failure:
        await harness.compute_node(graph, "collect")

    assert failure.value.code == "missing_input"
    assert failure.value.detail == {"port": "items"}


async def test_a_plug_that_keeps_no_spares_must_be_fed(harness: Harness) -> None:
    """A schema field's plug is not a spare: leaving it empty is an error."""

    graph = _expand(
        _node(
            "parent",
            "schema.builder",
            config={"fields": [_field("line", "Line", "schema")]},
            plugs=(("line", "schemas"),),
        ),
    )

    with pytest.raises(
        NodeComputationError,
        match="Each slot needs exactly one connection",
    ) as failure:
        await harness.compute_node(graph, "parent")

    # The node's own sentence, which a client shows as it is.
    assert failure.value.code == "step_reported"
    assert failure.value.detail == {"message": str(failure.value)}


async def test_applies_the_projection_an_edge_declares(harness: Harness) -> None:
    """An edge projected at ``value`` delivers that field as a text artifact."""

    schema_text = '{"type":"object","properties":{},"required":[]}'
    child_ref = await harness.write(JSON_SCHEMA.key, JsonSchemaText(value=schema_text))
    graph = _expand(
        _node("child", "schema.builder", config={"fields": []}),
        _node("echo", "test.echo_text", config={"prefix": "projected: "}),
        edges=(_edge("child", "json_schema", "echo", "text", projection=("value",)),),
    )
    await harness.store_result("child", {"json_schema": child_ref})

    outputs = await harness.compute_node(graph, "echo", {"child": "child"})
    echo_ref = outputs["text"]
    assert isinstance(echo_ref, ArtifactRef)
    assert echo_ref.key() == TEXT_VALUE.key
    assert await harness.text_of(echo_ref) == f"projected: {schema_text}"

    text_rows = await harness.artifacts_of(TEXT_VALUE.key)
    assert [artifact.id for artifact in text_rows] == [echo_ref.artifact_id]
    assert text_rows[0].metadata["provenance"] == {
        "text": [
            {
                "artifact_id": str(child_ref.artifact_id),
                "artifact_type": child_ref.artifact_type,
                "schema_version": child_ref.schema_version,
                "projection_path": ["value"],
            }
        ]
    }


async def test_applies_the_conversion_path_an_edge_declares(harness: Harness) -> None:
    graph = _expand(
        _node("number", "value.integer", config={"value": 41}),
        _node("echo", "test.echo_text", config={"prefix": "got "}),
        edges=(
            _edge(
                "number",
                "value",
                "echo",
                "text",
                conversions=[(INTEGER_TO_TEXT.id, INTEGER_TO_TEXT.version)],
            ),
        ),
    )
    number_ref = await harness.write(INTEGER_VALUE.key, 41)
    await harness.store_result("number", {"value": number_ref})

    outputs = await harness.compute_node(graph, "echo", {"number": "number"})
    echo_ref = outputs["text"]
    assert isinstance(echo_ref, ArtifactRef)
    assert await harness.text_of(echo_ref) == "got 41"
    assert await harness.values.resolve(echo_ref, WORKSPACE_ID) == "got 41"

    text_rows = await harness.artifacts_of(TEXT_VALUE.key)
    assert [artifact.id for artifact in text_rows] == [echo_ref.artifact_id]
    assert text_rows[0].metadata["provenance"] == {
        "text": [
            {
                "artifact_id": str(number_ref.artifact_id),
                "artifact_type": number_ref.artifact_type,
                "schema_version": number_ref.schema_version,
                "conversion_keys": [
                    {"id": INTEGER_TO_TEXT.id, "version": INTEGER_TO_TEXT.version}
                ],
            }
        ]
    }


async def test_an_optional_input_left_open_through_a_call_takes_its_default(
    harness: Harness,
) -> None:
    graph = _expand_call(harness.ports, _node("read", "test.read_note"))

    outputs = await harness.compute_node(graph, "read")

    ref = outputs["text"]
    assert isinstance(ref, ArtifactRef)
    assert await harness.text_of(ref) == "no note"


async def test_a_required_input_nothing_wires_through_a_call_fails_the_inner_node(
    harness: Harness,
) -> None:
    graph = _expand_call(harness.ports, _node("echo", "test.echo_text"))

    with pytest.raises(NodeComputationError) as failure:
        await harness.compute_node(graph, "echo")

    assert failure.value.code == "missing_input"
    assert failure.value.detail == {"port": "text"}


async def test_a_list_mapped_onto_a_one_step_call_maps_that_step(
    harness: Harness,
) -> None:
    sequence = await harness.write_sequence(TEXT_VALUE.key, ["first", "second"])
    graph = _expand_call(
        harness.ports,
        _node("echo", "test.echo_text", config={"prefix": "* "}),
        origins=(_origin("place", "text", sequence, collection_mode="map"),),
    )

    outputs = await harness.compute_node(graph, "echo")

    mapped = outputs["text"]
    assert isinstance(mapped, ArtifactRefSequence)
    items = [await harness.text_of(ref) for ref in mapped.item_refs]
    assert items == ["* first", "* second"]


async def test_a_list_mapped_onto_a_two_step_call_fails_at_the_second_step(
    harness: Harness,
) -> None:
    """Only the step that owns the port is mapped; the next one gets the list."""
    sequence = await harness.write_sequence(TEXT_VALUE.key, ["first", "second"])
    graph = _expand_call(
        harness.ports,
        _node("echo", "test.echo_text"),
        _node("again", "test.echo_text"),
        template_edges=(_edge("echo", "text", "again", "text"),),
        origins=(_origin("place", "text", sequence, collection_mode="map"),),
    )
    await harness.store_result("echo", await harness.compute_node(graph, "echo"))

    with pytest.raises(
        NodeComputationError, match="incompatible shapes: source is 'many'"
    ):
        await harness.compute_node(graph, "again", {"echo": "echo"})


async def test_map_runs_the_node_once_per_item(harness: Harness) -> None:
    sequence = await harness.write_sequence(
        TEXT_VALUE.key, ["first", "second", "third"]
    )
    graph = _expand(
        _node("echo", "test.echo_text", config={"prefix": "* "}),
        origins=(_origin("echo", "text", sequence, collection_mode="map"),),
    )

    outputs = await harness.compute_node(graph, "echo")
    mapped = outputs["text"]
    assert isinstance(mapped, ArtifactRefSequence)
    assert ArtifactTypeKey(mapped.artifact_type, mapped.schema_version) == (
        TEXT_VALUE.key
    )
    assert len(mapped.item_refs) == 3
    items = [await harness.text_of(ref) for ref in mapped.item_refs]
    assert items == ["* first", "* second", "* third"]

    assert [context.invocation_index for context in ECHO_RUNS] == [0, 1, 2]
    assert [context.invocation_path for context in ECHO_RUNS] == [(0,), (1,), (2,)]
    for context in ECHO_RUNS:
        assert context.workspace_id is WORKSPACE_ID
        assert context.project_id is PROJECT_ID
        assert context.graph_id == GRAPH_ID
        assert context.node_id == "echo"
        assert context.call_path == ()
        assert context.fingerprint == "fingerprint-echo"


async def test_a_mapped_step_remembers_its_items_under_the_base_it_was_given(
    harness: Harness,
) -> None:
    sequence = await harness.write_sequence(TEXT_VALUE.key, ["first", "second"])
    graph = _expand(
        _node("echo", "test.echo_text", config={"prefix": "* "}),
        origins=(_origin("echo", "text", sequence, collection_mode="map"),),
    )
    first = await harness.compute_node(graph, "echo", map_base_fingerprint="b" * 64)
    ECHO_RUNS.clear()

    again = await harness.compute_node(graph, "echo", map_base_fingerprint="b" * 64)

    assert ECHO_RUNS == []
    assert again == first


async def test_with_the_item_memo_off_a_mapped_step_reads_every_item_again(
    harness: Harness,
) -> None:
    sequence = await harness.write_sequence(TEXT_VALUE.key, ["first", "second"])
    graph = _expand(
        _node("echo", "test.echo_text", config={"prefix": "* "}),
        origins=(_origin("echo", "text", sequence, collection_mode="map"),),
    )
    without_memo = harness.runner_without_memo
    assert without_memo is not None
    await harness.compute_node(graph, "echo", map_base_fingerprint="b" * 64)
    ECHO_RUNS.clear()

    await harness.compute_node(
        graph,
        "echo",
        map_base_fingerprint="b" * 64,
        runner=without_memo,
    )
    assert len(ECHO_RUNS) == 2
    ECHO_RUNS.clear()

    # Nothing the memo-less runner did was remembered either.
    await harness.compute_node(
        graph,
        "echo",
        map_base_fingerprint="c" * 64,
        runner=without_memo,
    )
    await harness.compute_node(graph, "echo", map_base_fingerprint="c" * 64)
    assert len(ECHO_RUNS) == 4


async def test_a_map_connection_must_carry_a_sequence(harness: Harness) -> None:
    single = await harness.write(TEXT_VALUE.key, "one")
    graph = _expand(
        _node("echo", "test.echo_text", config={"prefix": ""}),
        origins=(_origin("echo", "text", single, collection_mode="map"),),
    )

    with pytest.raises(NodeComputationError, match="collection mode 'map'"):
        await harness.compute_node(graph, "echo")


async def test_a_slot_with_no_connection_raises_without_naming_an_id(
    harness: Harness,
) -> None:
    graph = _expand(
        _node(
            "parent",
            "schema.builder",
            config={"fields": [_field("line", "Line", "schema")]},
            plugs=(("line", "schemas"),),
        ),
    )

    with pytest.raises(
        NodeComputationError,
        match="Each slot needs exactly one connection",
    ) as failure:
        await harness.compute_node(graph, "parent")

    assert "line" not in str(failure.value)


async def test_an_operator_this_build_does_not_register_raises(
    harness: Harness,
) -> None:
    graph = _expand(_node("ghost", "ghost.thing", version=7))

    with pytest.raises(
        NodeComputationError,
        match=r"unavailable operator ghost\.thing@7",
    ):
        await harness.compute_node(graph, "ghost")


async def test_a_missing_upstream_result_raises(harness: Harness) -> None:
    graph = _expand(
        _node("child", "schema.builder", config={"fields": []}),
        _node(
            "parent",
            "schema.builder",
            config={"fields": [_field("line", "Line", "schema")]},
            plugs=(("line", "schemas"),),
        ),
        edges=(_edge("child", "json_schema", "parent", "schemas", to_plug="line"),),
    )

    with pytest.raises(
        NodeComputationError,
        match=r"under fingerprint absent, which the result store does not hold",
    ):
        await harness.compute_node(graph, "parent", {"child": "absent"})


async def test_a_value_of_a_type_the_input_rejects_raises(harness: Harness) -> None:
    number_ref = await harness.write(INTEGER_VALUE.key, 1)
    graph = _expand(
        _node("number", "value.integer", config={"value": 1}),
        _node("echo", "test.echo_text", config={"prefix": ""}),
        edges=(_edge("number", "value", "echo", "text"),),
    )
    await harness.store_result("number", {"value": number_ref})

    with pytest.raises(
        NodeComputationError,
        match=r"delivers scalar.integer@1 to node 'echo' input 'text', which accepts "
        r"scalar.text@1",
    ):
        await harness.compute_node(graph, "echo", {"number": "number"})


async def test_a_failing_operator_raises(harness: Harness) -> None:
    """The node runs, its operator refuses, and the failure travels up."""

    child_ref = await harness.write(
        JSON_SCHEMA.key,
        JsonSchemaText(value='{"type":"object","properties":{},"required":[]}'),
    )
    graph = _expand(
        _node("child", "schema.builder", config={"fields": []}),
        _node(
            "parent",
            "schema.builder",
            config={"fields": [_field("name", "Name", "string")]},
            plugs=(("nested", "schemas"),),
        ),
        edges=(_edge("child", "json_schema", "parent", "schemas", to_plug="nested"),),
    )
    await harness.store_result("child", {"json_schema": child_ref})

    with pytest.raises(
        NodeRunError,
        match=r"Node 'parent' operator schema.builder@1 failed",
    ):
        await harness.compute_node(graph, "parent", {"child": "child"})


async def test_a_runner_with_no_plugin_context_computes_operators_that_need_none(
    tmp_path: Path,
) -> None:
    """The composition seam is complete without a plugin runtime context.

    An operator that needs no runtime services is built from its own class, so a
    caller that wires the runner with the registry, the node runtime, the
    artifact declarations and the unit of work gets a working computation.
    """

    uow = InMemoryUnitOfWork()
    object_root = tmp_path / "objects"
    storage = LocalFileObjectStore(object_root)
    registry = PluginRegistry()
    for family in (VALUE, TEXT, ECHO):
        registry.install(family)
    registry.freeze()
    values = ArtifactValues(
        registry.artifacts,
        uow=uow,
        storage=storage,
        bucket="artifacts",
        storage_backend="local",
    )
    secrets = RecordingNodeSecrets()
    factory = NodeComputationRunnerFactory(
        registry=registry,
        runtime=NodeRuntime(
            materializer=InputMaterializer(values), persister=OutputPersister(values)
        ),
        node_secrets=secrets,
        values=values,
        max_map_concurrency=2,
        plugin_context=None,
        map_item_memo=True,
    )
    store = InMemoryResultStore()
    harness = Harness(
        unit_of_work=uow,
        store=store,
        values=values,
        object_root=object_root,
        secrets=secrets,
        ports=RegistryPortResolver(registry),
        runner=factory.for_project(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            store=store,
        ),
    )
    number_ref = await harness.write(INTEGER_VALUE.key, 7)
    graph = _expand(
        _node("number", "value.integer", config={"value": 7}),
        _node("echo", "test.echo_text", config={"prefix": "seven: "}),
        edges=(
            _edge(
                "number",
                "value",
                "echo",
                "text",
                conversions=[(INTEGER_TO_TEXT.id, INTEGER_TO_TEXT.version)],
            ),
        ),
    )
    await harness.store_result("number", {"value": number_ref})

    outputs = await harness.compute_node(graph, "echo", {"number": "number"})

    echo_ref = outputs["text"]
    assert isinstance(echo_ref, ArtifactRef)
    assert await harness.text_of(echo_ref) == "seven: 7"


def _png_bytes() -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (2, 2), (10, 20, 30)).save(buffer, format="PNG")
    return buffer.getvalue()


async def test_a_text_file_becomes_the_decoded_string_without_a_new_row(
    harness: Harness,
) -> None:
    payload = b"hello\n"
    source = await harness.write(
        TXT_FILE.key,
        TxtFile.from_content(
            payload,
            content_type="text/plain",
            filename="note.txt",
        ),
    )
    graph = _expand(
        _node("echo", "test.echo_text", config={"prefix": ""}),
        origins=(
            _origin(
                "echo",
                "text",
                source,
                conversions=[(TEXT_FILE_TO_TEXT.id, TEXT_FILE_TO_TEXT.version)],
            ),
        ),
    )

    outputs = await harness.compute_node(graph, "echo")

    echo_ref = outputs["text"]
    assert isinstance(echo_ref, ArtifactRef)
    assert await harness.text_of(echo_ref) == "hello\n"
    assert [artifact.id for artifact in await harness.artifacts_of(TEXT_VALUE.key)] == [
        echo_ref.artifact_id
    ]
    assert [artifact.id for artifact in await harness.artifacts_of(TXT_FILE.key)] == [
        source.artifact_id
    ]


async def test_a_png_becomes_a_raster_handle_without_a_new_row(
    harness: Harness,
) -> None:
    payload = _png_bytes()
    source = await harness.write(
        PNG_FILE.key,
        PngFile.from_content(payload, content_type="image/png", filename="dot.png"),
    )
    stored_before = harness.stored_object_count()
    graph = _expand(
        _node("take", "test.take_raster"),
        origins=(
            _origin(
                "take",
                "image",
                source,
                conversions=[(PNG_FILE_TO_RASTER.id, PNG_FILE_TO_RASTER.version)],
            ),
        ),
    )

    await harness.compute_node(graph, "take")

    assert len(RASTER_HANDLES) == 1
    handle = RASTER_HANDLES[0]
    assert handle.filename == "dot.png"
    assert await handle.read(max_bytes=1024 * 1024) == payload
    assert await harness.artifacts_of(RASTER_IMAGE.key) == []
    assert harness.stored_object_count() == stored_before


async def test_a_png_into_a_raster_sequence_still_writes_one_artifact(
    harness: Harness,
) -> None:
    payload = _png_bytes()
    source = await harness.write(
        PNG_FILE.key,
        PngFile.from_content(payload, content_type="image/png", filename="dot.png"),
    )
    sequence = ArtifactRefSequence.from_key(key=PNG_FILE.key, item_refs=[source])
    graph = _expand(
        _node("take", "test.take_rasters"),
        origins=(
            _origin(
                "take",
                "images",
                sequence,
                conversions=[(PNG_FILE_TO_RASTER.id, PNG_FILE_TO_RASTER.version)],
            ),
        ),
    )

    outputs = await harness.compute_node(graph, "take")

    assert len(RASTER_SEQUENCES) == 1
    seen = RASTER_SEQUENCES[0]
    assert len(seen.item_refs) == 1
    written = seen.item_refs[0]
    assert written.key() == RASTER_IMAGE.key
    loaded = await harness.values.resolve(written, WORKSPACE_ID)
    assert isinstance(loaded, RasterImage)
    assert await loaded.read(max_bytes=1024 * 1024) == payload
    raster_rows = await harness.artifacts_of(RASTER_IMAGE.key)
    assert [artifact.id for artifact in raster_rows] == [written.artifact_id]

    echo_ref = outputs["text"]
    assert isinstance(echo_ref, ArtifactRef)
    text_rows = await harness.artifacts_of(TEXT_VALUE.key)
    assert text_rows[0].metadata["provenance"] == {
        "images": [
            {
                "artifact_id": str(source.artifact_id),
                "artifact_type": source.artifact_type,
                "schema_version": source.schema_version,
                "conversion_keys": [
                    {
                        "id": PNG_FILE_TO_RASTER.id,
                        "version": PNG_FILE_TO_RASTER.version,
                    }
                ],
            }
        ]
    }
    assert echo_ref.artifact_id != written.artifact_id


async def test_a_sequence_conversion_yields_one_value_per_item_in_order(
    harness: Harness,
) -> None:
    sequence = await harness.write_sequence(INTEGER_VALUE.key, [2, 3, 5])
    graph = _expand(
        _node("join", "test.join_text"),
        origins=(
            _origin(
                "join",
                "items",
                sequence,
                conversions=[(INTEGER_TO_TEXT.id, INTEGER_TO_TEXT.version)],
            ),
        ),
    )

    outputs = await harness.compute_node(graph, "join")

    assert JOINED == [["2", "3", "5"]]
    echo_ref = outputs["text"]
    assert isinstance(echo_ref, ArtifactRef)
    assert await harness.text_of(echo_ref) == "2|3|5"
    assert [artifact.id for artifact in await harness.artifacts_of(TEXT_VALUE.key)] == [
        echo_ref.artifact_id
    ]


async def test_map_runs_each_item_on_its_converted_value(harness: Harness) -> None:
    sequence = await harness.write_sequence(INTEGER_VALUE.key, [2, 3])
    graph = _expand(
        _node("echo", "test.echo_text", config={"prefix": "n "}),
        origins=(
            _origin(
                "echo",
                "text",
                sequence,
                collection_mode="map",
                conversions=[(INTEGER_TO_TEXT.id, INTEGER_TO_TEXT.version)],
            ),
        ),
    )

    outputs = await harness.compute_node(graph, "echo")

    mapped = outputs["text"]
    assert isinstance(mapped, ArtifactRefSequence)
    items = [await harness.text_of(ref) for ref in mapped.item_refs]
    assert items == ["n 2", "n 3"]
    text_ids = {artifact.id for artifact in await harness.artifacts_of(TEXT_VALUE.key)}
    assert text_ids == {ref.artifact_id for ref in mapped.item_refs}


async def test_each_node_reads_its_own_key_off_its_own_context(
    harness: Harness,
) -> None:
    """Two runs of one operator, each with its own credential.

    The runner binds secrets to the node it is about to compute, so the operator
    never says whose key it wants: it names one. The second node's document does not
    even carry the base URL its key belongs to, and still gets its own rather than
    the first node's.
    """

    harness.secrets.keys.update({"first": "key-of-first", "second": "key-of-second"})
    graph = _expand(
        _node("first", "test.read_secret", config={"base_url": "https://one.test"}),
        _node("second", "test.read_secret"),
    )

    first_outputs = await harness.compute_node(graph, "first")
    second_outputs = await harness.compute_node(graph, "second")

    assert SECRET_RUNS == [("first", "key-of-first"), ("second", "key-of-second")]
    assert [
        (lookup["node_id"], lookup["dependencies"])
        for lookup in harness.secrets.lookups
    ] == [
        ("first", {"base_url": "https://one.test"}),
        # The document omits base_url, so the node's own contract says what its
        # key was stored against.
        ("second", {"base_url": "https://api.example.test"}),
    ]
    first_ref = first_outputs["text"]
    second_ref = second_outputs["text"]
    assert isinstance(first_ref, ArtifactRef)
    assert isinstance(second_ref, ArtifactRef)
    assert await harness.text_of(first_ref) == "key-of-first"
    assert await harness.text_of(second_ref) == "key-of-second"


async def test_a_node_whose_key_was_never_set_fails_as_a_user_error(
    harness: Harness,
) -> None:
    """A missing credential is the graph's own state, said in user terms."""

    graph = _expand(_node("first", "test.read_secret"))

    with pytest.raises(NodeRunError, match="could not resolve its API key") as failure:
        await harness.compute_node(graph, "first")

    assert harness.secrets.lookups[0]["node_id"] == "first"
    assert failure.value.code == "missing_key"
    assert failure.value.detail == {"secret_name": "api_key", "node_id": "first"}


async def test_a_missing_key_in_a_mapped_step_keeps_its_code_and_names_the_item(
    harness: Harness,
) -> None:
    """The key fails inside one item, under three wrappers, and stays missing_key."""

    sequence = await harness.write_sequence(TEXT_VALUE.key, ["first", "second"])
    graph = _expand(
        _node("each", "test.read_secret_each"),
        origins=(_origin("each", "text", sequence, collection_mode="map"),),
    )

    with pytest.raises(NodeComputationError) as failure:
        await harness.compute_node(graph, "each")

    assert failure.value.code == "missing_key"
    assert failure.value.detail == {
        "secret_name": "api_key",
        "node_id": "each",
        "item_index": 0,
    }


async def test_an_empty_list_to_run_over_is_a_missing_input(harness: Harness) -> None:
    empty = ArtifactRefSequence.from_key(key=TEXT_VALUE.key, item_refs=[])
    graph = _expand(
        _node("echo", "test.echo_text", config={"prefix": ""}),
        origins=(_origin("echo", "text", empty, collection_mode="map"),),
    )

    with pytest.raises(NodeComputationError, match="must not be empty") as failure:
        await harness.compute_node(graph, "echo")

    assert failure.value.code == "missing_input"
    assert failure.value.detail == {"port": "text"}


async def test_a_setting_the_node_rejects_names_the_field_and_never_the_value(
    harness: Harness,
) -> None:
    text = await harness.write(TEXT_VALUE.key, "one")
    graph = _expand(
        _node("echo", "test.echo_text", config={"prefix": 4096}),
        origins=(_origin("echo", "text", text),),
    )

    with pytest.raises(NodeRunError) as failure:
        await harness.compute_node(graph, "echo")

    assert failure.value.code == "invalid_setting"
    assert failure.value.detail == {"field": "prefix"}
    assert "4096" not in str(failure.value.detail)


@pytest.mark.parametrize("outcome", ["success", "failure", "cancel"])
async def test_computation_flushes_reporters_unless_cancelled(
    outcome: str, harness: Harness, monkeypatch: pytest.MonkeyPatch
) -> None:
    room = ProjectRoomHub()
    previews = NodePreviewHub()
    progress = ProjectNodeProgress(room, interval=3600, clock=lambda: 0.0)
    preview = ProjectNodePreview(previews, clock=lambda: 0.0)
    registry = PluginRegistry()
    registry.install(VALUE)
    registry.freeze()
    factory = NodeComputationRunnerFactory(
        registry=registry,
        runtime=NodeRuntime(
            materializer=InputMaterializer(harness.values),
            persister=OutputPersister(harness.values),
        ),
        node_secrets=harness.secrets,
        values=harness.values,
        progress_reporter_factory=lambda: progress,
        preview_reporter_factory=lambda: preview,
    )
    runner = factory.for_project(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, store=harness.store
    )
    graph = _expand(_node("number", "value.integer", config={"value": 7}))
    started = asyncio.Event()
    error = NodeComputationError("operator failed")
    contexts: list[NodeExecutionContext] = []

    async def execute(
        self: NodeExecutionService, *, context: NodeExecutionContext, **kwargs: object
    ) -> dict[str, ArtifactOutputValue]:
        contexts.append(context)
        for label in ("first", "intermediate", "latest"):
            await context.progress(label)
            await context.preview(label, data=label)
        started.set()
        if outcome == "cancel":
            await asyncio.Event().wait()
        if outcome == "failure":
            raise error
        return {}

    monkeypatch.setattr(NodeExecutionService, "execute", execute)

    computation = asyncio.create_task(
        harness.compute_node(graph, "number", runner=runner)
    )
    if outcome == "cancel":
        await started.wait()
        computation.cancel()
        with pytest.raises(asyncio.CancelledError):
            await computation
    elif outcome == "failure":
        with pytest.raises(NodeComputationError) as failed:
            await computation
        assert failed.value is error
    else:
        await computation

    await contexts[0].progress("late")
    await contexts[0].preview("late", data="late")
    await progress.finish()
    await preview.finish()
    frames = await room.snapshot_node_progress(
        WORKSPACE_ID,
        PROJECT_ID,
        active_instances=(
            InstanceStateEntry(
                project_id=PROJECT_ID,
                node_id="number",
                state="running",
                fingerprint="fingerprint-number",
            ),
        ),
    )
    images = previews.snapshot(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, node_id="number"
    )

    expected = ["first"] if outcome == "cancel" else ["first", "latest"]
    assert [frame.message for frame in frames] == expected
    assert [image.label for image in images] == expected


_DYNAMIC_TEXT = {
    "id": TEXT_VALUE.key.id,
    "schema_version": TEXT_VALUE.key.schema_version,
}
_DYNAMIC_CONFIG = {
    "ports": {
        "inputs": [{"name": "source", "artifact_type": _DYNAMIC_TEXT}],
        "outputs": [
            {"name": "result", "artifact_type": _DYNAMIC_TEXT},
            {"name": "optional", "artifact_type": _DYNAMIC_TEXT, "required": False},
        ],
    }
}


@pytest.mark.parametrize("operator", ["test.dynamic", "test.dynamic_refs"])
async def test_dynamic_ports_run_once_through_a_graph_call(
    harness: Harness, operator: str
) -> None:
    source = await harness.write(TEXT_VALUE.key, "first")
    graph = _expand_call(
        harness.ports,
        _node("echo", operator, config=_DYNAMIC_CONFIG),
        origins=(_origin("place", "source", source),),
    )

    outputs = await harness.compute_node(graph, "echo")

    assert list(outputs) == ["result"]
    result = outputs["result"]
    assert isinstance(result, ArtifactRef)
    if operator == "test.dynamic_refs":
        assert result == source
    else:
        text = await harness.text_of(result)
        assert text == "FIRST"


@pytest.mark.parametrize("operator", ["test.dynamic", "test.dynamic_refs"])
async def test_map_widens_dynamic_outputs_in_item_order(
    harness: Harness, operator: str
) -> None:
    sequence = await harness.write_sequence(TEXT_VALUE.key, ["first", "second"])
    graph = _expand_call(
        harness.ports,
        _node("echo", operator, config=_DYNAMIC_CONFIG),
        origins=(_origin("place", "source", sequence, collection_mode="map"),),
    )

    outputs = await harness.compute_node(graph, "echo")

    assert list(outputs) == ["result"]
    result = outputs["result"]
    assert isinstance(result, ArtifactRefSequence)
    assert result.metadata["map_input"] == "source"
    if operator == "test.dynamic_refs":
        assert result.item_refs == sequence.item_refs
    else:
        texts = [await harness.text_of(ref) for ref in result.item_refs]
        assert texts == ["FIRST", "SECOND"]


@pytest.mark.parametrize("direction", ["input", "output"])
async def test_binder_rejects_an_unavailable_dynamic_artifact_type(
    harness: Harness, direction: str
) -> None:
    port = {
        "name": "missing",
        "required": False,
        "artifact_type": {"id": "test.unknown", "schema_version": 7},
    }
    config = {"ports": {direction + "s": [port]}}
    graph = _expand(_node("echo", "test.dynamic", config=config))

    with pytest.raises(
        NodeComputationError,
        match=f"echo.*{direction} port 'missing'.*unavailable artifact type test.unknown@7",
    ):
        await harness.compute_node(graph, "echo")


async def test_binder_reports_the_manifest_error_without_mislabeling_it(
    harness: Harness,
) -> None:
    config = {
        "ports": {"inputs": [{"name": "bad@name", "artifact_type": _DYNAMIC_TEXT}]}
    }
    graph = _expand(_node("echo", "test.dynamic", config=config))

    with pytest.raises(
        NodeComputationError, match="echo.*dynamic ports.*inputs.0.name"
    ) as error:
        await harness.compute_node(graph, "echo")

    assert "artifact type bindings" not in str(error.value)


async def test_binder_recognizes_a_dynamic_input_and_rejects_a_slot_on_it(
    harness: Harness,
) -> None:
    graph = _expand(
        _node(
            "echo", "test.dynamic", config=_DYNAMIC_CONFIG, plugs=[("plug", "source")]
        )
    )

    with pytest.raises(
        NodeComputationError, match="cannot take more than one connection"
    ) as error:
        await harness.compute_node(graph, "echo")

    assert error.value.code == "step_reported"
