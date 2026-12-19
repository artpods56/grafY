"""Serialize, coalesce and publish instance-state changes."""

import asyncio
import logging
from dataclasses import dataclass, field
from uuid import UUID

from grafy_api.features.runs._engine.runtime import ProjectRuntime, ProjectRuntimes
from grafy_api.features.runs.contracts import RunEvents
from grafy_api.features.runs.queries import RunQueries

logger = logging.getLogger(__name__)


@dataclass
class InstancePublisher:
    projects: ProjectRuntimes
    queries: RunQueries
    events: RunEvents
    closing: bool = field(default=False, init=False)

    async def project_changed(
        self, *, workspace_id: UUID, project_id: UUID, wait: bool = True
    ) -> None:
        """Re-derive every instance of a Project after its document moved.

        An edit changes fingerprints, not computations: what is in flight keeps
        running and stores its result under the fingerprint it started with, while
        the instances it fed read as stale until that result lands and a Run asks
        for the new fingerprints.
        """
        runtime = self.projects.for_project(workspace_id, project_id)
        if wait:
            await self.publish_now(runtime)
        else:
            # A room may disappear as soon as command acceptance is delivered. Its
            # cancellation must not interrupt SQL statements in the state derivation.
            self.transition_moved(runtime)

    def transition_moved(self, runtime: ProjectRuntime) -> None:
        """Mark a Project dirty from a computation transition, outside the loop.

        Called by the scheduler listener with no await point of its own: it sets a
        flag and makes sure something will drain it, which is all a synchronous
        announcement can ask for.

        Once the service is closing it asks for nothing. A transition announced during
        shutdown would spawn a publish task no one holds any more — `close()` has already
        collected them — and that task would do its SQL over a database the lifespan is on
        its way to disposing, on a loop somebody is waiting to close.
        """
        if self.closing:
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

    async def publish_now(self, runtime: ProjectRuntime) -> None:
        runtime.dirty = True
        await self._drain_publishes(runtime)

    async def _drain_publishes(self, runtime: ProjectRuntime) -> None:
        """Publish until nothing has moved since the last publish.

        The lock is what keeps two passes from publishing out of order; the flag is
        what makes a burst of transitions one publish instead of one apiece.
        """
        async with runtime.publish_lock:
            while runtime.dirty and not runtime.stopping.is_set():
                runtime.dirty = False
                await self._publish(runtime)

    async def _publish(self, runtime: ProjectRuntime) -> None:
        changed, removed = runtime.tracker.diff(
            await self.queries.snapshots(
                workspace_id=runtime.workspace_id,
                project_id=runtime.project_id,
            )
        )
        if not changed and not removed:
            return
        await self.events.instances_changed(
            workspace_id=runtime.workspace_id,
            project_id=runtime.project_id,
            changed=changed,
            removed=removed,
        )
