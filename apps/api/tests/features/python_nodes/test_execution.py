"""Run the deployed operator through the normal materialization and persistence path."""

from uuid import uuid4

import pytest
from grafy_api.bootstrap.families import build_application_registry
from grafy_core.artifacts import ArtifactRef, ArtifactTypeKey
from grafy_core.code.python_ast import DEFAULT_PYTHON_CODE, DEFAULT_PYTHON_PORTS
from grafy_core.contracts.code_execution import (
    PythonEnvironmentMetadata,
    PythonExecution,
    PythonExecutionRequest,
    PythonExecutionResult,
)
from grafy_core.nodes import NodeContractResolutionError, NodeExecutionContext
from grafy_core.runtime.execution import NodeRuntime
from grafy_core.runtime.materialization import InputMaterializer
from grafy_core.runtime.persistence import OutputPersister, PersistedNodeOutput


class Echo(PythonExecution):
    called = False

    async def execute(
        self, request: PythonExecutionRequest, *, context: NodeExecutionContext
    ) -> PythonExecutionResult:
        self.called = True
        return PythonExecutionResult({"result": request.inputs[0].value}, "", "", 0)

    def environment_metadata(self) -> PythonEnvironmentMetadata:
        return PythonEnvironmentMetadata("fake", "Fake", "3.14", ())


async def test_runtime_preserves_the_reference_through_a_python_provider() -> None:
    node = (
        build_application_registry().node_registration("python.execute", 1).node_class()
    )
    runtime = NodeRuntime(materializer=InputMaterializer(), persister=OutputPersister())
    context = NodeExecutionContext(workspace_id=uuid4(), node_id="script")
    text = ArtifactRef.from_key(
        artifact_id=uuid4(), key=ArtifactTypeKey("scalar.text", 1)
    )
    provider = Echo()

    result = await runtime.run_node(
        node, context, {"environment": provider, "text": text}, {}
    )

    assert provider.called
    assert isinstance(result, PersistedNodeOutput)
    assert result.values == {"result": text}


@pytest.mark.parametrize(
    "config",
    [
        {
            "code": DEFAULT_PYTHON_CODE + "\n",
            "ports": DEFAULT_PYTHON_PORTS.model_dump(mode="json"),
        },
        {
            "ports": {
                "inputs": DEFAULT_PYTHON_PORTS.model_dump(mode="json")["inputs"],
                "outputs": [],
            }
        },
    ],
)
async def test_runtime_reports_signature_drift_before_calling_provider(
    config: dict[str, object],
) -> None:
    node = (
        build_application_registry().node_registration("python.execute", 1).node_class()
    )
    runtime = NodeRuntime(materializer=InputMaterializer(), persister=OutputPersister())
    context = NodeExecutionContext(workspace_id=uuid4(), node_id="script")
    text = ArtifactRef.from_key(
        artifact_id=uuid4(), key=ArtifactTypeKey("scalar.text", 1)
    )
    provider = Echo()

    with pytest.raises(
        NodeContractResolutionError, match="Apply the code before running"
    ):
        await runtime.run_node(
            node, context, {"environment": provider, "text": text}, config
        )

    assert not provider.called
