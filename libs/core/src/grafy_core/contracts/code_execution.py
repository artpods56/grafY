"""The boundary between a Python step and its isolated environment."""

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from pydantic import JsonValue

from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.contracts.services import service_contract
from grafy_core.nodes.context import NodeExecutionContext
from grafy_core.nodes.ports import PortShape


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


@dataclass(frozen=True, slots=True)
class PythonExecutionResult:
    outputs: Mapping[str, object]
    stdout: str
    stderr: str
    duration_seconds: float
    peak_memory_bytes: int | None = None
    environment_digest: str | None = None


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
