"""Capture per-demand transitions synchronously. Only the watcher writes them."""

import asyncio
from dataclasses import replace
from datetime import UTC, datetime

from grafy_core.domain.runs import RunStep
from grafy_core.kernel.lifecycle import ComputationState
from grafy_core.kernel.scheduler import RunPlan


class RunTimeline:
    def __init__(self, plan: RunPlan) -> None:
        self.changed = asyncio.Event()
        self._dirty: set[int] = set()
        self._indices: dict[str, list[int]] = {}
        self.steps: list[RunStep] = []
        for fingerprint, computation in plan.computations.items():
            indices: list[int] = []
            self._indices[fingerprint] = indices
            for key in computation.instances:
                indices.append(len(self.steps))
                self.steps.append(
                    RunStep(
                        len(self.steps),
                        key.node_id,
                        key.call_path,
                        computation.representative.node.operator_id,
                        (),
                    )
                )
        for fingerprint, computation in plan.computations.items():
            needs = tuple(
                i
                for dep in sorted(computation.depends_on)
                for i in self._indices.get(dep, ())
            )
            for i in self._indices[fingerprint]:
                self.steps[i] = replace(self.steps[i], needs=needs)

    def observe(self, fingerprint: str, state: ComputationState) -> None:
        if state in (ComputationState.PENDING, ComputationState.READY):
            return
        now = datetime.now(UTC)
        for i in self._indices[fingerprint]:
            step = self.steps[i]
            if state is ComputationState.RUNNING:
                # A late join measures this Run's wait for the shared computation.
                step = replace(step, started_at=now, status="running")
            elif state is ComputationState.SUCCEEDED and step.started_at is None:
                step = replace(step, status="cached", finished_at=now)
            else:
                step = replace(step, status=state.value, finished_at=now)
            self.steps[i] = step
            self._dirty.add(i)
        self.changed.set()

    def drain(self) -> tuple[RunStep, ...]:
        batch = tuple(self.steps[i] for i in self._dirty)
        self._dirty.clear()
        self.changed.clear()
        return batch
