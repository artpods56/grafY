"""Per-project scheduling and publication state for one API owner."""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass, field
from uuid import UUID

from grafy_core.kernel.results import ResultStore
from grafy_core.kernel.scheduler import Scheduler

from grafy_api.features.runs._engine.state import InstanceStateTracker


@dataclass
class ProjectRuntime:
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
class ProjectRuntimes:
    store_factory: Callable[[UUID], ResultStore]
    active: dict[tuple[UUID, UUID], ProjectRuntime] = field(
        default_factory=dict, init=False
    )

    def for_project(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectRuntime:
        """This Project's live state, built on first use and kept for the process."""
        key = (workspace_id, project_id)
        runtime = self.active.get(key)
        if runtime is None:
            runtime = ProjectRuntime(
                workspace_id=workspace_id,
                project_id=project_id,
                store=self.store_factory(workspace_id),
            )
            self.active[key] = runtime
        return runtime
