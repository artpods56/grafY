"""Withdraw one Run’s demand and return its durable outcome."""

import asyncio
from dataclasses import dataclass
from uuid import UUID

from grafy_core.domain.runs import Run, RunStatus

from grafy_api.features.runs._engine.runtime import ProjectRuntimes
from grafy_api.features.runs._engine.watchers import RunWatchers
from grafy_api.features.runs.queries import RunQueries


@dataclass(frozen=True, slots=True)
class CancelRun:
    projects: ProjectRuntimes
    queries: RunQueries
    watchers: RunWatchers

    async def run(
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
        # Retain the owner across the read. It can finish and retire while SQL
        # is still returning an earlier, active snapshot of its row.
        watched = self.watchers.active.get(run_id)
        run = await self.queries.get_run(
            workspace_id=workspace_id,
            project_id=project_id,
            run_id=run_id,
        )
        if not run.is_active:
            return run
        if watched is None:
            watched = self.watchers.active.get(run_id)
        if watched is not None:
            await watched.wait_started()
            if not watched.task.done() and watched.runtime.scheduler is not None:
                await watched.runtime.scheduler.cancel(str(run_id))
            await asyncio.shield(watched.task)
            return await self.queries.get_run(
                workspace_id=workspace_id,
                project_id=project_id,
                run_id=run_id,
            )
        # No watcher means nothing was in flight for it in this process: the row
        # is the whole of it, and it is this call's to finish.
        runtime = self.projects.active.get((workspace_id, project_id))
        await self.watchers.finish(run, runtime, RunStatus.CANCELLED)
        return run
