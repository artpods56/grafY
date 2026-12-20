"""Project rooms publish node progress for normal and mapped invocations."""

from dataclasses import replace
from uuid import UUID, uuid4

from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.protocol import NodeProgressMessage
from grafy_api.realtime.run_events import ProjectNodeProgress
from grafy_core.nodes.context import NodeExecutionContext


class RecordingHub(ProjectRoomHub):
    def __init__(self) -> None:
        super().__init__()
        self.messages: list[NodeProgressMessage] = []

    async def publish_node_progress(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        message: NodeProgressMessage,
    ) -> None:
        del workspace_id, project_id
        self.messages.append(message)


async def test_project_progress_publishes_normal_and_mapped_nodes() -> None:
    hub = RecordingHub()
    progress = ProjectNodeProgress(hub)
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
