"""Record and announce Runs, observe their outcomes and settle tasks at shutdown."""

import asyncio
import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from functools import partial
from uuid import UUID

from grafy_core.domain.run_failures import FailureCode, FailureDetail
from grafy_core.domain.runs import Run, RunStatus
from grafy_core.kernel.scheduler import RunPlan, RunResult
from grafy_core.ports.runs import RunUnitOfWorkPort

from grafy_api.features.runs._engine.publishing import InstancePublisher
from grafy_api.features.runs._engine.runtime import ProjectRuntime, ProjectRuntimes
from grafy_api.features.runs._engine.scheduling import RunScheduling, run_error
from grafy_api.features.runs._engine.timeline import RunTimeline
from grafy_api.features.runs.contracts import RunEvents, RunRejectedError

logger = logging.getLogger(__name__)

SHUTDOWN_STOP_TIMEOUT_SECONDS = 5.0
"""How long shutdown waits for a task it wants to stop before it insists.

Long enough for a publish or a Run's finish to land its transaction, short enough that a
task wedged in somebody else's call is reported in this process rather than becoming the
reason the container is killed.
"""


@dataclass
class _WatchedRun:
    """An active Run, the Project it runs in, and the task waiting for it."""

    runtime: ProjectRuntime
    task: asyncio.Task[None]
    admitted: asyncio.Event

    async def wait_started(self) -> None:
        # A disconnected request can abandon this wait without cancelling the owner.
        await self.admitted.wait()
        if self.task.done():
            self.task.result()  # Propagate a failed admission to its caller.


@dataclass
class RunWatchers:
    uow_factory: Callable[[], RunUnitOfWorkPort]
    projects: ProjectRuntimes
    scheduling: RunScheduling
    publisher: InstancePublisher
    events: RunEvents
    active: dict[UUID, _WatchedRun] = field(default_factory=dict, init=False)

    async def start(self, run: Run, runtime: ProjectRuntime, plan: RunPlan) -> Run:
        if self.publisher.closing:
            raise RunRejectedError("service_closing", "Run service is closing")

        # Register one finish writer before the first transaction can make the
        # Run visible. Neither the start request nor a cancel request owns it.
        admitted = asyncio.Event()
        task = asyncio.create_task(self._admit_and_watch(run, runtime, plan, admitted))
        watched = _WatchedRun(runtime, task, admitted)
        self.active[run.id] = watched
        task.add_done_callback(partial(self._retire, run.id))
        await watched.wait_started()
        return run

    def _retire(self, run_id: UUID, task: asyncio.Task[None]) -> None:
        watched = self.active.pop(run_id)
        # A cache hit or failed admission completes without a scheduler wait.
        watched.admitted.set()
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.error(
                "run_watcher_failed run_id=%s",
                run_id,
                exc_info=(type(error), error, error.__traceback__),
            )

    async def _admit_and_watch(
        self, run: Run, runtime: ProjectRuntime, plan: RunPlan, admitted: asyncio.Event
    ) -> None:
        timeline = RunTimeline(plan)
        run.steps = tuple(timeline.steps)
        await self._record(run)
        if not plan.computations:
            await self.events.run_started(run)
            await self.finish(run, runtime, RunStatus.SUCCEEDED)
            return

        scheduler = self.scheduling.scheduler_for(runtime)
        try:
            await scheduler.submit(
                str(run.id), replace(plan, on_change=timeline.observe)
            )
            await self.events.run_started(run)
        except BaseException:
            # Even a partially submitted plan may already own demand.
            await scheduler.cancel(str(run.id))
            raise
        admitted.set()
        await self._watch(run.id, runtime, run, plan, timeline)

    async def _watch(
        self,
        run_id: UUID,
        runtime: ProjectRuntime,
        run: Run,
        plan: RunPlan,
        timeline: RunTimeline,
    ) -> None:
        """Wait this Run out, then be the one that writes its finish.

        `close()` asks this task to stop by setting `runtime.stopping`, rather than
        cancelling it. The difference is the database: a task cancelled inside
        `greenlet_spawn` cannot hand its connection back, and a shutdown that reaches does
        that to whichever task it cancelled, so stopping happens at a point that holds
        nothing. Stopping early also writes nothing: a Run left running is what the next
        startup expects to find, and marks interrupted.
        """

        waiting = asyncio.ensure_future(
            self.scheduling.scheduler_for(runtime).wait(str(run_id))
        )
        stopping = asyncio.ensure_future(runtime.stopping.wait())
        changed = asyncio.create_task(timeline.changed.wait())
        try:
            while True:
                done, _ = await asyncio.wait(
                    {waiting, stopping, changed}, return_when=asyncio.FIRST_COMPLETED
                )
                if waiting in done or stopping in done:
                    break
                batch = timeline.drain()
                try:
                    async with self.uow_factory() as uow:
                        await uow.runs.save_steps(run, batch)
                        await uow.commit()
                except Exception:
                    # The final transaction rewrites the complete snapshot.
                    logger.exception("run_step_flush_failed run_id=%s", run_id)
                changed = asyncio.create_task(timeline.changed.wait())
            if waiting in done:
                run.steps = tuple(timeline.steps)
                result = waiting.result()
                code, detail = _run_failure(result, plan)
                await self.finish(
                    run,
                    runtime,
                    RunStatus(result.status),
                    run_error(result),
                    error_code=code,
                    error_detail=detail,
                )
        finally:
            for task in (waiting, stopping, changed):
                if not task.done():
                    task.cancel()
            await asyncio.gather(waiting, stopping, changed, return_exceptions=True)

    async def finish(
        self,
        run: Run,
        runtime: ProjectRuntime | None,
        status: RunStatus,
        error: str | None = None,
        *,
        error_code: FailureCode | None = None,
        error_detail: FailureDetail | None = None,
    ) -> None:
        run.finish(
            status, error=error, error_code=error_code, error_detail=error_detail
        )
        await self._save(run)
        await self.events.run_finished(run)
        if runtime is not None:
            await self.publisher.publish_now(runtime)

    async def _record(self, run: Run) -> None:
        async with self.uow_factory() as uow:
            await uow.runs.add(run)
            await uow.commit()

    async def _save(self, run: Run) -> None:
        async with self.uow_factory() as uow:
            await uow.runs.save(run)
            if run.steps:
                await uow.runs.save_steps(run, run.steps)
            await uow.commit()

    async def close(self) -> None:
        """Stop every task this service started and forget every Project.

        Runs left running stay running in the store: nobody watched their computations, and
        the next startup marks them interrupted, which is the honest record of what
        happened.

        Nothing here cancels a task that may be holding a database connection. A task
        cancelled inside `greenlet_spawn` abandons that connection: the pool's terminate
        fails with the same `CancelledError`, the aiosqlite worker sits at `tx.get()` for
        ever, and the next checkout from that pool is a request that never returns. What a
        shutdown that reached did was park its test thread in `thread.join()` with the app
        loop idle, forty-five minutes of CI and no failure line.

        So the order is: stop new publishes, settle watchers and publishers, then
        withdraw demand for the Runs we stopped watching. Only a task that
        outlives the deadline is cancelled, and it is named in the log.
        """

        self.publisher.closing = True
        runtimes = list(self.projects.active.values())
        for runtime in runtimes:
            runtime.stopping.set()
        watched = list(self.active.items())
        tasks = [entry.task for _, entry in watched]
        tasks += [
            runtime.publish_task
            for runtime in runtimes
            if runtime.publish_task is not None
        ]
        stragglers = await self._settle(tasks, reason="run_service_close")
        # Withdrawing each Run's demand stops the computations it was the last to need, and
        # comes last on purpose: a watcher that wrote a finish for a Run this service merely
        # stopped watching would be writing a fact nobody observed. The rows stay running,
        # which is what a restart expects to find and mark interrupted.
        # A publish started by the withdrawals above is still this service's to reap.
        late = [
            runtime.publish_task
            for runtime in self.projects.active.values()
            if runtime.publish_task is not None and not runtime.publish_task.done()
        ]
        for run_id, entry in watched:
            if entry.runtime.scheduler is not None:
                await entry.runtime.scheduler.cancel(str(run_id))
        stragglers += await self._settle(late, reason="run_service_close_late_publish")
        self.projects.active.clear()
        if stragglers:
            logger.error(
                "run_service_close_incomplete tasks=%s deadline_seconds=%s",
                len(stragglers),
                SHUTDOWN_STOP_TIMEOUT_SECONDS,
            )

    async def _settle(
        self, tasks: Sequence[asyncio.Task[None]], *, reason: str
    ) -> list[asyncio.Task[None]]:
        """Wait for tasks to stop on their own, then insist, within a deadline.

        Waiting is the point: a publish or a Run's finish is a transaction, and tearing a
        task out of one leaves a connection the pool never gets back. A task still running
        when the deadline passes is cancelled and reported, because a task nobody holds is
        the other way to hang a process.
        """

        live = [task for task in tasks if not task.done()]
        if not live:
            return []
        done, pending = await asyncio.wait(live, timeout=SHUTDOWN_STOP_TIMEOUT_SECONDS)
        await asyncio.gather(*done, return_exceptions=True)
        if not pending:
            return []
        logger.warning(
            "run_service_stop_timeout reason=%s tasks=%s deadline_seconds=%s",
            reason,
            len(pending),
            SHUTDOWN_STOP_TIMEOUT_SECONDS,
        )
        for task in pending:
            task.cancel()
        done, remaining = await asyncio.wait(
            pending, timeout=SHUTDOWN_STOP_TIMEOUT_SECONDS
        )
        await asyncio.gather(*done, return_exceptions=True)
        return list(remaining)


def _run_failure(
    result: RunResult, plan: RunPlan
) -> tuple[FailureCode | None, FailureDetail | None]:
    """Why a Run did not succeed: its first failed computation, in plan order.

    The detail is that computation's own, plus how many computations failed and
    which step the first one was, so a client can name it. A Run that failed with
    no failure of its own (only skipped or cancelled computations) is
    ``internal``. Succeeded and cancelled Runs carry no code.
    """
    if result.status != "failed":
        return None, None
    failures = list(result.failures.values())
    if not failures:
        return "internal", {"failed_steps": 0}
    first = failures[0]
    detail: FailureDetail = dict(first.detail or {})
    detail["failed_steps"] = len(failures)
    computation = plan.computations.get(first.fingerprint)
    if computation is not None:
        key = computation.representative.key
        detail["step"] = {
            "node_id": key.node_id,
            "call_path": list(key.call_path),
        }
    return first.code or "internal", detail
