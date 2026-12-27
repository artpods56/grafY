"""Ready-set scheduler: Runs are demand sets over single-flight computations."""

import asyncio
import contextlib
import contextvars
import logging
from collections import deque
from collections.abc import Awaitable, Callable, Mapping, Sequence
from uuid import UUID
from dataclasses import dataclass, field
from datetime import UTC, datetime
from types import MappingProxyType
from typing import Literal, Protocol

from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.run_failures import failure_code_of, failure_detail_of
from grafy_core.kernel.instances import ExpandedInstance, InstanceKey
from grafy_core.kernel.lifecycle import (
    TERMINAL_STATES,
    ComputationEvent,
    ComputationState,
    transition,
)
from grafy_core.kernel.results import FailureRecord, ResultStore, SuccessContext

logger = logging.getLogger(__name__)

type RunId = str


class SchedulerListener(Protocol):
    """Told, synchronously, that one computation moved to a new state.

    Called inside ``_apply`` with no await point of its own, so a listener runs
    on the thread of whoever moved the computation: it must not raise, must not
    block and must not await. Anything slower than setting a flag belongs to the
    listener's own task.
    """

    def computation_changed(
        self,
        fingerprint: str,
        state: ComputationState,
    ) -> None: ...


@dataclass(frozen=True, slots=True)
class ComputationPlan:
    """One unit of work, keyed by fingerprint.

    ``instances`` are every instance whose current fingerprint is
    ``fingerprint`` (two calls with the same inputs share one computation);
    ``representative`` is the one handed to the runner. ``depends_on`` lists
    fingerprints of upstream computations that are in the same plan, i.e. that
    were stale; fresh upstreams are not listed.
    """

    fingerprint: str
    representative: ExpandedInstance
    instances: tuple[InstanceKey, ...]
    depends_on: frozenset[str]
    upstream_fingerprints: Mapping[InstanceKey, str]
    # The provider instances this computation builds in-process. Empty for a
    # computation that reads only stored artifacts. Not mutated.
    service_sources: Mapping[InstanceKey, ExpandedInstance] = field(
        default_factory=dict[InstanceKey, ExpandedInstance]
    )
    actor_user_id: UUID | None = None
    # The item base of a mapped step (ADR 0027): what its finished items are
    # remembered under. ``None`` when the step is not mapped or nothing asked
    # for its items to be remembered.
    map_base_fingerprint: str | None = None


@dataclass(frozen=True, slots=True)
class RunPlan:
    """The stale part of the upstream closure of a Run's targets."""

    targets: tuple[InstanceKey, ...]
    computations: Mapping[str, ComputationPlan]  # by fingerprint
    # Synchronous and non-blocking, like SchedulerListener, but scoped to demand.
    on_change: Callable[[str, ComputationState], None] | None = None


@dataclass(frozen=True, slots=True)
class ComputationRequest:
    fingerprint: str
    instance: ExpandedInstance
    upstream_fingerprints: Mapping[InstanceKey, str]
    service_sources: Mapping[InstanceKey, ExpandedInstance] = field(
        default_factory=dict[InstanceKey, ExpandedInstance]
    )
    actor_user_id: UUID | None = None
    map_base_fingerprint: str | None = None


type ComputationRunner = Callable[
    [ComputationRequest], Awaitable[Mapping[str, ArtifactOutputValue]]
]
"""Raises to fail. Cancellation arrives as ``asyncio.CancelledError``."""

type SuccessContextFactory = Callable[[ComputationPlan, RunId], SuccessContext]
"""What a finished computation records in its instances' output history.

Called once per successful computation with its plan and the Run whose demand
created it. It must not raise; a failure records the history without context.
"""


@dataclass(frozen=True, slots=True)
class RunResult:
    run_id: RunId
    status: Literal["succeeded", "failed", "cancelled"]
    computations: Mapping[str, ComputationState]  # fingerprint -> final state
    # fingerprint -> what the failed computation recorded, in plan order
    failures: Mapping[str, FailureRecord]


class Scheduler(Protocol):
    """One concurrency budget; single-flight per fingerprint across Runs."""

    async def submit(self, run_id: RunId, plan: RunPlan) -> None:
        """Register a Run's demand. A fingerprint already in flight gains this
        Run as a demander; one with a stored result is skipped; a terminal
        failed/skipped/cancelled one is replaced by a fresh attempt."""
        ...

    async def cancel(self, run_id: RunId) -> None:
        """Withdraw this Run's demand. A computation is cancelled only when no
        active Run still demands it."""
        ...

    async def wait(self, run_id: RunId) -> RunResult: ...

    def in_flight(self, fingerprint: str) -> Literal["queued", "running"] | None: ...


_FAILED_STATES: frozenset[ComputationState] = frozenset(
    {ComputationState.FAILED, ComputationState.SKIPPED}
)
"""Upstream outcomes that make a pending computation skipped rather than run."""

_UNHEALTHY_STATES: frozenset[ComputationState] = _FAILED_STATES | frozenset(
    {ComputationState.CANCELLED}
)
"""Outcomes that keep a Run from reporting success."""


@dataclass(eq=False)
class _Computation:
    """One attempt at one fingerprint, shared by every Run that joined it."""

    plan: ComputationPlan
    state: ComputationState = ComputationState.PENDING
    demanders: set[RunId] = field(default_factory=set)
    task: asyncio.Task[None] | None = None
    dependencies: set[_Computation] = field(default_factory=set)
    dependents: dict[_Computation, None] = field(default_factory=dict)
    failure: FailureRecord | None = None
    # The Run whose demand created this attempt: a computation shared by several
    # Runs is credited to the first one in its instances' output history.
    created_by: RunId | None = None
    # Dispatch happens in whichever task freed the slot, often another Run's. The
    # computation keeps the context of the demand that created it instead.
    context: contextvars.Context = field(default_factory=contextvars.copy_context)


@dataclass
class _Run:
    """A demand set: the computation objects this Run joined, in plan order."""

    run_id: RunId
    remaining: int
    on_change: Callable[[str, ComputationState], None] | None = None
    joined: list[_Computation] = field(default_factory=list)
    withdrawn: bool = False
    done: asyncio.Event = field(default_factory=asyncio.Event)
    result: RunResult | None = None


def _run_result(run: _Run) -> RunResult:
    states = {record.plan.fingerprint: record.state for record in run.joined}
    failures = {
        record.plan.fingerprint: record.failure
        or FailureRecord(
            fingerprint=record.plan.fingerprint,
            message="",
            failed_at=datetime.now(UTC),
            code="internal",
        )
        for record in run.joined
        if record.state is ComputationState.FAILED
    }
    status: Literal["succeeded", "failed", "cancelled"]
    if run.withdrawn:
        status = "cancelled"
    elif any(state in _UNHEALTHY_STATES for state in states.values()):
        status = "failed"
    else:
        status = "succeeded"
    return RunResult(
        run_id=run.run_id,
        status=status,
        computations=MappingProxyType(states),
        failures=MappingProxyType(failures),
    )


class _Scheduler:
    """One ready set, one concurrency budget, one attempt per fingerprint.

    The only mutable scheduler state is a record per fingerprint and a record per
    Run. Every state change funnels through ``lifecycle.transition`` and is
    followed by a dispatch, which is synchronous: nothing here
    sleeps, polls or sets a timer, so a Run finishes exactly when the last
    computation it joined reaches a terminal state.
    """

    def __init__(
        self,
        *,
        store: ResultStore,
        runner: ComputationRunner,
        concurrency: int,
        listener: SchedulerListener | None = None,
        success_context: SuccessContextFactory | None = None,
    ) -> None:
        if concurrency < 1:
            raise ValueError(f"concurrency must be at least 1, got {concurrency}")
        self._store = store
        self._runner = runner
        self._concurrency = concurrency
        self._listener = listener
        self._success_context = success_context
        # The one attempt per fingerprint that Runs may currently join. A fresh
        # attempt for a terminal fingerprint replaces the entry, so an old Run
        # keeps its own record and its own answer.
        self._records: dict[str, _Computation] = {}
        self._runs: dict[RunId, _Run] = {}
        self._pending: deque[_Computation] = deque()
        self._completed: deque[_Run] = deque()
        self._ready: deque[_Computation] = deque()
        self._running: set[_Computation] = set()

    # Demand ---------------------------------------------------------------

    async def submit(self, run_id: RunId, plan: RunPlan) -> None:
        """Join every computation of ``plan``, creating the ones that are missing.

        Validation runs first and registers nothing, so a rejected plan leaves no
        half-known Run behind.
        """
        if run_id in self._runs:
            raise ValueError(f"Run {run_id!r} has already been submitted")

        computations = plan.computations
        for fingerprint, computation in computations.items():
            for dependency in sorted(computation.depends_on):
                if dependency in computations:
                    continue
                if await self._store.get_result(dependency) is not None:
                    continue
                raise ValueError(
                    f"Computation {fingerprint!r} depends on {dependency!r}, which "
                    "is neither a computation of this plan nor a stored result: a "
                    "plan must be closed under its dependencies"
                )

        run = _Run(run_id=run_id, remaining=len(computations), on_change=plan.on_change)
        self._runs[run_id] = run
        joined: dict[str, _Computation] = {}
        for fingerprint, computation in computations.items():
            joined[fingerprint] = await self._join(run_id, computation)
            record = joined[fingerprint]
            run.joined.append(record)
            if run.on_change is not None:
                run.on_change(fingerprint, record.state)
            if record.state in TERMINAL_STATES:
                run.remaining -= 1
        if not run.remaining:
            self._completed.append(run)
        for fingerprint, computation in computations.items():
            self._wire(joined[fingerprint], joined, computation.depends_on)

        self._dispatch()

    async def _join(
        self,
        run_id: RunId,
        computation: ComputationPlan,
    ) -> _Computation:
        fingerprint = computation.fingerprint
        if await self._store.get_result(fingerprint) is not None:
            # Reported as succeeded and never scheduled. This record is not in
            # ``_records``: it belongs to this Run alone and is already terminal.
            return _Computation(plan=computation, state=ComputationState.SUCCEEDED)

        record = self._records.get(fingerprint)
        if record is None or record.state in TERMINAL_STATES:
            # No attempt yet, or the last one failed, was skipped or was
            # cancelled: a rerun retries, so this is a fresh attempt.
            record = _Computation(plan=computation, created_by=run_id)
            self._records[fingerprint] = record
        record.demanders.add(run_id)
        return record

    def _wire(
        self,
        record: _Computation,
        joined: Mapping[str, _Computation],
        depends_on: frozenset[str],
    ) -> None:
        """Point the record at the objects this Run joined for its upstreams."""
        if record.state is not ComputationState.PENDING:
            return
        for dependency in sorted(depends_on):
            upstream = joined.get(dependency)
            # A dependency outside ``joined`` is satisfied by the result store and
            # needs no edge: it can never stop this computation from running.
            if upstream is None or upstream in record.dependencies:
                continue
            if upstream.state is ComputationState.SUCCEEDED:
                continue
            record.dependencies.add(upstream)
            if upstream.state not in TERMINAL_STATES:
                upstream.dependents[record] = None
        self._pending.append(record)

    # Cancellation ---------------------------------------------------------

    async def cancel(self, run_id: RunId) -> None:
        """Withdraw this Run's demand. Computations nobody else wants follow it."""
        run = self._runs.get(run_id)
        if run is None or run.result is not None:
            return
        run.withdrawn = True

        tasks: list[asyncio.Task[None]] = []
        for record in run.joined:
            if record.state not in TERMINAL_STATES and run.on_change is not None:
                run.on_change(record.plan.fingerprint, ComputationState.CANCELLED)
            record.demanders.discard(run_id)
            if record.state in TERMINAL_STATES or record.demanders:
                # Another Run still needs it: its outcome is that Run's business.
                continue
            self._apply(record, ComputationEvent.CANCEL)
            self._running.discard(record)
            if record.task is not None:
                record.task.cancel()
                tasks.append(record.task)
        for task in tasks:
            # The runner sees ``CancelledError`` before the withdrawal returns.
            with contextlib.suppress(asyncio.CancelledError):
                await task

        # The withdrawn Run is answered now, with the states its computations
        # have at this moment. It does not wait for a computation that another
        # Run still demands.
        self._finish_run(run)
        self._dispatch()

    # Waiting and reading --------------------------------------------------

    async def wait(self, run_id: RunId) -> RunResult:
        run = self._runs.get(run_id)
        if run is None:
            raise KeyError(f"Unknown run {run_id!r}")
        await run.done.wait()
        if run.result is None:  # pragma: no cover - the event is set with it
            raise RuntimeError(f"Run {run_id!r} completed without a result")
        return run.result

    def in_flight(self, fingerprint: str) -> Literal["queued", "running"] | None:
        record = self._records.get(fingerprint)
        if record is None:
            return None
        if record.state in (ComputationState.PENDING, ComputationState.READY):
            return "queued"
        if record.state is ComputationState.RUNNING:
            return "running"
        return None

    # Dispatch -------------------------------------------------------------

    def _dispatch(self) -> None:
        self._resolve_pending()
        self._start_ready()
        self._complete_runs()

    def _resolve_pending(self) -> None:
        """Propagate terminal outcomes iteratively, even for reverse-order plans."""
        while self._pending:
            record = self._pending.popleft()
            if record.state is not ComputationState.PENDING:
                continue
            if not record.dependencies:
                self._apply(record, ComputationEvent.DEPENDENCIES_SATISFIED)
                self._ready.append(record)
            elif any(dep.state in _FAILED_STATES for dep in record.dependencies):
                self._apply(record, ComputationEvent.SKIP)
            elif any(
                dep.state is ComputationState.CANCELLED for dep in record.dependencies
            ):
                self._apply(record, ComputationEvent.CANCEL)

    def _start_ready(self) -> None:
        while len(self._running) < self._concurrency and self._ready:
            record = self._ready.popleft()
            if record.state is not ComputationState.READY:
                # Cancelled while it waited its turn; the budget never moved.
                continue
            self._apply(record, ComputationEvent.START)
            self._running.add(record)
            record.task = asyncio.create_task(
                self._execute(record), context=record.context
            )

    async def _execute(self, record: _Computation) -> None:
        fingerprint = record.plan.fingerprint
        request = ComputationRequest(
            fingerprint=fingerprint,
            instance=record.plan.representative,
            upstream_fingerprints=record.plan.upstream_fingerprints,
            service_sources=record.plan.service_sources,
            actor_user_id=record.plan.actor_user_id,
            map_base_fingerprint=record.plan.map_base_fingerprint,
        )
        try:
            outputs = await self._runner(request)
            # The result belongs to the fingerprint the computation started with,
            # even if the document moved on while the runner was out.
            await self._store.put_result(fingerprint, outputs)
            context = self._context_of(record)
            for instance in record.plan.instances:
                await self._store.record_success(instance, fingerprint, context=context)
        except asyncio.CancelledError:
            # ``cancel`` already moved this computation to cancelled; the record
            # is not ours to touch again, only to leave.
            raise
        except Exception as exc:
            # Failures live on the instance pointers, never in the result store.
            # The exception says why with its code and detail; anything that
            # says nothing is a problem in Grafy, ``internal``.
            record.failure = FailureRecord(
                fingerprint=fingerprint,
                message=str(exc) or exc.__class__.__name__,
                failed_at=datetime.now(UTC),
                code=failure_code_of(exc),
                detail=failure_detail_of(exc),
            )
            # A pointer keeps no traceback, so the traceback and its causes are
            # logged here or lost.
            logger.error(
                "computation_failed node_id=%s graph_id=%s",
                record.plan.representative.key.node_id,
                record.plan.representative.node.graph_id,
                exc_info=exc,
            )
            try:
                await self._record_failure(record)
            except Exception:
                logger.exception(
                    "computation_failure_not_recorded fingerprint=%s", fingerprint
                )
            self._finish(record, ComputationEvent.FAIL)
        else:
            self._finish(record, ComputationEvent.SUCCEED)

    def _context_of(self, record: _Computation) -> SuccessContext | None:
        if self._success_context is None or record.created_by is None:
            return None
        try:
            return self._success_context(record.plan, record.created_by)
        except Exception:
            # History without context still says when; it never fails a result.
            logger.exception(
                "computation_success_context_failed fingerprint=%s",
                record.plan.fingerprint,
            )
            return None

    async def _record_failure(self, record: _Computation) -> None:
        failure = record.failure
        if failure is None:  # pragma: no cover - set just before the call
            return
        for instance in record.plan.instances:
            await self._store.record_failure(instance, failure)

    def _apply(self, record: _Computation, event: ComputationEvent) -> None:
        state = transition(record.state, event)
        record.state = state
        for run_id in record.demanders:
            notify = self._runs[run_id].on_change
            if notify is not None:
                notify(record.plan.fingerprint, state)
        if self._listener is not None:
            # Only ``_apply`` announces: it is the one place a state is written,
            # so every transition is reported exactly once and nothing else is.
            self._listener.computation_changed(record.plan.fingerprint, state)

        if state in TERMINAL_STATES:
            self._notify_terminal(record)

    def _notify_terminal(self, record: _Computation) -> None:
        for run_id in record.demanders:
            run = self._runs[run_id]
            run.remaining -= 1
            if not run.remaining:
                self._completed.append(run)

        # A skipped or cancelled attempt may still have live upstreams.
        for dependency in record.dependencies:
            dependency.dependents.pop(record, None)
        record.dependencies.clear()
        for dependent in record.dependents:
            if record.state is ComputationState.SUCCEEDED:
                dependent.dependencies.remove(record)
                if dependent.dependencies:
                    continue
            self._pending.append(dependent)
        record.dependents.clear()

    def _finish(self, record: _Computation, event: ComputationEvent) -> None:
        if record.state in TERMINAL_STATES:
            # Cancelled in the middle of writing to the store: the withdrawal won.
            return
        self._apply(record, event)
        self._running.discard(record)
        self._dispatch()

    def _complete_runs(self) -> None:
        while self._completed:
            run = self._completed.popleft()
            if run.result is None:
                self._finish_run(run)

    def _finish_run(self, run: _Run) -> None:
        run.result = _run_result(run)
        for record in run.joined:
            record.demanders.discard(run.run_id)
            if (
                not record.demanders
                and self._records.get(
                    record.plan.fingerprint,
                )
                is record
            ):
                # Nobody remembers this attempt any more. A later Run that needs
                # the fingerprint reads the store, or starts a fresh attempt.
                del self._records[record.plan.fingerprint]
        run.joined.clear()
        run.done.set()


def build_scheduler(
    *,
    store: ResultStore,
    runner: ComputationRunner,
    concurrency: int,
    listener: SchedulerListener | None = None,
    success_context: SuccessContextFactory | None = None,
) -> Scheduler:
    return _Scheduler(
        store=store,
        runner=runner,
        concurrency=concurrency,
        listener=listener,
        success_context=success_context,
    )


__all__: Sequence[str] = [
    "ComputationPlan",
    "ComputationRequest",
    "ComputationRunner",
    "RunId",
    "RunPlan",
    "RunResult",
    "Scheduler",
    "SchedulerListener",
    "SuccessContextFactory",
    "build_scheduler",
]
