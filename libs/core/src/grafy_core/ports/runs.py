"""Persistence ports for Runs and the persistent result store (ADR 0020).

The kernel's ``ResultStore`` protocol is workspace-agnostic. Adapters bind a
Workspace and implement it over ``ResultStoreRepositoryPort``, so the same
fingerprint in two Workspaces never shares a result (decision 5).
"""

from collections.abc import Mapping
from datetime import datetime
from typing import Protocol
from uuid import UUID

from grafy_core.artifacts import JsonObject
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.runs import Run, RunStep
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.results import (
    FailureRecord,
    InstanceHistoryEntry,
    InstancePointer,
    StoredItemResult,
    StoredResult,
)
from grafy_core.ports.artifacts import ArtifactRepositoryPort
from grafy_core.ports.transactions import TransactionPort


class RunRepositoryPort(Protocol):
    async def add(self, run: Run) -> None: ...

    async def get(
        self,
        workspace_id: UUID,
        project_id: UUID,
        run_id: UUID,
    ) -> Run | None: ...

    async def save_steps(self, run: Run, steps: tuple[RunStep, ...]) -> None: ...

    async def save(self, run: Run) -> None:
        """Persist status, ``finished_at`` and the error fields of an existing Run."""
        ...

    async def list_for_project(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        active_only: bool = False,
        scope_graph_id: str | None = None,
        before: Run | None = None,
        limit: int = 50,
    ) -> list[Run]:
        """Newest first by ``created_at``, then id ascending within one instant.

        ``scope_graph_id`` keeps the Runs started for one Graph. ``before`` is a page cursor: only
        the Runs listed after that one in this order, so a client pages back
        through history by passing the last Run of the page it holds.
        """
        ...

    async def interrupt_unfinished(self, *, at: datetime, error: str) -> list[Run]:
        """Mark every running Run, in every Workspace, interrupted. Startup only.

        Each one finishes with the ``interrupted`` failure code.
        """
        ...


class ResultStoreRepositoryPort(Protocol):
    async def artifact_is_referenced(
        self, workspace_id: UUID, artifact_id: UUID
    ) -> bool:
        """Whether an immutable stored result still names the artifact."""
        ...

    async def existing_fingerprints(
        self, workspace_id: UUID, fingerprints: set[str]
    ) -> set[str]: ...

    async def get_results(
        self, workspace_id: UUID, fingerprints: set[str]
    ) -> dict[str, StoredResult]: ...

    async def get_result(
        self,
        workspace_id: UUID,
        fingerprint: str,
    ) -> StoredResult | None: ...

    async def put_result_if_absent(
        self,
        workspace_id: UUID,
        fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
        *,
        created_at: datetime,
    ) -> StoredResult:
        """Append once. A fingerprint that already has a result keeps it unchanged."""
        ...

    async def get_pointer(
        self,
        workspace_id: UUID,
        instance: InstanceKey,
    ) -> InstancePointer | None: ...

    async def list_pointers(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> Mapping[InstanceKey, InstancePointer]: ...

    async def set_success_pointer(
        self,
        workspace_id: UUID,
        instance: InstanceKey,
        fingerprint: str,
    ) -> None:
        """Point at ``fingerprint`` and clear the last failure."""
        ...

    async def set_failure_pointer(
        self,
        workspace_id: UUID,
        instance: InstanceKey,
        failure: FailureRecord,
    ) -> None:
        """Keep the last result pointer; replace the last failure."""
        ...

    async def get_item_result(
        self,
        workspace_id: UUID,
        item_fingerprint: str,
    ) -> StoredItemResult | None:
        """A remembered item of a mapped step (ADR 0027)."""
        ...

    async def put_item_result_if_absent(
        self,
        workspace_id: UUID,
        item_fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
        output_metadata: JsonObject,
        *,
        created_at: datetime,
    ) -> StoredItemResult:
        """Append once. An item key that already has an item keeps it unchanged."""
        ...

    async def add_history_entry_if_new(
        self,
        workspace_id: UUID,
        entry: InstanceHistoryEntry,
        *,
        keep: int,
    ) -> InstanceHistoryEntry | None:
        """Append ``entry`` to its instance's output history and trim it to ``keep``.

        An instance whose history already holds ``entry.fingerprint`` gains no entry
        (None). The appended entry is recorded after every entry already there, so
        newest first is the order of appending. The stored result it names must
        exist.
        """
        ...

    async def list_history(
        self,
        workspace_id: UUID,
        instance: InstanceKey,
        *,
        limit: int,
    ) -> list[InstanceHistoryEntry]:
        """The instance's output history, newest first."""
        ...


class RunUnitOfWorkPort(TransactionPort, Protocol):
    @property
    def artifacts(self) -> ArtifactRepositoryPort: ...

    @property
    def runs(self) -> RunRepositoryPort: ...

    @property
    def results(self) -> ResultStoreRepositoryPort: ...


__all__ = [
    "ResultStoreRepositoryPort",
    "RunRepositoryPort",
    "RunUnitOfWorkPort",
]
