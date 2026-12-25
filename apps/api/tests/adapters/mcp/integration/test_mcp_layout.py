"""What MCP tools add or arrange never lands on something else (ADR 0041)."""

import base64
from collections.abc import Generator
from itertools import combinations
from pathlib import Path
from typing import Any, cast

import pytest
from grafy_client import NodeCatalog, ProjectHead, estimate_canvas_sizes
from grafy_core.domain.graph_documents import GraphDocument, GraphPoint
from grafy_core.layout import CELL_SIZE
from grafy_testkit.api.mcp import Stage, stage_for

PDF = b"%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"

type Box = tuple[float, float, float, float]


@pytest.fixture
def stage(tmp_path: Path) -> Generator[Stage]:
    with stage_for(tmp_path, "mcp-layout.sqlite3") as opened:
        yield opened


@pytest.fixture
def graph(stage: Stage) -> dict[str, str]:
    created = cast(
        dict[str, Any],
        stage.ok("create_project", {"name": "Layout"}, token=stage.editor_token),
    )
    return {"project_id": str(created["id"]), "graph_id": "main"}


def _get(stage: Stage, path: str) -> str:
    response = stage.client.get(
        f"/v1/workspaces/{stage.workspace.id}{path}",
        headers={"Authorization": f"Bearer {stage.editor_token}"},
    )
    assert response.status_code == 200, response.text
    return response.text


def _head(stage: Stage, graph: dict[str, str]) -> ProjectHead:
    path = f"/projects/{graph['project_id']}/head"
    return ProjectHead.model_validate_json(_get(stage, path))


def _document(stage: Stage, graph: dict[str, str]) -> GraphDocument:
    return _head(stage, graph).document.get_graph(graph["graph_id"]).document


def _boxes(stage: Stage, graph: dict[str, str]) -> dict[str, Box]:
    """Every node, card and note at its real size, in pixels."""
    project = _head(stage, graph).document
    document = project.get_graph(graph["graph_id"]).document
    catalog = NodeCatalog.model_validate_json(_get(stage, "/nodes"))
    sizes = estimate_canvas_sizes(document, catalog, project=project)
    presentation = document.presentation
    points: dict[str, GraphPoint] = {}
    points |= {node.id: node.position for node in document.nodes}
    points |= {card.id: card.position for card in presentation.cards}
    points |= {note.id: note.position for note in presentation.annotations}
    return {
        item_id: (
            points[item_id].x,
            points[item_id].y,
            points[item_id].x + cols * CELL_SIZE,
            points[item_id].y + rows * CELL_SIZE,
        )
        for item_id, (cols, rows) in sizes.items()
    }


def _touch(a: Box, b: Box) -> bool:
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def _overlaps(boxes: dict[str, Box]) -> list[tuple[str, str]]:
    return [
        (one, other)
        for one, other in combinations(boxes, 2)
        if _touch(boxes[one], boxes[other])
    ]


def _frames(document: GraphDocument) -> dict[str, Box]:
    return {
        entry.id: (
            entry.position.x,
            entry.position.y,
            entry.position.x + entry.layout.width,
            entry.position.y + entry.layout.height,
        )
        for entry in document.presentation.annotations
        if entry.kind == "section"
    }


def _upload(stage: Stage, filename: str, content: bytes) -> dict[str, Any]:
    uploaded = cast(
        dict[str, Any],
        stage.ok(
            "upload_file",
            {
                "filename": filename,
                "content_base64": base64.b64encode(content).decode(),
            },
            token=stage.editor_token,
        ),
    )
    return {
        "artifact_id": uploaded["artifact_id"],
        "artifact_type": uploaded["artifact_type"],
    }


def _wire(source: str, target: str, mode: str = "direct") -> dict[str, Any]:
    source_node, source_port = source.split(".")
    target_node, target_port = target.split(".")
    return {
        "source": {"node": source_node, "port": source_port},
        "target": {"node": target_node, "port": target_port},
        "collection_mode": mode,
    }


def _reading_graph(stage: Stage) -> dict[str, Any]:
    """Two scans on cards, read by an engine, with two cards on one output node."""
    scans = [
        _upload(stage, "page-1.pdf", PDF),
        _upload(stage, "page-2.pdf", PDF + b"%\n"),
    ]
    return {
        "nodes": [
            {"id": "engine", "operator_id": "mistral.ocr.provider"},
            {"id": "read-1", "operator_id": "ocr.read_document"},
            {"id": "read-2", "operator_id": "ocr.read_document"},
            {"id": "extract-1", "operator_id": "table.extract_from_markdown"},
            {"id": "extract-2", "operator_id": "table.extract_from_markdown"},
            {"id": "collect", "operator_id": "sequence.collect"},
            {"id": "concat", "operator_id": "table.concat"},
        ],
        "connections": [
            _wire("engine.engine", "read-1.engine"),
            _wire("engine.engine", "read-2.engine"),
            _wire("read-1.markdown", "extract-1.markdown"),
            _wire("read-2.markdown", "extract-2.markdown"),
            _wire("extract-1.table", "collect.items"),
            _wire("extract-2.table", "collect.items"),
            _wire("collect.items", "concat.tables"),
        ],
        "cards": [
            {"id": "card-scan-1", "artifacts": [scans[0]]},
            {"id": "card-scan-2", "artifacts": [scans[1]]},
            {"id": "card-rows", "follows": {"node": "concat", "port": "table"}},
            {"id": "card-rows-again", "follows": {"node": "concat", "port": "table"}},
            {"id": "card-text", "follows": {"node": "read-1", "port": "markdown"}},
        ],
        "origins": [
            {
                "target": {"node": f"read-{number}", "port": "document"},
                "artifacts": [scan],
                "card": f"card-scan-{number}",
            }
            for number, scan in enumerate(scans, start=1)
        ],
    }


def test_author_graph_lays_out_cards_and_nodes_apart(
    stage: Stage, graph: dict[str, str]
) -> None:
    spec = _reading_graph(stage)

    _ = stage.ok("author_graph", {**graph, **spec}, token=stage.editor_token)

    boxes = _boxes(stage, graph)
    assert len(boxes) == 12
    assert _overlaps(boxes) == []
    for before, after in (
        ("card-scan-1", "read-1"),
        ("card-scan-2", "read-2"),
        ("read-1", "extract-1"),
        ("read-1", "card-text"),
        ("extract-2", "collect"),
        ("concat", "card-rows"),
        ("concat", "card-rows-again"),
    ):
        assert boxes[before][2] < boxes[after][0], (before, after)


def test_author_graph_keeps_explicit_positions(
    stage: Stage, graph: dict[str, str]
) -> None:
    spec = _reading_graph(stage)
    spec["nodes"][1] |= {"x": 610, "y": 333}
    spec["cards"][2] |= {"x": 620, "y": 1210}

    _ = stage.ok("author_graph", {**graph, **spec}, token=stage.editor_token)

    boxes = _boxes(stage, graph)
    assert boxes["read-1"][:2] == (610, 333)
    assert boxes["card-rows"][:2] == (620, 1210)
    assert _overlaps(boxes) == []


def test_add_nodes_leaves_the_existing_graph_where_it_is(
    stage: Stage, graph: dict[str, str]
) -> None:
    spec = _reading_graph(stage)
    _ = stage.ok("author_graph", {**graph, **spec}, token=stage.editor_token)
    before = _boxes(stage, graph)

    _ = stage.ok(
        "add_nodes",
        {
            **graph,
            "nodes": [
                {"id": "two", "operator_id": "value.integer", "config": {"value": 2}},
                {"id": "merge", "operator_id": "table.concat"},
                {"id": "count", "operator_id": "sequence.count"},
            ],
        },
        token=stage.editor_token,
    )

    after = _boxes(stage, graph)
    assert _overlaps(after) == []
    assert {item_id: after[item_id] for item_id in before} == before


def test_cards_on_one_node_each_find_a_place(
    stage: Stage, graph: dict[str, str]
) -> None:
    _ = stage.ok(
        "add_nodes",
        {
            **graph,
            "nodes": [
                {"id": "a", "operator_id": "table.concat"},
                {"id": "b", "operator_id": "table.concat"},
            ],
        },
        token=stage.editor_token,
    )
    before = _boxes(stage, graph)

    for _ in range(3):
        _ = stage.ok(
            "add_card",
            {**graph, "follows": {"node": "a", "port": "table"}},
            token=stage.editor_token,
        )

    after = _boxes(stage, graph)
    assert len(after) == 5
    assert _overlaps(after) == []
    assert {item_id: after[item_id] for item_id in before} == before
    cards = [box for item_id, box in after.items() if item_id not in before]
    assert all(card[0] > after["a"][2] for card in cards)


def test_note_and_stored_card_take_free_canvas(
    stage: Stage, graph: dict[str, str]
) -> None:
    spec = _reading_graph(stage)
    _ = stage.ok("author_graph", {**graph, **spec}, token=stage.editor_token)
    scan = _upload(stage, "page-3.pdf", PDF + b"%%\n")

    _ = stage.ok("add_card", {**graph, "artifacts": [scan]}, token=stage.editor_token)
    _ = stage.ok(
        "add_annotation",
        {**graph, "text": "Check page 2", "width": 400, "height": 200},
        token=stage.editor_token,
    )

    boxes = _boxes(stage, graph)
    assert len(boxes) == 14
    assert _overlaps(boxes) == []


def test_call_node_takes_free_canvas(stage: Stage, graph: dict[str, str]) -> None:
    helper = {**graph, "graph_id": "helper"}
    _ = stage.ok(
        "author_graph",
        {
            **helper,
            "nodes": [{"id": "concat", "operator_id": "table.concat"}],
            "open_inputs": True,
        },
        token=stage.editor_token,
    )
    spec = _reading_graph(stage)
    _ = stage.ok("author_graph", {**graph, **spec}, token=stage.editor_token)
    before = _boxes(stage, graph)

    _ = stage.ok(
        "add_call_node",
        {**graph, "callee_graph_id": "helper", "node_id": "call"},
        token=stage.editor_token,
    )

    after = _boxes(stage, graph)
    assert _overlaps(after) == []
    assert {item_id: after[item_id] for item_id in before} == before


def _with_sections(stage: Stage, graph: dict[str, str]) -> None:
    """Pile the Graph up, then put its halves and one note in named sections."""
    spec = _reading_graph(stage)
    piled = [*spec["nodes"], *spec["cards"]]
    for number, item in enumerate(piled):
        item |= {"x": 50 + 10 * number, "y": 80}
    _ = stage.ok("author_graph", {**graph, **spec}, token=stage.editor_token)
    for section in (
        {"kind": "section", "title": "Read", "x": 0, "y": 0},
        {"kind": "section", "title": "Collect", "x": 90, "y": 40},
        {"kind": "section", "title": "Later", "x": 30, "y": 70},
        {"kind": "text", "text": "Scans from 1921", "x": 60, "y": 90},
    ):
        _ = stage.ok("add_annotation", {**graph, **section}, token=stage.editor_token)
    presentation = _document(stage, graph).presentation
    read, collect, later, note = presentation.annotations
    members = {
        read.id: ("read-1", "card-scan-1", "card-text", "engine", note.id),
        collect.id: ("extract-1", "extract-2", "collect", "concat", "card-rows"),
        later.id: (),
        note.id: (),
    }
    replaced = presentation.model_copy(
        update={
            "annotations": tuple(
                entry.model_copy(update={"member_ids": members[entry.id]})
                for entry in presentation.annotations
            )
        }
    )
    _ = stage.ok(
        "apply_project_commands",
        {
            "project_id": graph["project_id"],
            "commands": [
                {
                    "kind": "in_graph",
                    "graph_id": graph["graph_id"],
                    "command": {
                        "kind": "replace_presentation",
                        "presentation": replaced.model_dump(mode="json"),
                    },
                }
            ],
        },
        token=stage.editor_token,
    )


def test_arrange_graph_wraps_every_section_around_its_members(
    stage: Stage, graph: dict[str, str]
) -> None:
    _with_sections(stage, graph)
    assert _overlaps(_boxes(stage, graph)) != []

    arranged = stage.ok("arrange_graph", graph, token=stage.editor_token)

    assert arranged["changed"] is True
    document = _document(stage, graph)
    boxes = _boxes(stage, graph)
    frames = _frames(document)
    assert _overlaps(boxes) == []
    for one, other in combinations(frames.values(), 2):
        across = max(other[0] - one[2], one[0] - other[2])
        down = max(other[1] - one[3], one[1] - other[3])
        assert max(across, down) >= 150
    for section in document.presentation.annotations:
        if section.kind != "section":
            continue
        frame = frames[section.id]
        inside = {item_id for item_id, box in boxes.items() if _touch(frame, box)}
        assert inside == set(section.member_ids)
        for item_id in inside:
            box = boxes[item_id]
            assert frame[0] + 50 <= box[0]
            assert frame[1] + 50 <= box[1]
            assert box[2] + 50 <= frame[2]
            assert box[3] + 50 <= frame[3]


def test_arranging_a_tidy_graph_sends_nothing(
    stage: Stage, graph: dict[str, str]
) -> None:
    _with_sections(stage, graph)
    _ = stage.ok("arrange_graph", graph, token=stage.editor_token)

    again = stage.ok("arrange_graph", graph, token=stage.editor_token)

    assert again["changed"] is False
