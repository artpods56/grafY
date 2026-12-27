"""The boundary between a Python step and its isolated environment."""

from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from types import MappingProxyType
from typing import Literal, Protocol

from pydantic import JsonValue

from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.contracts.services import service_contract
from grafy_core.nodes.context import NodeExecutionContext
from grafy_core.nodes.ports import PortShape


@dataclass(frozen=True, slots=True)
class CodeExecutionEnvironmentSpec:
    image: str
    title: str
    python_version: str = "3.12"
    packages: tuple[str, ...] = ()
    max_memory_mb: int = 2048
    max_cpus: float = 1.0
    max_pids: int = 64
    max_timeout_seconds: int = 300
    max_output_bytes: int = 128 * 1024 * 1024
    max_log_bytes: int = 64 * 1024
    tmpfs_mb: int = 512


@dataclass(frozen=True, slots=True)
class CodeExecutionPolicy:
    enabled: bool
    docker_binary: str
    environments: Mapping[str, CodeExecutionEnvironmentSpec]
    staging_dir: Path | None = None
    staging_host_dir: Path | None = None

    def __post_init__(self) -> None:
        if self.staging_host_dir is not None and self.staging_dir is None:
            raise ValueError("staging_host_dir requires staging_dir")
        for path in (self.staging_dir, self.staging_host_dir):
            if path is not None and (not path.is_absolute() or "," in str(path)):
                raise ValueError(
                    "Staging directories must be absolute paths without commas"
                )
        object.__setattr__(
            self, "environments", MappingProxyType(dict(self.environments))
        )


@dataclass(frozen=True, slots=True)
class PythonInputSpec:
    """A bound reference for staging, staged files, or an inline value."""

    name: str
    artifact_type: ArtifactTypeKey
    shape: PortShape
    value: ArtifactRef | ArtifactRefSequence | Path | tuple[Path, ...] | JsonValue = (
        None
    )
    format: str = "reference"
    staged_paths: tuple[Path, ...] = ()
    present: bool = True
    annotation_hint: str = ""
    has_default: bool = False


@dataclass(frozen=True, slots=True)
class PythonOutputSpec:
    name: str
    artifact_type: ArtifactTypeKey
    shape: PortShape
    required: bool
    format: str


@dataclass(frozen=True, slots=True)
class PythonExecutionRequest:
    code: str
    code_sha256: str
    inputs: tuple[PythonInputSpec, ...]
    outputs: tuple[PythonOutputSpec, ...]
    workdir: Path
    timeout_seconds: int | None = None
    return_mode: Literal["single", "namedtuple"] = "single"


@dataclass(frozen=True, slots=True)
class PythonExecutionResult:
    outputs: Mapping[str, object]
    stdout: str
    stderr: str
    duration_seconds: float
    peak_memory_bytes: int | None = None
    environment_digest: str | None = None
    output_files: Mapping[str, tuple[Path, ...]] = field(
        default_factory=dict[str, tuple[Path, ...]]
    )


@dataclass(frozen=True, slots=True)
class PythonEnvironmentMetadata:
    environment_id: str
    title: str
    python_version: str
    packages: tuple[str, ...]
    image_digest: str | None = None


@service_contract("code.python_execution", version=1, title="Python execution")
class PythonExecution(Protocol):
    async def execute(
        self, request: PythonExecutionRequest, *, context: NodeExecutionContext
    ) -> PythonExecutionResult: ...

    def environment_metadata(self) -> PythonEnvironmentMetadata: ...
