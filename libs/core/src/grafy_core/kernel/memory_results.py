"""In-memory ``ResultStore`` (ADR 0020).

Results and remembered map items are appended once and never mutated; the only
mutable records are the per-instance pointer to its last result and last failure,
and the instance's bounded output history.
"""

import copy
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from types import MappingProxyType
from uuid import UUID, uuid4

from grafy_core.artifacts import JsonObject

from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.results import (
    INSTANCE_HISTORY_LIMIT,
    FailureRecord,
    InstanceHistoryEntry,
    InstancePointer,
    StoredItemResult,
    StoredResult,
    SuccessContext,
)


def _copied_outputs(
    outputs: Mapping[str, ArtifactOutputValue],
) -> Mapping[str, ArtifactOutputValue]:
    return MappingProxyType(
        {port: value.model_copy(deep=True) for port, value in outputs.items()}
    )


class InMemoryResultStore:
    """Dictionary-backed ``ResultStore`` for tests and single-process runs."""

    def __init__(self) -> None:
        self._results: dict[str, StoredResult] = {}
        self._pointers: dict[InstanceKey, InstancePointer] = {}
        self._items: dict[str, StoredItemResult] = {}
        # Newest first, at most INSTANCE_HISTORY_LIMIT per instance.
        self._history: dict[InstanceKey, list[InstanceHistoryEntry]] = {}

    async def snapshot_inputs(
        self, project_id: UUID, fingerprints: set[str]
    ) -> tuple[set[str], Mapping[InstanceKey, InstancePointer]]:
        pointers = {
            key: value
            for key, value in self._pointers.items()
            if key.project_id == str(project_id)
        }
        return fingerprints.intersection(self._results), pointers

    async def get_results(self, fingerprints: set[str]) -> dict[str, StoredResult]:
        return {fp: self._results[fp] for fp in fingerprints if fp in self._results}

    async def get_result(self, fingerprint: str) -> StoredResult | None:
        return self._results.get(fingerprint)

    async def put_result(
        self,
        fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
    ) -> StoredResult:
        existing = self._results.get(fingerprint)
        if existing is not None:
            return existing
        stored = StoredResult(
            fingerprint=fingerprint,
            outputs=_copied_outputs(outputs),
            created_at=datetime.now(UTC),
        )
        self._results[fingerprint] = stored
        return stored

    async def get_pointer(self, instance: InstanceKey) -> InstancePointer | None:
        return self._pointers.get(instance)

    async def record_success(
        self,
        instance: InstanceKey,
        fingerprint: str,
        *,
        context: SuccessContext | None = None,
    ) -> None:
        if fingerprint not in self._results:
            raise KeyError(f"No stored result for fingerprint {fingerprint!r}")
        previous = self._pointers.get(instance)
        self._pointers[instance] = InstancePointer(
            last_result_fingerprint=fingerprint,
            last_failure=None,
        )
        if previous is not None and previous.last_result_fingerprint == fingerprint:
            return
        self._append_history(instance, fingerprint, context or SuccessContext())

    def _append_history(
        self, instance: InstanceKey, fingerprint: str, context: SuccessContext
    ) -> None:
        history = self._history.setdefault(instance, [])
        if any(entry.fingerprint == fingerprint for entry in history):
            return
        recorded_at = datetime.now(UTC)
        if history and recorded_at <= history[0].recorded_at:
            # Newest first must hold even inside one clock tick.
            recorded_at = history[0].recorded_at + timedelta(microseconds=1)
        history.insert(
            0,
            InstanceHistoryEntry(
                id=uuid4(),
                instance=instance,
                fingerprint=fingerprint,
                recorded_at=recorded_at,
                run_id=context.run_id,
                started_by_user_id=context.started_by_user_id,
                settings=copy.deepcopy(context.settings),
            ),
        )
        del history[INSTANCE_HISTORY_LIMIT:]

    async def get_history(
        self, instance: InstanceKey, *, limit: int = INSTANCE_HISTORY_LIMIT
    ) -> list[InstanceHistoryEntry]:
        return [
            InstanceHistoryEntry(
                id=entry.id,
                instance=entry.instance,
                fingerprint=entry.fingerprint,
                recorded_at=entry.recorded_at,
                run_id=entry.run_id,
                started_by_user_id=entry.started_by_user_id,
                settings=copy.deepcopy(entry.settings),
            )
            for entry in self._history.get(instance, [])[:limit]
        ]

    async def record_failure(
        self,
        instance: InstanceKey,
        failure: FailureRecord,
    ) -> None:
        existing = self._pointers.get(instance)
        self._pointers[instance] = InstancePointer(
            last_result_fingerprint=(
                None if existing is None else existing.last_result_fingerprint
            ),
            last_failure=failure,
        )

    async def get_item_result(self, item_fingerprint: str) -> StoredItemResult | None:
        stored = self._items.get(item_fingerprint)
        return None if stored is None else _copied_item(stored)

    async def put_item_result(
        self,
        item_fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
        output_metadata: JsonObject,
    ) -> StoredItemResult:
        stored = self._items.get(item_fingerprint)
        if stored is None:
            stored = StoredItemResult(
                item_fingerprint=item_fingerprint,
                outputs=_copied_outputs(outputs),
                output_metadata=copy.deepcopy(output_metadata),
                created_at=datetime.now(UTC),
            )
            self._items[item_fingerprint] = stored
        return _copied_item(stored)


def _copied_item(stored: StoredItemResult) -> StoredItemResult:
    """A caller may change the metadata it is handed; the stored item stays."""
    return StoredItemResult(
        item_fingerprint=stored.item_fingerprint,
        outputs=stored.outputs,
        output_metadata=copy.deepcopy(stored.output_metadata),
        created_at=stored.created_at,
    )


__all__ = ["InMemoryResultStore"]
