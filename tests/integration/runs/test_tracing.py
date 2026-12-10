"""Tracing across the Run and room boundaries.

The spans are made by application code through ``grafy_api.tracing``; this installs a
provider that keeps them in memory and drives the real app over HTTP and its room socket.
"""

from collections.abc import Iterator
from pathlib import Path

import pytest
from opentelemetry.sdk.trace import ReadableSpan, TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from grafy_api import tracing
from grafy_api.settings import Settings
from grafy_core.domain.collaboration import (
    InGraphCommand,
    UpdateNodeConfigurationCommand,
)

from tests.integration.runs.support import (
    FLOW_GRAPH_ID,
    RoomHarness,
    command_batch,
    room_harness,
)

FIRST = "first"


@pytest.fixture
def exporter() -> Iterator[InMemorySpanExporter]:
    memory = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(memory))
    tracing.install_tracer_provider(provider)
    try:
        yield memory
    finally:
        tracing.install_tracer_provider(None)


@pytest.fixture
def harness(tmp_path: Path, settings: Settings) -> Iterator[RoomHarness]:
    with room_harness(tmp_path, settings, concurrency=4) as live:
        yield live


def _named(exporter: InMemorySpanExporter, name: str) -> list[ReadableSpan]:
    return [span for span in exporter.get_finished_spans() if span.name == name]


def test_starting_a_run_is_a_span_that_names_the_run(
    harness: RoomHarness, exporter: InMemorySpanExporter
) -> None:
    started = harness.post(
        f"/projects/{harness.project_id}/runs",
        json={"graph_id": FLOW_GRAPH_ID, "targets": [{"node_id": FIRST}]},
    )

    assert started.status_code == 201, started.text
    (span,) = _named(exporter, "run.start")
    assert span.attributes is not None
    assert span.attributes["grafy.run_id"] == started.json()["id"]
    assert span.attributes["grafy.project_id"] == str(harness.project_id)
    assert span.attributes["grafy.graph_id"] == FLOW_GRAPH_ID
    assert span.attributes["grafy.run.target_count"] == 1
    harness.runner.release(FIRST)


def test_opening_a_room_and_sending_a_command_are_spans(
    harness: RoomHarness, exporter: InMemorySpanExporter
) -> None:
    with harness.open_room(harness.project_id) as websocket:
        ready = websocket.expect("room.ready")
        websocket.send(
            command_batch(
                ready,
                [
                    InGraphCommand(
                        graph_id=FLOW_GRAPH_ID,
                        command=UpdateNodeConfigurationCommand(
                            node_id=FIRST,
                            field="value",
                            value=99,
                            expected_value=1,
                        ),
                    )
                ],
            )
        )
        websocket.until("project.command.accepted")

    for name in ("room.open", "room.hydrate"):
        (opened,) = _named(exporter, name)
        assert opened.attributes is not None
        assert opened.attributes["grafy.project_id"] == str(harness.project_id)
        assert opened.attributes["grafy.workspace_id"] == str(harness.workspace_id)
    (command,) = _named(exporter, "room.command")
    assert command.attributes is not None
    assert command.attributes["grafy.command.outcome"] == "accepted"
    assert command.attributes["grafy.command.count"] == 1
