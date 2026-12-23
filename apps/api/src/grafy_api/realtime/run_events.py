"""Post-commit Run and instance-state fanout to Project rooms."""

import asyncio
import logging
import time
import weakref
from collections.abc import Callable, Sequence
from contextvars import Context
from dataclasses import dataclass
from uuid import UUID, uuid4

from grafy_core.domain.identity import ActorContext
from grafy_core.domain.run_failures import FailureDetail
from grafy_core.domain.runs import Run
from grafy_core.kernel.instances import InstanceKey
from grafy_core.nodes.context import MAP_ITEMS_PROGRESS_UNIT, NodeExecutionContext
from grafy_core.ports.collaboration import CollaborationUnitOfWorkPort

from grafy_api.features.runs.contracts import InstanceStateSnapshot
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.protocol import (
    ActiveRunSummary,
    ActorPresentation,
    InstanceKeyEntry,
    InstancesChangedMessage,
    InstanceStateEntry,
    NodeProgressMessage,
    RunFinishedMessage,
    RunStartedMessage,
    RunTargetSummary,
)
from grafy_api.realtime.publish import (
    ActorLookup,
    actor_presentation,
    actor_presentation_for,
)

logger = logging.getLogger(__name__)


async def run_summary(
    run: Run, uow_factory: Callable[[], ActorLookup]
) -> ActiveRunSummary:
    starter = None
    if run.started_by_user_id is not None:
        starter = await actor_presentation_for(
            uow_factory, ActorContext(user_id=run.started_by_user_id)
        )
    return _build_run_summary(run, starter)


async def run_summaries(
    runs: Sequence[Run], uow_factory: Callable[[], ActorLookup]
) -> tuple[ActiveRunSummary, ...]:
    user_ids = frozenset(
        run.started_by_user_id for run in runs if run.started_by_user_id is not None
    )
    starters: dict[UUID | None, ActorPresentation | None] = {None: None}
    if user_ids:
        async with uow_factory() as uow:
            users = await uow.identity.get_users(user_ids)
        for user_id in user_ids:
            starters[user_id] = actor_presentation(user_id, users.get(user_id))
    return tuple(
        _build_run_summary(run, starters[run.started_by_user_id]) for run in runs
    )


def _build_run_summary(run: Run, starter: ActorPresentation | None) -> ActiveRunSummary:
    return ActiveRunSummary(
        run_id=run.id,
        graph_id=run.graph_id,
        targets=tuple(
            RunTargetSummary(node_id=target.node_id, call_path=target.call_path)
            for target in run.targets
        ),
        starter=starter,
        started_at=run.created_at,
    )


def instance_key_entry(key: InstanceKey) -> InstanceKeyEntry:
    return InstanceKeyEntry(
        project_id=UUID(key.project_id),
        graph_id=key.graph_id,
        call_path=key.call_path,
        node_id=key.node_id,
        map_index=key.map_index,
    )


#: Detail keys that only the REST routes carry: a mapped step's per-item list
#: is too large to ride in every room frame.
_REST_ONLY_DETAIL_KEYS = frozenset({"items"})


def summary_failure_detail(detail: FailureDetail | None) -> FailureDetail | None:
    """A failure detail without what only the REST routes carry."""

    if detail is None:
        return None
    return {
        key: value for key, value in detail.items() if key not in _REST_ONLY_DETAIL_KEYS
    }


def instance_state_entry(snapshot: InstanceStateSnapshot) -> InstanceStateEntry:
    return InstanceStateEntry(
        **instance_key_entry(snapshot.key).model_dump(),
        state=snapshot.state.value,
        fingerprint=snapshot.fingerprint,
        last_result_fingerprint=snapshot.last_result_fingerprint,
        error=None if snapshot.error is None else snapshot.error[:2000],
        error_code=snapshot.error_code,
        error_detail=summary_failure_detail(snapshot.error_detail),
    )


@dataclass(slots=True)
class _ProgressUpdate:
    workspace_id: UUID
    project_id: UUID
    graph_id: str
    node_id: str
    call_path: tuple[str, ...]
    fingerprint: str
    invocation_path: tuple[int, ...]
    message: str
    current: int | None
    total: int | None
    unit: str | None


class ProjectNodeProgress:
    """One trailing update across all invocations of a computation."""

    def __init__(
        self,
        hub: ProjectRoomHub,
        *,
        interval: float = 0.25,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if interval < 0:
            raise ValueError("Progress interval must not be negative")
        self._hub = hub
        self._interval = interval
        self._clock = clock
        self._computation_id = uuid4()
        self._sequence = 0
        self._lock = asyncio.Lock()
        self._stopped = False
        self._sent_at: float | None = None
        self._pending: _ProgressUpdate | None = None
        self._timer: asyncio.TimerHandle | asyncio.Task[None] | None = None

    async def report_progress(
        self,
        context: NodeExecutionContext,
        message: str,
        *,
        current: int | None,
        total: int | None,
        unit: str | None = None,
    ) -> None:
        if (
            context.project_id is None
            or context.graph_id is None
            or context.node_id is None
            or context.fingerprint is None
        ):
            return
        update = _ProgressUpdate(
            workspace_id=context.workspace_id,
            project_id=context.project_id,
            graph_id=context.graph_id,
            node_id=context.node_id,
            call_path=context.call_path,
            fingerprint=context.fingerprint,
            invocation_path=context.invocation_path,
            message=message,
            current=current,
            total=total,
            unit=unit,
        )
        async with self._lock:
            if self._stopped:
                return
            if unit == MAP_ITEMS_PROGRESS_UNIT:
                # The mapped step already limits its own counter in ItemsProgress.
                await self._publish(update)
                return
            self._pending = update
            if self._sent_at is not None:
                wait = self._sent_at + self._interval - self._clock()
                if wait > 0:
                    if self._timer is None:
                        # Neither the callback nor its context should keep an
                        # abandoned computation (including its secrets) alive.
                        self._timer = asyncio.get_running_loop().call_later(
                            wait,
                            self._wake,
                            weakref.ref[ProjectNodeProgress](self),
                            context=Context(),
                        )
                    return
            await self._cancel_timer()
            await self._flush()

    @staticmethod
    def _wake(ref: weakref.ReferenceType["ProjectNodeProgress"]) -> None:
        reporter = ref()
        if reporter is not None:
            task = asyncio.create_task(reporter._send_trailing())
            reporter._timer = None if task.done() else task

    async def _send_trailing(self) -> None:
        async with self._lock:
            try:
                await self._flush()
            except Exception:
                logger.exception("node_progress_fanout_failed")
            finally:
                self._timer = None

    async def _cancel_timer(self) -> None:
        timer, self._timer = self._timer, None
        if timer is not None:
            timer.cancel()
            if isinstance(timer, asyncio.Task):
                # We hold the lock, so the task has yet to enter _send_trailing.
                await asyncio.wait({timer})

    async def finish(self) -> None:
        async with self._lock:
            self._stopped = True
            await self._cancel_timer()
            await self._flush()

    async def stop(self) -> None:
        async with self._lock:
            self._stopped = True
            self._pending = None
            await self._cancel_timer()

    async def _flush(self) -> None:
        update, self._pending = self._pending, None
        if update is not None:
            self._sent_at = self._clock()
            await self._publish(update)

    async def _publish(self, update: _ProgressUpdate) -> None:
        await self._hub.publish_node_progress(
            workspace_id=update.workspace_id,
            project_id=update.project_id,
            message=NodeProgressMessage(
                instance=InstanceKeyEntry(
                    project_id=update.project_id,
                    graph_id=update.graph_id,
                    node_id=update.node_id,
                    call_path=update.call_path,
                ),
                fingerprint=update.fingerprint,
                computation_id=self._computation_id,
                sequence=self._sequence + 1,
                message=update.message,
                current=update.current,
                total=update.total,
                invocation_path=update.invocation_path,
                unit=update.unit,
            ),
        )
        self._sequence += 1


class ProjectRunEvents:
    def __init__(
        self,
        *,
        hub: ProjectRoomHub,
        uow_factory: Callable[[], CollaborationUnitOfWorkPort],
    ) -> None:
        self._hub = hub
        self._uow_factory = uow_factory

    async def run_started(self, run: Run) -> None:
        try:
            await self._hub.publish_model(
                workspace_id=run.workspace_id,
                project_id=run.project_id,
                message=RunStartedMessage(
                    run=await run_summary(run, self._uow_factory)
                ),
            )
        except Exception:
            logger.exception("run_started_fanout_failed run_id=%s", run.id)

    async def run_finished(self, run: Run) -> None:
        try:
            await self._hub.publish_run_finished(
                workspace_id=run.workspace_id,
                project_id=run.project_id,
                message=RunFinishedMessage(
                    run_id=run.id,
                    status=run.status.value,
                    error=None if run.error is None else run.error[:2000],
                    error_code=run.error_code,
                    error_detail=summary_failure_detail(run.error_detail),
                ),
            )
        except Exception:
            logger.exception("run_finished_fanout_failed run_id=%s", run.id)

    async def instances_changed(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        changed: Sequence[InstanceStateSnapshot],
        removed: Sequence[InstanceKey],
    ) -> None:
        try:
            async with self._uow_factory() as uow:
                head = await uow.collaboration.get_head(workspace_id, project_id)
            if head is None:
                return
            await self._hub.publish_instances_changed(
                workspace_id=workspace_id,
                project_id=project_id,
                message=InstancesChangedMessage(
                    changed=tuple(instance_state_entry(item) for item in changed),
                    removed=tuple(instance_key_entry(key) for key in removed),
                    head_sequence=head.collaboration_sequence,
                ),
            )
        except Exception:
            logger.exception("instance_state_fanout_failed project_id=%s", project_id)
