"""In-memory ``node.progress`` replay on ``room.ready``.

The hub keeps a bounded buffer per project. A joiner receives only the frames
whose instances are still queued or running, oldest first. Finished work is
not written anywhere, and a refresh must not show it as still running.
"""

import json
from pathlib import Path
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.protocol import (
    ActorPresentation,
    InstanceKeyEntry,
    InstancesChangedMessage,
    InstanceStateEntry,
    NodeProgressMessage,
    RoomReadyMessage,
    RunFinishedMessage,
)
from grafy_api.realtime.sessions import ProjectRoomSession
from pydantic import BaseModel
from starlette.websockets import WebSocketState

_FRAMES_PER_INSTANCE = 20
_INSTANCES_PER_PROJECT = 128

FIXTURES = Path(__file__).parents[1] / "fixtures"


def _session(workspace_id: UUID, project_id: UUID) -> ProjectRoomSession:
    """A registered room member whose sender task nobody started.

    The frames stay in the outbound queue, which is what makes them readable.
    """

    websocket = AsyncMock()
    websocket.application_state = WebSocketState.CONNECTED
    return ProjectRoomSession(
        workspace_id=workspace_id,
        project_id=project_id,
        project_room_session_id=uuid4(),
        actor_user_id=uuid4(),
        credential_reference="test-session",
        authorization_version=1,
        actor_presentation=ActorPresentation(
            actor_id=uuid4(), display_name="Operator", color="teal"
        ),
        websocket=websocket,
    )


def _delivered(session: ProjectRoomSession) -> list[str]:
    types: list[str] = []
    while not session.outbound.empty():
        frame = session.outbound.get_nowait()
        assert isinstance(frame, BaseModel), "a shutdown sentinel reached a fan-out"
        types.append(str(frame.model_dump(mode="json")["type"]))
    return types


async def test_room_ready_replays_only_the_active_instance_oldest_first() -> None:
    hub = ProjectRoomHub()
    workspace_id = uuid4()
    project_id = uuid4()
    other_project = uuid4()
    computation = uuid4()
    for sequence, message in ((1, "Scanning"), (2, "Parsing")):
        await hub.publish_node_progress(
            workspace_id=workspace_id,
            project_id=project_id,
            message=NodeProgressMessage(
                instance=InstanceKeyEntry(
                    project_id=project_id, graph_id="graph", node_id="ocr"
                ),
                fingerprint="fp",
                computation_id=computation,
                sequence=sequence,
                message=message,
                current=sequence,
                total=30,
            ),
        )
    await hub.publish_node_progress(
        workspace_id=workspace_id,
        project_id=other_project,
        message=NodeProgressMessage(
            instance=InstanceKeyEntry(
                project_id=other_project, graph_id="graph", node_id="ocr"
            ),
            fingerprint="fp",
            computation_id=uuid4(),
            sequence=9,
            message="Scanning",
            current=9,
            total=30,
        ),
    )
    active = (
        InstanceStateEntry(
            project_id=project_id,
            graph_id="graph",
            node_id="ocr",
            state="running",
            fingerprint="fp",
        ),
        InstanceStateEntry(
            project_id=project_id,
            graph_id="graph",
            node_id="done",
            state="fresh",
            fingerprint="fp",
        ),
    )

    frames = await hub.snapshot_node_progress(
        workspace_id, project_id, active_instances=active
    )

    assert [frame.sequence for frame in frames] == [1, 2]
    assert [frame.message for frame in frames] == ["Scanning", "Parsing"]

    other_frames = await hub.snapshot_node_progress(
        workspace_id, other_project, active_instances=()
    )

    assert other_frames == ()


async def test_a_new_computation_replaces_that_instance() -> None:
    hub = ProjectRoomHub()
    workspace_id = uuid4()
    project_id = uuid4()
    first = uuid4()
    second = uuid4()
    for computation, fingerprint, message in (
        (first, "fp", "Scanning"),
        (second, "next", "Again"),
    ):
        await hub.publish_node_progress(
            workspace_id=workspace_id,
            project_id=project_id,
            message=NodeProgressMessage(
                instance=InstanceKeyEntry(
                    project_id=project_id, graph_id="graph", node_id="ocr"
                ),
                fingerprint=fingerprint,
                computation_id=computation,
                sequence=1,
                message=message,
                current=1,
                total=30,
            ),
        )

    frames = await hub.snapshot_node_progress(
        workspace_id,
        project_id,
        active_instances=(
            InstanceStateEntry(
                project_id=project_id,
                graph_id="graph",
                node_id="ocr",
                state="queued",
                fingerprint="next",
            ),
        ),
    )

    assert [(frame.computation_id, frame.message) for frame in frames] == [
        (second, "Again")
    ]


async def test_the_buffer_is_bounded_per_instance_and_per_project() -> None:
    hub = ProjectRoomHub()
    workspace_id = uuid4()
    project_id = uuid4()
    computation = uuid4()
    for sequence in range(1, _FRAMES_PER_INSTANCE + 2):
        await hub.publish_node_progress(
            workspace_id=workspace_id,
            project_id=project_id,
            message=NodeProgressMessage(
                instance=InstanceKeyEntry(
                    project_id=project_id, graph_id="graph", node_id="ocr"
                ),
                fingerprint="fp",
                computation_id=computation,
                sequence=sequence,
                message="Scanning",
                current=sequence,
                total=30,
            ),
        )
    ocr = await hub.snapshot_node_progress(
        workspace_id,
        project_id,
        active_instances=(
            InstanceStateEntry(
                project_id=project_id,
                graph_id="graph",
                node_id="ocr",
                state="running",
                fingerprint="fp",
            ),
        ),
    )
    assert [frame.sequence for frame in ocr] == list(range(2, _FRAMES_PER_INSTANCE + 2))

    for index in range(_INSTANCES_PER_PROJECT + 1):
        await hub.publish_node_progress(
            workspace_id=workspace_id,
            project_id=project_id,
            message=NodeProgressMessage(
                instance=InstanceKeyEntry(
                    project_id=project_id, graph_id="graph", node_id=f"n{index:03d}"
                ),
                fingerprint=f"fp-{index}",
                computation_id=uuid4(),
                sequence=1,
                message="Scanning",
                current=1,
                total=30,
            ),
        )
    active = tuple(
        InstanceStateEntry(
            project_id=project_id,
            graph_id="graph",
            node_id=f"n{index:03d}",
            state="running",
            fingerprint=f"fp-{index}",
        )
        for index in range(_INSTANCES_PER_PROJECT + 1)
    )
    crowded = await hub.snapshot_node_progress(
        workspace_id, project_id, active_instances=active
    )
    assert [frame.instance.node_id for frame in crowded] == [
        f"n{index:03d}" for index in range(1, _INSTANCES_PER_PROJECT + 1)
    ]


async def test_a_mapped_step_keeps_its_items_count_past_the_inner_frames() -> None:
    """A reload mid-run still sees "3 / 5" after the items filled the buffer."""

    hub = ProjectRoomHub()
    workspace_id = uuid4()
    project_id = uuid4()
    computation = uuid4()
    sequence = 0

    async def publish(
        message: str,
        *,
        current: int,
        total: int,
        invocation_path: tuple[int, ...] = (),
        unit: str | None = None,
    ) -> None:
        nonlocal sequence
        sequence += 1
        await hub.publish_node_progress(
            workspace_id=workspace_id,
            project_id=project_id,
            message=NodeProgressMessage(
                instance=InstanceKeyEntry(
                    project_id=project_id, graph_id="graph", node_id="ocr"
                ),
                fingerprint="fp",
                computation_id=computation,
                sequence=sequence,
                message=message,
                current=current,
                total=total,
                invocation_path=invocation_path,
                unit=unit,
            ),
        )

    await publish("items", current=2, total=5, unit="items")
    await publish("items", current=3, total=5, unit="items")
    for inner in range(25):
        await publish("Reading", current=inner, total=25, invocation_path=(3,))

    frames = await hub.snapshot_node_progress(
        workspace_id,
        project_id,
        active_instances=(
            InstanceStateEntry(
                project_id=project_id,
                graph_id="graph",
                node_id="ocr",
                state="running",
                fingerprint="fp",
            ),
        ),
    )

    counts = [frame for frame in frames if frame.unit == "items"]
    assert [(frame.current, frame.total) for frame in counts] == [(3, 5)]
    assert counts[0].invocation_path == ()
    inner_frames = [frame for frame in frames if frame.unit is None]
    assert len(inner_frames) == _FRAMES_PER_INSTANCE
    assert inner_frames[-1].current == 24
    assert [frame.sequence for frame in frames] == sorted(
        frame.sequence for frame in frames
    )


async def test_an_items_unit_inside_an_item_is_an_inner_frame() -> None:
    hub = ProjectRoomHub()
    workspace_id = uuid4()
    project_id = uuid4()
    computation = uuid4()
    for sequence in range(1, _FRAMES_PER_INSTANCE + 2):
        await hub.publish_node_progress(
            workspace_id=workspace_id,
            project_id=project_id,
            message=NodeProgressMessage(
                instance=InstanceKeyEntry(
                    project_id=project_id, graph_id="graph", node_id="ocr"
                ),
                fingerprint="fp",
                computation_id=computation,
                sequence=sequence,
                message="Regions",
                current=sequence,
                total=30,
                invocation_path=(0,),
                unit="items",
            ),
        )

    frames = await hub.snapshot_node_progress(
        workspace_id,
        project_id,
        active_instances=(
            InstanceStateEntry(
                project_id=project_id,
                graph_id="graph",
                node_id="ocr",
                state="running",
                fingerprint="fp",
            ),
        ),
    )

    assert [frame.sequence for frame in frames] == list(
        range(2, _FRAMES_PER_INSTANCE + 2)
    )


async def test_instances_changed_drops_one_node_and_keeps_the_other() -> None:
    hub = ProjectRoomHub()
    workspace_id = uuid4()
    project_id = uuid4()
    for node_id, fingerprint, sequence, message in (
        ("ocr", "fp", 1, "Scanning"),
        ("label", "label-fp", 4, "Reading"),
    ):
        await hub.publish_node_progress(
            workspace_id=workspace_id,
            project_id=project_id,
            message=NodeProgressMessage(
                instance=InstanceKeyEntry(
                    project_id=project_id, graph_id="graph", node_id=node_id
                ),
                fingerprint=fingerprint,
                computation_id=uuid4(),
                sequence=sequence,
                message=message,
                current=sequence,
                total=30,
            ),
        )
    await hub.publish_run_finished(
        workspace_id=workspace_id,
        project_id=project_id,
        message=RunFinishedMessage(run_id=uuid4(), status="succeeded"),
    )
    await hub.publish_instances_changed(
        workspace_id=workspace_id,
        project_id=project_id,
        message=InstancesChangedMessage(
            changed=(
                InstanceStateEntry(
                    project_id=project_id,
                    graph_id="graph",
                    node_id="ocr",
                    state="fresh",
                    fingerprint="fp",
                ),
            ),
            removed=(),
            head_sequence=3,
        ),
    )

    frames = await hub.snapshot_node_progress(
        workspace_id,
        project_id,
        active_instances=(
            InstanceStateEntry(
                project_id=project_id,
                graph_id="graph",
                node_id="ocr",
                state="fresh",
                fingerprint="fp",
            ),
            InstanceStateEntry(
                project_id=project_id,
                graph_id="graph",
                node_id="label",
                state="running",
                fingerprint="label-fp",
            ),
        ),
    )

    assert [frame.instance.node_id for frame in frames] == ["label"]


async def test_snapshot_prunes_a_removed_instance_and_a_stale_fingerprint() -> None:
    hub = ProjectRoomHub()
    workspace_id = uuid4()
    project_id = uuid4()
    for node_id, fingerprint, sequence in (("gone", "fp", 1), ("ocr", "old", 2)):
        await hub.publish_node_progress(
            workspace_id=workspace_id,
            project_id=project_id,
            message=NodeProgressMessage(
                instance=InstanceKeyEntry(
                    project_id=project_id, graph_id="graph", node_id=node_id
                ),
                fingerprint=fingerprint,
                computation_id=uuid4(),
                sequence=sequence,
                message="Scanning",
                current=sequence,
                total=30,
            ),
        )
    await hub.publish_instances_changed(
        workspace_id=workspace_id,
        project_id=project_id,
        message=InstancesChangedMessage(
            changed=(),
            removed=(
                InstanceKeyEntry(
                    project_id=project_id, graph_id="graph", node_id="gone"
                ),
            ),
            head_sequence=4,
        ),
    )

    first = await hub.snapshot_node_progress(
        workspace_id,
        project_id,
        active_instances=(
            InstanceStateEntry(
                project_id=project_id,
                graph_id="graph",
                node_id="ocr",
                state="running",
                fingerprint="new",
            ),
        ),
    )
    second = await hub.snapshot_node_progress(
        workspace_id,
        project_id,
        active_instances=(
            InstanceStateEntry(
                project_id=project_id,
                graph_id="graph",
                node_id="gone",
                state="running",
                fingerprint="fp",
            ),
            InstanceStateEntry(
                project_id=project_id,
                graph_id="graph",
                node_id="ocr",
                state="running",
                fingerprint="old",
            ),
        ),
    )

    assert first == ()
    assert second == ()


async def test_the_buffer_does_not_replace_live_delivery() -> None:
    hub = ProjectRoomHub()
    workspace_id = uuid4()
    project_id = uuid4()
    session = _session(workspace_id, project_id)
    await hub.join(session)
    frame = NodeProgressMessage(
        instance=InstanceKeyEntry(
            project_id=project_id, graph_id="graph", node_id="ocr"
        ),
        fingerprint="fp",
        computation_id=uuid4(),
        sequence=1,
        message="Scanning",
        current=1,
        total=30,
    )

    await hub.publish_node_progress(
        workspace_id=workspace_id, project_id=project_id, message=frame
    )
    await hub.publish_run_finished(
        workspace_id=workspace_id,
        project_id=project_id,
        message=RunFinishedMessage(run_id=uuid4(), status="succeeded"),
    )
    await hub.publish_instances_changed(
        workspace_id=workspace_id,
        project_id=project_id,
        message=InstancesChangedMessage(
            changed=(
                InstanceStateEntry(
                    project_id=project_id,
                    graph_id="graph",
                    node_id="ocr",
                    state="fresh",
                    fingerprint="fp",
                ),
            ),
            removed=(),
            head_sequence=3,
        ),
    )

    assert _delivered(session) == ["node.progress", "run.finished", "instances.changed"]


async def test_close_project_forgets_the_buffered_frames() -> None:
    hub = ProjectRoomHub()
    workspace_id = uuid4()
    project_id = uuid4()
    await hub.publish_node_progress(
        workspace_id=workspace_id,
        project_id=project_id,
        message=NodeProgressMessage(
            instance=InstanceKeyEntry(
                project_id=project_id, graph_id="graph", node_id="ocr"
            ),
            fingerprint="fp",
            computation_id=uuid4(),
            sequence=1,
            message="Scanning",
            current=1,
            total=30,
        ),
    )

    await hub.close_project(workspace_id=workspace_id, project_id=project_id)

    frames = await hub.snapshot_node_progress(
        workspace_id,
        project_id,
        active_instances=(
            InstanceStateEntry(
                project_id=project_id,
                graph_id="graph",
                node_id="ocr",
                state="running",
                fingerprint="fp",
            ),
        ),
    )
    assert frames == ()


def test_room_ready_accepts_a_payload_that_omits_node_progress() -> None:
    payload = json.loads((FIXTURES / "project_room_ready.v1.json").read_text())
    ready = RoomReadyMessage.model_validate(payload)
    assert ready.node_progress == ()
    assert ready.model_dump(mode="json")["node_progress"] == []

    frame = NodeProgressMessage(
        instance=InstanceKeyEntry(
            project_id=ready.project_id, graph_id="graph", node_id="first"
        ),
        fingerprint="fp",
        computation_id=uuid4(),
        sequence=1,
        message="Scanning",
        current=1,
        total=30,
    )
    with_progress = ready.model_copy(update={"node_progress": (frame,)})
    again = RoomReadyMessage.model_validate(with_progress.model_dump(mode="json"))
    assert again.node_progress[0].sequence == 1
    assert again.node_progress[0].instance.node_id == "first"
