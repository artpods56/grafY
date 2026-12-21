"""OCR node and provider readers through the Run service and the runner."""

import json
from base64 import b64decode
from collections.abc import Mapping, Sequence
from io import BytesIO
from pathlib import Path
from typing import ClassVar, final, override
from uuid import UUID, uuid4

import httpx
import pytest
from grafy_api.features.runs.errors import NodeComputationError
from grafy_api.features.runs.facts import ApplicationFactsFactory
from grafy_api.features.runs.node_runner import NodeComputationRunnerFactory
from grafy_api.features.runs.service import RunService
from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.artifacts.documents import (
    FILE_ARTIFACTS,
    RASTER_IMAGE_ARTIFACT,
    PdfFile,
    RasterImage,
    TiffFile,
)
from grafy_core.contracts.artifacts import (
    IMAGE_REGIONS,
    MARKDOWN,
    TEXT_VALUE,
    ImagePage,
    ImageRegion,
    ImageRegionSet,
    MarkdownValue,
)
from grafy_core.contracts.files import TIFF_FILE
from grafy_core.contracts.ocr import (
    DocumentOcr,
    DocumentOcrFeature,
    DocumentOcrResult,
    TiffPage,
    TiffPageOpener,
)
from grafy_core.contracts.table import (
    TABLE_DATA,
    Table,
    TableColumn,
    TableValueType,
)
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphEdge,
    GraphNode,
    GraphOrigin,
    GraphPoint,
)
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.domain.runs import RunStatus, RunTarget
from grafy_core.kernel.expansion import expand_graph
from grafy_core.kernel.instances import ExpandedGraph
from grafy_core.kernel.memory_results import InMemoryResultStore
from grafy_core.kernel.project import GraphDefinition, ProjectDocument
from grafy_core.kernel.scheduler import ComputationRequest, ComputationRunner
from grafy_core.kernel.state import InstanceState
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.plugins import (
    NodeSecretInput,
    Plugin,
    PluginRegistry,
    PluginRuntimeContext,
)
from grafy_core.ports.node_secrets import (
    NodeSecretResolverPort,
    NodeSecretUnavailableError,
    ResolvedNodeSecret,
)
from grafy_core.providers.clients import serve_client
from grafy_core.runtime.artifact_values import ArtifactValues, inline_model_artifact
from grafy_core.runtime.execution import NodeRuntime
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import InputMaterializer
from grafy_core.runtime.persistence import OutputPersister
from grafy_plugin_litellm_ocr.craft import CRAFT_MODEL
from grafy_plugin_litellm_ocr.plugin import LITELLM_OCR
from grafy_plugin_map_toponyms.plugin import MAP_TOPONYMS
from grafy_plugin_map_toponyms.text_regions import TiffTextRegions
from grafy_storage import LocalFileObjectStore
from grafy_testkit.api.run_harness import (
    PROJECT_ID,
    USER_ID,
    WORKSPACE_ID,
    FakeProjectDocumentSource,
    FakeRunEvents,
    FakeSecretRevisionResolver,
    FakeUnitOfWorkFactory,
)
from grafy_workbench.image.plugin import IMAGES
from grafy_workbench.implementation_identity import RegistryImplementationDigests
from grafy_workbench.ocr import OCR
from grafy_workbench.table import TABLES
from grafy_workbench.text import TEXT
from PIL import Image
from pydantic import Field, SecretStr

UV_LOCK = Path(__file__).resolve().parents[6] / "uv.lock"

GRAPH_ID = "main"
PROJECT_KEY = str(PROJECT_ID)
API_KEY = NodeSecretInput(name="api_key", title="API key", config_dependencies=())

FIXTURES = Plugin(slug="test.ocr_fixtures", title="OCR fixtures")
FIXTURES.register_service_contract_dependency(DocumentOcr)
FIXTURES.register_artifact_type_dependency(MARKDOWN)
FIXTURES.register_artifact_type_dependency(TABLE_DATA)
FIXTURES.register_artifact_type_dependency(TEXT_VALUE)
FIXTURES.register(inline_model_artifact(IMAGE_REGIONS, ImageRegionSet))

READ_KEYS: list[str] = []


class FullReader(DocumentOcr):
    features: ClassVar[frozenset[DocumentOcrFeature]] = frozenset(
        {DocumentOcrFeature.BLOCKS, DocumentOcrFeature.REGIONS}
    )

    def __init__(self, *, api_key: SecretStr, label: str = "full") -> None:
        self.api_key = api_key
        self.label = label

    async def read(self, document: RasterImage | PdfFile) -> DocumentOcrResult:
        del document
        READ_KEYS.append(self.api_key.get_secret_value())
        return DocumentOcrResult(
            markdown=MarkdownValue(
                markdown=f"{self.label}:{self.api_key.get_secret_value()}"
            ),
            blocks=Table(
                columns=[
                    TableColumn(
                        id="page", title="page", value_type=TableValueType.INTEGER
                    )
                ],
                rows=[],
            ),
            regions=ImageRegionSet(
                pages=[ImagePage(index=0, width=10, height=10)],
                regions=[
                    ImageRegion(page=0, x0=0, y0=0, x1=1, y1=1, kind="text", label="a")
                ],
            ),
        )


class BlocksOnlyReader(DocumentOcr):
    features: ClassVar[frozenset[DocumentOcrFeature]] = frozenset(
        {DocumentOcrFeature.BLOCKS}
    )

    def __init__(self, *, api_key: SecretStr) -> None:
        self.api_key = api_key

    async def read(self, document: RasterImage | PdfFile) -> DocumentOcrResult:
        del document
        return DocumentOcrResult(
            markdown=MarkdownValue(markdown="blocks-only"),
            blocks=Table(
                columns=[
                    TableColumn(
                        id="page", title="page", value_type=TableValueType.INTEGER
                    )
                ],
                rows=[],
            ),
            regions=None,
        )


class MissingRegionsReader(DocumentOcr):
    features: ClassVar[frozenset[DocumentOcrFeature]] = frozenset(
        {DocumentOcrFeature.REGIONS}
    )

    async def read(self, document: RasterImage | PdfFile) -> DocumentOcrResult:
        return DocumentOcrResult(markdown=MarkdownValue(markdown="missing regions"))


class UndeclaredRegionsReader(DocumentOcr):
    features: ClassVar[frozenset[DocumentOcrFeature]] = frozenset()

    async def read(self, document: RasterImage | PdfFile) -> DocumentOcrResult:
        return DocumentOcrResult(
            markdown=MarkdownValue(markdown="undeclared regions"),
            regions=ImageRegionSet(
                pages=[ImagePage(index=0, width=10, height=10)],
                regions=[
                    ImageRegion(page=0, x0=0, y0=0, x1=1, y1=1, kind="text", label="a")
                ],
            ),
        )


class EmptyInput(NodeInput):
    pass


class FullProviderOutput(NodeOutput):
    engine: FullReader


class BlocksProviderOutput(NodeOutput):
    engine: BlocksOnlyReader


class ProviderConfig(NodeConfig):
    label: str = Field(default="shared")


@FIXTURES.node(
    operator_id="test.full_ocr_provider",
    version=1,
    title="Full OCR",
    secret_inputs=(API_KEY,),
    required_capabilities=(PluginRuntimeCapability.NODE_SECRETS,),
)
@final
class FullProvider(Node[ProviderConfig, EmptyInput, FullProviderOutput]):
    """Provide a test node."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: ProviderConfig,
        _inputs: EmptyInput,
        /,
    ) -> FullProviderOutput:
        api_key = await context.secrets.require(API_KEY.name)
        return FullProviderOutput(
            engine=FullReader(api_key=api_key, label=config.label)
        )


@FIXTURES.node(
    operator_id="test.blocks_ocr_provider",
    version=1,
    title="Reducto",
    secret_inputs=(API_KEY,),
    required_capabilities=(PluginRuntimeCapability.NODE_SECRETS,),
)
@final
class BlocksProvider(Node[ProviderConfig, EmptyInput, BlocksProviderOutput]):
    """Provide a test node."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        _config: ProviderConfig,
        _inputs: EmptyInput,
        /,
    ) -> BlocksProviderOutput:
        api_key = await context.secrets.require(API_KEY.name)
        return BlocksProviderOutput(engine=BlocksOnlyReader(api_key=api_key))


class BoxesInput(NodeInput):
    regions: ImageRegionSet = Field(title="Boxes")


class BoxesOutput(NodeOutput):
    text: str


@FIXTURES.node(operator_id="test.draw_boxes", version=1, title="Draw boxes")
@final
class DrawBoxes(Node[NodeConfig, BoxesInput, BoxesOutput]):
    """Provide a test node."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        _config: NodeConfig,
        inputs: BoxesInput,
        /,
    ) -> BoxesOutput:
        return BoxesOutput(text=str(len(inputs.regions.regions)))


class RecordingNodeSecrets(NodeSecretResolverPort):
    def __init__(self, keys: Mapping[str, str] | None = None) -> None:
        self.keys: dict[str, str] = dict(keys or {})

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
        resolved = await self.resolve_secret_with_config(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            name=name,
            dependencies=dependencies,
            actor_user_id=actor_user_id,
        )
        return resolved.value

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
        del workspace_id, project_id, graph_id, name, dependencies, actor_user_id
        key = self.keys.get(str(node_id))
        if key is None:
            raise NodeSecretUnavailableError("Required node secret is not configured")
        return ResolvedNodeSecret(value=SecretStr(key))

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
        del workspace_id, project_id, graph_id, name, dependencies
        return f"revision-{node_id}"


OCR_READER = GraphNode(
    kind="builtin",
    id="ocr",
    operator_id="ocr.read_document",
    operator_version=1,
    position=GraphPoint(x=0, y=0),
)
PROVIDER_TO_OCR = GraphEdge(
    id="provider-engine-ocr-engine",
    from_node="provider",
    from_port="engine",
    to_node="ocr",
    to_port="engine",
)


def _expand(
    *nodes: GraphNode,
    edges: Sequence[GraphEdge] = (),
    origins: Sequence[GraphOrigin] = (),
) -> ExpandedGraph:
    document = GraphDocument(
        nodes=tuple(nodes),
        edges=tuple(edges),
        origins=tuple(origins),
    )
    project = ProjectDocument(
        graphs=(GraphDefinition(id=GRAPH_ID, name="Main", document=document),),
    )
    return expand_graph(project, GRAPH_ID, project_id=PROJECT_KEY)


def _png() -> bytes:
    image = Image.new("RGB", (2, 2), color=(1, 2, 3))
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


type Harness = tuple[
    ComputationRunner,
    RecordingNodeSecrets,
    InMemoryUnitOfWork,
    ArtifactValues,
    InMemoryResultStore,
    PluginRegistry,
]


@pytest.fixture(autouse=True)
def clear_reads() -> None:
    READ_KEYS.clear()


class RecordingTiffWindows(TiffPageOpener):
    calls: list[tuple[UUID, UUID, dict[str, int]]]

    def __init__(self) -> None:
        self.calls = []

    async def __call__(
        self, workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        async def read(*, col: int, row: int, width: int, height: int) -> bytes:
            self.calls.append(
                (
                    workspace_id,
                    artifact_id,
                    dict(page=page, col=col, row=row, width=width, height=height),
                )
            )
            return _png()

        return TiffPage(20, 20, read, source_sha256="0" * 64, page=page)


@pytest.fixture
def tiff_windows() -> RecordingTiffWindows:
    return RecordingTiffWindows()


@pytest.fixture
def harness(tmp_path: Path, tiff_windows: RecordingTiffWindows) -> Harness:
    uow = InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path / "objects")
    registry = PluginRegistry()
    registry.install(TEXT)
    registry.install(TABLES)
    registry.install(FIXTURES)
    registry.install(OCR)
    registry.install(LITELLM_OCR)
    registry.install(IMAGES)
    registry.install(MAP_TOPONYMS)
    registry.freeze()
    secrets = RecordingNodeSecrets()
    values = ArtifactValues(
        (*registry.artifacts, *FILE_ARTIFACTS),
        uow=uow,
        storage=storage,
        bucket="artifacts",
        storage_backend="local",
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
        plugin_context=PluginRuntimeContext(
            workspace=tmp_path,
            storage=storage,
            uow=uow,
            bucket="artifacts",
            values=values,
            open_tiff_page=tiff_windows,
        ),
        max_map_concurrency=2,
    )
    store = InMemoryResultStore()
    runner = factory.for_project(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        store=store,
    )
    return runner, secrets, uow, values, store, registry


async def _write_raster(values: ArtifactValues) -> ArtifactRef:
    from grafy_core.contracts.artifacts import RASTER_IMAGE
    from grafy_core.nodes.context import NodeExecutionContext
    from grafy_core.runtime.materialization import MaterializationProvenance
    from grafy_core.runtime.persistence import ArtifactWriteContext

    return await values.write(
        RASTER_IMAGE.key,
        RasterImage.from_content(_png(), content_type="image/png", filename="page.png"),
        ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=WORKSPACE_ID, node_id="seed"
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )


def test_features_appear_on_provider_service_outputs() -> None:
    from grafy_api.features.catalog.port_schemas import PortResponse
    from grafy_plugin_mistral.ocr import MistralOcrProviderNode
    from grafy_plugin_reducto.ocr import ReductoOcrProviderNode

    mistral = PortResponse.from_output_port(
        MistralOcrProviderNode.output_contract.ports["engine"]
    )
    reducto = PortResponse.from_output_port(
        ReductoOcrProviderNode.output_contract.ports["engine"]
    )
    assert [entry.model_dump() for entry in mistral.service_features] == [
        {
            "contract": {"id": "ocr.document", "version": 1},
            "features": ["blocks", "regions"],
        }
    ]
    assert [entry.model_dump() for entry in reducto.service_features] == [
        {"contract": {"id": "ocr.document", "version": 1}, "features": ["blocks"]}
    ]


@pytest.mark.parametrize(
    ("reader", "features", "message"),
    [
        (
            MissingRegionsReader(),
            frozenset({"regions"}),
            "declared regions but returned none",
        ),
        (
            UndeclaredRegionsReader(),
            frozenset[str](),
            "returned regions without declaring it",
        ),
    ],
)
async def test_a_contract_violation_names_the_registered_provider(
    harness: Harness,
    reader: DocumentOcr,
    features: frozenset[str],
    message: str,
) -> None:
    from grafy_core.contracts.services import BoundServiceProvider, ServiceContractKey
    from grafy_workbench.ocr.nodes import OcrNode

    _runner, _secrets, _uow, values, _store, _registry = harness
    runtime = NodeRuntime(
        materializer=InputMaterializer(values),
        persister=OutputPersister(values),
    )
    raster = await _write_raster(values)
    with pytest.raises(UserFacingNodeError, match=f"Registered OCR {message}"):
        await runtime.run_node(
            OcrNode(),
            NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="ocr"),
            {"document": raster, "engine": reader},
            bound_services={
                "engine": BoundServiceProvider(
                    "Registered OCR", ServiceContractKey("ocr.document", 1), features
                ),
            },
        )


async def test_two_providers_each_supply_their_own_key(harness: Harness) -> None:
    runner, secrets, uow, values, _store, _registry = harness
    secrets.keys["left-provider"] = "key-left"
    secrets.keys["right-provider"] = "key-right"
    raster = await _write_raster(values)
    graph = _expand(
        GraphNode(
            kind="builtin",
            id="left-provider",
            operator_id="test.full_ocr_provider",
            operator_version=1,
            config={"label": "shared"},
            position=GraphPoint(x=0, y=0),
        ),
        GraphNode(
            kind="builtin",
            id="right-provider",
            operator_id="test.full_ocr_provider",
            operator_version=1,
            config={"label": "shared"},
            position=GraphPoint(x=0, y=0),
        ),
        GraphNode(
            kind="builtin",
            id="left",
            operator_id="ocr.read_document",
            operator_version=1,
            position=GraphPoint(x=0, y=0),
        ),
        GraphNode(
            kind="builtin",
            id="right",
            operator_id="ocr.read_document",
            operator_version=1,
            position=GraphPoint(x=0, y=0),
        ),
        edges=(
            GraphEdge(
                id="left-provider-engine-left-engine",
                from_node="left-provider",
                from_port="engine",
                to_node="left",
                to_port="engine",
            ),
            GraphEdge(
                id="right-provider-engine-right-engine",
                from_node="right-provider",
                from_port="engine",
                to_node="right",
                to_port="engine",
            ),
        ),
        origins=(
            GraphOrigin(
                id="o-left",
                to_node="left",
                to_port="document",
                value=raster,
            ),
            GraphOrigin(
                id="o-right",
                to_node="right",
                to_port="document",
                value=raster,
            ),
        ),
    )
    keys = {key.node_id: key for key in graph.instances}
    left = await runner(
        ComputationRequest(
            fingerprint="fp-left",
            instance=graph.instances[keys["left"]],
            upstream_fingerprints={
                keys["left-provider"]: "fp-left-provider",
            },
            service_sources={
                keys["left-provider"]: graph.instances[keys["left-provider"]],
            },
        )
    )
    right = await runner(
        ComputationRequest(
            fingerprint="fp-right",
            instance=graph.instances[keys["right"]],
            upstream_fingerprints={
                keys["right-provider"]: "fp-right-provider",
            },
            service_sources={
                keys["right-provider"]: graph.instances[keys["right-provider"]],
            },
        )
    )
    assert await _markdown(uow, left["markdown"]) == "shared:key-left"
    assert await _markdown(uow, right["markdown"]) == "shared:key-right"
    assert READ_KEYS == ["key-left", "key-right"]


@pytest.mark.parametrize("mapped", [False, True])
async def test_reducto_style_provider_leaves_boxes_unsupported(
    harness: Harness, mapped: bool
) -> None:
    runner, secrets, uow, values, store, _registry = harness
    secrets.keys["provider"] = "key"
    raster = await _write_raster(values)
    graph = _expand(
        GraphNode(
            kind="builtin",
            id="provider",
            operator_id="test.blocks_ocr_provider",
            operator_version=1,
            position=GraphPoint(x=0, y=0),
        ),
        OCR_READER,
        GraphNode(
            kind="builtin",
            id="draw",
            operator_id="test.draw_boxes",
            operator_version=1,
            position=GraphPoint(x=0, y=0),
        ),
        edges=(
            PROVIDER_TO_OCR,
            GraphEdge(
                id="ocr-regions-draw-regions",
                from_node="ocr",
                from_port="regions",
                to_node="draw",
                to_port="regions",
            ),
        ),
        origins=(
            GraphOrigin(
                id="o-doc",
                to_node="ocr",
                to_port="document",
                value=(
                    ArtifactRefSequence(
                        sequence_id=uuid4(),
                        artifact_type=raster.artifact_type,
                        schema_version=raster.schema_version,
                        item_refs=[raster, raster],
                        ordered=True,
                    )
                    if mapped
                    else raster
                ),
                collection_mode="map" if mapped else "direct",
            ),
        ),
    )
    keys = {key.node_id: key for key in graph.instances}
    ocr_outputs = await runner(
        ComputationRequest(
            fingerprint="fp-ocr",
            instance=graph.instances[keys["ocr"]],
            upstream_fingerprints={keys["provider"]: "fp-provider"},
            service_sources={
                keys["provider"]: graph.instances[keys["provider"]],
            },
        )
    )
    assert "regions" not in ocr_outputs
    assert "markdown" in ocr_outputs
    await store.put_result("fp-ocr", ocr_outputs)
    ref = ocr_outputs["markdown"]
    if mapped:
        assert isinstance(ref, ArtifactRefSequence)
        assert len(ref.item_refs) == 2
        assert ref.metadata["unsupported_outputs"] == {"regions": "Reducto"}
        assert isinstance(ocr_outputs["blocks"], ArtifactRefSequence)
        assert len(ocr_outputs["blocks"].item_refs) == 2
        ref = ref.item_refs[0]
    assert isinstance(ref, ArtifactRef)
    async with uow as unit:
        artifact = await unit.artifacts.get(WORKSPACE_ID, ref.artifact_id)
    assert artifact is not None
    assert artifact.metadata.get("unsupported_outputs") == {"regions": "Reducto"}

    with pytest.raises(NodeComputationError, match="Boxes are not produced by Reducto"):
        await runner(
            ComputationRequest(
                fingerprint="fp-draw",
                instance=graph.instances[keys["draw"]],
                upstream_fingerprints={keys["ocr"]: "fp-ocr"},
                service_sources={},
            )
        )


async def test_an_unfed_reader_plug_is_refused(harness: Harness) -> None:
    runner, _secrets, _uow, values, _store, _registry = harness
    raster = await _write_raster(values)
    graph = _expand(
        OCR_READER,
        origins=(
            GraphOrigin(
                id="o-doc",
                to_node="ocr",
                to_port="document",
                value=raster,
            ),
        ),
    )
    keys = {key.node_id: key for key in graph.instances}
    with pytest.raises(NodeComputationError, match="no incoming connection"):
        await runner(
            ComputationRequest(
                fingerprint="fp-ocr",
                instance=graph.instances[keys["ocr"]],
                upstream_fingerprints={},
                service_sources={},
            )
        )


async def test_a_scan_and_a_pdf_both_reach_the_reader(harness: Harness) -> None:
    runner, secrets, uow, values, _store, _registry = harness
    secrets.keys["provider"] = "k"
    from grafy_core.contracts.files import PDF_FILE
    from grafy_core.nodes.context import NodeExecutionContext
    from grafy_core.runtime.materialization import MaterializationProvenance
    from grafy_core.runtime.persistence import ArtifactWriteContext

    raster = await _write_raster(values)
    pdf = await values.write(
        PDF_FILE.key,
        PdfFile.from_content(
            b"%PDF-1.4 test", content_type="application/pdf", filename="doc.pdf"
        ),
        ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=WORKSPACE_ID, node_id="seed"
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )
    for label, document in (("scan", raster), ("pdf", pdf)):
        graph = _expand(
            GraphNode(
                kind="builtin",
                id="provider",
                operator_id="test.full_ocr_provider",
                operator_version=1,
                config={"label": label},
                position=GraphPoint(x=0, y=0),
            ),
            OCR_READER,
            edges=(PROVIDER_TO_OCR,),
            origins=(
                GraphOrigin(
                    id=f"o-{label}",
                    to_node="ocr",
                    to_port="document",
                    value=document,
                ),
            ),
        )
        keys = {key.node_id: key for key in graph.instances}
        outputs = await runner(
            ComputationRequest(
                fingerprint=f"fp-{label}",
                instance=graph.instances[keys["ocr"]],
                upstream_fingerprints={keys["provider"]: f"fp-p-{label}"},
                service_sources={
                    keys["provider"]: graph.instances[keys["provider"]],
                },
            )
        )
        assert await _markdown(uow, outputs["markdown"]) == f"{label}:k"


async def test_run_service_marks_ocr_stale_when_the_provider_changes(
    tmp_path: Path,
) -> None:
    """Provider selection is an edge: swapping it changes the consumer fingerprint."""

    uow_memory = InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path / "objects")
    registry = PluginRegistry()
    registry.install(TEXT)
    registry.install(TABLES)
    registry.install(FIXTURES)
    registry.install(OCR)
    registry.install(LITELLM_OCR)
    registry.install(MAP_TOPONYMS)
    registry.freeze()
    secrets = RecordingNodeSecrets({"provider": "k1", "other": "k2"})
    values = ArtifactValues(
        (*registry.artifacts, *FILE_ARTIFACTS, RASTER_IMAGE_ARTIFACT),
        uow=uow_memory,
        storage=storage,
        bucket="artifacts",
        storage_backend="local",
    )
    runtime = NodeRuntime(
        materializer=InputMaterializer(values),
        persister=OutputPersister(values),
    )
    runners = NodeComputationRunnerFactory(
        registry=registry,
        runtime=runtime,
        node_secrets=secrets,
        values=values,
        plugin_context=PluginRuntimeContext(
            workspace=tmp_path,
            storage=storage,
            uow=uow_memory,
            bucket="artifacts",
            values=values,
        ),
    )
    stores: dict[UUID, InMemoryResultStore] = {}

    def store_for(workspace_id: UUID) -> InMemoryResultStore:
        return stores.setdefault(workspace_id, InMemoryResultStore())

    raster = await _write_raster(values)
    project = ProjectDocument(
        graphs=(
            GraphDefinition(
                id=GRAPH_ID,
                name="Main",
                document=GraphDocument(
                    nodes=(
                        GraphNode(
                            kind="builtin",
                            id="provider",
                            operator_id="test.full_ocr_provider",
                            operator_version=1,
                            position=GraphPoint(x=0, y=0),
                        ),
                        OCR_READER,
                    ),
                    edges=(PROVIDER_TO_OCR,),
                    origins=(
                        GraphOrigin(
                            id="o-doc",
                            to_node="ocr",
                            to_port="document",
                            value=raster,
                        ),
                    ),
                ),
            ),
        )
    )
    documents = FakeProjectDocumentSource(project)
    events = FakeRunEvents()
    service = RunService(
        documents=documents,
        uow_factory=FakeUnitOfWorkFactory(),
        result_store_factory=store_for,
        facts=ApplicationFactsFactory(
            registry=registry,
            digests=RegistryImplementationDigests(
                {
                    registration.key: (
                        "grafy_workbench.ocr.nodes"
                        if registration.node_class.__module__ == __name__
                        else registration.node_class.__module__
                    )
                    for registration in registry.nodes
                },
                uv_lock=UV_LOCK,
            ),
            secrets=FakeSecretRevisionResolver({"api_key": "rev-1"}),
        ),
        runners=runners,
        events=events,
        concurrency=2,
        service_operators=registry.service_operators,
    )
    run = await service.start(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        targets=[RunTarget(node_id="ocr")],
        started_by_user_id=USER_ID,
    )
    finished = await events.until("run_finished", run_id=run.id)
    assert finished.run is not None
    assert finished.run.status is RunStatus.SUCCEEDED

    states = await service.instance_states(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, graph_id=GRAPH_ID
    )
    ocr_state = next(s for s in states if s.key.node_id == "ocr")
    assert ocr_state.state is InstanceState.FRESH
    first_fp = ocr_state.fingerprint

    documents.edit(
        ProjectDocument(
            graphs=(
                GraphDefinition(
                    id=GRAPH_ID,
                    name="Main",
                    document=GraphDocument(
                        nodes=(
                            GraphNode(
                                kind="builtin",
                                id="other",
                                operator_id="test.blocks_ocr_provider",
                                operator_version=1,
                                position=GraphPoint(x=0, y=0),
                            ),
                            OCR_READER,
                        ),
                        edges=(
                            GraphEdge(
                                id="other-engine-ocr-engine",
                                from_node="other",
                                from_port="engine",
                                to_node="ocr",
                                to_port="engine",
                            ),
                        ),
                        origins=(
                            GraphOrigin(
                                id="o-doc",
                                to_node="ocr",
                                to_port="document",
                                value=raster,
                            ),
                        ),
                    ),
                ),
            )
        )
    )
    states = await service.instance_states(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, graph_id=GRAPH_ID
    )
    ocr_state = next(s for s in states if s.key.node_id == "ocr")
    assert ocr_state.state is InstanceState.STALE
    assert ocr_state.fingerprint != first_fp
    await service.close()


async def _markdown(uow: InMemoryUnitOfWork, ref: object) -> str:
    assert isinstance(ref, ArtifactRef)
    async with uow as unit:
        artifact = await unit.artifacts.get(WORKSPACE_ID, ref.artifact_id)
    assert artifact is not None
    payload = artifact.inline_payload
    assert isinstance(payload, dict)
    value = payload["markdown"]
    assert isinstance(value, str)
    return value


@pytest.mark.parametrize("initial_status", [200, 500])
@pytest.mark.parametrize("version", [1, 2])
async def test_craft_provider_persists_source_pixel_polygons(
    harness: Harness,
    tiff_windows: RecordingTiffWindows,
    monkeypatch: pytest.MonkeyPatch,
    initial_status: int,
    version: int,
) -> None:
    from grafy_core.runtime.materialization import MaterializationProvenance
    from grafy_core.runtime.persistence import ArtifactWriteContext

    runner, secrets, _uow, values, store, _registry = harness
    secrets.keys["craft"] = "scoped-test-key"
    tiff_bytes = BytesIO()
    Image.new("RGB", (20, 20)).save(tiff_bytes, format="TIFF")
    tiff = await values.write(
        TIFF_FILE.key,
        TiffFile.from_content(
            tiff_bytes.getvalue(), content_type="image/tiff", filename="map.tiff"
        ),
        ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=WORKSPACE_ID, node_id="seed"
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )

    statuses = iter((initial_status, 200))
    delays: list[float] = []

    async def record_retry(delay: float) -> None:
        delays.append(delay)

    monkeypatch.setattr("grafy_core.providers.http.sleep", record_retry)

    def craft(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        assert request.url.path == "/v1/ocr/craft/detect"
        assert request.headers["Authorization"] == "Bearer scoped-test-key"
        assert b64decode(json.loads(request.content)["image_base64"]) == _png()
        status = next(statuses)
        if status != 200:
            return httpx.Response(status)
        return httpx.Response(
            200,
            json={
                "width": 2,
                "height": 2,
                "model": CRAFT_MODEL,
                "polygons": [[[0.0, 0.5], [1.5, 0.0], [2.0, 1.0], [0.5, 1.5]]],
            },
        )

    client = httpx.AsyncClient(transport=httpx.MockTransport(craft))
    window = {"page": 1, "col": 11, "row": 13, "width": 2, "height": 2}
    selectors: list[GraphNode] = []
    links: list[GraphEdge] = []
    if version == 2:
        selectors.append(
            GraphNode(
                kind="builtin",
                id="select",
                operator_id="image.select_tiff_window",
                operator_version=1,
                config={**window, "scope": "Selected area"},
                position=GraphPoint(x=0, y=0),
            )
        )
        links.append(
            GraphEdge(
                id="selected-area",
                from_node="select",
                from_port="window",
                to_node="detect",
                to_port="window",
            )
        )
    graph = _expand(
        *selectors,
        GraphNode(
            kind="builtin",
            id="craft",
            operator_id="ocr.craft_provider",
            operator_version=1,
            position=GraphPoint(x=0, y=0),
        ),
        GraphNode(
            kind="builtin",
            id="detect",
            operator_id="ocr.detect_tiff_text",
            operator_version=version,
            config={"strategy": "Single crop", **(window if version == 1 else {})},
            position=GraphPoint(x=0, y=0),
        ),
        edges=(
            *links,
            GraphEdge(
                id="craft-detector-detect-detector",
                from_node="craft",
                from_port="detector",
                to_node="detect",
                to_port="detector",
            ),
        ),
        origins=(
            GraphOrigin(
                id="scan",
                to_node="select" if version == 2 else "detect",
                to_port="tiff",
                value=tiff,
            ),
        ),
    )
    keys = {key.node_id: key for key in graph.instances}
    upstream = {keys["craft"]: "fp-craft"}
    read_id = tiff.artifact_id
    if version == 2:
        selected = await runner(
            ComputationRequest(
                fingerprint="fp-select",
                instance=graph.instances[keys["select"]],
                upstream_fingerprints={},
                service_sources={},
            )
        )
        area = selected["window"]
        assert isinstance(area, ArtifactRef)
        read_id = area.artifact_id
        await store.put_result("fp-select", selected)
        upstream[keys["select"]] = "fp-select"

    with serve_client(client):
        outputs = await runner(
            ComputationRequest(
                fingerprint="fp-detect",
                instance=graph.instances[keys["detect"]],
                upstream_fingerprints=upstream,
                service_sources={keys["craft"]: graph.instances[keys["craft"]]},
            )
        )
    if initial_status == 500:
        assert len(delays) == 1
        assert 0.25 <= delays[0] <= 0.5
    else:
        assert delays == []
    assert tiff_windows.calls == [(WORKSPACE_ID, read_id, window)]
    output = outputs["regions"]
    assert isinstance(output, ArtifactRef)
    result = await values.resolve(output, WORKSPACE_ID)
    assert isinstance(result, TiffTextRegions)
    assert result.source.artifact_id == tiff.artifact_id
    assert result.window.model_dump() == window
    assert len(result.regions) == 1
    assert result.regions[0].polygon == [
        (11.0, 13.5),
        (12.5, 13.0),
        (13.0, 14.0),
        (11.5, 14.5),
    ]
    assert result.regions[0].text is None
