from typing import final, override

from pydantic import Field

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.contracts.code_execution import CodeExecutionPolicy, PythonExecution
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.config_ui import field_ui
from grafy_core.nodes.field_options import (
    FieldOptionsContext,
    FieldOptionsResult,
    FieldOptionsStatus,
)
from grafy_core.plugins import NodeCachePolicy
from grafy_workbench.code.declaration import CODE
from grafy_workbench.code.docker_runner import DockerPythonExecution, deployment_label


class DockerEnvironmentConfig(NodeConfig):
    environment: str = Field(
        default="data-science",
        pattern=r"^[a-z0-9][a-z0-9_-]{0,62}$",
        json_schema_extra=field_ui(dynamic_options=True),
    )
    memory_mb: int = Field(default=2048, strict=True, ge=6, le=1_048_576)
    cpus: float = Field(default=1.0, strict=True, ge=0.01, le=1024, allow_inf_nan=False)
    timeout_seconds: int = Field(default=120, strict=True, ge=1, le=86_400)


class DockerEnvironmentOutput(NodeOutput):
    environment: PythonExecution


async def environment_options(context: FieldOptionsContext) -> FieldOptionsResult:
    options = context.python_environments
    return FieldOptionsResult(
        status=FieldOptionsStatus.OK, options=options, total_count=len(options)
    )


@CODE.node(
    operator_id="code.docker",
    version=1,
    title="Docker Python environment",
    factory=lambda runtime: DockerEnvironmentNode(
        runtime.code_execution, deployment_label(runtime.workspace)
    ),
    field_options={"environment": environment_options},
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class DockerEnvironmentNode(
    Node[DockerEnvironmentConfig, NodeInput, DockerEnvironmentOutput]
):
    """Run Python in a disposable, offline Docker environment approved by this deployment."""

    planning_config_fields = ("environment",)

    def __init__(
        self, policy: CodeExecutionPolicy | None = None, deployment: str | None = None
    ):
        self.deployment = deployment
        self.policy = policy

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: DockerEnvironmentConfig,
        inputs: NodeInput,
        /,
    ) -> DockerEnvironmentOutput:
        policy = self.policy
        if not policy or not policy.enabled:
            raise UserFacingNodeError(
                "Docker Python execution is disabled on this deployment."
            )
        spec = policy.environments.get(config.environment)
        if spec is None:
            available = ", ".join(sorted(policy.environments))[:700] or "none"
            raise UserFacingNodeError(
                f"Unknown Python environment. Available environments: {available}."
            )
        for field, value, ceiling in (
            ("memory_mb", config.memory_mb, spec.max_memory_mb),
            ("cpus", config.cpus, spec.max_cpus),
            ("timeout_seconds", config.timeout_seconds, spec.max_timeout_seconds),
        ):
            if value > ceiling:
                raise UserFacingNodeError(
                    f"The deployment limit for {field} is {ceiling}."
                )
        return DockerEnvironmentOutput(
            environment=DockerPythonExecution(
                policy.docker_binary,
                config.environment,
                spec,
                config.memory_mb,
                config.cpus,
                config.timeout_seconds,
                context.service_revision,
                self.deployment,
                staging_dir=policy.staging_dir,
                staging_host_dir=policy.staging_host_dir,
            )
        )
