"""Runs: a demand for targets to become fresh (ADR 0020).

A Run is bookkeeping only. The results a Run causes belong to node instances and
live in the result store, so a Run record carries no outputs. Any number of Runs
may be active in one Project.
"""

from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from enum import StrEnum
from typing import Literal
from uuid import UUID, uuid4

from grafy_core.domain.run_failures import FailureCode, FailureDetail


class RunStatus(StrEnum):
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"
    # The API owner restarted while the Run was unfinished. Stored results stay
    # valid; a rerun resumes from the fresh frontier.
    INTERRUPTED = "interrupted"


ACTIVE_RUN_STATUSES: frozenset[RunStatus] = frozenset({RunStatus.RUNNING})
FINISHED_RUN_STATUSES: frozenset[RunStatus] = frozenset(RunStatus) - ACTIVE_RUN_STATUSES


class RunTransitionError(ValueError):
    """A finished Run was asked to finish again."""


def _utc_now() -> datetime:
    return datetime.now(UTC)


@dataclass(frozen=True, slots=True)
class RunTarget:
    """One node instance a Run wants fresh.

    ``call_path`` lists the call node ids entered to reach the instance,
    outermost first; it is empty for a step that runs where it stands on the canvas.
    """

    node_id: str
    call_path: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class RunStep:
    """One planned instance. Ordinals and dependencies are local to this Run."""

    ordinal: int
    node_id: str
    call_path: tuple[str, ...]
    operator_id: str
    needs: tuple[int, ...]
    status: Literal[
        "pending",
        "running",
        "succeeded",
        "failed",
        "cancelled",
        "skipped",
        "interrupted",
        "cached",
    ] = "pending"
    started_at: datetime | None = None
    finished_at: datetime | None = None
    # Read-time estimate, never a stored execution interval.
    expected_ms: int | None = None


@dataclass
class Run:
    workspace_id: UUID
    project_id: UUID
    targets: tuple[RunTarget, ...]
    """Empty means every step of ``scope_graph_id``, or of the canvas without one."""
    started_by_user_id: UUID | None
    scope_graph_id: str | None = None
    """The Graph the Run was started for, if it was started for one."""
    id: UUID = field(default_factory=uuid4)
    status: RunStatus = RunStatus.RUNNING
    created_at: datetime = field(default_factory=_utc_now)
    finished_at: datetime | None = None
    error: str | None = None
    """The failing computations' own messages, for logs and old clients."""
    error_code: FailureCode | None = None
    """Why the Run did not succeed: the code of its first failure in plan order."""
    error_detail: FailureDetail | None = None

    steps: tuple[RunStep, ...] = ()
    source_names: tuple[str, ...] | None = None
    """Names of the demand's inputs at start. None predates source snapshots."""

    def __post_init__(self) -> None:
        if self.created_at.tzinfo is None:
            raise ValueError("Run timestamps must be timezone-aware")
        if self.finished_at is not None and self.finished_at.tzinfo is None:
            raise ValueError("Run timestamps must be timezone-aware")

    @property
    def is_active(self) -> bool:
        return self.status in ACTIVE_RUN_STATUSES

    def finish(
        self,
        status: RunStatus,
        *,
        error: str | None = None,
        error_code: FailureCode | None = None,
        error_detail: FailureDetail | None = None,
        at: datetime | None = None,
    ) -> None:
        if status in ACTIVE_RUN_STATUSES:
            raise RunTransitionError("A Run finishes in a finished status")
        if not self.is_active:
            raise RunTransitionError(
                f"Run {self.id} already finished as {self.status.value}"
            )
        stamp = at or _utc_now()
        if stamp.tzinfo is None:
            raise ValueError("Run timestamps must be timezone-aware")
        if status in (RunStatus.INTERRUPTED, RunStatus.CANCELLED):
            self.steps = tuple(
                replace(step, status=status.value, finished_at=stamp)
                if step.status in ("pending", "running")
                else step
                for step in self.steps
            )
        self.status = status
        self.finished_at = stamp
        self.error = error
        self.error_code = error_code
        self.error_detail = None if error_detail is None else dict(error_detail)


__all__ = [
    "RunStep",
    "ACTIVE_RUN_STATUSES",
    "FINISHED_RUN_STATUSES",
    "Run",
    "RunStatus",
    "RunTarget",
    "RunTransitionError",
]
