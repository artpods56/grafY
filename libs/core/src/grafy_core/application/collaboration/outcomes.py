"""What the collaboration operations hand back to their callers."""

from collections.abc import Awaitable, Callable
from typing import NamedTuple, override

from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.collaboration import ProjectCommandReceipt, ProjectHead
from grafy_core.domain.projects import Project
from grafy_core.ports.artifacts import UnitOfWorkPort

type RegisterArtifact = Callable[[UnitOfWorkPort], Awaitable[ArtifactObject]]


class ProjectCreation(NamedTuple):
    """What ``create_project`` produced.

    ``receipt`` is present only when the caller passed the ``command_id`` that makes a
    retried creation replayable.
    """

    project: Project
    head: ProjectHead
    receipt: ProjectCommandReceipt | None


class CommandSubmission(NamedTuple):
    """The head after one accepted batch, and the receipt that recorded it."""

    head: ProjectHead
    receipt: ProjectCommandReceipt


class CheckpointOutcome(NamedTuple):
    """The head and the checkpoint revision it is now level with."""

    head: ProjectHead
    revision: int

    @property
    def advanced(self) -> bool:
        """Whether this operation appended a checkpoint."""
        return False


class AppendedCheckpoint(CheckpointOutcome):
    """A checkpoint outcome that appended a new revision."""

    __slots__ = ()

    @property
    @override
    def advanced(self) -> bool:
        return True


class ProjectCopy(NamedTuple):
    """The new Project a cross-Workspace copy produced, with its own head.

    ``receipt`` is present only when the caller passed the ``command_id`` that makes a
    retried copy replayable.
    """

    project: Project
    head: ProjectHead
    receipt: ProjectCommandReceipt | None


class ProjectImport(NamedTuple):
    """The new Project a portable JSON import produced, with its own head.

    ``receipt`` is present only when the caller passed the ``command_id`` that makes a
    retried import replayable.
    """

    project: Project
    head: ProjectHead
    receipt: ProjectCommandReceipt | None
