import asyncio
import sys
from collections.abc import Mapping
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import final, override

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
from grafy_core.plugins import NodeCachePolicy, PluginRuntimeContext
from grafy_core.workers import await_completion
from pydantic import Field, ValidationError

from grafy_workbench.code.declaration import CODE
from grafy_workbench.code.serialization import deserialize_outputs, stage_inputs


class PythonExecuteConfig(NodeConfig):
    deterministic_cache: bool = Field(
        default=False,
        strict=True,
        description="Reuse results on refresh when code, inputs and runtime image are unchanged.",
        json_schema_extra=field_ui(widget="switch"),
    )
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
    factory=lambda runtime: PythonExecuteNode.from_runtime_context(runtime),
)
@final
class PythonExecuteNode(
    Node[PythonExecuteConfig, PythonExecuteInput, PythonExecuteOutput]
):
    """Run a typed Python function in the connected environment.

    Annotations define the ports. For table rows, optionally declare their
    sources with lineage.by_key, lineage.explicit or lineage.identity inside run().
    """

    planning_config_fields = ("deterministic_cache",)
    dynamic_ports_config_field = "ports"
    dynamic_ports_preserve_refs = True

    def __init__(self, runtime_context: PluginRuntimeContext | None = None):
        self._values = runtime_context.values if runtime_context else None
        policy = runtime_context.code_execution if runtime_context else None
        self._staging_dir = policy.staging_dir if policy else None

    @classmethod
    def from_runtime_context(
        cls, runtime_context: PluginRuntimeContext
    ) -> "PythonExecuteNode":
        return cls(runtime_context)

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
            contracts = await asyncio.to_thread(
                resolve_node_contracts, self, {}, config.model_dump(mode="python")
            )
            analysis = await asyncio.to_thread(analyze_python_source, config.code)
        except NodeContractResolutionError as exc:
            raise UserFacingNodeError(str(exc)[:900]) from exc
        values = {
            field.alias or name: getattr(inputs, name)
            for name, field in type(inputs).model_fields.items()
        }
        staging_dir = self._staging_dir
        try:
            if staging_dir is not None:
                await asyncio.to_thread(
                    staging_dir.mkdir, mode=0o700, parents=True, exist_ok=True
                )
            elif sys.platform == "darwin":
                # Colima shares the home directory, but not macOS's /var/folders.
                staging_dir = Path.home()
            directory = TemporaryDirectory(prefix="grafy-python-", dir=staging_dir)
        except OSError:
            raise UserFacingNodeError(
                "Could not create the Python staging directory."
            ) from None
        try:
            request = PythonExecutionRequest(
                code=config.code,
                code_sha256=config.code_sha256,
                inputs=tuple(
                    PythonInputSpec(
                        p.name,
                        p.artifact_type,
                        p.shape,
                        values.get(p.name),
                        present=values.get(p.name) is not None,
                        annotation_hint=param.annotation_hint,
                        has_default=param.has_default,
                    )
                    for p, param in zip(
                        config.ports.inputs, analysis.parameters, strict=True
                    )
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
                workdir=Path(directory.name),
                return_mode=analysis.return_mode or "single",
            )
            if self._values is not None:
                await context.progress("Preparing Python inputs")
                request = await stage_inputs(
                    request, self._values, context.workspace_id
                )
            await context.progress("Running Python")
            result = await inputs.environment.execute(request, context=context)
            context.output_metadata.update(
                duration_seconds=result.duration_seconds,
                peak_memory_bytes=result.peak_memory_bytes,
                environment_digest=result.environment_digest,
                stdout=result.stdout,
                stderr=result.stderr,
            )
            if result.stderr:
                await context.preview("Python log", data=result.stderr[:8192])
            await context.progress("Validating Python outputs")
            outputs = result.outputs
            if self._values is not None and (result.output_files or not outputs):
                outputs = await deserialize_outputs(
                    request, result, self._values, context
                )
            elif result.lineage:
                raise UserFacingNodeError(
                    "Python row lineage requires staged table inputs and outputs."
                )
            return contracts.output_contract.model.model_validate(outputs)
        except UserFacingNodeError:
            raise
        except Exception:
            raise UserFacingNodeError(
                "Could not stage Python inputs or validate the declared outputs."
            ) from None
        finally:
            await await_completion(asyncio.to_thread(directory.cleanup))
