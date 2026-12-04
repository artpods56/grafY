"""Append-only result store port (ADR 0020).

Fingerprint -> successful outputs, plus one mutable pointer per instance to its
last result and last failure. Failures are never stored by fingerprint.
"""

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Protocol

from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.run_failures import FailureCode, FailureDetail
from grafy_core.kernel.instances import InstanceKey


@dataclass(frozen=True, slots=True)
class StoredResult:
    fingerprint: str
    outputs: Mapping[str, ArtifactOutputValue]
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


@dataclass(frozen=True, slots=True)
class InstancePointer:
    last_result_fingerprint: str | None
    last_failure: FailureRecord | None


class ResultStore(Protocol):
    async def get_result(self, fingerprint: str) -> StoredResult | None: ...

    async def put_result(
        self,
        fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
    ) -> StoredResult:
        """Append once. If the fingerprint already has a result, return it unchanged."""
        ...

    async def get_pointer(self, instance: InstanceKey) -> InstancePointer | None: ...

    async def record_success(self, instance: InstanceKey, fingerprint: str) -> None:
        """Point the instance at a stored result and clear its last failure."""
        ...

    async def record_failure(
        self,
        instance: InstanceKey,
        failure: FailureRecord,
    ) -> None:
        """Keep the last result pointer; replace the last failure."""
        ...
