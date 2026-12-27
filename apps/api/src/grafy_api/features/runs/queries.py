"""Read Run history and derive instance state without starting a scheduler."""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass, replace
from uuid import UUID

from grafy_core.domain.runs import Run
from grafy_core.kernel.expansion import expand_canvas
from grafy_core.kernel.fingerprints import compute_fingerprints
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.results import (
    INSTANCE_HISTORY_LIMIT,
    FailureRecord,
    InstanceHistoryEntry,
    InstancePointer,
    StoredResult,
)
from grafy_core.kernel.state import (
    InFlightView,
    InstanceState,
    instance_state_from_inputs,
)
from grafy_core.ports.runs import RunUnitOfWorkPort

from grafy_api.features.runs._engine.planning import (
    RunPlanning,
    describe_key,
)
from grafy_api.features.runs._engine.runtime import ProjectRuntimes
from grafy_api.features.runs.contracts import (
    InstanceStateSnapshot,
    RunNotFoundError,
    RunRejectedError,
)


async def _estimate_steps(uow: RunUnitOfWorkPort, run: Run) -> None:
    """Bound the read to one preceding plan. Never borrow another call's time."""
    earlier = await uow.runs.list_for_project(
        run.workspace_id,
        run.project_id,
        before=run,
        scope_graph_id=run.scope_graph_id,
        limit=1,
    )
    if not earlier or earlier[0].is_active:
        return
    prior = await uow.runs.get(run.workspace_id, run.project_id, earlier[0].id)
    if prior is None:
        return
    durations: dict[tuple[str, tuple[str, ...], str], int] = {}
    for step in prior.steps:
        if step.status != "succeeded" or not step.started_at or not step.finished_at:
            continue
        elapsed = step.finished_at - step.started_at
        durations[step.node_id, step.call_path, step.operator_id] = max(
            1, round(elapsed.total_seconds() * 1000)
        )
    run.steps = tuple(
        replace(
            step,
            expected_ms=durations.get((step.node_id, step.call_path, step.operator_id)),
        )
        for step in run.steps
    )


class _NoComputationInFlight:
    """The in-flight view of a Project this process is not scheduling."""

    def in_flight(self, fingerprint: str) -> None:
        del fingerprint
        return None


_NO_COMPUTATION = _NoComputationInFlight()


@dataclass(frozen=True, slots=True)
class RunQueries:
    uow_factory: Callable[[], RunUnitOfWorkPort]
    planning: RunPlanning
    projects: ProjectRuntimes

    async def get_run(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        run_id: UUID,
        estimates: bool = False,
    ) -> Run:
        async with self.uow_factory() as uow:
            run = await uow.runs.get(workspace_id, project_id, run_id)
            if estimates and run and run.is_active and run.steps:
                await _estimate_steps(uow, run)
        if run is None:
            raise RunNotFoundError(
                f"Project {project_id} of workspace {workspace_id} has no run {run_id}"
            )
        return run

    async def list_runs(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        active_only: bool = False,
        scope_graph_id: str | None = None,
        before: UUID | None = None,
        limit: int = 50,
    ) -> list[Run]:
        """The Project's Runs newest first, optionally those of one Graph.

        ``before`` names the last Run of the page a client holds; the page after
        it starts at the next older Run. A Run this Project does not hold is
        ``RunNotFoundError``, like reading it.
        """

        async with self.uow_factory() as uow:
            cursor = None
            if before is not None:
                cursor = await uow.runs.get(workspace_id, project_id, before)
                if cursor is None:
                    raise RunNotFoundError(
                        f"Project {project_id} of workspace {workspace_id} has no "
                        f"run {before}"
                    )
            return await uow.runs.list_for_project(
                workspace_id,
                project_id,
                active_only=active_only,
                scope_graph_id=scope_graph_id,
                before=cursor,
                limit=limit,
            )

    async def instance_states(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
    ) -> list[InstanceStateSnapshot]:
        return await self.snapshots(workspace_id=workspace_id, project_id=project_id)

    async def instance_result(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        key: InstanceKey,
    ) -> tuple[InstanceStateSnapshot, StoredResult | None]:
        """An instance's current state and the result it should display.

        When the instance is fresh, its current fingerprint has a stored result
        and takes precedence over any older pointer left from a previous config.
        Otherwise the result is read through the instance's pointer, which lets
        a stale instance keep showing what it last produced.
        """
        (item,) = await self.instance_results(
            workspace_id=workspace_id, project_id=project_id, keys=[key]
        )
        return item

    async def instance_results(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        keys: list[InstanceKey],
    ) -> list[tuple[InstanceStateSnapshot, StoredResult | None]]:
        """Resolve all requested keys against one expansion of the project."""
        snapshots = await self.snapshots(
            workspace_id=workspace_id, project_id=project_id
        )
        by_key = {snapshot.key: snapshot for snapshot in snapshots}
        store = self.projects.store_factory(workspace_id)
        requested: list[InstanceStateSnapshot] = []
        fingerprints: set[str] = set()
        for key in keys:
            snapshot = by_key.get(key)
            if snapshot is None:
                raise RunRejectedError(
                    "unknown_target",
                    f"{describe_key(key)} is not an instance of project {project_id}",
                    node_id=key.node_id,
                )
            requested.append(snapshot)
            if snapshot.last_result_fingerprint is not None:
                fingerprints.add(snapshot.last_result_fingerprint)

        stored = await store.get_results(fingerprints)
        results: list[tuple[InstanceStateSnapshot, StoredResult | None]] = []
        for snapshot in requested:
            fingerprint = snapshot.last_result_fingerprint
            result = None if fingerprint is None else stored.get(fingerprint)
            results.append((snapshot, result))
        return results

    async def instance_history(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        key: InstanceKey,
        limit: int = INSTANCE_HISTORY_LIMIT,
    ) -> tuple[
        InstanceStateSnapshot, list[tuple[InstanceHistoryEntry, StoredResult | None]]
    ]:
        """An instance's state and its output history, newest first.

        Each entry comes with the result it names; a history row keeps its result
        stored, so the result is missing only if it was removed by hand.
        """
        snapshots = await self.snapshots(
            workspace_id=workspace_id,
            project_id=project_id,
        )
        snapshot = next((item for item in snapshots if item.key == key), None)
        if snapshot is None:
            raise RunRejectedError(
                "unknown_target",
                f"{describe_key(key)} is not an instance of project {project_id}",
                node_id=key.node_id,
            )
        store = self.projects.store_factory(workspace_id)
        entries = await store.get_history(key, limit=limit)
        results = await asyncio.gather(
            *(store.get_result(entry.fingerprint) for entry in entries)
        )
        return snapshot, list(zip(entries, results, strict=True))

    async def snapshots(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
    ) -> list[InstanceStateSnapshot]:
        """Every instance on the canvas and inside its calls, with its state.

        A step stands on the canvas once, and once more under every call that
        reaches it. A call that cannot be entered is left out, so one broken part of
        the canvas never hides the state of the rest. A live tool call has no
        instance here: its steps run under ``LIVE_CALL_ID``, which no canvas holds.
        """
        document = await self.planning.documents.head_document(workspace_id, project_id)
        facts = await self.planning.facts.for_project(
            workspace_id=workspace_id,
            project_id=project_id,
            document=document,
        )
        store = self.projects.store_factory(workspace_id)
        runtime = self.projects.active.get((workspace_id, project_id))
        in_flight: InFlightView = (
            _NO_COMPUTATION
            if runtime is None or runtime.scheduler is None
            else runtime.scheduler
        )
        snapshots: list[InstanceStateSnapshot] = []
        expanded = expand_canvas(
            document,
            project_id=str(project_id),
            ports=self.planning.ports,
            tolerant=True,
        )
        fingerprints = compute_fingerprints(expanded, facts)
        existing, pointers = await store.snapshot_inputs(
            project_id, set(fingerprints.values())
        )
        for key in expanded.order:
            fingerprint = fingerprints[key]
            node = expanded.instances[key].node
            execution_local = (
                node.operator_id,
                node.operator_version,
            ) in self.planning.service_operators
            pointer = pointers.get(key)
            state = instance_state_from_inputs(
                fingerprint=fingerprint,
                fresh=fingerprint in existing,
                pointer=pointer,
                in_flight=in_flight,
                execution_local=execution_local,
            )
            if state is None:
                # A service node has no stored result. With nothing in flight
                # and no failure at this fingerprint, it shows no instance state.
                continue
            last_result_fingerprint = (
                fingerprint
                if state is InstanceState.FRESH
                else (None if pointer is None else pointer.last_result_fingerprint)
            )
            failure = _pointer_failure(state, pointer)
            snapshots.append(
                InstanceStateSnapshot(
                    key=key,
                    state=state,
                    fingerprint=fingerprint,
                    last_result_fingerprint=last_result_fingerprint,
                    error=None if failure is None else failure.message,
                    error_code=None if failure is None else failure.code,
                    error_detail=None if failure is None else failure.detail,
                )
            )
        return snapshots


def _pointer_failure(
    state: InstanceState,
    pointer: InstancePointer | None,
) -> FailureRecord | None:
    """The failure an instance carries while failed; nothing else has one."""
    if (
        state is not InstanceState.FAILED
        or pointer is None
        or pointer.last_failure is None
    ):
        return None
    return pointer.last_failure
