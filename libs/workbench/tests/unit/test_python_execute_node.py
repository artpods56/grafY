from uuid import uuid4

import pytest
from grafy_core.artifacts import ArtifactRef, ArtifactTypeKey
from grafy_core.code.python_ast import DEFAULT_PYTHON_PORTS, hash_python_source
from grafy_core.contracts.code_execution import (
    PythonEnvironmentMetadata,
    PythonExecution,
    PythonExecutionRequest,
    PythonExecutionResult,
    PythonIdentityLineage,
    PythonKeyLineage,
    PythonLineageColumn,
    PythonLineageDeclaration,
)
from grafy_core.domain.graph_documents import CanvasNode, GraphPoint
from grafy_core.kernel.registry_ports import RegistryPortResolver
from grafy_core.nodes import (
    DynamicPortManifest,
    NodeContractResolutionError,
    NodeExecutionContext,
    UserFacingNodeError,
    resolve_node_contracts,
)
from grafy_core.plugins import NodeCachePolicy
from grafy_workbench.catalog import build_builtin_registry
from grafy_workbench.code.python_execute import (
    PythonExecuteConfig,
    PythonExecuteInput,
    PythonExecuteNode,
)


class Environment(PythonExecution):
    request: PythonExecutionRequest | None = None
    context: NodeExecutionContext | None = None
    result: PythonExecutionResult | None = None

    async def execute(
        self, request: PythonExecutionRequest, *, context: NodeExecutionContext
    ) -> PythonExecutionResult:
        assert request.workdir.is_dir()
        self.request, self.context = request, context
        return self.result or PythonExecutionResult({"result": "hello"}, "", "", 0.1)

    def environment_metadata(self) -> PythonEnvironmentMetadata:
        return PythonEnvironmentMetadata("test", "Test", "3.14", ())


def test_registration() -> None:
    registry = build_builtin_registry()

    registration = registry.node_registration("python.execute", 1)

    assert registration.plugin_slug == "code"
    assert registration.cache_policy is NodeCachePolicy.NEVER
    assert registration.dynamic_ports_config_field == "ports"
    assert registration.node_class.dynamic_ports_preserve_refs
    assert PythonExecuteConfig().ports == DEFAULT_PYTHON_PORTS
    assert PythonExecuteConfig().deterministic_cache is False


async def test_dynamic_refs_reach_environment_and_results_return_through_dynamic_model() -> (
    None
):
    node = PythonExecuteNode()
    config = PythonExecuteConfig()
    environment = Environment()
    context = NodeExecutionContext(workspace_id=uuid4())
    text = ArtifactRef.from_key(
        artifact_id=uuid4(), key=ArtifactTypeKey("scalar.text", 1)
    )
    contracts = resolve_node_contracts(node, {}, config.model_dump(mode="json"))
    inputs = contracts.input_contract.model.model_validate(
        {"environment": environment, "text": text}
    )

    output = await node.run(context, config, inputs)

    assert environment.request and environment.context is context
    assert environment.request.inputs[0].value == text
    assert environment.request.outputs[0].name == "result"
    assert environment.request.code == config.code
    assert not environment.request.workdir.exists()
    assert output.model_dump() == {"result": "hello"}


@pytest.mark.parametrize(
    "declaration",
    [
        PythonIdentityLineage(output="result", source="text"),
        PythonKeyLineage(
            output="result",
            source="text",
            on=(
                (
                    PythonLineageColumn(kind="auto", value="Code"),
                    PythonLineageColumn(kind="id", value="column_3"),
                ),
            ),
        ),
    ],
)
async def test_inline_environment_cannot_bypass_lineage_validation(
    declaration: PythonLineageDeclaration,
) -> None:
    environment = Environment()
    environment.result = PythonExecutionResult(
        {"result": "hello"},
        "",
        "",
        0.1,
        lineage=(declaration,),
    )
    context = NodeExecutionContext(workspace_id=uuid4())
    inputs = PythonExecuteInput(environment=environment)

    with pytest.raises(UserFacingNodeError, match="requires staged table"):
        await PythonExecuteNode().run(context, PythonExecuteConfig(), inputs)

    assert not context.output_lineage


@pytest.mark.parametrize(
    "config",
    [
        PythonExecuteConfig(code_sha256="wrong"),
        PythonExecuteConfig(ports=DynamicPortManifest()),
        PythonExecuteConfig(code="pass", code_sha256=hash_python_source("pass")),
    ],
)
async def test_drift_never_reaches_environment(config: PythonExecuteConfig) -> None:
    environment = Environment()
    node = PythonExecuteNode()
    inputs = PythonExecuteInput(environment=environment)
    context = NodeExecutionContext(workspace_id=uuid4())

    with pytest.raises(UserFacingNodeError, match="Apply the code before running"):
        await node.run(context, config, inputs)

    assert environment.request is None


def test_omitted_manifest_uses_the_same_defaults_on_canvas_and_at_execution() -> None:
    registry = build_builtin_registry()
    resolver = RegistryPortResolver(registry)
    node = CanvasNode(
        kind="builtin",
        id="script",
        operator_id="python.execute",
        operator_version=1,
        position=GraphPoint(x=0, y=0),
    )

    ports = resolver.ports_of(node)
    contracts = resolve_node_contracts(PythonExecuteNode(), {}, {})

    assert ports is not None
    assert (
        [p.name for p in ports.inputs]
        == list(contracts.input_contract.ports)
        == ["environment", "text"]
    )
    assert (
        [p.name for p in ports.outputs]
        == list(contracts.output_contract.ports)
        == ["result"]
    )


@pytest.mark.parametrize(
    "settings",
    [
        {"code": 42},
        {"code_sha256": "wrong"},
        {"code": "pass", "code_sha256": hash_python_source("pass")},
        {
            "code": "def run(x: str) -> str: return x",
            "code_sha256": hash_python_source("def run(x: str) -> str: return x"),
        },
        {"ports": {}},
        {"ports": None},
        {"ports": {"inputs": "invalid"}},
    ],
)
def test_contract_resolution_rejects_drift_before_binding(
    settings: dict[str, object],
) -> None:
    node = PythonExecuteNode()

    with pytest.raises(NodeContractResolutionError):
        resolve_node_contracts(node, {}, settings)


def test_explicit_code_and_digest_can_use_default_ports() -> None:
    code = "def run(text: str) -> str: return text.upper()"
    config = {"code": code, "code_sha256": hash_python_source(code)}

    contracts = resolve_node_contracts(PythonExecuteNode(), {}, config)

    assert list(contracts.input_contract.ports) == ["environment", "text"]
    assert list(contracts.output_contract.ports) == ["result"]
