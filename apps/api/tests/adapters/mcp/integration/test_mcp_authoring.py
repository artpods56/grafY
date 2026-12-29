"""``author_graph`` and ``connect`` with provider engines and mapped lists."""

import base64
from pathlib import Path
from typing import Any, cast

from grafy_testkit.api.mcp import Stage, stage_for

PDF = b"%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"


def _project(stage: Stage, token: str) -> str:
    created = cast(
        dict[str, Any], stage.ok("create_project", {"name": "Registers"}, token=token)
    )
    return str(created["id"])


def _upload(stage: Stage, token: str, filename: str, content: bytes) -> dict[str, Any]:
    uploaded = cast(
        dict[str, Any],
        stage.ok(
            "upload_file",
            {
                "filename": filename,
                "content_base64": base64.b64encode(content).decode(),
            },
            token=token,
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


def _edges(head: dict[str, Any]) -> set[tuple[str, str, str]]:
    return {
        (
            f"{edge['from_node']}.{edge['from_port']}",
            f"{edge['to_node']}.{edge['to_port']}",
            edge["collection_mode"],
        )
        for edge in head["document"]["edges"]
    }


def test_author_graph_places_one_persistent_source_per_graph_and_keeps_it_on_rewrite(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "sources.sqlite3") as stage:
        token = stage.editor_token
        project_id = _project(stage, token)
        sheet = _upload(stage, token, "survey.csv", b"place,year\nNorth,1894\n")
        address = {"project_id": project_id}
        for name in ("first", "second", "second"):
            _ = stage.ok(
                "author_graph",
                {
                    **address,
                    "graph_id": name,
                    "nodes": [{"id": name, "operator_id": "table.import"}],
                    "origins": [
                        {"target": {"node": name, "port": "file"}, "artifacts": [sheet]}
                    ],
                },
                token=token,
            )
        canvas = stage.ok("get_canvas", address, token=token)
        document = stage.ok("get_project", address, token=token)["document"]

    assert len(document["cards"]) == 2
    assert len(document["origins"]) == 2
    assert len(canvas["placed_artifacts"]) == 2
    for card in document["cards"]:
        (origin,) = [o for o in document["origins"] if o["to_node"] == card["graph_id"]]
        (node,) = [n for n in document["nodes"] if n["id"] == origin["to_node"]]
        assert card["position"]["x"] < node["position"]["x"]
        assert card["source"] == {"kind": "artifact", "artifact_ref": origin["value"]}
        assert origin["source_card_ids"] == [card["id"]]
        (placed,) = [o for o in canvas["placed_artifacts"] if o["id"] == origin["id"]]
        assert placed["from_cards"] == [card["id"]]


def test_removing_the_generated_source_unplugs_its_input(tmp_path: Path) -> None:
    with stage_for(tmp_path, "delete-source.sqlite3") as stage:
        token = stage.editor_token
        address = {"project_id": _project(stage, token)}
        sheet = _upload(stage, token, "survey.csv", b"place,year\nNorth,1894\n")
        _ = stage.ok(
            "author_graph",
            {
                **address,
                "graph_id": "read",
                "nodes": [{"id": "read", "operator_id": "table.import"}],
                "origins": [
                    {"target": {"node": "read", "port": "file"}, "artifacts": [sheet]}
                ],
            },
            token=token,
        )
        (card,) = stage.ok("get_canvas", address, token=token)["cards"]

        _ = stage.ok("remove_items", {**address, "ids": [card["id"]]}, token=token)
        document = stage.ok("get_project", address, token=token)["document"]

    assert document["cards"] == []
    assert document["origins"] == []
    assert [node["id"] for node in document["nodes"]] == ["read"]


def test_an_agent_authors_an_engine_and_a_mapped_chain(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-mapped-chain.sqlite3") as stage:
        token = stage.editor_token
        project_id = _project(stage, token)
        scans = [
            _upload(stage, token, "page-1.pdf", PDF),
            _upload(stage, token, "page-2.pdf", PDF + b"%\n"),
        ]

        authored = stage.ok(
            "author_graph",
            {
                "project_id": project_id,
                "graph_id": "main",
                "nodes": [
                    {"id": "engine", "operator_id": "mistral.ocr.provider"},
                    {"id": "read", "operator_id": "ocr.read_document"},
                    {"id": "extract", "operator_id": "table.extract_from_markdown"},
                    {"id": "concat", "operator_id": "table.concat"},
                ],
                # Listed from the end of the chain: the order must not matter.
                "connections": [
                    _wire("extract.table", "concat.tables"),
                    _wire("read.markdown", "extract.markdown", "map"),
                    _wire("engine.engine", "read.engine"),
                ],
                "origins": [
                    {
                        "target": {"node": "read", "port": "document"},
                        "artifacts": scans,
                        "collection_mode": "map",
                    }
                ],
            },
            token=token,
        )
        head = stage.ok("get_project", {"project_id": project_id}, token=token)

    assert authored["checkpointed"] is True
    (card,) = head["document"]["cards"]
    (origin,) = head["document"]["origins"]
    assert origin["source_card_ids"] == [card["id"]] * len(scans)
    assert card["source"]["artifact_ref"] == origin["value"]
    assert [ref["artifact_id"] for ref in origin["value"]["item_refs"]] == [
        scan["artifact_id"] for scan in scans
    ]
    assert _edges(head) == {
        ("engine.engine", "read.engine", "direct"),
        ("read.markdown", "extract.markdown", "map"),
        ("extract.table", "concat.tables", "direct"),
    }


def test_an_agent_extends_a_mapped_chain_wire_by_wire(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-mapped-connect.sqlite3") as stage:
        token = stage.editor_token
        project_id = _project(stage, token)
        scan = _upload(stage, token, "page-1.pdf", PDF)
        _ = stage.ok(
            "add_nodes",
            {
                "project_id": project_id,
                "nodes": [
                    {"id": "engine", "operator_id": "mistral.ocr.provider"},
                    {"id": "read", "operator_id": "ocr.read_document"},
                    {"id": "extract", "operator_id": "table.extract_from_markdown"},
                    {"id": "concat", "operator_id": "table.concat"},
                ],
            },
            token=token,
        )
        _ = stage.ok(
            "place_artifacts",
            {
                "project_id": project_id,
                "target": {"node": "read", "port": "document"},
                "artifacts": [scan],
                "as_sequence": True,
                "collection_mode": "map",
            },
            token=token,
        )

        for wire in (
            _wire("engine.engine", "read.engine"),
            _wire("read.markdown", "extract.markdown", "map"),
            _wire("extract.table", "concat.tables"),
        ):
            _ = stage.ok("connect", {"project_id": project_id, **wire}, token=token)
        head = stage.ok("get_project", {"project_id": project_id}, token=token)

    (source,) = head["document"]["cards"]
    (origin,) = head["document"]["origins"]
    assert origin["source_card_ids"] == [source["id"]]
    assert source["source"]["artifact_ref"] == origin["value"]
    assert len(origin["value"]["item_refs"]) == 1
    assert _edges(head) == {
        ("engine.engine", "read.engine", "direct"),
        ("read.markdown", "extract.markdown", "map"),
        ("extract.table", "concat.tables", "direct"),
    }


def test_an_agent_wires_a_type_the_input_also_accepts(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-also-accepts.sqlite3") as stage:
        token = stage.editor_token
        project_id = _project(stage, token)

        _ = stage.ok(
            "author_graph",
            {
                "project_id": project_id,
                "graph_id": "main",
                "nodes": [
                    {"id": "first", "operator_id": "image.select_tiff_window"},
                    {"id": "second", "operator_id": "image.select_tiff_window"},
                ],
                "connections": [_wire("first.window", "second.tiff")],
                "open_inputs": True,
            },
            token=token,
        )
        head = stage.ok("get_project", {"project_id": project_id}, token=token)

    assert _edges(head) == {("first.window", "second.tiff", "direct")}


def test_an_engine_of_another_kind_is_refused(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-wrong-engine.sqlite3") as stage:
        token = stage.editor_token
        project_id = _project(stage, token)

        refused = stage.tool(
            "author_graph",
            {
                "project_id": project_id,
                "graph_id": "main",
                "nodes": [
                    {"id": "detector", "operator_id": "ocr.yolo26_text_provider"},
                    {"id": "read", "operator_id": "ocr.read_document"},
                ],
                "connections": [_wire("detector.detector", "read.engine")],
                "open_inputs": True,
            },
            token=token,
        )

    assert refused["isError"] is True
    assert "ocr.box_detector@1" in refused["content"][0]["text"]
    assert "ocr.document@1" in refused["content"][0]["text"]


def test_an_authored_mapped_origin_runs_into_an_aggregator(tmp_path: Path) -> None:
    """The builder's list shapes are the ones the runs engine produces."""
    with stage_for(tmp_path, "mcp-mapped-run.sqlite3") as stage:
        token = stage.editor_token
        project_id = _project(stage, token)
        graph = {"project_id": project_id, "graph_id": "main"}
        files = [
            _upload(stage, token, "north.csv", b"site\nA\nB\n"),
            _upload(stage, token, "south.csv", b"site\nC\n"),
        ]

        _ = stage.ok(
            "author_graph",
            {
                **graph,
                "nodes": [
                    {"id": "import", "operator_id": "table.import"},
                    {"id": "concat", "operator_id": "table.concat"},
                ],
                "connections": [_wire("import.table", "concat.tables")],
                "origins": [
                    {
                        "target": {"node": "import", "port": "file"},
                        "artifacts": files,
                        "collection_mode": "map",
                    }
                ],
            },
            token=token,
        )
        run = stage.ok("start_run", graph, token=token)
        finished = stage.ok(
            "wait_for_run", {"project_id": project_id, "run_id": run["id"]}, token=token
        )
        result = stage.ok(
            "get_instance_result",
            {"project_id": project_id, "node_id": "concat"},
            token=token,
        )
        assert finished["status"] == "succeeded", result["instance"]["error"]
        page = stage.ok(
            "read_table_page",
            {"artifact_id": result["outputs"]["table"]["artifact_id"]},
            token=token,
        )

    assert page["total_rows"] == 3
