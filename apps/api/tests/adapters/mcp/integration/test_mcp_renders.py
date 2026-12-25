"""End-to-end MCP tests for headless canvas, pane, and View rendering."""

import base64
from io import BytesIO
from pathlib import Path
from typing import Any, cast

from grafy_testkit.api.mcp import Stage, stage_for
from PIL import Image

PLACES = {
    "columns": [
        {"id": "id", "title": "Id", "value_type": "text"},
        {"id": "label", "title": "Place", "value_type": "text"},
        {"id": "wkt", "title": "Geometry", "value_type": "text"},
    ],
    "rows": [
        {"id": "a", "label": "Kraków", "wkt": "POINT (19.94 50.06)"},
        {"id": "b", "label": "Krakowiec", "wkt": "POINT (20.10 50.20)"},
        {"id": "c", "label": "Warszawa", "wkt": "POINT (21.01 52.23)"},
    ],
}


def _decode_tool_png(result: dict[str, Any]) -> tuple[Image.Image, dict[str, Any]]:
    assert not result.get("isError"), result
    content = cast(list[dict[str, Any]], result["content"])
    image_item = next(item for item in content if item.get("type") == "image")
    assert image_item["mimeType"] == "image/png"
    raw = base64.b64decode(cast(str, image_item["data"]))
    img = Image.open(BytesIO(raw))
    img.verify()
    reopened = Image.open(BytesIO(raw))
    meta = cast(dict[str, Any], result["structuredContent"])
    return reopened, meta


def _error_text(result: dict[str, Any]) -> str:
    assert result.get("isError"), result
    content = cast(list[dict[str, Any]], result["content"])
    return str(content[0]["text"])


def _upload_sample_png(stage: Stage, token: str) -> dict[str, Any]:
    buf = BytesIO()
    img = Image.new("RGB", (240, 160), (245, 238, 220))
    for x in range(40, 120):
        for y in range(30, 90):
            img.putpixel((x, y), (190, 45, 45))
    img.save(buf, format="PNG")
    uploaded = stage.ok(
        "upload_file",
        {
            "filename": "historical-scan.png",
            "content_base64": base64.b64encode(buf.getvalue()).decode("ascii"),
        },
        token=token,
    )
    return cast(dict[str, Any], uploaded)


def test_mcp_headless_renders_canvas_panes_and_view_with_session(
    tmp_path: Path,
) -> None:
    """Headless renders work over MCP with zero browsers connected."""

    with stage_for(tmp_path, "renders.sqlite3") as stage:
        token = stage.editor_token
        project_id = stage.ok(
            "create_project", {"name": "Headless render test"}, token=token
        )["id"]
        graph = {"project_id": project_id, "graph_id": "main"}

        table = stage.ok(
            "create_artifact",
            {"artifact_type": "table.data", "payload": PLACES},
            token=token,
        )
        scan = _upload_sample_png(stage, token)

        table_card = stage.ok(
            "add_card",
            {
                **graph,
                "x": 80,
                "y": 140,
                "artifacts": [
                    {
                        "artifact_id": table["artifact_id"],
                        "artifact_type": "table.data@1",
                        "content_hash": table["content_hash"],
                    }
                ],
            },
            token=token,
        )
        stage.ok(
            "add_nodes",
            {
                **graph,
                "nodes": [
                    {
                        "id": "to-geo",
                        "operator_id": "gis.table.to_features",
                        "x": 460,
                        "y": 140,
                        "config": {
                            "geometry_column": "wkt",
                            "source_crs": "EPSG:4326",
                            "feature_id_column": "id",
                        },
                    }
                ],
            },
            token=token,
        )
        stage.ok(
            "place_artifacts",
            {
                **graph,
                "target": {"node": "to-geo", "port": "table"},
                "card": table_card["card_id"],
            },
            token=token,
        )
        scan_card = stage.ok(
            "add_card",
            {
                **graph,
                "x": 460,
                "y": 440,
                "artifacts": [
                    {
                        "artifact_id": scan["artifact_id"],
                        "artifact_type": (
                            scan["artifact_type"]
                            if "@" in str(scan["artifact_type"])
                            else f"{scan['artifact_type']}@1"
                        ),
                        "content_hash": scan["content_hash"],
                    }
                ],
            },
            token=token,
        )

        run = stage.ok("start_run", graph, token=token)
        waited = stage.ok(
            "wait_for_run",
            {"project_id": project_id, "run_id": run["id"]},
            token=token,
        )
        assert waited["status"] == "succeeded", waited

        # 1. Canvas render (full + focused subset)
        canvas_img, canvas_meta = _decode_tool_png(
            stage.tool(
                "render_canvas",
                {**graph, "width": 960, "height": 600},
                token=token,
            )
        )
        assert canvas_img.size == (960, 600)
        assert canvas_meta["kind"] == "canvas"
        assert canvas_meta["node_count"] == 1
        assert canvas_meta["card_count"] == 2
        assert "to-geo" in canvas_meta["visible_node_ids"]

        focused_img, focused_meta = _decode_tool_png(
            stage.tool(
                "render_canvas",
                {**graph, "width": 640, "height": 480, "node_ids": ["to-geo"]},
                token=token,
            )
        )
        assert focused_img.size == (640, 480)
        assert focused_meta["visible_node_ids"] == ["to-geo"]

        # 2. Save a 3-pane split View (table card + live geo output + scan image card)
        saved = stage.ok(
            "save_view",
            {
                **graph,
                "view": {
                    "title": "Research workbench",
                    "layout": {
                        "axis": "row",
                        "ratio": 0.4,
                        "first": "places",
                        "second": {
                            "axis": "col",
                            "ratio": 0.5,
                            "first": "map",
                            "second": "scan",
                        },
                    },
                    "panes": [
                        {
                            "id": "places",
                            "source": {
                                "kind": "card",
                                "card_id": table_card["card_id"],
                            },
                        },
                        {
                            "id": "map",
                            "source": {
                                "kind": "output",
                                "node_id": "to-geo",
                                "port": "features",
                            },
                        },
                        {
                            "id": "scan",
                            "source": {"kind": "card", "card_id": scan_card["card_id"]},
                        },
                    ],
                },
            },
            token=token,
        )["view"]

        # 3. Open interactive session with selection, filters, map & image viewports
        session = stage.ok(
            "open_view_session",
            {**graph, "view_id": saved["id"], "active_pane_id": "places"},
            token=token,
        )
        updated = stage.ok(
            "update_view_session",
            {
                "project_id": project_id,
                "session_id": session["session_id"],
                "expected_revision": session["revision"],
                "active_pane_id": "map",
                "panes": [
                    {
                        "pane_id": "places",
                        "selection": {
                            "artifact_id": table["artifact_id"],
                            "items": [{"kind": "row", "index": 1}],
                        },
                        "filters": [
                            {"column": "label", "op": "contains", "value": "Krak"}
                        ],
                    },
                    {
                        "pane_id": "map",
                        "viewport": {
                            "kind": "map",
                            "center": [19.94, 50.06],
                            "zoom": 9,
                            "bearing": 0,
                        },
                    },
                    {
                        "pane_id": "scan",
                        "viewport": {
                            "kind": "image",
                            "page": 0,
                            "x": 0.1,
                            "y": 0.1,
                            "width": 0.5,
                            "height": 0.5,
                        },
                    },
                ],
            },
            token=token,
        )

        # 4. Render whole View with session attached
        view_img, view_meta = _decode_tool_png(
            stage.tool(
                "render_view",
                {
                    **graph,
                    "view_id": saved["id"],
                    "width": 1200,
                    "height": 800,
                    "session_id": session["session_id"],
                },
                token=token,
            )
        )
        assert view_img.size == (1200, 800)
        assert view_meta["kind"] == "view"
        assert view_meta["session_id"] == session["session_id"]
        assert view_meta["session_revision"] == updated["revision"]
        assert view_meta["active_pane_id"] == "map"
        panes_by_id = {p["pane_id"]: p for p in view_meta["panes"]}
        assert set(panes_by_id) == {"places", "map", "scan"}
        assert panes_by_id["map"]["active"] is True
        assert panes_by_id["places"]["selected_count"] == 1
        assert panes_by_id["places"]["filter_count"] == 1
        left_w = panes_by_id["places"]["rect"]["width"]
        right_w = panes_by_id["map"]["rect"]["width"]
        ratio = left_w / (left_w + right_w)
        assert 0.38 <= ratio <= 0.42

        # 5. Render individual image pane crop and verify non-uniform pixels
        pane_img, pane_meta = _decode_tool_png(
            stage.tool(
                "render_pane",
                {
                    **graph,
                    "view_id": saved["id"],
                    "pane_id": "scan",
                    "width": 640,
                    "height": 480,
                    "session_id": session["session_id"],
                },
                token=token,
            )
        )
        assert pane_img.size == (640, 480)
        assert pane_meta["kind"] == "pane"
        assert pane_meta["pane_id"] == "scan"
        rgb = pane_img.convert("RGB")
        extrema = cast(tuple[tuple[int, int], ...], rgb.getextrema())
        assert any(lo != hi for lo, hi in extrema)

        # 6. Resource limits, auth, and stale session errors
        too_big = stage.tool(
            "render_canvas",
            {**graph, "width": 1600, "height": 1600},
            token=token,
        )
        assert "413" in _error_text(too_big)

        forbidden = stage.tool(
            "render_view",
            {**graph, "view_id": saved["id"]},
            token=stage.blind_token,
        )
        assert "403" in _error_text(forbidden)

        foreign = stage.tool(
            "render_view",
            {**graph, "view_id": saved["id"], "session_id": session["session_id"]},
            token=stage.reader_token,
        )
        assert "404" in _error_text(foreign)

        stage.ok(
            "revise_view",
            {
                **graph,
                "view_id": saved["id"],
                "expected_version": saved["version"],
                "operations": [{"op": "set_title", "title": "Research workbench v2"}],
            },
            token=token,
        )
        stale = stage.tool(
            "render_view",
            {**graph, "view_id": saved["id"], "session_id": session["session_id"]},
            token=token,
        )
        assert "409" in _error_text(stale)


def test_mcp_render_pane_label_features_draws_map_labels(
    tmp_path: Path,
) -> None:
    """render_pane with label_features draws #0, #1, ... labels on a map pane."""

    with stage_for(tmp_path, "renders-labels.sqlite3") as stage:
        token = stage.editor_token
        project_id = stage.ok(
            "create_project", {"name": "Label features test"}, token=token
        )["id"]
        graph = {"project_id": project_id, "graph_id": "main"}

        table = stage.ok(
            "create_artifact",
            {"artifact_type": "table.data", "payload": PLACES},
            token=token,
        )
        table_card = stage.ok(
            "add_card",
            {
                **graph,
                "x": 80,
                "y": 140,
                "artifacts": [
                    {
                        "artifact_id": table["artifact_id"],
                        "artifact_type": "table.data@1",
                        "content_hash": table["content_hash"],
                    }
                ],
            },
            token=token,
        )
        stage.ok(
            "add_nodes",
            {
                **graph,
                "nodes": [
                    {
                        "id": "to-geo",
                        "operator_id": "gis.table.to_features",
                        "x": 460,
                        "y": 140,
                        "config": {
                            "geometry_column": "wkt",
                            "source_crs": "EPSG:4326",
                            "feature_id_column": "id",
                        },
                    }
                ],
            },
            token=token,
        )
        stage.ok(
            "place_artifacts",
            {
                **graph,
                "target": {"node": "to-geo", "port": "table"},
                "card": table_card["card_id"],
            },
            token=token,
        )

        run = stage.ok("start_run", graph, token=token)
        waited = stage.ok(
            "wait_for_run",
            {"project_id": project_id, "run_id": run["id"]},
            token=token,
        )
        assert waited["status"] == "succeeded", waited

        saved = stage.ok(
            "save_view",
            {
                **graph,
                "view": {
                    "title": "Map labels",
                    "layout": "map",
                    "panes": [
                        {
                            "id": "map",
                            "source": {
                                "kind": "output",
                                "node_id": "to-geo",
                                "port": "features",
                            },
                        },
                    ],
                },
            },
            token=token,
        )["view"]

        # Default: no label_features param, renders cleanly.
        plain_img, plain_meta = _decode_tool_png(
            stage.tool(
                "render_pane",
                {**graph, "view_id": saved["id"], "pane_id": "map"},
                token=token,
            )
        )
        assert plain_meta["kind"] == "pane"
        assert plain_meta["pane_id"] == "map"

        # label_features="index" draws #0, #1, ... labels.
        indexed_img, indexed_meta = _decode_tool_png(
            stage.tool(
                "render_pane",
                {
                    **graph,
                    "view_id": saved["id"],
                    "pane_id": "map",
                    "label_features": "index",
                },
                token=token,
            )
        )
        assert indexed_meta["kind"] == "pane"
        assert indexed_img.size == plain_img.size

        # label_features="id" draws feature id labels.
        id_img, id_meta = _decode_tool_png(
            stage.tool(
                "render_pane",
                {
                    **graph,
                    "view_id": saved["id"],
                    "pane_id": "map",
                    "label_features": "id",
                },
                token=token,
            )
        )
        assert id_meta["kind"] == "pane"
        assert id_img.size == plain_img.size

        # The labeled pictures differ from the unlabeled one: labels were drawn.
        plain_rgb = plain_img.convert("RGB")
        indexed_rgb = indexed_img.convert("RGB")
        from PIL import ImageChops

        diff = ImageChops.difference(plain_rgb, indexed_rgb)
        assert diff.getbbox() is not None, "index labels changed no pixels"
