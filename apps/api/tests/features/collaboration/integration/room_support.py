"""Shared node IDs, commands and head snapshots for Project room tests."""

from typing import Any
from uuid import UUID

from grafy_core.domain.collaboration import RenameProjectCommand
from grafy_testkit.api.runs import RoomHarness, command_batch

FIRST = "first"
SECOND = "second"


def rename(ready: dict[str, Any], name: str) -> dict[str, Any]:
    """A ``rename_project`` batch observed against the head this room loaded."""

    return command_batch(
        ready,
        [RenameProjectCommand(name=name, expected_name=ready["head"]["name"])],
    )


def head_of(harness: RoomHarness, project_id: UUID) -> dict[str, Any]:
    """The head as a joining participant sees it in ``room.ready``."""

    with harness.open_room(project_id) as room:
        return room.expect("room.ready")["head"]
