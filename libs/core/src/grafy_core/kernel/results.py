"""Append-only result store port (ADR 0020).

Fingerprint -> successful outputs, plus one mutable pointer per instance to its
last result and last failure. Failures are never stored by fingerprint.

Beside the results, the store remembers each finished item of a mapped step
under its item key (ADR 0027), so a step that stopped or failed part way reads
only the items it has not finished yet when it runs again. Item results are
append-only too, and no pointer names them.

Each instance also keeps an output history: the results its pointer moved to,
newest first, at most ``INSTANCE_HISTORY_LIMIT`` of them, each with the Run, the
person and the settings that produced it. A result already in an instance's
history is not recorded again when the pointer returns to it (an Undo, a
Restore, a value set back): the history records computations, not pointer moves.
"""

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Protocol
from uuid import UUID

from grafy_core.artifacts import JsonObject
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.run_failures import FailureCode, FailureDetail
from grafy_core.kernel.instances import InstanceKey


@dataclass(frozen=True, slots=True)
class StoredResult:
    fingerprint: str
    outputs: Mapping[str, ArtifactOutputValue]
    created_at: datetime


@dataclass(frozen=True, slots=True)
class StoredItemResult:
    """What one item of a mapped step produced, under its item key.

    ``output_metadata`` is what the item recorded on its execution context; the
    step merges it into its output sequences exactly as it does for an item
    that ran, so a remembered item reads the same downstream.
    """

    item_fingerprint: str
    outputs: Mapping[str, ArtifactOutputValue]
    # A dict, so it is left out of the hash; it still takes part in equality.
    output_metadata: JsonObject = field(hash=False)
    created_at: datetime


@dataclass(frozen=True, slots=True)
class FailureRecord:
    """The last failure of an instance at one fingerprint.

    ``code`` and ``detail`` say why in words a client can phrase; ``message`` is
    the failing code's own sentence. A failure recorded before codes existed has
    neither.
    """

    fingerprint: str
    message: str
    failed_at: datetime
    code: FailureCode | None = None
    # A dict, so it is left out of the hash; it still takes part in equality.
    detail: FailureDetail | None = field(default=None, hash=False)


#: How many history entries an instance keeps; older ones are trimmed on append.
INSTANCE_HISTORY_LIMIT = 20


@dataclass(frozen=True, slots=True)
class SuccessContext:
    """What produced the result an instance is pointed at, for its history.

    ``run_id`` is the Run whose demand created the computation (the first demander
    when several Runs share it). ``settings`` is the step's public config and its
    engines' operators and public config, never a secret.
    """

    run_id: UUID | None = None
    started_by_user_id: UUID | None = None
    # A dict, so it is left out of the hash; it still takes part in equality.
    settings: JsonObject | None = field(default=None, hash=False)


@dataclass(frozen=True, slots=True)
class InstanceHistoryEntry:
    """One result an instance pointed at, and what produced it."""

    id: UUID
    instance: InstanceKey
    fingerprint: str
    recorded_at: datetime
    run_id: UUID | None
    started_by_user_id: UUID | None
    # A dict, so it is left out of the hash; it still takes part in equality.
    settings: JsonObject | None = field(hash=False)


@dataclass(frozen=True, slots=True)
class InstancePointer:
    last_result_fingerprint: str | None
    last_failure: FailureRecord | None


class ResultStore(Protocol):
    async def snapshot_inputs(
        self, project_id: UUID, fingerprints: set[str]
    ) -> tuple[set[str], Mapping[InstanceKey, InstancePointer]]:
        """Stored fingerprints and current project pointers, without output payloads."""
        ...

    async def get_results(self, fingerprints: set[str]) -> dict[str, StoredResult]: ...

    async def get_result(self, fingerprint: str) -> StoredResult | None: ...

    async def put_result(
        self,
        fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
    ) -> StoredResult:
        """Append once. If the fingerprint already has a result, return it unchanged."""
        ...

    async def get_pointer(self, instance: InstanceKey) -> InstancePointer | None: ...

    async def record_success(
        self,
        instance: InstanceKey,
        fingerprint: str,
        *,
        context: SuccessContext | None = None,
    ) -> None:
        """Point the instance at a stored result and clear its last failure.

        When the pointer moves to a result the instance's history does not hold,
        the result is appended to it with ``context`` (or no context), and the
        history is trimmed to ``INSTANCE_HISTORY_LIMIT`` in the same write.
        """
        ...

    async def get_history(
        self, instance: InstanceKey, *, limit: int = INSTANCE_HISTORY_LIMIT
    ) -> list[InstanceHistoryEntry]:
        """The instance's history, newest first."""
        ...

    async def record_failure(
        self,
        instance: InstanceKey,
        failure: FailureRecord,
    ) -> None:
        """Keep the last result pointer; replace the last failure."""
        ...

    async def get_item_result(self, item_fingerprint: str) -> StoredItemResult | None:
        """The remembered item under ``item_fingerprint``, if any."""
        ...

    async def put_item_result(
        self,
        item_fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
        output_metadata: JsonObject,
    ) -> StoredItemResult:
        """Append once. A key that already has an item keeps it unchanged."""
        ...
