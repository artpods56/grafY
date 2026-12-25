"""The spans of rooms, Runs, nodes and uploads, seen through the production redaction."""

from collections.abc import Iterator, Sequence
from pathlib import Path

import pytest
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_testkit.api.runs import FLOW_GRAPH_ID, RoomHarness, room_harness
from opentelemetry.sdk.trace import ReadableSpan
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from apps.api.tests.features.collaboration.integration.room_support import rename


@pytest.fixture
def exporter() -> InMemorySpanExporter:
    return InMemorySpanExporter()


@pytest.fixture
def traced_room(
    tmp_path: Path, settings: Settings, exporter: InMemorySpanExporter
) -> Iterator[RoomHarness]:
    with room_harness(
        tmp_path, settings, heartbeat_seconds=0.05, span_exporter=exporter
    ) as harness:
        yield harness


def _named(spans: Sequence[ReadableSpan], name: str) -> list[ReadableSpan]:
    return [span for span in spans if span.name == name]


def test_opening_a_room_and_a_command_are_traced_and_a_heartbeat_is_not(
    traced_room: RoomHarness, exporter: InMemorySpanExporter
) -> None:
    with traced_room.open_room(traced_room.project_id) as room:
        ready = room.expect("room.ready")
        exported_before = len(exporter.get_finished_spans())
        beats = [room.until("room.heartbeat") for _ in range(3)]
        exported_during = exporter.get_finished_spans()[exported_before:]
        room.send(rename(ready, "Renamed live"))
        room.until("project.command.receipt")

    spans = exporter.get_finished_spans()
    assert len(beats) == 3
    assert [span.name for span in exported_during if span.name != "room.open"] == []
    (opened,) = _named(spans, "room.open")
    (command,) = _named(spans, "room.command")
    assert opened.parent is None
    assert command.parent is None
    assert command.attributes is not None
    assert command.attributes["grafy.command_outcome"] == "accepted"
    assert command.attributes["grafy.command_count"] == 1
    assert "Renamed live" not in " ".join(span.to_json() for span in spans)


def test_a_node_runs_in_the_trace_of_the_request_that_started_it(
    tmp_path: Path, settings: Settings, exporter: InMemorySpanExporter
) -> None:
    with (
        room_harness(
            tmp_path, settings, span_exporter=exporter, gated=False
        ) as harness,
        harness.open_room(harness.project_id) as room,
    ):
        room.expect("room.ready")

        started = harness.api.runs.start_run(
            workspace_id=harness.workspace_id,
            project_id=harness.project_id,
            body=wire.StartRunRequest(
                graph_id=FLOW_GRAPH_ID,
                targets=[wire.RunTargetRequest(node_id="first")],
            ),
        )
        room.until("run.finished")

    spans = exporter.get_finished_spans()
    (run,) = _named(spans, "run.start")
    (node,) = _named(spans, "node.execute")
    (request,) = [span for span in spans if span.name.endswith("/runs")]
    assert run.attributes is not None
    assert run.attributes["grafy.run_id"] == str(started.data.id)
    assert node.attributes is not None
    assert node.attributes["grafy.node_id"] == "first"
    assert run.parent is not None and request.context is not None
    assert run.parent.span_id == request.context.span_id
    assert node.parent is not None and run.context is not None
    assert node.parent.span_id == run.context.span_id


def test_an_upload_is_traced_without_its_file_name(
    traced_room: RoomHarness, exporter: InMemorySpanExporter
) -> None:
    uploads = f"/v1/workspaces/{traced_room.workspace_id}/uploads"
    content = b"planted content"

    created = traced_room.api.raw.post(
        uploads, json={"filename": "planted.txt", "byte_size": len(content)}
    )
    upload_id = created.json()["upload_id"]
    received = traced_room.api.raw.put(
        f"{uploads}/{upload_id}/content", content=content
    )
    completed = traced_room.api.raw.post(f"{uploads}/{upload_id}/complete")

    statuses = [created.status_code, received.status_code, completed.status_code]
    assert statuses == [201, 204, 200]
    spans = exporter.get_finished_spans()
    for name in ("upload.create", "upload.receive", "upload.complete"):
        (span,) = _named(spans, name)
        assert span.attributes is not None
        assert span.attributes["grafy.upload_id"] == upload_id
    assert "planted" not in " ".join(span.to_json() for span in spans)
