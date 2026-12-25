"""Project rooms publish node progress for normal and mapped invocations."""

import asyncio
import weakref
from dataclasses import replace
from unittest.mock import patch
from uuid import UUID, uuid4

import pytest
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.protocol import NodeProgressMessage
from grafy_api.realtime.run_events import ProjectNodeProgress
from grafy_core.nodes.context import NodeExecutionContext


class RecordingHub(ProjectRoomHub):
    def __init__(self) -> None:
        super().__init__()
        self.messages: list[NodeProgressMessage] = []
        self.published = asyncio.Event()

    async def publish_node_progress(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        message: NodeProgressMessage,
    ) -> None:
        del workspace_id, project_id
        self.messages.append(message)
        self.published.set()


async def test_project_progress_publishes_normal_and_mapped_nodes() -> None:
    hub = RecordingHub()
    progress = ProjectNodeProgress(hub, interval=0)
    workspace_id = uuid4()
    project_id = uuid4()
    context = NodeExecutionContext(
        workspace_id=workspace_id,
        project_id=project_id,
        graph_id="graph-1",
        node_id="ocr-1",
        call_path=("cell",),
        fingerprint="fp-1",
    )

    await progress.report_progress(context, "Calling LLM…", current=None, total=None)
    await progress.report_progress(
        replace(context, invocation_index=1, invocation_path=(1,)),
        "Processing page 2 of 5",
        current=2,
        total=5,
    )
    await progress.report_progress(
        replace(context, fingerprint=None),
        "Calling LLM…",
        current=None,
        total=None,
    )

    assert len(hub.messages) == 2
    first = hub.messages[0]
    assert first.sequence == 1
    assert first.instance.map_index is None
    assert first.instance.node_id == "ocr-1"
    assert first.instance.call_path == ("cell",)
    dumped = first.model_dump(mode="json")
    assert dumped["current"] is None
    assert dumped["total"] is None
    assert dumped["invocation_path"] == []
    assert dumped["instance"]["map_index"] is None
    assert dumped["type"] == "node.progress"

    second = hub.messages[1]
    assert second.sequence == 2
    assert second.instance.map_index is None
    assert second.invocation_path == (1,)
    assert second.current == 2
    assert second.total == 5
    assert second.model_dump(mode="json")["invocation_path"] == [1]


async def test_a_step_outside_every_graph_reports_progress() -> None:
    hub = RecordingHub()
    progress = ProjectNodeProgress(hub, interval=0)
    loose = NodeExecutionContext(
        workspace_id=uuid4(),
        project_id=uuid4(),
        graph_id=None,
        node_id="loose",
        fingerprint="fp-1",
    )

    await progress.report_progress(loose, "Reading", current=1, total=3)

    (message,) = hub.messages
    assert message.instance.project_id == loose.project_id
    assert (message.instance.node_id, message.instance.call_path) == ("loose", ())
    assert (message.current, message.total) == (1, 3)


def test_progress_rejects_negative_interval() -> None:
    with pytest.raises(ValueError, match="interval"):
        ProjectNodeProgress(RecordingHub(), interval=-1)


async def test_mapped_burst_shares_one_timer_and_flushes_the_latest_update() -> None:
    hub = RecordingHub()
    now = 0.0
    progress = ProjectNodeProgress(hub, clock=lambda: now)
    context = NodeExecutionContext(
        workspace_id=uuid4(),
        project_id=uuid4(),
        graph_id="main",
        node_id="ocr",
        fingerprint="fp",
        progress_reporter=progress,
    )
    loop = asyncio.get_running_loop()

    await context.progress("Starting")

    assert [frame.message for frame in hub.messages] == ["Starting"]
    hub.published.clear()

    with patch.object(loop, "call_later") as schedule:
        await asyncio.gather(
            *(
                replace(context, invocation_path=(i,)).progress("Reading", current=i)
                for i in range(500)
            )
        )
        await replace(context, invocation_path=(500,)).progress("Last in burst")

    assert len(hub.messages) == 1
    schedule.assert_called_once()
    delay, wake, *args = schedule.call_args.args
    assert delay == 0.25

    now += delay
    wake(*args)
    await hub.published.wait()

    assert [(frame.sequence, frame.message) for frame in hub.messages] == [
        (1, "Starting"),
        (2, "Last in burst"),
    ]
    assert hub.messages[-1].invocation_path == (500,)

    await context.progress("Next burst")
    await context.progress("Complete")
    await progress.finish()
    await progress.finish()

    assert [(frame.sequence, frame.message) for frame in hub.messages] == [
        (1, "Starting"),
        (2, "Last in burst"),
        (3, "Complete"),
    ]


async def test_items_bypass_the_inner_window_without_displacing_pending_progress() -> (
    None
):
    hub = RecordingHub()
    progress = ProjectNodeProgress(hub, clock=lambda: 0.0)
    context = NodeExecutionContext(
        workspace_id=uuid4(),
        project_id=uuid4(),
        graph_id="main",
        node_id="ocr",
        fingerprint="fp",
        progress_reporter=progress,
    )
    inner = replace(context, invocation_path=(0,))

    await context.progress("items", unit="items", current=0, total=2)
    await inner.progress("Reading")
    await inner.progress("Done")
    await context.progress("items", unit="items", current=1, total=2)

    assert [frame.message for frame in hub.messages] == ["items", "Reading", "items"]

    await progress.finish()

    assert [(f.sequence, f.unit, f.current, f.message) for f in hub.messages] == [
        (1, "items", 0, "items"),
        (2, None, None, "Reading"),
        (3, "items", 1, "items"),
        (4, None, None, "Done"),
    ]


@pytest.mark.parametrize("finish", [True, False])
async def test_closing_wins_against_a_timer_that_just_fired(finish: bool) -> None:
    hub = RecordingHub()
    progress = ProjectNodeProgress(hub, clock=lambda: 0.0)
    context = NodeExecutionContext(
        workspace_id=uuid4(),
        project_id=uuid4(),
        graph_id="main",
        node_id="ocr",
        fingerprint="fp",
        progress_reporter=progress,
    )
    await context.progress("First")
    with patch.object(asyncio.get_running_loop(), "call_later") as schedule:
        await context.progress("Pending")
    _, wake, *args = schedule.call_args.args

    wake(*args)
    if finish:
        await progress.finish()
    else:
        await progress.stop()
    await context.progress("Late", unit="items")
    await progress.finish()

    expected = ["First", "Pending"] if finish else ["First"]
    assert [frame.message for frame in hub.messages] == expected


async def test_timer_does_not_hold_an_abandoned_reporter_alive() -> None:
    hub = RecordingHub()
    progress = ProjectNodeProgress(hub, interval=3600)
    ref = weakref.ref(progress)
    context = NodeExecutionContext(
        workspace_id=uuid4(),
        project_id=uuid4(),
        graph_id="main",
        node_id="ocr",
        fingerprint="fp",
    )

    await progress.report_progress(context, "First", current=None, total=None)
    await progress.report_progress(context, "Pending", current=None, total=None)
    del progress

    assert ref() is None
