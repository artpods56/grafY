"""SQL adapters that bind the kernel's Workspace-agnostic seams to persistence.

``PersistentResultStore`` is the kernel ``ResultStore`` for one Workspace: it
binds the Workspace id into every call, so two Workspaces holding the same
fingerprint read and write different rows. Each mutation opens its own
transaction through the injected unit-of-work factory, commits, and releases the
session, which is what lets the scheduler store a result the moment a
computation finishes without holding a transaction across computation work.

``RepositoryProjectDocuments`` reads the live head document of a Project through
the collaboration unit of work; the read is scoped to the Workspace and Project
pair, and a missing Project answers ``NotFoundError`` as the run service expects.

Neither adapter imports HTTP or route modules.
"""

from collections.abc import Callable, Mapping
from datetime import UTC, datetime
from typing import override
from uuid import UUID, uuid4

from grafy_core.artifacts import JsonObject
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.errors import NotFoundError
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import ProjectDocument
from grafy_core.kernel.results import (
    INSTANCE_HISTORY_LIMIT,
    FailureRecord,
    InstanceHistoryEntry,
    InstancePointer,
    ResultStore,
    StoredItemResult,
    StoredResult,
    SuccessContext,
)
from grafy_core.ports.collaboration import CollaborationUnitOfWorkPort
from grafy_core.ports.runs import RunUnitOfWorkPort

from grafy_api.features.runs.contracts import ProjectDocumentSource


class PersistentResultStore(ResultStore):
    """A Workspace-bound ``ResultStore`` over the SQL result-store repository."""

    def __init__(
        self,
        *,
        workspace_id: UUID,
        uow_factory: Callable[[], RunUnitOfWorkPort],
    ) -> None:
        self._workspace_id = workspace_id
        self._uow_factory = uow_factory

    @override
    async def snapshot_inputs(
        self, project_id: UUID, fingerprints: set[str]
    ) -> tuple[set[str], Mapping[InstanceKey, InstancePointer]]:
        async with self._uow_factory() as uow:
            existing = await uow.results.existing_fingerprints(
                self._workspace_id, fingerprints
            )
            pointers = await uow.results.list_pointers(self._workspace_id, project_id)
            return existing, pointers

    @override
    async def get_results(self, fingerprints: set[str]) -> dict[str, StoredResult]:
        if not fingerprints:
            return {}
        async with self._uow_factory() as uow:
            return await uow.results.get_results(self._workspace_id, fingerprints)

    @override
    async def get_result(self, fingerprint: str) -> StoredResult | None:
        async with self._uow_factory() as uow:
            return await uow.results.get_result(self._workspace_id, fingerprint)

    @override
    async def put_result(
        self,
        fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
    ) -> StoredResult:
        async with self._uow_factory() as uow:
            stored = await uow.results.put_result_if_absent(
                self._workspace_id,
                fingerprint,
                outputs,
                created_at=datetime.now(UTC),
            )
            await uow.commit()
            return stored

    @override
    async def get_pointer(self, instance: InstanceKey) -> InstancePointer | None:
        async with self._uow_factory() as uow:
            return await uow.results.get_pointer(self._workspace_id, instance)

    @override
    async def record_success(
        self,
        instance: InstanceKey,
        fingerprint: str,
        *,
        context: SuccessContext | None = None,
    ) -> None:
        # The pointer and the history entry are written together: a history row
        # names exactly the results the instance was pointed at.
        async with self._uow_factory() as uow:
            if (await uow.results.get_result(self._workspace_id, fingerprint)) is None:
                raise KeyError(f"No stored result for fingerprint {fingerprint!r}")
            previous = await uow.results.get_pointer(self._workspace_id, instance)
            await uow.results.set_success_pointer(
                self._workspace_id, instance, fingerprint
            )
            if previous is None or previous.last_result_fingerprint != fingerprint:
                context = context or SuccessContext()
                await uow.results.add_history_entry_if_new(
                    self._workspace_id,
                    InstanceHistoryEntry(
                        id=uuid4(),
                        instance=instance,
                        fingerprint=fingerprint,
                        recorded_at=datetime.now(UTC),
                        run_id=context.run_id,
                        started_by_user_id=context.started_by_user_id,
                        settings=context.settings,
                    ),
                    keep=INSTANCE_HISTORY_LIMIT,
                )
            await uow.commit()

    @override
    async def get_history(
        self, instance: InstanceKey, *, limit: int = INSTANCE_HISTORY_LIMIT
    ) -> list[InstanceHistoryEntry]:
        async with self._uow_factory() as uow:
            return await uow.results.list_history(
                self._workspace_id, instance, limit=limit
            )

    @override
    async def record_failure(
        self,
        instance: InstanceKey,
        failure: FailureRecord,
    ) -> None:
        async with self._uow_factory() as uow:
            await uow.results.set_failure_pointer(self._workspace_id, instance, failure)
            await uow.commit()

    @override
    async def get_item_result(self, item_fingerprint: str) -> StoredItemResult | None:
        async with self._uow_factory() as uow:
            return await uow.results.get_item_result(
                self._workspace_id, item_fingerprint
            )

    @override
    async def put_item_result(
        self,
        item_fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
        output_metadata: JsonObject,
    ) -> StoredItemResult:
        async with self._uow_factory() as uow:
            stored = await uow.results.put_item_result_if_absent(
                self._workspace_id,
                item_fingerprint,
                outputs,
                output_metadata,
                created_at=datetime.now(UTC),
            )
            await uow.commit()
            return stored


class RepositoryProjectDocuments(ProjectDocumentSource):
    """Reads the live Project head document for the run service."""

    def __init__(
        self,
        *,
        uow_factory: Callable[[], CollaborationUnitOfWorkPort],
    ) -> None:
        self._uow_factory = uow_factory

    @override
    async def head_document(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectDocument:
        async with self._uow_factory() as uow:
            head = await uow.collaboration.get_head(workspace_id, project_id)
        if head is None:
            raise NotFoundError("Project", str(project_id))
        return head.document


__all__ = ["PersistentResultStore", "RepositoryProjectDocuments"]
