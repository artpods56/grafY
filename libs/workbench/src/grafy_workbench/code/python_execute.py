from collections.abc import Mapping
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import final, override

from pydantic import Field, ValidationError

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.code.python_ast import (
    DEFAULT_PYTHON_CODE,
    DEFAULT_PYTHON_CODE_SHA256,
    DEFAULT_PYTHON_PORTS,
    analyze_python_source,
)
from grafy_core.contracts.code_execution import (
    PythonExecution,
    PythonExecutionRequest,
    PythonInputSpec,
    PythonOutputSpec,
)
from grafy_core.nodes import (
    DynamicPortManifest,
    Node,
    NodeContractResolutionError,
    NodeExecutionContext,
    UserFacingNodeError,
    resolve_node_contracts,
)
from grafy_core.nodes.config_ui import field_ui
from grafy_core.plugins import NodeCachePolicy
from grafy_workbench.code.declaration import CODE


class PythonExecuteConfig(NodeConfig):
    code: str = Field(
        default=DEFAULT_PYTHON_CODE, json_schema_extra=field_ui(hidden=True)
    )
    code_sha256: str = Field(
        default=DEFAULT_PYTHON_CODE_SHA256, json_schema_extra=field_ui(hidden=True)
    )
    ports: DynamicPortManifest = Field(
        default=DEFAULT_PYTHON_PORTS, json_schema_extra=field_ui(hidden=True)
    )


class PythonExecuteInput(NodeInput):
    environment: PythonExecution = Field(
        title="Environment", description="Isolated Python runtime environment."
    )


class PythonExecuteOutput(NodeOutput):
    pass


@CODE.node(
    operator_id="python.execute",
    version=1,
    title="Run Python code",
    cache_policy=NodeCachePolicy.NEVER,
)
@final
class PythonExecuteNode(
    Node[PythonExecuteConfig, PythonExecuteInput, PythonExecuteOutput]
):
    """Run a Python function in the connected environment using its annotations as input and output ports."""

    dynamic_ports_config_field = "ports"
    dynamic_ports_preserve_refs = True

    @classmethod
    @override
    def validate_resolved_config(cls, config: Mapping[str, object]) -> None:
        code = config.get("code")
        if not isinstance(code, str):
            raise NodeContractResolutionError("Python code must be a string.")
        try:
            manifest = DynamicPortManifest.model_validate(config.get("ports"))
        except ValidationError as exc:
            raise NodeContractResolutionError("Invalid Python port signature.") from exc
        analysis = analyze_python_source(code)
        if (
            not analysis.valid
            or analysis.code_sha256 != config.get("code_sha256")
            or analysis.manifest != manifest
        ):
            raise NodeContractResolutionError(
                "Python code changed without applying its port signature. Apply the code before running."
            )

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: PythonExecuteConfig,
        inputs: PythonExecuteInput,
        /,
    ) -> PythonExecuteOutput:
        try:
            contracts = resolve_node_contracts(
                self, {}, config.model_dump(mode="python")
            )
        except NodeContractResolutionError as exc:
            raise UserFacingNodeError(str(exc)) from exc
        values = {
            field.alias or name: getattr(inputs, name)
            for name, field in type(inputs).model_fields.items()
        }
        with TemporaryDirectory(prefix="grafy-python-") as directory:
            request = PythonExecutionRequest(
                code=config.code,
                code_sha256=config.code_sha256,
                inputs=tuple(
                    PythonInputSpec(
                        p.name, p.artifact_type, p.shape, values.get(p.name)
                    )
                    for p in config.ports.inputs
                ),
                outputs=tuple(
                    PythonOutputSpec(
                        p.name,
                        p.artifact_type,
                        p.shape,
                        p.required,
                        "file" if p.artifact_type.id.startswith("file.") else "value",
                    )
                    for p in config.ports.outputs
                ),
                workdir=Path(directory),
            )
            result = await inputs.environment.execute(request, context=context)
            return contracts.output_contract.model.model_validate(result.outputs)
