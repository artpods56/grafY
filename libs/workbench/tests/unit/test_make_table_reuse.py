"""Changing one Make table reuses the upstream extraction and sibling table."""

import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import ClassVar, final, override
from uuid import UUID

import pytest
from grafy_api.features.runs.node_runner import NodeComputationRunnerFactory
from grafy_core.artifacts import ArtifactRef, NodeConfig, NodeInput, NodeOutput
from grafy_core.contracts.extract import (
    ExtractionRequest,
    ExtractionResult,
    StructuredExtractor,
    StructuredExtractorFeature,
)
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphEdge,
    GraphNode,
    GraphOrigin,
    GraphPoint,
)
from grafy_core.kernel.expansion import expand_graph
from grafy_core.kernel.fingerprints import compute_fingerprints
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.memory_results import InMemoryResultStore
from grafy_core.kernel.planning import plan_run
from grafy_core.kernel.project import GraphDefinition, ProjectDocument
from grafy_core.kernel.scheduler import ComputationRequest
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.plugins import (
    NodeCachePolicy,
    Plugin,
    PluginRegistry,
    PluginRuntimeContext,
)
from grafy_core.ports.node_secrets import UnavailableNodeSecretResolver
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.execution import NodeRuntime
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import (
    InputMaterializer,
    MaterializationProvenance,
)
from grafy_core.runtime.persistence import ArtifactWriteContext, OutputPersister
from grafy_core.contracts.schema import JSON_SCHEMA
from grafy_core.contracts.services import ServiceCacheIdentity
from grafy_storage import LocalFileObjectStore
from grafy_workbench.extract.plugin import EXTRACT
from grafy_workbench.schema.plugin import SCHEMAS
from grafy_workbench.schema.values import JsonSchemaText
from grafy_workbench.table.plugin import TABLES
from grafy_workbench.text.plugin import TEXT

WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000961")
PROJECT_ID = UUID("00000000-0000-0000-0000-000000000962")
GRAPH_ID = "main"

EXTRACTION_CALLS: list[ExtractionRequest] = []
EXTRACTED_OBJECT: dict[str, object] = {
    "metadata": {"signature": "A-17", "year": 1820},
    "entities": [
        {"name": "Jan", "kind": "person"},
        {"name": "Krakow", "kind": "place"},
    ],
    "events": [{"name": "Sale", "year": 1821}],
}
SCHEMA_TEXT = json.dumps(
    {
        "type": "object",
        "properties": {
            "metadata": {
                "type": "object",
                "properties": {
                    "signature": {"type": "string"},
                    "year": {"type": "integer"},
                },
            },
            "entities": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "kind": {"type": "string"},
                    },
                },
            },
            "events": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "year": {"type": "integer"},
                    },
                },
            },
        },
    }
)


class _CountingExtractor(StructuredExtractor):
    features: ClassVar[frozenset[StructuredExtractorFeature]] = frozenset(
        {StructuredExtractorFeature.TEXT}
    )

    def cache_identity(self) -> ServiceCacheIdentity:
        return ServiceCacheIdentity(deployment="test", revision="v1")

    def max_concurrency(self) -> int:
        return 1

    async def extract(self, request: ExtractionRequest) -> ExtractionResult:
        EXTRACTION_CALLS.append(request)
        return ExtractionResult(data=dict(EXTRACTED_OBJECT))


TEST_PROVIDER = Plugin(slug="test.make_table_provider", title="Test extractor")
TEST_PROVIDER.register_service_contract_dependency(StructuredExtractor)


class _ProviderConfig(NodeConfig):
    pass


class _ProviderInput(NodeInput):
    pass


class _ProviderOutput(NodeOutput):
    extractor: StructuredExtractor


@TEST_PROVIDER.node(
    operator_id="test.counting_extractor",
    version=1,
    title="Counting extractor",
)
@final
class CountingExtractorNode(Node[_ProviderConfig, _ProviderInput, _ProviderOutput]):
    """Provides a counting extractor service."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        _config: _ProviderConfig,
        _inputs: _ProviderInput,
        /,
    ) -> _ProviderOutput:
        return _ProviderOutput(extractor=_CountingExtractor())


def _node(
    node_id: str,
    operator_id: str,
    *,
    config: Mapping[str, object] | None = None,
) -> GraphNode:
    return GraphNode(
        kind="builtin",
        id=node_id,
        operator_id=operator_id,
        operator_version=1,
        config=dict(config or {}),
        position=GraphPoint(x=0, y=0),
    )


def _edge(from_node: str, from_port: str, to_node: str, to_port: str) -> GraphEdge:
    return GraphEdge(
        id=f"{from_node}-{from_port}-{to_node}-{to_port}",
        from_node=from_node,
        from_port=from_port,
        to_node=to_node,
        to_port=to_port,
    )


def _graph_document(
    schema_ref: ArtifactRef,
    *,
    events_repeat: Sequence[str],
) -> GraphDocument:
    return GraphDocument(
        nodes=(
            _node("source", "text.input", config={"text": "Jan went to Krakow."}),
            _node("engine", "test.counting_extractor"),
            _node("extract", "extract.structured"),
            _node(
                "entities_table",
                "table.from_structured",
                config={"explode_field": "entities", "repeat_fields": ["metadata"]},
            ),
            _node(
                "events_table",
                "table.from_structured",
                config={
                    "explode_field": "events",
                    "repeat_fields": list(events_repeat),
                },
            ),
        ),
        edges=(
            _edge("source", "text", "extract", "text"),
            _edge("engine", "extractor", "extract", "extractor"),
            _edge("extract", "data", "entities_table", "data"),
            _edge("extract", "data", "events_table", "data"),
        ),
        origins=(
            GraphOrigin(
                id="origin-extract-schema",
                to_node="extract",
                to_port="json_schema",
                value=schema_ref,
            ),
            GraphOrigin(
                id="origin-entities-schema",
                to_node="entities_table",
                to_port="json_schema",
                value=schema_ref,
            ),
            GraphOrigin(
                id="origin-events-schema",
                to_node="events_table",
                to_port="json_schema",
                value=schema_ref,
            ),
        ),
    )


@pytest.mark.asyncio
async def test_changing_one_make_table_reuses_extraction_and_sibling_table(
    tmp_path: Path,
) -> None:
    EXTRACTION_CALLS.clear()
    uow = InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path / "objects")
    registry = PluginRegistry()
    for plugin in (TEXT, SCHEMAS, TABLES, EXTRACT, TEST_PROVIDER):
        registry.install(plugin)
    registry.freeze()

    values = ArtifactValues(
        registry.artifacts,
        uow=uow,
        storage=storage,
        bucket="artifacts",
        storage_backend="local",
    )
    schema_ref = await values.write(
        JSON_SCHEMA.key,
        JsonSchemaText(value=SCHEMA_TEXT),
        ArtifactWriteContext(
            node_context=NodeExecutionContext(workspace_id=WORKSPACE_ID),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )
    runtime = NodeRuntime(
        materializer=InputMaterializer(values),
        persister=OutputPersister(values),
    )
    factory = NodeComputationRunnerFactory(
        registry=registry,
        runtime=runtime,
        node_secrets=UnavailableNodeSecretResolver(),
        values=values,
        plugin_context=PluginRuntimeContext(
            workspace=tmp_path,
            storage=storage,
            uow=uow,
            bucket="artifacts",
            values=values,
        ),
        max_map_concurrency=2,
    )
    store = InMemoryResultStore()
    runner = factory.for_project(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        store=store,
    )
    service_ops = {("test.counting_extractor", 1)}
    nodes_by_key = {reg.key: reg for reg in registry.nodes}

    class _RegistryFacts:
        def implementation_digest(self, node: GraphNode) -> str:
            return f"{node.operator_id}@{node.operator_version}"

        def cache_policy(self, node: GraphNode) -> NodeCachePolicy:
            assert node.operator_id is not None
            assert node.operator_version is not None
            return nodes_by_key[(node.operator_id, node.operator_version)].cache_policy

        def secret_revisions(self, key: InstanceKey) -> Mapping[str, str]:
            del key
            return {}

    facts = _RegistryFacts()

    async def run_targets(events_repeat: Sequence[str]) -> list[str]:
        doc = _graph_document(schema_ref, events_repeat=events_repeat)
        project = ProjectDocument(
            graphs=(GraphDefinition(id=GRAPH_ID, name="Main", document=doc),)
        )
        expanded = expand_graph(project, GRAPH_ID, project_id=str(PROJECT_ID))
        fingerprints = compute_fingerprints(expanded, facts)
        targets = [
            InstanceKey(
                project_id=str(PROJECT_ID),
                graph_id=GRAPH_ID,
                call_path=(),
                node_id=node_id,
            )
            for node_id in ("entities_table", "events_table")
        ]
        plan = await plan_run(
            graph=expanded,
            fingerprints=fingerprints,
            targets=targets,
            store=store,
            service_operators=service_ops,
        )
        computed_nodes: list[str] = []
        for computation in plan.computations.values():
            outputs = await runner(
                ComputationRequest(
                    fingerprint=computation.fingerprint,
                    instance=computation.representative,
                    upstream_fingerprints=computation.upstream_fingerprints,
                    service_sources=computation.service_sources,
                )
            )
            await store.put_result(computation.fingerprint, outputs)
            for instance_key in computation.instances:
                await store.record_success(instance_key, computation.fingerprint)
            computed_nodes.append(computation.representative.key.node_id)
        return computed_nodes

    first_computed = await run_targets(events_repeat=("metadata",))
    assert set(first_computed) == {
        "source",
        "extract",
        "entities_table",
        "events_table",
    }
    assert len(EXTRACTION_CALLS) == 1

    second_computed = await run_targets(events_repeat=())
    assert second_computed == ["events_table"]
    assert len(EXTRACTION_CALLS) == 1
