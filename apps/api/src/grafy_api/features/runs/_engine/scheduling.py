"""Share the kernel scheduler between Runs and temporary calls."""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from uuid import UUID, uuid4

from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.lifecycle import ComputationState
from grafy_core.kernel.results import StoredResult, SuccessContext
from grafy_core.kernel.scheduler import (
    ComputationPlan,
    RunPlan,
    RunResult,
    Scheduler,
    build_scheduler,
)

from grafy_api.features.runs._engine.planning import describe_key
from grafy_api.features.runs._engine.public_config import step_settings
from grafy_api.features.runs._engine.runtime import ProjectRuntime
from grafy_api.features.runs.contracts import (
    ComputationRunnerFactory,
    ToolCallFailedError,
)


class _TransitionsAnnounced:
    """``SchedulerListener`` adapter: a moved computation means a publish is owed.

    The fingerprint and its new state are deliberately unread. Instance state is
    derived from the document, the store and what is in flight, so a transition
    only says "derive it again" and a burst of transitions owes one derivation.
    """

    def __init__(
        self,
        runtime: ProjectRuntime,
        announce: Callable[[ProjectRuntime], None],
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


@dataclass(frozen=True, slots=True)
class RunScheduling:
    runners: ComputationRunnerFactory
    concurrency: int
    announce: Callable[[ProjectRuntime], None]

    def scheduler_for(self, runtime: ProjectRuntime) -> Scheduler:
        """The Project's one concurrency budget, with its publish listener."""
        if runtime.scheduler is None:
            runtime.scheduler = build_scheduler(
                store=runtime.store,
                runner=self.runners.for_project(
                    workspace_id=runtime.workspace_id,
                    project_id=runtime.project_id,
                    store=runtime.store,
                ),
                concurrency=self.concurrency,
                listener=_TransitionsAnnounced(runtime, self.announce),
                success_context=_success_context,
            )
        return runtime.scheduler

    async def await_stored(
        self,
        *,
        runtime: ProjectRuntime,
        plan: RunPlan,
        fingerprint: str,
        key: InstanceKey,
    ) -> StoredResult:
        """Run ``plan`` if it still has work, then read ``fingerprint`` from the store."""
        if plan.computations:
            call_id = str(uuid4())
            scheduler = self.scheduler_for(runtime)
            await scheduler.submit(call_id, plan)
            try:
                result = await scheduler.wait(call_id)
            except asyncio.CancelledError:
                await scheduler.cancel(call_id)
                raise
            if result.status != "succeeded":
                raise ToolCallFailedError(
                    run_error(result) or f"the tool call was {result.status}"
                )
        stored = await runtime.store.get_result(fingerprint)
        if stored is None:
            raise ToolCallFailedError(
                f"{describe_key(key)} stored no result for this call"
            )
        return stored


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


def run_error(result: RunResult) -> str | None:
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
