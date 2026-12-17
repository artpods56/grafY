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

import asyncio
import json
import logging
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from hashlib import sha256
from uuid import UUID, uuid4

from pydantic import ValidationError

from grafy_api import tracing
from grafy_api.runs.ports import (
    ComputationRunnerFactory,
    FingerprintFactsFactory,
    InstanceStateSnapshot,
    ProjectDocumentSource,
    RunEvents,
    RunNotFoundError,
    RunRejectedError,
    ToolCallFailedError,
    ToolCallResult,
)
from grafy_api.runs.public_config import step_settings
from grafy_api.runs.state import InstanceStateTracker
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import GraphNode, GraphOrigin
from grafy_core.domain.run_failures import FailureCode, FailureDetail
from grafy_core.domain.runs import Run, RunStatus, RunTarget
from grafy_core.kernel.expansion import expand_graph
from grafy_core.kernel.fingerprints import (
    compute_fingerprints,
    map_item_base_fingerprints,
)
from grafy_core.kernel.instances import (
    ExpandedGraph,
    ExpandedInstance,
    InstanceKey,
)
from grafy_core.kernel.lifecycle import ComputationState
from grafy_core.kernel.planning import plan_run
from grafy_core.kernel.project import (
    CALL_NODE_KIND,
    GRAPH_BOUNDARY_PORT,
    GRAPH_INPUT_OPERATOR_ID,
    GRAPH_OUTPUT_OPERATOR_ID,
    GraphDefinition,
    ProjectDocument,
    ProjectDocumentError,
    UnknownGraphError,
)
from grafy_core.plugins import PluginRegistry, UnknownOperatorError
from grafy_core.kernel.results import (
    INSTANCE_HISTORY_LIMIT,
    FailureRecord,
    InstanceHistoryEntry,
    InstancePointer,
    ResultStore,
    StoredResult,
    SuccessContext,
)
from grafy_core.kernel.scheduler import (
    ComputationPlan,
    RunPlan,
    RunResult,
    Scheduler,
    build_scheduler,
)
from grafy_core.kernel.tool_calls import (
    UnknownToolInstanceError,
    with_arguments,
    without_pointer,
)
from grafy_core.kernel.state import (
    InFlightView,
    InstanceState,
    derive_instance_state,
)
from grafy_core.ports.runs import RunUnitOfWorkPort

#: What a Run says when this process stopped watching it mid-flight.
INTERRUPTED_ERROR = "the API owner restarted while this Run was running"


class _NoComputationInFlight:
    """The in-flight view of a Project this process is not scheduling."""

    def in_flight(self, fingerprint: str) -> None:
        del fingerprint
        return None


_NO_COMPUTATION = _NoComputationInFlight()


logger = logging.getLogger(__name__)

SHUTDOWN_STOP_TIMEOUT_SECONDS = 5.0
"""How long shutdown waits for a task it wants to stop before it insists.

Long enough for a publish or a Run's finish to land its transaction, short enough that a
task wedged in somebody else's call is reported in this process rather than becoming the
reason the container is killed.
"""


@dataclass
class _ProjectRuntime:
    """One Project's live scheduling and publish coalescing.

    The store is the Workspace-scoped one every read and every computation of
    this Project shares, so a fingerprint written by a computation is the same
    object a read looks the instance up in.
    """

    workspace_id: UUID
    project_id: UUID
    store: ResultStore
    tracker: InstanceStateTracker = field(default_factory=InstanceStateTracker)
    publish_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    scheduler: Scheduler | None = None
    dirty: bool = False
    publish_task: asyncio.Task[None] | None = None
    stopping: asyncio.Event = field(default_factory=asyncio.Event)


@dataclass
class _WatchedRun:
    """An active Run, the Project it runs in, and the task waiting for it."""

    runtime: _ProjectRuntime
    task: asyncio.Task[None]


class _TransitionsAnnounced:
    """``SchedulerListener`` adapter: a moved computation means a publish is owed.

    The fingerprint and its new state are deliberately unread. Instance state is
    derived from the document, the store and what is in flight, so a transition
    only says "derive it again" and a burst of transitions owes one derivation.
    """

    def __init__(
        self,
        runtime: _ProjectRuntime,
        announce: Callable[[_ProjectRuntime], None],
    ) -> None:
        self._runtime = runtime
        self._announce = announce

    def computation_changed(
        self,
        fingerprint: str,
        state: ComputationState,
    ) -> None:
        del fingerprint, state
        self._announce(self._runtime)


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
        self._documents = documents
        self._uow_factory = uow_factory
        self._result_store_factory = result_store_factory
        self._facts = facts
        self._runners = runners
        self._events = events
        self._concurrency = concurrency
        self._service_operators = frozenset(service_operators)
        self._registry = registry
        self._runtimes: dict[tuple[UUID, UUID], _ProjectRuntime] = {}
        self._watchers: dict[UUID, _WatchedRun] = {}
        self._closing = False

    # Runs ------------------------------------------------------------------

    async def start(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        targets: Sequence[RunTarget],
        started_by_user_id: UUID | None,
    ) -> Run:
        """Record a demand for ``targets`` to become fresh, and start satisfying it."""
        with tracing.span(
            "run.start",
            scope=__name__,
            attributes={
                "grafy.workspace_id": str(workspace_id),
                "grafy.project_id": str(project_id),
                "grafy.graph_id": graph_id,
                "grafy.run.target_count": len(targets),
            },
        ) as span:
            run = await self._start(
                workspace_id=workspace_id,
                project_id=project_id,
                graph_id=graph_id,
                targets=targets,
                started_by_user_id=started_by_user_id,
            )
            span.set_attribute("grafy.run_id", str(run.id))
            return run

    async def _start(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        targets: Sequence[RunTarget],
        started_by_user_id: UUID | None,
    ) -> Run:
        """The work of ``start``: plan against the head document, then submit.

        The Run is planned against the document as it is at this moment: a later
        edit does not change what this Run asked for, and its computations store
        what they produce under the fingerprints they started with.
        """
        document = await self._documents.head_document(workspace_id, project_id)
        expanded = self._expand(document, graph_id=graph_id, project_id=project_id)
        facts = await self._facts.for_project(
            workspace_id=workspace_id,
            project_id=project_id,
            document=document,
        )
        fingerprints = compute_fingerprints(expanded, facts)
        # Only here are the facts at hand: a mapped step's items are remembered
        # under a base derived from the same facts as its fingerprint.
        map_bases = map_item_base_fingerprints(expanded, fingerprints, facts)
        keys = _resolve_targets(
            expanded,
            targets,
            service_operators=self._service_operators,
        )
        runtime = self._runtime(workspace_id, project_id)
        plan = await plan_run(
            graph=expanded,
            fingerprints=fingerprints,
            targets=keys,
            store=runtime.store,
            service_operators=self._service_operators,
            actor_user_id=started_by_user_id,
            map_base_fingerprints=map_bases,
        )
        run = Run(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            targets=tuple(targets),
            started_by_user_id=started_by_user_id,
        )
        for key in keys:
            target_fingerprint = fingerprints[key]
            if target_fingerprint in plan.computations:
                continue
            if await runtime.store.get_result(target_fingerprint) is not None:
                # A result stored before (by another instance, or before an
                # Undo): this Run points the target at it, and its history
                # credits this Run when the result is new to the target.
                target = expanded.instances[key]
                await runtime.store.record_success(
                    key,
                    target_fingerprint,
                    context=SuccessContext(
                        run_id=run.id,
                        started_by_user_id=started_by_user_id,
                        settings=step_settings(
                            target, self._service_sources(expanded, target)
                        ),
                    ),
                )
        await self._record(run)
        if not plan.computations:
            # Nothing was stale: the Run asked for what already held. It is still
            # a Run, still recorded, and still announced.
            await self._events.run_started(run)
            await self._finish(run, runtime, RunStatus.SUCCEEDED)
            return run

        await self._scheduler_for(runtime).submit(str(run.id), plan)
        await self._events.run_started(run)
        self._watchers[run.id] = _WatchedRun(
            runtime=runtime,
            task=asyncio.create_task(self._watch(run.id, runtime, run, plan)),
        )
        return run

    async def call_graph(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        arguments: Sequence[GraphOrigin],
    ) -> ToolCallResult:
        """Invoke the Graph's public interface at the root of its own expansion."""
        document = await self._documents.head_document(workspace_id, project_id)
        expanded = self._expand(document, graph_id=graph_id, project_id=project_id)
        return await self._call_subgraph(
            document=document,
            expanded=expanded,
            workspace_id=workspace_id,
            project_id=project_id,
            callee=document.get_graph(graph_id),
            prefix=(),
            arguments=arguments,
        )

    async def call_tool(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        call_path: Sequence[str],
        node_id: str,
        arguments: Sequence[GraphOrigin],
        config_overrides: Mapping[str, object] | None = None,
    ) -> ToolCallResult:
        """Compute one node with ``arguments`` on its inputs, and record no instance.

        A tool call is a temporary copy of the node's instance reading the
        arguments (ADR 0021). It is fingerprinted, planned and scheduled like any
        computation, so an identical call finds its result in the store and a call
        that is already in flight is joined rather than repeated. It shares the
        Project's concurrency budget with Runs. No Run is recorded and no instance
        pointer moves: the node keeps showing its own result.

        ``config_overrides`` merges onto that copy before fingerprinting. Only
        fields the operator publishes as config inputs are accepted. A call node
        takes arguments (they land on the callee's inputs) and rejects an override.

        Cancelling the awaiting task withdraws the call's demand, as cancelling a
        Run does.
        """
        overrides = {} if config_overrides is None else dict(config_overrides)
        document = await self._documents.head_document(workspace_id, project_id)
        expanded = self._expand(document, graph_id=graph_id, project_id=project_id)
        path = tuple(call_path)
        key = InstanceKey(
            project_id=str(project_id),
            graph_id=graph_id,
            call_path=path,
            node_id=node_id,
        )
        placed = _document_node(document, graph_id, path, node_id)
        if placed is not None and placed.kind == CALL_NODE_KIND:
            if overrides:
                field_name = next(iter(overrides))
                raise RunRejectedError(
                    "invalid_config_override",
                    f"Config field {field_name!r} cannot be overridden on call node "
                    f"{placed.id!r}.",
                    node_id=placed.id,
                    field=field_name,
                )
            return await self._call_subgraph(
                document=document,
                expanded=expanded,
                workspace_id=workspace_id,
                project_id=project_id,
                callee=document.get_graph(placed.operator_id),
                prefix=(*path, placed.id),
                arguments=arguments,
            )
        instance = expanded.instances.get(key)
        if instance is not None:
            self._reject_config_overrides(instance.node, overrides)
        try:
            called = with_arguments(
                expanded, key, arguments, config_overrides=overrides
            )
        except UnknownToolInstanceError as exc:
            raise RunRejectedError("unknown_target", str(exc), node_id=node_id) from exc
        except ValidationError as exc:
            raise RunRejectedError(
                "invalid_config_override",
                str(exc),
                node_id=node_id,
                field=_validation_field(exc),
            ) from exc
        facts = await self._facts.for_project(
            workspace_id=workspace_id,
            project_id=project_id,
            document=document,
        )
        fingerprints = compute_fingerprints(called, facts)
        fingerprint = fingerprints[key]
        called_node = called.instances[key].node
        if (
            called_node.operator_id,
            called_node.operator_version,
        ) in self._service_operators:
            raise RunRejectedError(
                "nothing_to_compute",
                f"node {node_id!r} is a service node; there is nothing to compute",
                node_id=node_id,
            )
        runtime = self._runtime(workspace_id, project_id)
        plan = without_pointer(
            await plan_run(
                graph=called,
                fingerprints=fingerprints,
                targets=[key],
                store=runtime.store,
                service_operators=self._service_operators,
            ),
            fingerprint,
        )
        stored = await self._await_stored(
            workspace_id=workspace_id,
            project_id=project_id,
            plan=plan,
            fingerprint=fingerprint,
            key=key,
        )
        return ToolCallResult(fingerprint=fingerprint, outputs=stored.outputs)

    async def cancel(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        run_id: UUID,
    ) -> Run:
        """Withdraw one Run's demand. Finished Runs are returned untouched.

        Computations another active Run still demands keep running, and this call
        waits for the Run's watcher so the returned record carries the finish the
        watcher wrote rather than a status this call guessed.
        """
        run = await self.get_run(
            workspace_id=workspace_id,
            project_id=project_id,
            run_id=run_id,
        )
        if not run.is_active:
            return run
        runtime = self._runtimes.get((workspace_id, project_id))
        watched = self._watchers.get(run_id)
        if runtime is not None and runtime.scheduler is not None:
            await runtime.scheduler.cancel(str(run_id))
        if watched is not None:
            await watched.task
            return await self.get_run(
                workspace_id=workspace_id,
                project_id=project_id,
                run_id=run_id,
            )
        # No watcher means nothing was in flight for it in this process: the row
        # is the whole of it, and it is this call's to finish.
        run.finish(RunStatus.CANCELLED)
        await self._save(run)
        await self._events.run_finished(run)
        if runtime is not None:
            await self._publish_now(runtime)
        return run

    async def get_run(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        run_id: UUID,
    ) -> Run:
        async with self._uow_factory() as uow:
            run = await uow.runs.get(workspace_id, project_id, run_id)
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
        graph_id: str | None = None,
        before: UUID | None = None,
        limit: int = 50,
    ) -> list[Run]:
        """The Project's Runs newest first, optionally of one Graph.

        ``before`` names the last Run of the page a client holds; the page after
        it starts at the next older Run. A Run this Project does not hold is
        ``RunNotFoundError``, like reading it.
        """

        async with self._uow_factory() as uow:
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
                graph_id=graph_id,
                before=cursor,
                limit=limit,
            )

    async def recover_after_restart(self) -> list[Run]:
        """Mark every unfinished Run interrupted, and leave the results alone.

        In-flight computations died with the process that held them. Stored
        results did not, so the next Run resumes from the fresh frontier instead
        of recomputing what this one already produced.
        """
        async with self._uow_factory() as uow:
            runs = await uow.runs.interrupt_unfinished(
                at=datetime.now(UTC),
                error=INTERRUPTED_ERROR,
            )
            await uow.commit()
        return runs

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

        So the order is: announce that the service is closing, end the Runs so their
        watchers have something to finish writing, then wait for the tasks. Only a task that
        outlives the deadline is cancelled, and it is named in the log.
        """

        self._closing = True
        runtimes = list(self._runtimes.values())
        for runtime in runtimes:
            runtime.stopping.set()
        watched = list(self._watchers.items())
        self._watchers.clear()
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
            for runtime in self._runtimes.values()
            if runtime.publish_task is not None and not runtime.publish_task.done()
        ]
        for run_id, entry in watched:
            if entry.runtime.scheduler is not None:
                await entry.runtime.scheduler.cancel(str(run_id))
        stragglers += await self._settle(late, reason="run_service_close_late_publish")
        self._runtimes.clear()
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

    # Instance state --------------------------------------------------------

    async def instance_states(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str | None = None,
    ) -> list[InstanceStateSnapshot]:
        snapshots = await self._snapshots(
            workspace_id=workspace_id,
            project_id=project_id,
        )
        if graph_id is None:
            return snapshots
        return [snapshot for snapshot in snapshots if snapshot.key.graph_id == graph_id]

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
        snapshots = await self._snapshots(
            workspace_id=workspace_id,
            project_id=project_id,
        )
        snapshot = next(
            (item for item in snapshots if item.key == key),
            None,
        )
        if snapshot is None:
            raise RunRejectedError(
                "unknown_target",
                f"{_describe_key(key)} is not an instance of project {project_id}",
                node_id=key.node_id,
            )
        result_fingerprint = snapshot.last_result_fingerprint
        if result_fingerprint is None:
            return snapshot, None
        result = await self._result_store_factory(
            workspace_id,
        ).get_result(result_fingerprint)
        return snapshot, result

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
        snapshots = await self._snapshots(
            workspace_id=workspace_id,
            project_id=project_id,
        )
        snapshot = next((item for item in snapshots if item.key == key), None)
        if snapshot is None:
            raise RunRejectedError(
                "unknown_target",
                f"{_describe_key(key)} is not an instance of project {project_id}",
                node_id=key.node_id,
            )
        store = self._result_store_factory(workspace_id)
        entries = await store.get_history(key, limit=limit)
        results = await asyncio.gather(
            *(store.get_result(entry.fingerprint) for entry in entries)
        )
        return snapshot, list(zip(entries, results, strict=True))

    async def project_changed(
        self, *, workspace_id: UUID, project_id: UUID, wait: bool = True
    ) -> None:
        """Re-derive every instance of a Project after its document moved.

        An edit changes fingerprints, not computations: what is in flight keeps
        running and stores its result under the fingerprint it started with, while
        the instances it fed read as stale until that result lands and a Run asks
        for the new fingerprints.
        """
        runtime = self._runtime(workspace_id, project_id)
        if wait:
            await self._publish_now(runtime)
        else:
            # A room may disappear as soon as command acceptance is delivered. Its
            # cancellation must not interrupt SQL statements in the state derivation.
            self._transition_moved(runtime)

    # Internals -------------------------------------------------------------

    async def _call_subgraph(
        self,
        *,
        document: ProjectDocument,
        expanded: ExpandedGraph,
        workspace_id: UUID,
        project_id: UUID,
        callee: GraphDefinition,
        prefix: tuple[str, ...],
        arguments: Sequence[GraphOrigin],
    ) -> ToolCallResult:
        """Invoke a direct or placed Graph without moving any callee pointers."""
        called, outputs, hidden = _bind_call_arguments(
            callee, expanded, prefix=prefix, arguments=arguments
        )
        facts = await self._facts.for_project(
            workspace_id=workspace_id,
            project_id=project_id,
            document=document,
        )
        fingerprints = compute_fingerprints(called, facts)
        runtime = self._runtime(workspace_id, project_id)
        plan = _conceal_call(
            await plan_run(
                graph=called,
                fingerprints=fingerprints,
                targets=[key for _, key in outputs],
                store=runtime.store,
                service_operators=self._service_operators,
            ),
            hidden,
        )
        produced: dict[str, ArtifactOutputValue] = {}
        primary_key = outputs[0][1]
        primary = fingerprints[primary_key]
        await self._await_stored(
            workspace_id=workspace_id,
            project_id=project_id,
            plan=plan,
            fingerprint=primary,
            key=primary_key,
        )
        for public_name, key in outputs:
            stored = await runtime.store.get_result(fingerprints[key])
            if stored is None:
                raise ToolCallFailedError(
                    f"{_describe_key(key)} stored no result for this call"
                )
            value = stored.outputs.get(GRAPH_BOUNDARY_PORT)
            if value is not None:
                produced[public_name or key.node_id] = value
        by_output = {name: fingerprints[key] for name, key in outputs}
        return ToolCallResult(
            fingerprint=_graph_call_fingerprint(by_output),
            outputs=produced,
            output_fingerprints=by_output,
        )

    def _reject_config_overrides(
        self,
        node: GraphNode,
        overrides: Mapping[str, object],
    ) -> None:
        """Refuse an override the operator does not publish as a config input.

        The allowlist is ``config_input_ports``: secret dependencies, HTTP egress
        origins, port shape fields, hidden and auto-id settings, and non-scalars
        are already absent from it. An empty mapping checks nothing.
        """
        if not overrides:
            return
        if self._registry is None:
            raise RunRejectedError(
                "invalid_config_override",
                "config overrides cannot be checked without a node registry",
                node_id=node.id,
            )
        try:
            registration = self._registry.node_registration(
                node.operator_id, node.operator_version
            )
        except UnknownOperatorError as exc:
            raise RunRejectedError(
                "invalid_config_override",
                str(exc),
                node_id=node.id,
            ) from exc
        allowed = {port.config_field for port in registration.config_input_ports}
        for field_name in overrides:
            if field_name not in allowed:
                raise RunRejectedError(
                    "invalid_config_override",
                    f"Config field {field_name!r} cannot be overridden on node "
                    f"{node.id!r}.",
                    node_id=node.id,
                    field=field_name,
                )
        merged = {**node.config_dict(), **dict(overrides)}
        try:
            registration.node_class.config_contract.model.model_validate(merged)
        except ValidationError as exc:
            raise RunRejectedError(
                "invalid_config_override",
                str(exc),
                node_id=node.id,
                field=_validation_field(exc),
            ) from exc

    async def _await_stored(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        plan: RunPlan,
        fingerprint: str,
        key: InstanceKey,
    ) -> StoredResult:
        """Run ``plan`` if it still has work, then read ``fingerprint`` from the store."""
        runtime = self._runtime(workspace_id, project_id)
        if plan.computations:
            call_id = str(uuid4())
            scheduler = self._scheduler_for(runtime)
            await scheduler.submit(call_id, plan)
            try:
                result = await scheduler.wait(call_id)
            except asyncio.CancelledError:
                await scheduler.cancel(call_id)
                raise
            if result.status != "succeeded":
                raise ToolCallFailedError(
                    _run_error(result) or f"the tool call was {result.status}"
                )
        stored = await runtime.store.get_result(fingerprint)
        if stored is None:
            raise ToolCallFailedError(
                f"{_describe_key(key)} stored no result for this call"
            )
        return stored

    def _expand(
        self,
        document: ProjectDocument,
        *,
        graph_id: str,
        project_id: UUID,
    ) -> ExpandedGraph:
        try:
            return expand_graph(document, graph_id, project_id=str(project_id))
        except UnknownGraphError as exc:
            raise RunRejectedError("unknown_graph", str(exc)) from exc
        except ProjectDocumentError as exc:
            raise RunRejectedError("invalid_document", str(exc)) from exc

    def _runtime(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> _ProjectRuntime:
        """This Project's live state, built on first use and kept for the process."""
        key = (workspace_id, project_id)
        runtime = self._runtimes.get(key)
        if runtime is None:
            runtime = _ProjectRuntime(
                workspace_id=workspace_id,
                project_id=project_id,
                store=self._result_store_factory(workspace_id),
            )
            self._runtimes[key] = runtime
        return runtime

    def _scheduler_for(self, runtime: _ProjectRuntime) -> Scheduler:
        """The Project's one concurrency budget, with its publish listener."""
        if runtime.scheduler is None:
            runtime.scheduler = build_scheduler(
                store=runtime.store,
                runner=self._runners.for_project(
                    workspace_id=runtime.workspace_id,
                    project_id=runtime.project_id,
                    store=runtime.store,
                ),
                concurrency=self._concurrency,
                listener=_TransitionsAnnounced(runtime, self._transition_moved),
                success_context=_success_context,
            )
        return runtime.scheduler

    def _service_sources(
        self, graph: ExpandedGraph, instance: ExpandedInstance
    ) -> dict[InstanceKey, ExpandedInstance]:
        """The engines connected to ``instance``, as the planner finds them."""
        sources: dict[InstanceKey, ExpandedInstance] = {}
        for connection in instance.connections:
            source = graph.instances[connection.source]
            operator = (source.node.operator_id, source.node.operator_version)
            if operator in self._service_operators:
                sources[connection.source] = source
        return sources

    async def _watch(
        self, run_id: UUID, runtime: _ProjectRuntime, run: Run, plan: RunPlan
    ) -> None:
        """Wait this Run out, then be the one that writes its finish.

        `close()` asks this task to stop by setting `runtime.stopping`, rather than
        cancelling it. The difference is the database: a task cancelled inside
        `greenlet_spawn` cannot hand its connection back, and a shutdown that reaches does
        that to whichever task it cancelled, so stopping happens at a point that holds
        nothing. Stopping early also writes nothing: a Run left running is what the next
        startup expects to find, and marks interrupted.
        """

        waiting = asyncio.ensure_future(self._scheduler_for(runtime).wait(str(run_id)))
        stopping = asyncio.ensure_future(runtime.stopping.wait())
        try:
            done, _ = await asyncio.wait(
                {waiting, stopping}, return_when=asyncio.FIRST_COMPLETED
            )
            if waiting in done:
                result = waiting.result()
                code, detail = _run_failure(result, plan)
                await self._finish(
                    run,
                    runtime,
                    RunStatus(result.status),
                    _run_error(result),
                    error_code=code,
                    error_detail=detail,
                )
        finally:
            for task in (waiting, stopping):
                if not task.done():
                    task.cancel()
            await asyncio.gather(waiting, stopping, return_exceptions=True)
            self._watchers.pop(run_id, None)

    async def _finish(
        self,
        run: Run,
        runtime: _ProjectRuntime,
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
        await self._events.run_finished(run)
        await self._publish_now(runtime)

    async def _record(self, run: Run) -> None:
        async with self._uow_factory() as uow:
            await uow.runs.add(run)
            await uow.commit()

    async def _save(self, run: Run) -> None:
        async with self._uow_factory() as uow:
            await uow.runs.save(run)
            await uow.commit()

    def _transition_moved(self, runtime: _ProjectRuntime) -> None:
        """Mark a Project dirty from a computation transition, outside the loop.

        Called by the scheduler listener with no await point of its own: it sets a
        flag and makes sure something will drain it, which is all a synchronous
        announcement can ask for.

        Once the service is closing it asks for nothing. A transition announced during
        shutdown would spawn a publish task no one holds any more — `close()` has already
        collected them — and that task would do its SQL over a database the lifespan is on
        its way to disposing, on a loop somebody is waiting to close.
        """
        if self._closing:
            return
        runtime.dirty = True
        if runtime.publish_task is None or runtime.publish_task.done():
            runtime.publish_task = asyncio.create_task(self._drain_publishes(runtime))
            runtime.publish_task.add_done_callback(self._publish_done)

    @staticmethod
    def _publish_done(task: asyncio.Task[None]) -> None:
        if task.cancelled():
            return
        error = task.exception()
        if error is not None:
            logger.error(
                "project_instance_publish_failed",
                exc_info=(type(error), error, error.__traceback__),
            )

    async def _publish_now(self, runtime: _ProjectRuntime) -> None:
        runtime.dirty = True
        await self._drain_publishes(runtime)

    async def _drain_publishes(self, runtime: _ProjectRuntime) -> None:
        """Publish until nothing has moved since the last publish.

        The lock is what keeps two passes from publishing out of order; the flag is
        what makes a burst of transitions one publish instead of one apiece.
        """
        async with runtime.publish_lock:
            while runtime.dirty and not runtime.stopping.is_set():
                runtime.dirty = False
                await self._publish(runtime)

    async def _publish(self, runtime: _ProjectRuntime) -> None:
        changed, removed = runtime.tracker.diff(
            await self._snapshots(
                workspace_id=runtime.workspace_id,
                project_id=runtime.project_id,
            )
        )
        if not changed and not removed:
            return
        await self._events.instances_changed(
            workspace_id=runtime.workspace_id,
            project_id=runtime.project_id,
            changed=changed,
            removed=removed,
        )

    async def _snapshots(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
    ) -> list[InstanceStateSnapshot]:
        """Every instance of every Graph of the head document, with its state.

        Each Graph is expanded on its own because a Run targets one Graph and its
        callees: the same node of a callee reached from two callers is two
        instances, and an instance nobody can reach is not on anyone's canvas.
        """
        document = await self._documents.head_document(workspace_id, project_id)
        facts = await self._facts.for_project(
            workspace_id=workspace_id,
            project_id=project_id,
            document=document,
        )
        store = self._result_store_factory(workspace_id)
        runtime = self._runtimes.get((workspace_id, project_id))
        in_flight: InFlightView = (
            _NO_COMPUTATION
            if runtime is None or runtime.scheduler is None
            else runtime.scheduler
        )
        snapshots: list[InstanceStateSnapshot] = []
        for graph in document.graphs:
            expanded = self._expand(document, graph_id=graph.id, project_id=project_id)
            fingerprints = compute_fingerprints(expanded, facts)
            for key in expanded.order:
                fingerprint = fingerprints[key]
                node = expanded.instances[key].node
                execution_local = (
                    node.operator_id,
                    node.operator_version,
                ) in self._service_operators
                state = await derive_instance_state(
                    instance=key,
                    fingerprint=fingerprint,
                    store=store,
                    in_flight=in_flight,
                    execution_local=execution_local,
                )
                if state is None:
                    # A service node has no stored result. With nothing in flight
                    # and no failure at this fingerprint, it shows no instance state.
                    continue
                pointer = await store.get_pointer(key)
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


def _success_context(plan: ComputationPlan, run_id: str) -> SuccessContext:
    """Credit a computation to the Run whose demand created it.

    A tool call's demand is not a Run, but its computations record no instance
    pointer, so they never reach an output history.
    """
    try:
        credited: UUID | None = UUID(run_id)
    except ValueError:
        credited = None
    return SuccessContext(
        run_id=credited,
        started_by_user_id=plan.actor_user_id,
        settings=step_settings(plan.representative, plan.service_sources),
    )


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
            "graph_id": key.graph_id,
            "node_id": key.node_id,
            "call_path": list(key.call_path),
        }
    return first.code or "internal", detail


def _run_error(result: RunResult) -> str | None:
    """Why a Run did not succeed, in the computations' own words."""
    if result.status != "failed":
        return None
    messages = [result.failures[key].message for key in sorted(result.failures)]
    if messages:
        return "; ".join(messages)
    # A Run can also fail by having a computation skipped or cancelled with nobody
    # to blame, in which case there is no message to carry and the fingerprints
    # that did not succeed are the only account of it.
    stalled = sorted(
        fingerprint
        for fingerprint, state in result.computations.items()
        if state is not ComputationState.SUCCEEDED
    )
    return "computations did not succeed: " + ", ".join(stalled)


def _document_node(
    document: ProjectDocument,
    graph_id: str,
    call_path: tuple[str, ...],
    node_id: str,
) -> GraphNode | None:
    """The node ``call_path`` reaches, or ``None`` when the walk leaves the document."""
    try:
        graph = document.get_graph(graph_id)
    except UnknownGraphError:
        return None
    for segment in call_path:
        placed = _node_by_id(graph, segment)
        if placed is None or placed.kind != CALL_NODE_KIND:
            return None
        try:
            graph = document.get_graph(placed.operator_id)
        except UnknownGraphError:
            return None
    return _node_by_id(graph, node_id)


def _node_by_id(graph: GraphDefinition, node_id: str) -> GraphNode | None:
    for node in graph.document.nodes:
        if node.id == node_id:
            return node
    return None


def _boundary_public_name(node: GraphNode) -> str:
    public_name = node.config.get("public_name")
    return public_name if isinstance(public_name, str) else ""


def _graph_call_fingerprint(outputs: dict[str, str]) -> str:
    if len(outputs) == 1:
        return next(iter(outputs.values()))
    pairs = json.dumps(sorted(outputs.items()), separators=(",", ":"))
    return sha256(pairs.encode("utf-8")).hexdigest()


def _bind_call_arguments(
    callee: GraphDefinition,
    expanded: ExpandedGraph,
    *,
    prefix: tuple[str, ...],
    arguments: Sequence[GraphOrigin],
) -> tuple[
    ExpandedGraph,
    tuple[tuple[str, InstanceKey], ...],
    frozenset[InstanceKey],
]:
    """Point ``arguments`` at the callee's input boundaries.

    Each argument's ``to_port`` is the public input name. The boundary reads a
    single ``value`` port, so a plug on the argument is dropped. Returned outputs
    are ``(public_name, key)`` in document order.
    """
    call_node_id = prefix[-1] if prefix else None
    inputs: dict[str, InstanceKey] = {}
    outputs: list[tuple[str, InstanceKey]] = []
    for node in callee.document.nodes:
        key = InstanceKey(expanded.project_id, callee.id, prefix, node.id)
        if node.operator_id == GRAPH_INPUT_OPERATOR_ID:
            inputs[_boundary_public_name(node)] = key
        elif node.operator_id == GRAPH_OUTPUT_OPERATOR_ID:
            outputs.append((_boundary_public_name(node), key))
    if not outputs:
        raise RunRejectedError(
            "nothing_to_compute",
            f"Graph {callee.id!r} publishes no output",
            node_id=call_node_id,
        )
    grouped: dict[InstanceKey, list[GraphOrigin]] = {}
    for argument in arguments:
        boundary = inputs.get(argument.to_port)
        if boundary is None:
            raise RunRejectedError(
                "unknown_target",
                f"Graph {callee.id!r} has no input {argument.to_port!r}",
                node_id=call_node_id,
            )
        grouped.setdefault(boundary, []).append(
            argument.model_copy(
                update={
                    "to_node": boundary.node_id,
                    "to_port": GRAPH_BOUNDARY_PORT,
                    "to_plug": None,
                }
            )
        )
    called = expanded
    for key, origins in grouped.items():
        try:
            called = with_arguments(called, key, origins)
        except UnknownToolInstanceError as exc:
            raise RunRejectedError(
                "unknown_target", str(exc), node_id=call_node_id
            ) from exc
    for port in callee.interface.inputs:
        instance = called.instances[inputs[port.name]]
        if port.required and not instance.connections and not instance.origins:
            raise RunRejectedError(
                "missing_input",
                f"Graph {callee.id!r} requires input {port.name!r}",
                node_id=instance.key.node_id,
                field=port.name,
            )
    hidden = frozenset(
        key for key in called.instances if key.call_path[: len(prefix)] == prefix
    )
    return called, tuple(outputs), hidden


def _conceal_call(plan: RunPlan, hidden: frozenset[InstanceKey]) -> RunPlan:
    """Drop instance recording on every computation a callee instance shares.

    Clearing the whole computation, not only the callee's own keys, keeps a
    sibling call site that shares the fingerprint from moving its pointer. A
    tool call is not a Run.
    """
    if not hidden:
        return plan
    shared = {
        fingerprint
        for fingerprint, computation in plan.computations.items()
        if any(key in hidden for key in computation.instances)
    }
    computations = dict(plan.computations)
    for fingerprint in shared:
        computations[fingerprint] = replace(computations[fingerprint], instances=())
    return RunPlan(targets=plan.targets, computations=computations)


def _validation_field(exc: ValidationError) -> str | None:
    errors = exc.errors()
    if not errors:
        return None
    location = errors[0].get("loc", ())
    if location and isinstance(location[0], str):
        return location[0]
    return None


def _describe_key(key: InstanceKey) -> str:
    call_path = "/".join(key.call_path) if key.call_path else "(root)"
    return f"instance node={key.node_id!r} graph={key.graph_id!r} call_path={call_path}"


def _resolve_targets(
    expanded: ExpandedGraph,
    targets: Sequence[RunTarget],
    *,
    service_operators: Collection[tuple[str, int]] = (),
) -> list[InstanceKey]:
    """Turn a Run's target list into keys of this expansion.

    No targets means every instance of the root Graph itself: a callee's instances
    are reached through the call nodes that place them, so the root's own set is
    the whole Graph and never the union of everything inlined into it. A target
    that names no instance is a request nobody can satisfy, and the Run that made
    it is rejected rather than quietly narrowed to what does exist.

    A service node has nothing to compute. An explicit target that names one is
    refused. An empty target list skips service nodes among the root instances;
    when that leaves no targets, the Run is refused the same way.
    """
    service_keys = frozenset(service_operators)
    if not targets:
        keys = [
            key
            for key in expanded.order
            if not key.call_path
            and (
                expanded.instances[key].node.operator_id,
                expanded.instances[key].node.operator_version,
            )
            not in service_keys
        ]
        if not keys:
            raise RunRejectedError(
                "nothing_to_compute",
                "this Graph has no node with a stored result to compute",
            )
        return keys
    keys: list[InstanceKey] = []
    for target in targets:
        matches = [
            key
            for key in expanded.order
            if key.node_id == target.node_id and key.call_path == target.call_path
        ]
        if len(matches) != 1:
            raise RunRejectedError(
                "unknown_target",
                f"target node={target.node_id!r} "
                f"call_path={'/'.join(target.call_path) or '(root)'} is not an "
                f"instance of graph {expanded.graph_id!r}",
                node_id=target.node_id,
            )
        key = matches[0]
        node = expanded.instances[key].node
        if (node.operator_id, node.operator_version) in service_keys:
            raise RunRejectedError(
                "nothing_to_compute",
                f"target node={target.node_id!r} is a service node; "
                "there is nothing to compute",
                node_id=target.node_id,
            )
        keys.append(key)
    return keys


__all__ = ["INTERRUPTED_ERROR", "RunService"]
