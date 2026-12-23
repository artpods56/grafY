"""Unit tests for ephemeral node live-preview reporting and SSE streaming."""

import asyncio
import base64
import json
from functools import partial
from unittest.mock import patch
from uuid import uuid4

import pytest
from grafy_api.realtime.preview_stream import NodePreviewHub, ProjectNodePreview
from grafy_core.nodes.context import (
    MAX_NODE_PREVIEW_BYTES,
    NodeExecutionContext,
)
from grafy_core.nodes import bind_active_node, emit_node_preview


def _parse_sse_chunk(chunk: str) -> tuple[str, dict[str, object]]:
    event_name = ""
    data_lines: list[str] = []
    for line in chunk.splitlines():
        if line.startswith("event:"):
            event_name = line.removeprefix("event:").strip()
        elif line.startswith("data:"):
            data_lines.append(line.removeprefix("data:").strip())
    return event_name, json.loads("\n".join(data_lines))


@pytest.mark.asyncio
async def test_ring_buffer_caps_frames_and_resets_on_new_computation() -> None:
    hub = NodePreviewHub(max_nodes=8, max_frames_per_node=3)
    workspace_id = uuid4()
    project_id = uuid4()

    for seq in range(1, 6):
        hub.publish(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id="root",
            node_id="read_text",
            computation_id="comp-1",
            sequence=seq,
            label=f"Sheet {seq}",
            content_type="image/png",
            data=f"png-{seq}".encode(),
        )

    buffered = hub.snapshot(
        workspace_id=workspace_id,
        project_id=project_id,
        graph_id="root",
        node_id="read_text",
    )
    assert [frame.sequence for frame in buffered] == [3, 4, 5]
    assert buffered[0].data_url is not None
    assert buffered[0].data_url.startswith("data:image/png;base64,")
    assert buffered[0].text is None

    # A new computation_id replaces the previous run's frames.
    hub.publish(
        workspace_id=workspace_id,
        project_id=project_id,
        graph_id="root",
        node_id="read_text",
        computation_id="comp-2",
        sequence=1,
        label="Prompt payload",
        content_type="application/json",
        data=b'{"model":"gpt-4.1-mini"}',
    )
    refreshed = hub.snapshot(
        workspace_id=workspace_id,
        project_id=project_id,
        graph_id="root",
        node_id="read_text",
    )
    assert len(refreshed) == 1
    assert refreshed[0].computation_id == "comp-2"
    assert refreshed[0].data_url is None
    assert refreshed[0].text == '{"model":"gpt-4.1-mini"}'


@pytest.mark.asyncio
async def test_lru_eviction_caps_buffered_nodes() -> None:
    hub = NodePreviewHub(max_nodes=2, max_frames_per_node=4)
    workspace_id = uuid4()
    project_id = uuid4()

    for node_id in ("n1", "n2", "n3"):
        hub.publish(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id="root",
            node_id=node_id,
            computation_id="c1",
            sequence=1,
            label=node_id,
            content_type="text/plain",
            data=node_id.encode(),
        )

    assert (
        hub.snapshot(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id="root",
            node_id="n1",
        )
        == []
    )
    assert (
        len(
            hub.snapshot(
                workspace_id=workspace_id,
                project_id=project_id,
                graph_id="root",
                node_id="n2",
            )
        )
        == 1
    )
    assert (
        len(
            hub.snapshot(
                workspace_id=workspace_id,
                project_id=project_id,
                graph_id="root",
                node_id="n3",
            )
        )
        == 1
    )


@pytest.mark.asyncio
async def test_sse_replays_buffered_frames_and_streams_live_updates() -> None:
    hub = NodePreviewHub(max_nodes=4, max_frames_per_node=8, keepalive_seconds=30.0)
    workspace_id = uuid4()
    project_id = uuid4()
    reporter = ProjectNodePreview(hub, interval=0)
    context = NodeExecutionContext(
        workspace_id=workspace_id,
        project_id=project_id,
        graph_id="root",
        node_id="node-1",
        preview_reporter=reporter,
    )

    # Emit one frame before subscribing (should be replayed immediately).
    async with bind_active_node(context):
        await emit_node_preview(
            context,
            "Sheet 1",
            data=b"\x89PNG\r\n\x1a\n",
            detail="1024x512 px",
        )

    received: list[tuple[str, dict[str, object]]] = []
    ready_event = asyncio.Event()
    second_frame_event = asyncio.Event()

    async def consume() -> None:
        async for chunk in hub.subscribe(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id="root",
            node_id="node-1",
        ):
            parsed = _parse_sse_chunk(chunk)
            received.append(parsed)
            if parsed[0] == "ready":
                ready_event.set()
            elif parsed[0] == "frame" and parsed[1]["sequence"] == 2:
                second_frame_event.set()

    consumer = asyncio.create_task(consume())
    await ready_event.wait()

    await context.preview("Sheet 2", data=b"\x89PNG\r\n\x1a\n2", detail="gpt-4.1-mini")
    await second_frame_event.wait()
    await hub.shutdown()
    await consumer

    assert received[0][0] == "ready"
    assert [item[1]["label"] for item in received[1:]] == ["Sheet 1", "Sheet 2"]
    assert received[2][1]["detail"] == "gpt-4.1-mini"


@pytest.mark.asyncio
async def test_preview_drops_oversized_payloads_and_swallows_reporter_errors() -> None:
    calls: list[str] = []

    class FailingReporter:
        async def report_preview(
            self,
            context: NodeExecutionContext,
            label: str,
            *,
            content_type: str,
            data: bytes,
            detail: str | None = None,
        ) -> None:
            del context, content_type, data, detail
            calls.append(label)
            raise RuntimeError("boom")

    context = NodeExecutionContext(
        workspace_id=uuid4(),
        project_id=uuid4(),
        graph_id="root",
        node_id="node-1",
        preview_reporter=FailingReporter(),
    )

    # Oversized payload is silently dropped without hitting the reporter.
    await context.preview("Too big", data=b"x" * (MAX_NODE_PREVIEW_BYTES + 1))
    assert calls == []

    # Reporter errors never propagate out of node execution.
    await context.preview("Valid", data="hello")
    assert calls == ["Valid"]

    # Missing context is a no-op.
    await emit_node_preview(None, "Noop", data=b"abc")


def test_preview_rejects_negative_interval() -> None:
    with pytest.raises(ValueError, match="interval"):
        ProjectNodePreview(NodePreviewHub(), interval=-1)


async def test_preview_samples_bursts_without_subscribers_and_flushes_on_finish() -> (
    None
):
    hub = NodePreviewHub()
    now = 0.0
    reporter = ProjectNodePreview(hub, clock=lambda: now)
    workspace_id, project_id = uuid4(), uuid4()
    context = NodeExecutionContext(
        workspace_id=workspace_id,
        project_id=project_id,
        graph_id="g",
        node_id="ocr",
        preview_reporter=reporter,
    )
    snapshot = partial(
        hub.snapshot,
        workspace_id=workspace_id,
        project_id=project_id,
        graph_id="g",
        node_id="ocr",
    )

    for i in range(500):
        await context.preview(str(i), data=str(i))
    first = snapshot()

    assert [(f.sequence, f.text) for f in first] == [(1, "0")]

    now = 0.25
    await context.preview("Next", data="500")
    await context.preview("Pending", data="501")
    await context.preview("Last", data="502")
    await reporter.finish()
    await context.preview("Late", data="503")
    final = snapshot()

    assert [(f.sequence, f.text) for f in final] == [(1, "0"), (2, "500"), (3, "502")]


async def test_image_encoding_is_lazy_and_shared_across_readers_and_reconnect() -> None:
    hub = NodePreviewHub()
    workspace_id, project_id = uuid4(), uuid4()
    subscribe = partial(
        hub.subscribe,
        workspace_id=workspace_id,
        project_id=project_id,
        graph_id="g",
        node_id="ocr",
    )
    with patch("base64.b64encode", wraps=base64.b64encode) as encode:
        hub.publish(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id="g",
            node_id="ocr",
            computation_id="c",
            sequence=7,
            label="Page",
            content_type="image/png",
            data=b"png",
        )
        first, second = subscribe(), subscribe()
        ready = await anext(first), await anext(second)

        assert ready == ("event: ready\ndata: {}\n\n",) * 2
        encode.assert_not_called()

        frame = await anext(first)
        other = await anext(second)
        snapshot = hub.snapshot(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id="g",
            node_id="ocr",
        )
        reconnect = subscribe()
        again = await anext(reconnect)
        replay = await anext(reconnect)
        await hub.shutdown()

        assert again == ready[0]
        assert frame == other == replay
        assert frame.startswith("id: 7\nevent: frame\n")
        assert _parse_sse_chunk(frame)[1] == snapshot[0].model_dump(mode="json")
        assert snapshot[0].data_url == "data:image/png;base64,cG5n"
        encode.assert_called_once_with(b"png")


async def test_slow_subscriber_drops_frames_evicted_by_node_byte_limit() -> None:
    hub = NodePreviewHub(max_bytes_per_node=5)
    workspace_id, project_id = uuid4(), uuid4()
    stream = hub.subscribe(
        workspace_id=workspace_id, project_id=project_id, graph_id="g", node_id="ocr"
    )
    ready = await anext(stream)
    assert ready.startswith("event: ready")

    for sequence, data in enumerate((b"abc", b"de", b"fgh", b"too large"), start=1):
        hub.publish(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id="g",
            node_id="ocr",
            computation_id="c",
            sequence=sequence,
            label="Page",
            content_type="text/plain",
            data=data,
        )
    frames = hub.snapshot(
        workspace_id=workspace_id, project_id=project_id, graph_id="g", node_id="ocr"
    )
    live = await anext(stream), await anext(stream)
    await hub.shutdown()

    assert [f.text for f in frames] == ["de", "fgh"]
    assert [_parse_sse_chunk(chunk)[1]["sequence"] for chunk in live] == [2, 3]


def test_total_byte_limit_evicts_lru_node_and_releases_replaced_bytes() -> None:
    hub = NodePreviewHub(max_total_bytes=6)
    workspace_id, project_id = uuid4(), uuid4()
    snapshot = partial(
        hub.snapshot, workspace_id=workspace_id, project_id=project_id, graph_id="g"
    )

    for node, computation, data in (
        ("a", "old", b"1234"),
        ("b", "c", b"56"),
        ("a", "new", b"78"),
        ("c", "c", b"90"),
    ):
        hub.publish(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id="g",
            node_id=node,
            computation_id=computation,
            sequence=1,
            label="Page",
            content_type="text/plain",
            data=data,
        )
    before = [snapshot(node_id=node) for node in ("a", "b", "c")]

    assert [[f.text for f in frames] for frames in before] == [["78"], ["56"], ["90"]]

    hub.publish(
        workspace_id=workspace_id,
        project_id=project_id,
        graph_id="g",
        node_id="d",
        computation_id="c",
        sequence=1,
        label="Page",
        content_type="text/plain",
        data=b"12",
    )
    after = [snapshot(node_id=node) for node in ("a", "b", "c", "d")]

    assert [[f.text for f in frames] for frames in after] == [
        ["78"],
        [],
        ["90"],
        ["12"],
    ]


async def test_materialized_preview_keeps_its_byte_charge_and_drops_do_not_skip_ids() -> (
    None
):
    hub = NodePreviewHub(max_bytes_per_node=4)
    workspace_id, project_id = uuid4(), uuid4()
    context = NodeExecutionContext(
        workspace_id=workspace_id,
        project_id=project_id,
        graph_id="g",
        node_id="ocr",
        preview_reporter=ProjectNodePreview(hub, interval=0),
    )
    snapshot = partial(
        hub.snapshot,
        workspace_id=workspace_id,
        project_id=project_id,
        graph_id="g",
        node_id="ocr",
    )
    await context.preview("Page 1", data=b"123")
    first = snapshot()
    assert [f.sequence for f in first] == [1]

    await context.preview("Oversized", data=b"12345")
    await context.preview("Page 2", data=b"45")
    await context.preview("Page 3", data=b"67")
    remaining = snapshot()

    assert [(f.sequence, f.label) for f in remaining] == [(2, "Page 2"), (3, "Page 3")]
