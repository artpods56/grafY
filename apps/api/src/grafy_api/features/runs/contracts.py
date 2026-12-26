"""Seams between the Run service and the rest of the API application.

``RunService`` (``service.py``) depends on these protocols only. Composition
wires the real adapters; tests wire fakes.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Protocol
from uuid import UUID

from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.errors import FailureKind, FailureSpec, GrafyCoreError
from grafy_core.domain.graph_documents import CanvasOrigin
from grafy_core.domain.run_failures import FailureCode, FailureDetail
from grafy_core.domain.runs import Run
from grafy_core.kernel.facts import FingerprintFacts
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import CanvasDocument
from grafy_core.kernel.results import ResultStore, StoredResult
from grafy_core.kernel.scheduler import ComputationRunner
from grafy_core.kernel.state import InstanceState


class RunRejectedError(GrafyCoreError):
    """A Run cannot be started or a request names something that does not exist.

    ``code`` is a stable machine-readable slug: ``unknown_graph``,
    ``unknown_target``, ``unknown_operator``, ``invalid_document``,
    ``uninvocable_graph`` (a Graph that runs on the canvas but not as a step),
    ``invalid_config_override``, ``invalid_argument``, ``nothing_to_compute``,
    ``missing_input``, ``missing_engine``.
    ``node_id`` and ``field`` identify the offending node and config field
    when a rejection is tied to a specific node in the document.
    """

    failure_spec = FailureSpec(
        code="run.rejected",
        kind=FailureKind.VALIDATION,
        public_message="Run rejected",
    )

    def __init__(
        self,
        code: str,
        message: str,
        *,
        node_id: str | None = None,
        field: str | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.node_id = node_id
        self.field = field

    @property
    def public_message(self) -> str:
        return str(self)

    @property
    def extensions(self) -> Mapping[str, object]:
        extra: dict[str, object] = {"rejection_code": self.code}
        if self.node_id is not None:
            extra["node_id"] = self.node_id
        if self.field is not None:
            extra["field"] = self.field
        return extra


@dataclass(frozen=True, slots=True)
class StartedRun:
    """A Run, and the steps a Run of the whole canvas left out on purpose.

    Those belong to a Graph and miss an input that only a caller supplies.
    """

    run: Run
    skipped_node_ids: tuple[str, ...] = ()


class ToolCallFailedError(RuntimeError):
    """A tool call computed, and the computation did not succeed.

    The message is the computation's own, so a model that is told it can try
    again with other arguments.
    """


@dataclass(frozen=True, slots=True)
class ToolCallResult:
    """What a tool call produced, and the address it is stored under.

    A multi-output Graph aggregates its exposed output fingerprints for the call.
    The individual fingerprints remain the keys into the result store.
    """

    fingerprint: str
    outputs: Mapping[str, ArtifactOutputValue]
    output_fingerprints: dict[str, str] | None = None


class RunNotFoundError(GrafyCoreError):
    """No Run with that id in that Project."""

    failure_spec = FailureSpec(
        code="run.not_found",
        kind=FailureKind.NOT_FOUND,
        public_message="Run not found",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class ProjectDocumentSource(Protocol):
    """Reads the live head document. Raises ``NotFoundError`` for a missing Project."""

    async def head_document(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> CanvasDocument: ...


@dataclass(frozen=True, slots=True)
class InstanceStateSnapshot:
    """One instance's derived state; a failed one says why.

    ``error_code`` is ``None`` for a failure recorded before failures had codes.
    """

    key: InstanceKey
    state: InstanceState
    fingerprint: str
    last_result_fingerprint: str | None = None
    error: str | None = None
    error_code: FailureCode | None = None
    # A dict, so it is left out of the hash; it still takes part in equality.
    error_detail: FailureDetail | None = field(default=None, hash=False)


class RunEvents(Protocol):
    """Outbound notifications. The room hub adapter implements this.

    Implementations must not raise into the scheduler: a failed fan-out is
    logged by the adapter, never propagated.
    """

    async def run_started(self, run: Run) -> None: ...

    async def run_finished(self, run: Run) -> None: ...

    async def instances_changed(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        changed: Sequence[InstanceStateSnapshot],
        removed: Sequence[InstanceKey],
    ) -> None: ...


class FingerprintFactsFactory(Protocol):
    """Builds the sync ``FingerprintFacts`` for one document.

    Async because secret revisions come from the database. ``cache_policy`` of
    an operator this build does not register must raise
    ``RunRejectedError("unknown_operator", ...)``; it never answers ``NEVER``.
    """

    async def for_project(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        document: CanvasDocument,
    ) -> FingerprintFacts: ...


class ComputationRunnerFactory(Protocol):
    """Builds the kernel ``ComputationRunner`` for one Project.

    ``store`` is the Workspace-bound result store; the runner reads upstream
    outputs from it by fingerprint and never writes it (the scheduler does).
    """

    def for_project(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        store: ResultStore,
    ) -> ComputationRunner: ...


class RunAccess(Protocol):
    """Run operations available to the Project room and other features."""

    async def call_tool(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        call_path: Sequence[str],
        node_id: str,
        arguments: Sequence[CanvasOrigin],
        config_overrides: Mapping[str, object] | None = None,
        outputs: Sequence[str] = (),
    ) -> ToolCallResult: ...

    async def list_runs(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        active_only: bool = False,
        scope_graph_id: str | None = None,
        before: UUID | None = None,
        limit: int = 50,
    ) -> list[Run]: ...

    async def instance_states(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
    ) -> list[InstanceStateSnapshot]: ...

    async def instance_result(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        key: InstanceKey,
    ) -> tuple[InstanceStateSnapshot, StoredResult | None]: ...

    async def project_changed(
        self, *, workspace_id: UUID, project_id: UUID, wait: bool = True
    ) -> None: ...
