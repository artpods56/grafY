"""The Run service: Runs as demand over the kernel scheduler (ADR 0020).

Everything the room and the HTTP routes need to know about running a Project goes
through here: start a Run, cancel one, read Runs, read instance state, read an
instance's last result, and hear about document edits. What it is *not* is a
second scheduler: the kernel's ``Scheduler`` owns computations, single-flight per
fingerprint and ref-counted by the Runs that demand them, so two Runs in one
Project share a computation and cancelling one only withdraws its own demand.

The three pieces of local state, and why each is allowed to exist:

* **One scheduler per Project**, built on first use. It is the Project's one
  concurrency budget, and it dies with this process — that is why a restart marks
  unfinished Runs interrupted instead of resuming them.
* **One run watcher task per active Run**, which waits for its Run, writes the
  outcome to the Run record, announces it, and asks for an instance publish. The
  watcher is the only writer of a Run's finish, so a concurrent cancel cannot
  race it for the row.
* **A dirty flag per Project**, which coalesces the many computation transitions of
  one burst into one instance-state publish. State is derived from the document
  and the store rather than carried in the notification, so one bit says all.
"""

from collections.abc import Callable, Collection, Mapping, Sequence
from uuid import UUID

from grafy_core.domain.graph_documents import CanvasOrigin
from grafy_core.domain.runs import Run, RunTarget
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.registry_ports import RegistryPortResolver
from grafy_core.kernel.results import (
    INSTANCE_HISTORY_LIMIT,
    InstanceHistoryEntry,
    ResultStore,
    StoredResult,
)
from grafy_core.plugins import PluginRegistry
from grafy_core.ports.runs import RunUnitOfWorkPort

from grafy_api.features.runs._engine.planning import RunPlanning
from grafy_api.features.runs._engine.publishing import InstancePublisher
from grafy_api.features.runs._engine.runtime import ProjectRuntimes
from grafy_api.features.runs._engine.scheduling import RunScheduling
from grafy_api.features.runs._engine.watchers import RunWatchers
from grafy_api.features.runs.call_graph import CallGraph
from grafy_api.features.runs.call_tool import CallTool
from grafy_api.features.runs.cancel_run import CancelRun
from grafy_api.features.runs.contracts import (
    ComputationRunnerFactory,
    FingerprintFactsFactory,
    InstanceStateSnapshot,
    ProjectDocumentSource,
    RunEvents,
    StartedRun,
    ToolCallResult,
)
from grafy_api.features.runs.queries import RunQueries
from grafy_api.features.runs.recover_runs import RecoverRuns
from grafy_api.features.runs.start_run import StartRun
from grafy_api.shared.tracing import tracer


class RunService:
    """Runs, instance state and instance results for the Projects of one API owner."""

    def __init__(
        self,
        *,
        documents: ProjectDocumentSource,
        uow_factory: Callable[[], RunUnitOfWorkPort],
        result_store_factory: Callable[[UUID], ResultStore],
        facts: FingerprintFactsFactory,
        runners: ComputationRunnerFactory,
        events: RunEvents,
        concurrency: int,
        service_operators: Collection[tuple[str, int]] = (),
        registry: PluginRegistry | None = None,
    ) -> None:
        if concurrency < 1:
            raise ValueError(f"concurrency must be at least 1, got {concurrency}")

        planning = RunPlanning(
            documents,
            facts,
            frozenset(service_operators),
            None if registry is None else RegistryPortResolver(registry),
        )
        self._projects = ProjectRuntimes(result_store_factory)
        self._queries = RunQueries(uow_factory, planning, self._projects)
        self._publisher = InstancePublisher(self._projects, self._queries, events)
        scheduling = RunScheduling(
            runners, concurrency, self._publisher.transition_moved
        )
        self._watchers = RunWatchers(
            uow_factory, self._projects, scheduling, self._publisher, events
        )
        self._start = StartRun(planning, self._projects, self._watchers, uow_factory)
        self._cancel = CancelRun(self._projects, self._queries, self._watchers)
        self._call_graph = CallGraph(planning, self._projects, scheduling)
        self._call_tool = CallTool(
            planning, self._projects, scheduling, self._call_graph, registry
        )
        self._recover = RecoverRuns(uow_factory)

    async def start(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        targets: Sequence[RunTarget],
        started_by_user_id: UUID | None,
        scope_graph_id: str | None = None,
    ) -> StartedRun:
        with tracer().start_as_current_span(
            "run.start",
            attributes={
                "grafy.workspace_id": str(workspace_id),
                "grafy.project_id": str(project_id),
            },
        ) as span:
            if scope_graph_id is not None:
                span.set_attribute("grafy.scope_graph_id", scope_graph_id)
            started = await self._start.run(
                workspace_id=workspace_id,
                project_id=project_id,
                scope_graph_id=scope_graph_id,
                targets=targets,
                started_by_user_id=started_by_user_id,
            )
            span.set_attribute("grafy.run_id", str(started.run.id))
            return started

    async def call_graph(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        arguments: Sequence[CanvasOrigin],
        outputs: Sequence[str] = (),
    ) -> ToolCallResult:
        return await self._call_graph.run(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            arguments=arguments,
            outputs=outputs,
        )

    async def call_tool(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        call_path: Sequence[str],
        node_id: str,
        arguments: Sequence[CanvasOrigin],
        config_overrides: Mapping[str, object] | None = None,
        outputs: Sequence[str] = (),
    ) -> ToolCallResult:
        return await self._call_tool.run(
            workspace_id=workspace_id,
            project_id=project_id,
            call_path=call_path,
            node_id=node_id,
            arguments=arguments,
            config_overrides=config_overrides,
            outputs=outputs,
        )

    async def cancel(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        run_id: UUID,
    ) -> Run:
        return await self._cancel.run(
            workspace_id=workspace_id, project_id=project_id, run_id=run_id
        )

    async def get_run(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        run_id: UUID,
    ) -> Run:
        return await self._queries.get_run(
            workspace_id=workspace_id,
            project_id=project_id,
            run_id=run_id,
            estimates=True,
        )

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
        return await self._queries.list_runs(
            workspace_id=workspace_id,
            project_id=project_id,
            active_only=active_only,
            scope_graph_id=scope_graph_id,
            before=before,
            limit=limit,
        )

    async def recover_after_restart(self) -> list[Run]:
        return await self._recover.run()

    async def close(self) -> None:
        await self._watchers.close()

    async def instance_states(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
    ) -> list[InstanceStateSnapshot]:
        return await self._queries.instance_states(
            workspace_id=workspace_id, project_id=project_id
        )

    async def instance_result(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        key: InstanceKey,
    ) -> tuple[InstanceStateSnapshot, StoredResult | None]:
        return await self._queries.instance_result(
            workspace_id=workspace_id, project_id=project_id, key=key
        )

    async def instance_results(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        keys: list[InstanceKey],
    ) -> list[tuple[InstanceStateSnapshot, StoredResult | None]]:
        return await self._queries.instance_results(
            workspace_id=workspace_id, project_id=project_id, keys=keys
        )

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
        return await self._queries.instance_history(
            workspace_id=workspace_id, project_id=project_id, key=key, limit=limit
        )

    async def project_changed(
        self, *, workspace_id: UUID, project_id: UUID, wait: bool = True
    ) -> None:
        await self._publisher.project_changed(
            workspace_id=workspace_id, project_id=project_id, wait=wait
        )
