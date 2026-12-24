"""The versioned ready fixture must match the Project room protocol."""

import json
from pathlib import Path

import pytest
from grafy_api.realtime.protocol import RoomReadyMessage
from pydantic import ValidationError

FIXTURES = Path(__file__).parents[1] / "fixtures"


def test_the_ready_fixture_is_a_ready_the_protocol_accepts() -> None:
    payload = json.loads(
        (FIXTURES / "project_room_ready.v2.json").read_text(encoding="utf-8")
    )
    ready = RoomReadyMessage.model_validate(payload)
    assert ready.type == "room.ready"
    assert ready.protocol_version == 2
    assert ready.registry_marker == "builtin"
    # Everything a participant cannot reconstruct from the head alone.
    assert [item.run_id.hex for item in ready.active_runs] == [
        payload["active_runs"][0]["run_id"].replace("-", "")
    ]
    assert ready.active_runs[0].starter is not None
    assert [(item.node_id, item.state) for item in ready.instances] == [
        ("first", "running"),
        ("second", "stale"),
    ]
    assert ready.head.document.get_graph("flow") is not None
    assert [graph.id for graph in ready.head.document.graphs] == ["main", "flow"]
    assert ready.participants[1].graph_id == "flow"
    assert ready.participants[1].cursor is not None
    # A frame from a protocol this server does not speak is refused, not coerced.
    with pytest.raises(ValidationError):
        RoomReadyMessage.model_validate(payload | {"protocol_version": 1})
    with pytest.raises(ValidationError):
        RoomReadyMessage.model_validate(payload | {"active_execution": None})
    with pytest.raises(ValidationError):
        RoomReadyMessage.model_validate(payload | {"graph_id": payload["project_id"]})
