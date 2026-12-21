"""Post-commit Run and instance-state fanout to Project rooms."""

import logging
from collections.abc import Callable, Sequence
from uuid import UUID, uuid4

from grafy_core.domain.identity import ActorContext
from grafy_core.domain.run_failures import FailureDetail
from grafy_core.domain.runs import Run
from grafy_core.kernel.instances import InstanceKey
from grafy_core.nodes.context import NodeExecutionContext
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


class ProjectNodeProgress:
    def __init__(self, hub: ProjectRoomHub) -> None:
        self._hub = hub
        self._computation_id = uuid4()
        self._sequence = 0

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
        self._sequence += 1
        await self._hub.publish_node_progress(
            workspace_id=context.workspace_id,
            project_id=context.project_id,
            message=NodeProgressMessage(
                instance=InstanceKeyEntry(
                    project_id=context.project_id,
                    graph_id=context.graph_id,
                    node_id=context.node_id,
                    call_path=context.call_path,
                ),
                fingerprint=context.fingerprint,
                computation_id=self._computation_id,
                sequence=self._sequence,
                message=message,
                current=current,
                total=total,
                invocation_path=context.invocation_path,
                unit=unit,
            ),
        )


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
