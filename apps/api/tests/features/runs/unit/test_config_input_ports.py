"""Settings fed by a connection or an origin (``config.<field>``).

The value that arrives replaces the typed setting before the node's config model
validates it, on an operator and on a service provider its consumer builds.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol, final, override
from uuid import UUID

import pytest
from grafy_api.features.runs.errors import NodeComputationError
from grafy_api.features.runs.node_runner import NodeComputationRunnerFactory
from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    ArtifactTypeKey,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.contracts.artifacts import (
    BOOLEAN_VALUE,
    INTEGER_VALUE,
    MARKDOWN,
    NUMBER_VALUE,
    TEXT_VALUE,
    MarkdownValue,
)
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import (
    GraphConversion,
    GraphDocument,
    GraphEdge,
    GraphNode,
    GraphOrigin,
    GraphPoint,
)
from grafy_core.kernel.expansion import expand_graph
from grafy_core.kernel.instances import ExpandedGraph, InstanceKey
from grafy_core.kernel.memory_results import InMemoryResultStore
from grafy_core.kernel.project import GraphDefinition, ProjectDocument
from grafy_core.kernel.scheduler import ComputationRequest, ComputationRunner
from grafy_core.nodes import Node, NodeExecutionContext, service_contract
from grafy_core.plugins import Plugin, PluginRegistry, PluginRuntimeContext
from grafy_core.ports.node_secrets import UnavailableNodeSecretResolver
from grafy_core.runtime.artifact_values import ArtifactValues, ArtifactWriteContext
from grafy_core.runtime.execution import NodeRunError, NodeRuntime
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import (
    InputMaterializer,
    MaterializationProvenance,
)
from grafy_core.runtime.persistence import OutputPersister
from grafy_storage import LocalFileObjectStore
from grafy_workbench.text.plugin import TEXT
from grafy_workbench.value.plugin import VALUE
from pydantic import Field, StrictBool, StrictFloat, StrictInt, StrictStr

WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000a51")
PROJECT_ID = UUID("00000000-0000-0000-0000-000000000a52")
PROJECT_KEY = str(PROJECT_ID)
GRAPH_ID = "main"

SETTINGS = Plugin(slug="test.settings", title="Wired setting fixtures")
SETTINGS.register_artifact_type_dependency(TEXT_VALUE)
SETTINGS.register_artifact_type_dependency(INTEGER_VALUE)
SETTINGS.register_artifact_type_dependency(NUMBER_VALUE)
SETTINGS.register_artifact_type_dependency(BOOLEAN_VALUE)
SETTINGS.register_artifact_type_dependency(MARKDOWN)


class NoInput(NodeInput):
    pass


class TextOutput(NodeOutput):
    text: str


class GreetConfig(NodeConfig):
    greeting: StrictStr = Field(default="hi", max_length=8)
    times: StrictInt = Field(default=1, ge=1, le=3)
    scale: StrictFloat = 1.0
    shout: StrictBool = False


@SETTINGS.node(operator_id="test.greet", version=1, title="Greet")
@final
class GreetNode(Node[GreetConfig, NoInput, TextOutput]):
    """Repeat a greeting."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: GreetConfig,
        inputs: NoInput,
        /,
    ) -> TextOutput:
        del context, inputs
        text = " ".join([config.greeting] * config.times)
        if config.shout:
            text = text.upper()
        return TextOutput(text=f"{text}*{config.scale}")


class WordConfig(NodeConfig):
    word: StrictStr = "word"


class MarkdownPinConfig(NodeConfig):
    markdown: StrictStr = "# note"


class MarkdownOutput(NodeOutput):
    markdown: MarkdownValue


@SETTINGS.node(operator_id="test.markdown_pin", version=1, title="Pinned markdown")
@final
class MarkdownPinNode(Node[MarkdownPinConfig, NoInput, MarkdownOutput]):
    """Hold Markdown for a later step."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: MarkdownPinConfig,
        inputs: NoInput,
        /,
    ) -> MarkdownOutput:
        del context, inputs
        return MarkdownOutput(markdown=MarkdownValue(markdown=config.markdown))


@SETTINGS.node(operator_id="test.word", version=1, title="Word")
@final
class WordNode(Node[WordConfig, NoInput, TextOutput]):
    """Hold one word for a later step."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: WordConfig,
        inputs: NoInput,
        /,
    ) -> TextOutput:
        del context, inputs
        return TextOutput(text=config.word)


@service_contract("test.prefixer", version=1, title="Test prefixer")
class Prefixer(Protocol):
    def prefix(self, text: str) -> str: ...


SETTINGS.register_service_contract(Prefixer)


class StaticPrefixer(Prefixer):
    def __init__(self, label: str) -> None:
        self.label = label

    def prefix(self, text: str) -> str:
        return f"{self.label}:{text}"


class PrefixConfig(NodeConfig):
    label: StrictStr = Field(default="engine", max_length=8)


class PrefixOutput(NodeOutput):
    prefixer: StaticPrefixer


@SETTINGS.node(operator_id="test.prefix_provider", version=1, title="Prefix engine")
@final
class PrefixProvider(Node[PrefixConfig, NoInput, PrefixOutput]):
    """Provide a prefixer."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: PrefixConfig,
        inputs: NoInput,
        /,
    ) -> PrefixOutput:
        del context, inputs
        return PrefixOutput(prefixer=StaticPrefixer(config.label))


class UsePrefixConfig(NodeConfig):
    text: StrictStr = "body"


class UsePrefixInput(NodeInput):
    prefixer: Prefixer


@SETTINGS.node(operator_id="test.use_prefix", version=1, title="Use prefix")
@final
class UsePrefix(Node[UsePrefixConfig, UsePrefixInput, TextOutput]):
    """Prefix a text with the connected engine."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: UsePrefixConfig,
        inputs: UsePrefixInput,
        /,
    ) -> TextOutput:
        del context
        return TextOutput(text=inputs.prefixer.prefix(config.text))


@dataclass
class Harness:
    uow: InMemoryUnitOfWork
    values: ArtifactValues
    store: InMemoryResultStore
    runner: ComputationRunner

    async def write(self, key: ArtifactTypeKey, value: object) -> ArtifactRef:
        context = ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=WORKSPACE_ID,
                project_id=PROJECT_ID,
                node_id="library",
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        )
        return await self.values.write(key, value, context)

    async def text_of(self, value: ArtifactOutputValue) -> str:
        assert isinstance(value, ArtifactRef)
        assert not isinstance(value, ArtifactRefSequence)
        async with self.uow as unit:
            artifact = await unit.artifacts.get(WORKSPACE_ID, value.artifact_id)
        assert artifact is not None
        payload = artifact.inline_payload
        assert isinstance(payload, dict)
        text = payload["value"]
        assert isinstance(text, str)
        return text

    async def compute(
        self,
        graph: ExpandedGraph,
        node_id: str,
        *,
        upstream: Sequence[str] = (),
        services: Sequence[str] = (),
    ) -> Mapping[str, ArtifactOutputValue]:
        """Compute ``node_id``; each name in ``upstream`` was computed before."""

        keys = {key.node_id: key for key in graph.instances}
        fingerprints: dict[InstanceKey, str] = {
            keys[name]: f"fp-{name}" for name in (*upstream, *services)
        }
        return await self.runner(
            ComputationRequest(
                fingerprint=f"fp-{node_id}",
                instance=graph.instances[keys[node_id]],
                upstream_fingerprints=fingerprints,
                service_sources={
                    keys[name]: graph.instances[keys[name]] for name in services
                },
            )
        )

    async def compute_and_store(
        self, graph: ExpandedGraph, node_id: str
    ) -> Mapping[str, ArtifactOutputValue]:
        outputs = await self.compute(graph, node_id)
        _ = await self.store.put_result(f"fp-{node_id}", dict(outputs))
        return outputs


@pytest.fixture
def harness(tmp_path: Path) -> Harness:
    uow = InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path / "objects")
    registry = PluginRegistry()
    registry.install(TEXT)
    registry.install(VALUE)
    registry.install(SETTINGS)
    registry.freeze()
    values = ArtifactValues(
        registry.artifacts,
        uow=uow,
        storage=storage,
        bucket="artifacts",
        storage_backend="local",
    )
    factory = NodeComputationRunnerFactory(
        registry=registry,
        runtime=NodeRuntime(
            materializer=InputMaterializer(values),
            persister=OutputPersister(values),
        ),
        node_secrets=UnavailableNodeSecretResolver(),
        values=values,
        plugin_context=PluginRuntimeContext(
            workspace=tmp_path,
            storage=storage,
            uow=uow,
            bucket="artifacts",
            values=values,
        ),
    )
    store = InMemoryResultStore()
    runner = factory.for_project(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, store=store
    )
    return Harness(uow=uow, values=values, store=store, runner=runner)


GREETING_NODE = GraphNode(
    kind="builtin",
    id="greet",
    operator_id="test.greet",
    operator_version=1,
    position=GraphPoint(x=0, y=0),
)
PREFIX_PROVIDER = GraphNode(
    kind="builtin",
    id="engine",
    operator_id="test.prefix_provider",
    operator_version=1,
    position=GraphPoint(x=0, y=0),
)
PREFIX_CONSUMER = GraphNode(
    kind="builtin",
    id="use",
    operator_id="test.use_prefix",
    operator_version=1,
    position=GraphPoint(x=0, y=0),
)


def _conversions(*ids: str) -> tuple[GraphConversion, ...]:
    return tuple(GraphConversion(id=conversion_id, version=1) for conversion_id in ids)


def _edge(
    from_node: str,
    from_port: str,
    to_node: str,
    to_port: str,
    *,
    collection_mode: str = "direct",
    conversions: Sequence[str] = (),
) -> GraphEdge:
    return GraphEdge(
        id=f"{from_node}-{to_node}-{to_port}",
        from_node=from_node,
        from_port=from_port,
        to_node=to_node,
        to_port=to_port,
        collection_mode=collection_mode,  # type: ignore[arg-type]
        conversion_path=_conversions(*conversions),
    )


def _origin(
    to_node: str,
    to_port: str,
    value: ArtifactRef | ArtifactRefSequence,
    *,
    collection_mode: str = "direct",
    conversions: Sequence[str] = (),
) -> GraphOrigin:
    return GraphOrigin(
        id=f"origin-{to_node}-{to_port}",
        to_node=to_node,
        to_port=to_port,
        value=value,
        collection_mode=collection_mode,  # type: ignore[arg-type]
        conversion_path=_conversions(*conversions),
    )


def _expand(
    *nodes: GraphNode,
    edges: Sequence[GraphEdge] = (),
    origins: Sequence[GraphOrigin] = (),
) -> ExpandedGraph:
    document = GraphDocument(
        nodes=tuple(nodes), edges=tuple(edges), origins=tuple(origins)
    )
    project = ProjectDocument(
        graphs=(GraphDefinition(id=GRAPH_ID, name="Main", document=document),),
    )
    return expand_graph(project, GRAPH_ID, project_id=PROJECT_KEY)


# --- An operator's own settings -------------------------------------------------


async def test_library_origins_set_every_scalar_kind_of_setting(
    harness: Harness,
) -> None:
    graph = _expand(
        GraphNode(
            kind="builtin",
            id="greet",
            operator_id="test.greet",
            operator_version=1,
            config={"greeting": "typed", "times": 1},
            position=GraphPoint(x=0, y=0),
        ),
        origins=(
            _origin(
                "greet", "config.greeting", await harness.write(TEXT_VALUE.key, "hey")
            ),
            _origin("greet", "config.times", await harness.write(INTEGER_VALUE.key, 2)),
            _origin(
                "greet", "config.scale", await harness.write(NUMBER_VALUE.key, 0.5)
            ),
            _origin(
                "greet", "config.shout", await harness.write(BOOLEAN_VALUE.key, True)
            ),
        ),
    )

    outputs = await harness.compute(graph, "greet")

    assert await harness.text_of(outputs["text"]) == "HEY HEY*0.5"


async def test_a_converted_origin_sets_a_text_setting(harness: Harness) -> None:
    number = await harness.write(INTEGER_VALUE.key, 42)
    graph = _expand(
        GREETING_NODE,
        origins=(
            _origin(
                "greet",
                "config.greeting",
                number,
                conversions=("builtin.scalar.integer_to_text",),
            ),
        ),
    )

    outputs = await harness.compute(graph, "greet")

    assert await harness.text_of(outputs["text"]) == "42*1.0"


async def test_a_markdown_origin_sets_a_text_setting_to_its_source(
    harness: Harness,
) -> None:
    note = await harness.write(MARKDOWN.key, MarkdownValue(markdown=" héllo \n"))
    graph = _expand(
        GREETING_NODE,
        origins=(
            _origin(
                "greet",
                "config.greeting",
                note,
                conversions=("builtin.text.markdown_to_text",),
            ),
        ),
    )

    outputs = await harness.compute(graph, "greet")

    assert await harness.text_of(outputs["text"]) == " héllo \n*1.0"


async def test_a_markdown_wire_converted_to_text_sets_a_setting(
    harness: Harness,
) -> None:
    graph = _expand(
        GraphNode(
            kind="builtin",
            id="note",
            operator_id="test.markdown_pin",
            operator_version=1,
            config={"markdown": " héllo \n"},
            position=GraphPoint(x=0, y=0),
        ),
        GREETING_NODE,
        edges=(
            _edge(
                "note",
                "markdown",
                "greet",
                "config.greeting",
                conversions=("builtin.text.markdown_to_text",),
            ),
        ),
    )
    _ = await harness.compute_and_store(graph, "note")

    outputs = await harness.compute(graph, "greet", upstream=("note",))

    assert await harness.text_of(outputs["text"]) == " héllo \n*1.0"


async def test_an_integer_origin_widens_into_a_number_setting(
    harness: Harness,
) -> None:
    graph = _expand(
        GREETING_NODE,
        origins=(
            _origin(
                "greet",
                "config.scale",
                await harness.write(INTEGER_VALUE.key, 3),
                conversions=("builtin.scalar.integer_to_number",),
            ),
        ),
    )

    outputs = await harness.compute(graph, "greet")

    assert await harness.text_of(outputs["text"]) == "hi*3.0"


async def test_an_upstream_output_sets_a_setting(harness: Harness) -> None:
    graph = _expand(
        GraphNode(
            kind="builtin",
            id="word",
            operator_id="test.word",
            operator_version=1,
            config={"word": "hello"},
            position=GraphPoint(x=0, y=0),
        ),
        GraphNode(
            kind="builtin",
            id="greet",
            operator_id="test.greet",
            operator_version=1,
            config={"greeting": "typed"},
            position=GraphPoint(x=0, y=0),
        ),
        edges=(_edge("word", "text", "greet", "config.greeting"),),
    )
    _ = await harness.compute_and_store(graph, "word")

    outputs = await harness.compute(graph, "greet", upstream=("word",))

    assert await harness.text_of(outputs["text"]) == "hello*1.0"


async def test_a_wired_value_breaking_a_constraint_is_an_invalid_setting(
    harness: Harness,
) -> None:
    graph = _expand(
        GREETING_NODE,
        origins=(
            _origin("greet", "config.times", await harness.write(INTEGER_VALUE.key, 9)),
        ),
    )

    with pytest.raises(NodeRunError) as failure:
        _ = await harness.compute(graph, "greet")

    # The same failure a typed value outside the bounds gets.
    assert failure.value.code == "invalid_setting"
    assert failure.value.detail == {"field": "times"}


async def test_a_mapped_list_into_a_setting_is_refused(harness: Harness) -> None:
    first = await harness.write(TEXT_VALUE.key, "a")
    second = await harness.write(TEXT_VALUE.key, "b")
    items = ArtifactRefSequence.from_key(key=TEXT_VALUE.key, item_refs=[first, second])
    graph = _expand(
        GREETING_NODE,
        origins=(_origin("greet", "config.greeting", items, collection_mode="map"),),
    )

    with pytest.raises(NodeComputationError, match="cannot take a mapped list"):
        _ = await harness.compute(graph, "greet")


async def test_a_value_of_the_wrong_type_is_refused(harness: Harness) -> None:
    graph = _expand(
        GREETING_NODE,
        origins=(
            _origin("greet", "config.times", await harness.write(TEXT_VALUE.key, "2")),
        ),
    )

    with pytest.raises(NodeComputationError, match="accepts scalar.integer@1"):
        _ = await harness.compute(graph, "greet")


async def test_an_unknown_setting_is_refused(harness: Harness) -> None:
    graph = _expand(
        GREETING_NODE,
        origins=(
            _origin(
                "greet", "config.missing", await harness.write(TEXT_VALUE.key, "x")
            ),
        ),
    )

    with pytest.raises(NodeComputationError, match="not a setting"):
        _ = await harness.compute(graph, "greet")


# --- A service provider's settings ---------------------------------------------


async def test_a_library_origin_sets_a_provider_setting(harness: Harness) -> None:
    graph = _expand(
        GraphNode(
            kind="builtin",
            id="engine",
            operator_id="test.prefix_provider",
            operator_version=1,
            config={"label": "typed"},
            position=GraphPoint(x=0, y=0),
        ),
        GraphNode(
            kind="builtin",
            id="use",
            operator_id="test.use_prefix",
            operator_version=1,
            config={"text": "body"},
            position=GraphPoint(x=0, y=0),
        ),
        edges=(_edge("engine", "prefixer", "use", "prefixer"),),
        origins=(
            _origin(
                "engine", "config.label", await harness.write(TEXT_VALUE.key, "lib")
            ),
        ),
    )

    outputs = await harness.compute(graph, "use", services=("engine",))

    assert await harness.text_of(outputs["text"]) == "lib:body"


async def test_a_converted_origin_sets_a_provider_setting(harness: Harness) -> None:
    graph = _expand(
        PREFIX_PROVIDER,
        PREFIX_CONSUMER,
        edges=(_edge("engine", "prefixer", "use", "prefixer"),),
        origins=(
            _origin(
                "engine",
                "config.label",
                await harness.write(INTEGER_VALUE.key, 7),
                conversions=("builtin.scalar.integer_to_text",),
            ),
        ),
    )

    outputs = await harness.compute(graph, "use", services=("engine",))

    assert await harness.text_of(outputs["text"]) == "7:body"


async def test_an_upstream_output_sets_a_provider_setting(harness: Harness) -> None:
    graph = _expand(
        GraphNode(
            kind="builtin",
            id="word",
            operator_id="test.word",
            operator_version=1,
            config={"word": "wired"},
            position=GraphPoint(x=0, y=0),
        ),
        GraphNode(
            kind="builtin",
            id="engine",
            operator_id="test.prefix_provider",
            operator_version=1,
            config={"label": "typed"},
            position=GraphPoint(x=0, y=0),
        ),
        PREFIX_CONSUMER,
        edges=(
            _edge("word", "text", "engine", "config.label"),
            _edge("engine", "prefixer", "use", "prefixer"),
        ),
    )
    _ = await harness.compute_and_store(graph, "word")

    outputs = await harness.compute(
        graph, "use", upstream=("word",), services=("engine",)
    )

    assert await harness.text_of(outputs["text"]) == "wired:body"


async def test_a_wired_provider_value_breaking_a_constraint_names_the_engine(
    harness: Harness,
) -> None:
    graph = _expand(
        PREFIX_PROVIDER,
        PREFIX_CONSUMER,
        edges=(_edge("engine", "prefixer", "use", "prefixer"),),
        origins=(
            _origin(
                "engine",
                "config.label",
                await harness.write(TEXT_VALUE.key, "far too long"),
            ),
        ),
    )

    with pytest.raises(NodeComputationError) as failure:
        _ = await harness.compute(graph, "use", services=("engine",))

    assert failure.value.code == "invalid_setting"
    assert failure.value.detail == {"field": "label", "provider_node_id": "engine"}


async def test_a_mapped_list_into_a_provider_setting_is_refused(
    harness: Harness,
) -> None:
    first = await harness.write(TEXT_VALUE.key, "a")
    items = ArtifactRefSequence.from_key(key=TEXT_VALUE.key, item_refs=[first])
    graph = _expand(
        PREFIX_PROVIDER,
        PREFIX_CONSUMER,
        edges=(_edge("engine", "prefixer", "use", "prefixer"),),
        origins=(_origin("engine", "config.label", items, collection_mode="map"),),
    )

    with pytest.raises(
        NodeComputationError, match="cannot take a mapped list"
    ) as failure:
        _ = await harness.compute(graph, "use", services=("engine",))

    assert failure.value.detail is not None
    assert failure.value.detail.get("provider_node_id") == "engine"


async def test_a_provider_still_takes_no_ordinary_input(harness: Harness) -> None:
    graph = _expand(
        PREFIX_PROVIDER,
        PREFIX_CONSUMER,
        edges=(_edge("engine", "prefixer", "use", "prefixer"),),
        origins=(_origin("engine", "label", await harness.write(TEXT_VALUE.key, "x")),),
    )

    with pytest.raises(NodeComputationError, match="takes no inputs"):
        _ = await harness.compute(graph, "use", services=("engine",))
