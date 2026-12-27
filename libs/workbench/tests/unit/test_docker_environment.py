from dataclasses import replace
from pathlib import Path
from uuid import uuid4

import pytest
from grafy_core.artifacts import NodeInput
from grafy_core.contracts.code_execution import (
    CodeExecutionEnvironmentSpec,
    CodeExecutionPolicy,
    PythonExecution,
)
from grafy_core.nodes import NodeExecutionContext, UserFacingNodeError
from grafy_workbench.catalog import build_builtin_registry
from grafy_workbench.code.docker_environment import (
    DockerEnvironmentConfig,
    DockerEnvironmentNode,
)
from grafy_workbench.code.docker_runner import DockerPythonExecution
from pydantic import ValidationError

SPEC = CodeExecutionEnvironmentSpec("private:local", "Test")
POLICY = CodeExecutionPolicy(True, "docker", {"data-science": SPEC})
CONTEXT = NodeExecutionContext(workspace_id=uuid4())


@pytest.mark.parametrize("policy", [None, CodeExecutionPolicy(False, "docker", {})])
async def test_disabled_runtime_refuses_execution(
    policy: CodeExecutionPolicy | None,
) -> None:
    node = DockerEnvironmentNode(policy)

    with pytest.raises(UserFacingNodeError, match="disabled on this deployment"):
        await node.run(CONTEXT, DockerEnvironmentConfig(), NodeInput())


@pytest.mark.parametrize(
    ("config", "message"),
    [
        (
            DockerEnvironmentConfig(environment="other"),
            "Available environments: data-science",
        ),
        (DockerEnvironmentConfig(memory_mb=2049), "memory_mb is 2048"),
        (DockerEnvironmentConfig(cpus=1.1), "cpus is 1.0"),
        (DockerEnvironmentConfig(timeout_seconds=301), "timeout_seconds is 300"),
    ],
)
async def test_all_limits_checked_before_execution(
    config: DockerEnvironmentConfig, message: str
) -> None:
    node = DockerEnvironmentNode(POLICY)

    with pytest.raises(UserFacingNodeError, match=message) as error:
        await node.run(CONTEXT, config, NodeInput())

    assert SPEC.image not in str(error.value)


@pytest.mark.parametrize(
    "config",
    [
        {"image": "anything"},
        {"environment": "evil:tag"},
        {"network": "host"},
        {"cpus": float("nan")},
        {"timeout_seconds": True},
    ],
)
def test_config_refuses_unsafe_or_invalid_settings(config: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        DockerEnvironmentConfig.model_validate(config)


async def test_provider_binds_operator_image_and_effective_limits() -> None:
    policy = replace(
        POLICY, staging_dir=Path("/runs"), staging_host_dir=Path("/srv/runs")
    )
    node = DockerEnvironmentNode(policy)
    config = DockerEnvironmentConfig(memory_mb=256, cpus=0.5, timeout_seconds=30)

    output = await node.run(CONTEXT, config, NodeInput())

    service = output.environment
    assert isinstance(service, DockerPythonExecution)
    assert PythonExecution in type(service).__mro__
    assert service.spec == SPEC
    assert service.staging_dir == policy.staging_dir
    assert service.staging_host_dir == policy.staging_host_dir
    assert (service.memory_mb, service.cpus, service.timeout_seconds) == (256, 0.5, 30)
    assert service.environment_metadata().environment_id == "data-science"


@pytest.mark.parametrize(
    ("operator", "field"),
    [("code.docker", "environment"), ("python.execute", "deterministic_cache")],
)
def test_planning_settings_cannot_be_overridden_by_an_edge(
    operator: str, field: str
) -> None:
    registry = build_builtin_registry()

    registration = registry.node_registration(operator, 1)

    assert field not in {slot.config_field for slot in registration.config_input_ports}


@pytest.mark.parametrize(
    ("local", "host"),
    [
        (None, Path("/host")),
        (Path("relative"), None),
        (Path("/runs"), Path("relative")),
        (Path("/runs,unsafe"), None),
        (Path("/runs"), Path("/host,unsafe")),
    ],
)
def test_policy_rejects_invalid_staging_directories(
    local: Path | None, host: Path | None
) -> None:
    with pytest.raises(ValueError):
        replace(POLICY, staging_dir=local, staging_host_dir=host)
