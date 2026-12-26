"""Drive Python authoring through /mcp with real Workspace PATs and catalog nodes."""

from collections.abc import Iterator
from pathlib import Path

import pytest
from grafy_testkit.api.mcp import Stage, stage_for

SOURCE = """from typing import NamedTuple

class Report(NamedTuple):
    label: str
    count: int

def run(text: str, suffix: str) -> Report:
    return Report(label=text + suffix, count=len(text))
"""


@pytest.fixture
def python_project(tmp_path: Path) -> Iterator[tuple[Stage, dict[str, str]]]:
    with stage_for(tmp_path, "python.sqlite3") as stage:
        token = stage.editor_token
        project = stage.ok("create_project", {"name": "Python"}, token=token)
        address = {"project_id": project["id"]}
        _ = stage.ok(
            "add_nodes",
            {
                **address,
                "nodes": [
                    {"id": "script", "operator_id": "python.execute"},
                    {
                        "id": "source",
                        "operator_id": "text.input",
                        "config": {"text": "Hi"},
                    },
                    {"id": "sink", "operator_id": "python.execute"},
                ],
            },
            token=token,
        )
        yield stage, address


def test_canvas_resolves_default_python_ports(
    python_project: tuple[Stage, dict[str, str]],
) -> None:
    stage, address = python_project

    canvas = stage.ok("get_canvas", address, token=stage.reader_token)

    script = canvas["nodes"][0]
    assert script["operator"] == "python.execute@1"
    environment, text = script["ports"]["inputs"]
    assert environment["name"] == "environment"
    assert environment["kind"] == "service"
    assert text["name"] == "text"
    assert text["type"] == "scalar.text@1"
    assert script["ports"]["outputs"][0]["name"] == "result"


@pytest.mark.parametrize(
    ("code", "reason"),
    [
        ("def run(:", "syntax_error"),
        ("def run(text: Unknown) -> str: return text", "unsupported_annotation"),
    ],
)
def test_invalid_python_returns_diagnostics_without_writing(
    python_project: tuple[Stage, dict[str, str]], code: str, reason: str
) -> None:
    stage, address = python_project
    request = {**address, "node_id": "script", "code": code}
    before = stage.ok("get_canvas", address, token=stage.reader_token)

    preview = stage.ok("preview_python_node", request, token=stage.reader_token)

    assert preview["valid"] is False
    assert preview["ports"] is None
    diagnostic = preview["diagnostics"][0]
    assert diagnostic["code"] == reason
    assert diagnostic["line"] == 1
    assert diagnostic["column"] > 0

    rejected = stage.ok("update_python_node", request, token=stage.editor_token)
    after = stage.ok("get_canvas", address, token=stage.reader_token)

    assert rejected["valid"] is False
    assert rejected["error"] == "python.invalid_python_code"
    assert rejected["diagnostics"] == preview["diagnostics"]
    assert after == before


@pytest.mark.parametrize(
    ("tool", "arguments"),
    [
        ("update_python_node", {"code": SOURCE}),
        ("add_python_input", {"name_hint": "extra", "artifact_type": "table.data@1"}),
        (
            "rename_python_port",
            {"direction": "input", "old_name": "text", "new_name": "name"},
        ),
    ],
)
def test_reader_cannot_change_python_nodes(
    python_project: tuple[Stage, dict[str, str]],
    tool: str,
    arguments: dict[str, object],
) -> None:
    stage, address = python_project

    denied = stage.tool(
        tool, {**address, "node_id": "script", **arguments}, token=stage.reader_token
    )

    assert denied["isError"] is True
    assert "HTTP 403" in denied["content"][0]["text"]


def test_add_python_inputs_can_be_wired_and_fed_stored_artifacts(
    python_project: tuple[Stage, dict[str, str]],
) -> None:
    stage, address = python_project
    token = stage.editor_token
    script = {**address, "node_id": "script"}
    artifact = stage.ok(
        "create_artifact",
        {"artifact_type": "scalar.text", "payload": {"value": "!"}},
        token=token,
    )

    wired = stage.ok(
        "add_python_input",
        {**script, "name_hint": "text", "artifact_type": "scalar.text@1"},
        token=token,
    )

    assert wired["input_name"] == "text_2"
    assert "text_2: str" in wired["code"]
    assert wired["diff"]["added_inputs"] == ["text_2"]
    assert wired["ports"]["inputs"][-1]["required"] is True

    _ = stage.ok(
        "connect",
        {
            **address,
            "source": {"node": "source", "port": "text"},
            "target": {"node": "script", "port": wired["input_name"]},
        },
        token=token,
    )
    placed = stage.ok(
        "add_python_input",
        {
            **script,
            "name_hint": "extras",
            "artifact_type": {"id": "scalar.text", "schema_version": 1},
            "shape": "many",
            "required": False,
        },
        token=token,
    )

    assert "extras: list[str] | None = None" in placed["code"]
    assert placed["ports"]["inputs"][-1]["shape"] == "many"
    assert placed["ports"]["inputs"][-1]["required"] is False

    _ = stage.ok(
        "place_artifacts",
        {
            **address,
            "target": {"node": "script", "port": placed["input_name"]},
            "artifacts": [
                {
                    "artifact_id": artifact["artifact_id"],
                    "artifact_type": "scalar.text@1",
                    "content_hash": artifact["content_hash"],
                }
            ],
            "as_sequence": True,
        },
        token=token,
    )
    canvas = stage.ok("get_canvas", address, token=token)

    assert canvas["connections"][0]["to"] == "script.text_2"
    assert canvas["placed_artifacts"][0]["to"] == "script.extras"
    assert canvas["nodes"][0]["config"]["code_sha256"] == placed["code_sha256"]


@pytest.fixture
def wired_project(
    python_project: tuple[Stage, dict[str, str]],
) -> tuple[Stage, dict[str, str], str]:
    stage, address = python_project
    token = stage.editor_token
    _ = stage.ok(
        "update_python_node",
        {**address, "node_id": "script", "code": SOURCE},
        token=token,
    )
    output = {"node": "script", "port": "label"}
    for source, target in (
        ({"node": "source", "port": "text"}, {"node": "script", "port": "text"}),
        (output, {"node": "sink", "port": "text"}),
    ):
        _ = stage.ok(
            "connect", {**address, "source": source, "target": target}, token=token
        )
    artifact = stage.ok(
        "create_artifact",
        {"artifact_type": "scalar.text", "payload": {"value": "!"}},
        token=token,
    )
    _ = stage.ok(
        "place_artifacts",
        {
            **address,
            "target": {"node": "script", "port": "suffix"},
            "artifacts": [
                {
                    "artifact_id": artifact["artifact_id"],
                    "artifact_type": "scalar.text@1",
                    "content_hash": artifact["content_hash"],
                }
            ],
        },
        token=token,
    )
    _ = stage.ok("add_card", {**address, "follows": output}, token=token)
    saved = stage.ok(
        "save_view",
        {
            **address,
            "view": {
                "title": "Report",
                "panes": [
                    {
                        "id": "preview",
                        "source": {
                            "kind": "output",
                            "node_id": "script",
                            "port": "label",
                        },
                    },
                    {
                        "id": "live",
                        "source": {
                            "kind": "live-tool",
                            "node_id": "script",
                            "output_port": "label",
                        },
                    },
                ],
            },
        },
        token=token,
    )
    return stage, address, saved["view"]["id"]


def test_reader_previews_breakage_without_guessing_renames_or_writing(
    wired_project: tuple[Stage, dict[str, str], str],
) -> None:
    stage, address, view_id = wired_project
    token = stage.reader_token
    before = stage.ok("get_canvas", address, token=token)
    code = "def run(name: str, suffix: str) -> str: return name + suffix"

    preview = stage.ok(
        "preview_python_node",
        {**address, "node_id": "script", "code": code},
        token=token,
    )
    after = stage.ok("get_canvas", address, token=token)

    assert preview["valid"] is True
    assert preview["diagnostics"] == []
    assert preview["ports"]["outputs"][0]["name"] == "result"
    diff = preview["diff"]
    assert diff["added_inputs"] == ["name"]
    assert diff["removed_inputs"] == ["text"]
    assert diff["added_outputs"] == ["result"]
    assert diff["removed_outputs"] == ["label", "count"]
    assert diff["renamed_inputs"] == diff["renamed_outputs"] == {}
    assert [(item["id"], item["action"]) for item in diff["affected_edges"]] == [
        (edge["id"], "broken") for edge in before["connections"]
    ]
    assert diff["affected_origins"] == []
    assert diff["affected_cards"][0]["id"] == before["cards"][0]["id"]
    assert [(item["id"], item["pane_id"]) for item in diff["affected_views"]] == [
        (view_id, "preview"),
        (view_id, "live"),
    ]
    assert after == before


def test_update_rewrites_all_references_in_one_sequence(
    wired_project: tuple[Stage, dict[str, str], str],
) -> None:
    stage, address, view_id = wired_project
    token = stage.editor_token
    before = stage.ok("get_canvas", address, token=token)
    code = (
        SOURCE.replace("text", "name")
        .replace("suffix", "ending")
        .replace("label", "line")
    )
    renames = {
        "inputs": {"text": "name", "suffix": "ending"},
        "outputs": {"label": "line"},
    }
    request = {**address, "node_id": "script", "code": code, "renames": renames}

    preview = stage.ok("preview_python_node", request, token=token)

    assert preview["valid"]
    diff = preview["diff"]
    assert diff["renamed_inputs"] == renames["inputs"]
    assert diff["renamed_outputs"] == renames["outputs"]
    assert [item["action"] for item in diff["affected_edges"]] == [
        "rewritten",
        "rewritten",
    ]
    assert diff["affected_origins"][0]["new_port"] == "ending"
    assert diff["affected_cards"][0]["new_port"] == "line"
    assert [item["new_port"] for item in diff["affected_views"]] == ["line", "line"]

    updated = stage.ok("update_python_node", request, token=token)
    after = stage.ok("get_canvas", address, token=token)
    view = stage.ok("describe_view", {**address, "view_id": view_id}, token=token)

    assert updated["sequence"] == before["collaboration_sequence"] + 1
    assert (
        after["collaboration_sequence"]
        == view["collaboration_sequence"]
        == updated["sequence"]
    )
    assert updated["code"] == code
    assert updated["diff"] == diff
    assert updated["code_sha256"] == preview["code_sha256"]
    assert [port["name"] for port in updated["ports"]["outputs"]] == ["line", "count"]
    assert after["nodes"][0]["config"]["code"] == code
    assert after["connections"] == [
        {**before["connections"][0], "to": "script.name"},
        {**before["connections"][1], "from": "script.line"},
    ]
    assert after["placed_artifacts"] == [
        {**before["placed_artifacts"][0], "to": "script.ending"}
    ]
    assert after["cards"] == [{**before["cards"][0], "follows": "script.line"}]
    preview_pane, live_pane = view["view"]["panes"]
    assert (
        preview_pane["source"]["port"] == live_pane["source"]["output_port"] == "line"
    )
    assert view["tools"]["live"]["problems"] == []


def test_rename_parameter_and_named_tuple_field_preserves_wiring(
    wired_project: tuple[Stage, dict[str, str], str],
) -> None:
    stage, address, view_id = wired_project
    token = stage.editor_token
    script = {**address, "node_id": "script"}
    before = stage.ok("get_canvas", address, token=token)
    incoming, outgoing = before["connections"]

    parameter = stage.ok(
        "rename_python_port",
        {**script, "direction": "input", "old_name": "text", "new_name": "title"},
        token=token,
    )

    assert parameter["sequence"] == before["collaboration_sequence"] + 1
    assert parameter["code"] == SOURCE.replace("text", "title")
    assert parameter["rewritten_edges"] == [incoming["id"]]
    assert parameter["rewritten_origins"] == []

    field = stage.ok(
        "rename_python_port",
        {**script, "direction": "output", "old_name": "label", "new_name": "line"},
        token=token,
    )
    after = stage.ok("get_canvas", address, token=token)

    assert field["sequence"] == parameter["sequence"] + 1
    assert field["room_epoch"] == parameter["room_epoch"]
    assert field["code"] == parameter["code"].replace("label", "line")
    assert field["rewritten_edges"] == [outgoing["id"]]
    assert field["rewritten_cards"] == [before["cards"][0]["id"]]
    assert field["rewritten_views"] == [view_id]
    assert after["connections"] == [
        {**incoming, "to": "script.title"},
        {**outgoing, "from": "script.line"},
    ]
    assert after["placed_artifacts"] == before["placed_artifacts"]
    assert after["cards"][0]["follows"] == "script.line"


@pytest.mark.parametrize(
    ("tool", "arguments"),
    [
        ("update_python_node", {"code": SOURCE}),
        ("add_python_input", {"name_hint": "extra", "artifact_type": "scalar.text@1"}),
        (
            "rename_python_port",
            {"direction": "input", "old_name": "text", "new_name": "title"},
        ),
    ],
)
def test_mutations_reject_stale_preview(
    python_project: tuple[Stage, dict[str, str]],
    tool: str,
    arguments: dict[str, object],
) -> None:
    stage, address = python_project
    script = {**address, "node_id": "script"}
    preview = stage.ok(
        "preview_python_node", {**script, "code": SOURCE}, token=stage.reader_token
    )
    _ = stage.ok(
        "update_python_node",
        {**script, "code": "def run(text: str) -> str: return text.upper()"},
        token=stage.editor_token,
    )
    before = stage.ok("get_canvas", address, token=stage.reader_token)

    rejected = stage.tool(
        tool,
        {
            **script,
            **arguments,
            "observed_sequence": preview["sequence"],
            "observed_room_epoch": preview["room_epoch"],
        },
        token=stage.editor_token,
    )
    after = stage.ok("get_canvas", address, token=stage.reader_token)

    assert rejected["isError"] is True
    assert "HTTP 409" in rejected["content"][0]["text"]
    assert before == after


@pytest.mark.parametrize(
    ("tool", "arguments", "reason"),
    [
        (
            "add_python_input",
            {"name_hint": "extra", "artifact_type": "unknown.type@1"},
            "unsupported_type",
        ),
        (
            "rename_python_port",
            {"direction": "output", "old_name": "result", "new_name": "title"},
            "single_result",
        ),
    ],
)
def test_signature_edits_return_diagnostics(
    python_project: tuple[Stage, dict[str, str]],
    tool: str,
    arguments: dict[str, object],
    reason: str,
) -> None:
    stage, address = python_project
    before = stage.ok("get_canvas", address, token=stage.reader_token)

    rejected = stage.ok(
        tool, {**address, "node_id": "script", **arguments}, token=stage.editor_token
    )
    after = stage.ok("get_canvas", address, token=stage.reader_token)

    assert rejected["valid"] is False
    assert rejected["error"] == "python.invalid_python_code"
    assert rejected["diagnostics"][0]["code"] == reason
    assert before == after
