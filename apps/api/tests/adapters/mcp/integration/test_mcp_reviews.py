"""MCP review tools propose, list and hand back through the REST routes (#503)."""

from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, cast
from uuid import UUID

import pytest
from grafy_api.features.auth.contracts import CSRF_COOKIE, SESSION_COOKIE
from grafy_client import TablePage, wire
from grafy_client.artifacts import ArtifactClient
from grafy_testkit.api.mcp import Stage, stage_for
from grafy_testkit.api.sdk import TestSDK
from pydantic import JsonValue


def _error(result: dict[str, Any]) -> str:
    assert result.get("isError"), result
    return cast(str, result["content"][0]["text"])


def _places(count: int) -> dict[str, Any]:
    rows = [
        {
            "seat_id": f"p{index:02d}",
            "name": f"Settlement {index:02d}",
            "longitude": 19.0 + index / 100,
            "latitude": 50.0 + index / 100,
        }
        for index in range(1, count)
    ]
    rows.append(
        {
            "seat_id": "osada/50",
            "name": "Osada 50",
            "longitude": 21.0,
            "latitude": 52.0,
        }
    )
    return {
        "columns": [
            {"id": "seat_id", "title": "Seat", "value_type": "text"},
            {"id": "name", "title": "Place", "value_type": "text"},
            {"id": "longitude", "title": "Longitude", "value_type": "number"},
            {"id": "latitude", "title": "Latitude", "value_type": "number"},
        ],
        "rows": rows,
    }


def _wire_review(
    stage: Stage,
    project_id: str,
    table: dict[str, Any],
    token: str,
    *,
    candidates: dict[str, Any] | None = None,
    config_overrides: dict[str, Any] | None = None,
) -> None:
    project = {"project_id": project_id}
    config = {
        "key_column": "seat_id",
        "label_column": "name",
        "lon_column": "longitude",
        "lat_column": "latitude",
    }
    config.update(config_overrides or {})
    stage.ok(
        "add_nodes",
        {
            **project,
            "nodes": [
                {
                    "id": "review",
                    "operator_id": "table.apply_decisions",
                    "config": config,
                }
            ],
        },
        token=token,
    )
    commands: list[dict[str, Any]] = [
        {
            "kind": "add_origin",
            "origin": {
                "id": "items-review",
                "to_node": "review",
                "to_port": "items",
                "value": {
                    "artifact_id": table["artifact_id"],
                    "artifact_type": "table.data",
                    "schema_version": 1,
                    "content_hash": table["content_hash"],
                },
            },
        }
    ]
    if candidates is not None:
        commands.append(
            {
                "kind": "add_origin",
                "origin": {
                    "id": "candidates-review",
                    "to_node": "review",
                    "to_port": "candidates",
                    "value": {
                        "artifact_id": candidates["artifact_id"],
                        "artifact_type": "table.data",
                        "schema_version": 1,
                        "content_hash": candidates["content_hash"],
                    },
                },
            }
        )
    stage.ok(
        "apply_project_commands",
        {"project_id": project_id, "commands": commands},
        token=token,
    )


def _setup_review(
    stage: Stage,
    items: dict[str, Any],
    *,
    candidates: dict[str, Any] | None = None,
    config_overrides: dict[str, Any] | None = None,
) -> tuple[dict[str, str], dict[str, Any], dict[str, Any] | None]:
    token = stage.editor_token
    project_id = cast(
        str,
        stage.ok("create_project", {"name": "Review inspection"}, token=token)["id"],
    )
    items_table = cast(
        dict[str, Any],
        stage.ok(
            "create_artifact",
            {"artifact_type": "table.data", "payload": items},
            token=token,
        ),
    )
    candidates_table = None
    if candidates is not None:
        candidates_table = cast(
            dict[str, Any],
            stage.ok(
                "create_artifact",
                {"artifact_type": "table.data", "payload": candidates},
                token=token,
            ),
        )
    _wire_review(
        stage,
        project_id,
        items_table,
        token,
        candidates=candidates_table,
        config_overrides=config_overrides,
    )
    address = {"project_id": project_id, "node_id": "review"}
    return address, items_table, candidates_table


def _related_candidates() -> dict[str, Any]:
    return {
        "columns": [
            {"id": "seat_id", "title": "Seat", "value_type": "text"},
            {"id": "candidate_id", "title": "Candidate", "value_type": "text"},
            {"id": "name", "title": "Place", "value_type": "text"},
            {"id": "longitude", "title": "Longitude", "value_type": "number"},
            {"id": "latitude", "title": "Latitude", "value_type": "number"},
        ],
        "rows": [
            {
                "seat_id": "p01",
                "candidate_id": "c1",
                "name": "Candidate One",
                "longitude": 20.0,
                "latitude": 51.0,
            },
            {
                "seat_id": "p01",
                "candidate_id": "c2",
                "name": "Candidate Two",
                "longitude": 20.5,
                "latitude": 51.5,
            },
            {
                "seat_id": "osada/50",
                "candidate_id": "slash-candidate",
                "name": "Slash Candidate",
                "longitude": 21.0,
                "latitude": 52.0,
            },
        ],
    }


def _group_items() -> dict[str, Any]:
    return {
        "columns": [
            {"id": "seat_id", "title": "Seat", "value_type": "text"},
            {"id": "name", "title": "Place", "value_type": "text"},
            {"id": "longitude", "title": "Longitude", "value_type": "number"},
            {"id": "latitude", "title": "Latitude", "value_type": "number"},
            {"id": "candidate_id", "title": "Candidate", "value_type": "text"},
        ],
        "rows": [
            {
                "seat_id": f"k{key_index}",
                "name": f"Candidate {key_index}-{candidate_index}",
                "longitude": 19.0,
                "latitude": 50.0,
                "candidate_id": f"k{key_index}-c{candidate_index}",
            }
            for key_index in range(6)
            for candidate_index in range(25)
        ],
    }


type QueryCall = tuple[UUID, tuple[int, ...], int]


def _record_table_queries(monkeypatch: pytest.MonkeyPatch) -> list[QueryCall]:
    original = ArtifactClient.table_query
    calls: list[QueryCall] = []

    async def counted(
        self: ArtifactClient,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        filter_rows: Sequence[Mapping[str, str | int | float | bool]] = (),
        highlight_rows: Sequence[Mapping[str, str | int | float | bool]] = (),
        row_indices: Sequence[int] | None = None,
        offset: int = 0,
        limit: int = 50,
        column_offset: int = 0,
        column_limit: int = 25,
        column_ids: Sequence[str] | None = None,
        max_cell_characters: int = 256,
    ) -> TablePage:
        calls.append((artifact_id, tuple(row_indices or ()), limit))
        return await original(
            self,
            workspace_id,
            artifact_id,
            filter_rows=filter_rows,
            highlight_rows=highlight_rows,
            row_indices=row_indices,
            offset=offset,
            limit=limit,
            column_offset=column_offset,
            column_limit=column_limit,
            column_ids=column_ids,
            max_cell_characters=max_cell_characters,
        )

    monkeypatch.setattr(ArtifactClient, "table_query", counted)
    return calls


def test_mcp_review_proposals_list_and_handback(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-reviews.sqlite3") as stage:
        token = stage.editor_token
        project_id = stage.ok(
            "create_project", {"name": "Review proposals"}, token=token
        )["id"]
        table = stage.ok(
            "create_artifact",
            {"artifact_type": "table.data", "payload": _places(50)},
            token=token,
        )
        _wire_review(stage, project_id, table, token)
        address = {
            "project_id": project_id,
            "node_id": "review",
        }

        empty = stage.ok("list_review_decisions", address, token=token)
        assert empty["counts"]["total"] == 50
        assert empty["counts"]["pending"] == 50
        assert empty["decisions"] == []

        denied = stage.tool(
            "propose_review_decisions",
            {
                **address,
                "proposals": [{"record_key": "p01", "note": "no"}],
            },
            token=stage.reader_token,
        )
        assert "403" in _error(denied)

        proposals: list[dict[str, JsonValue]] = [
            {
                "record_key": f"p{index:02d}",
                "note": f"reading {index}",
                "evidence": {
                    "summary": f"OCR reads Settlement {index:02d}",
                    "confidence": 0.86,
                    "sources": [
                        {
                            "kind": "table_row",
                            "label": f"row {index}",
                            "row_index": index - 1,
                        }
                    ],
                },
            }
            for index in range(1, 50)
        ]
        proposals.append(
            {
                "record_key": "osada/50",
                "note": "slash key",
                "inspection_context": {
                    "view_id": "source",
                    "panes": [
                        {
                            "pane_id": "scan",
                            "viewport": {
                                "kind": "image",
                                "page": 0,
                                "x": 0,
                                "y": 0,
                                "width": 0.2,
                                "height": 0.1,
                            },
                        }
                    ],
                },
                "evidence": {
                    "summary": "OCR reads Osada 50",
                    "confidence": 0.4,
                    "sources": [],
                },
            }
        )
        filed = stage.ok(
            "propose_review_decisions",
            {**address, "proposals": proposals},
            token=token,
        )
        assert filed["counts"]["proposed"] == 50
        assert filed["counts"]["pending"] == 0
        assert "osada/50" in filed["proposed_keys"]

        listed = stage.ok(
            "list_review_decisions",
            {**address, "record_key": "p01"},
            token=stage.reader_token,
        )
        assert listed["counts"]["total"] == 50
        assert len(listed["decisions"]) == 1
        first = listed["decisions"][0]
        assert first["decision_status"] == "proposed"
        assert first["evidence"]["summary"] == "OCR reads Settlement 01"
        assert first["evidence"]["confidence"] == 0.86
        assert first["based_on_hash"]

        snapshot = stage.ok(
            "list_review_decisions",
            {**address, "record_key": "osada/50"},
            token=stage.reader_token,
        )["decisions"][0]["inspection_context"]
        assert snapshot["panes"][0]["viewport"]["width"] == 0.2

        handed = stage.ok(
            "handback_review_decision",
            {**address, "record_key": "osada/50", "note": "scan is unreadable"},
            token=token,
        )
        assert handed["decision"]["decision_status"] == "handback"
        assert handed["decision"]["decision_note"] == "scan is unreadable"
        assert handed["decision"]["evidence"]["summary"] == "OCR reads Osada 50"

        again = stage.ok(
            "propose_review_decisions",
            {
                **address,
                "proposals": [
                    {
                        "record_key": "osada/50",
                        "note": "second pass",
                        "evidence": {
                            "summary": "second reading",
                            "confidence": 0.7,
                            "sources": [],
                        },
                    }
                ],
            },
            token=token,
        )
        assert again["counts"]["proposed"] == 50
        assert again["counts"]["handback"] == 0

        blocked = stage.tool(
            "handback_review_decision",
            {**address, "record_key": "p02", "note": "reader"},
            token=stage.reader_token,
        )
        assert "403" in _error(blocked)


def test_inspect_review_items_returns_pending_rows_for_a_reader(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "mcp-inspect-pending.sqlite3") as stage:
        address, items_table, _ = _setup_review(stage, _places(3))

        inspected = cast(
            dict[str, Any],
            stage.ok("inspect_review_items", address, token=stage.reader_token),
        )

        assert inspected["items_artifact_id"] == items_table["artifact_id"]
        assert inspected["candidates_artifact_id"] is None
        assert inspected["counts"]["pending"] == 3
        assert inspected["total_matching"] == 3
        assert inspected["next_offset"] is None
        assert inspected["truncated"] is False
        assert len(inspected["items"]) == 3
        first = inspected["items"][0]
        assert first["record_key"] == "p01"
        assert first["status"] == "pending"
        assert first["orphan"] is False
        assert first["decision"] is None
        assert first["truncated"] is False
        assert len(first["evidence_hashes"]["item"]) == 64
        assert first["rows"][0]["row_index"] == 0
        assert first["rows"][0]["cells"]["seat_id"]["display"] == "p01"
        assert first["rows"][0]["cells"]["name"]["display"] == "Settlement 01"
        assert first["candidates"] == []


def test_inspect_review_items_pages_in_queue_order(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-inspect-pages.sqlite3") as stage:
        address, _, _ = _setup_review(stage, _places(3))

        first = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "limit": 2},
                token=stage.reader_token,
            ),
        )

        assert [item["record_key"] for item in first["items"]] == ["p01", "p02"]
        assert first["total_matching"] == 3
        assert first["offset"] == 0
        assert first["next_offset"] == 2

        second = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "offset": first["next_offset"], "limit": 2},
                token=stage.reader_token,
            ),
        )

        assert [item["record_key"] for item in second["items"]] == ["osada/50"]
        assert second["offset"] == 2
        assert second["next_offset"] is None


def test_inspect_review_items_separates_orphaned_saved_decisions(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "mcp-inspect-orphans.sqlite3") as stage:
        address, items_table, _ = _setup_review(stage, _places(2))
        inspected = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "record_key": "p01"},
                token=stage.reader_token,
            ),
        )
        evidence_hash = inspected["items"][0]["evidence_hashes"]["item"]
        api = TestSDK(stage.client)
        api.raw.cookies.set(SESSION_COOKIE, stage.session_cookie)
        api.raw.cookies.set(CSRF_COOKIE, stage.csrf_value)
        try:
            submitted = api.reviews.submit_review_decisions(
                workspace_id=stage.workspace.id,
                project_id=address["project_id"],
                node_id="review",
                headers={
                    "Origin": "http://testserver",
                    "X-CSRF-Token": stage.csrf_value,
                },
                body=wire.SubmitReviewDecisionsRequest(
                    expected_decisions_artifact_id=None,
                    changes=[
                        wire.ReviewDecisionChange(
                            record_key="p01",
                            decision_status="approved",
                            based_on_hash=evidence_hash,
                        )
                    ],
                    reset_keys=[],
                ),
            )
        finally:
            api.raw.cookies.clear()
        assert submitted.status_code == 200, submitted.text

        patched = stage.ok(
            "patch_table",
            {
                "artifact_id": items_table["artifact_id"],
                "ops": [{"op": "delete_row", "row_index": 0}],
            },
            token=stage.editor_token,
        )
        saved = stage.ok(
            "get_project",
            {"project_id": address["project_id"]},
            token=stage.editor_token,
        )["document"]
        expected_origin = next(o for o in saved["origins"] if o["id"] == "items-review")
        assert expected_origin["source_card_ids"]
        replacement_origin = {
            **expected_origin,
            "source_card_ids": None,
            "value": {
                "artifact_id": patched["artifact_id"],
                "artifact_type": "table.data",
                "schema_version": 1,
                "content_hash": patched["content_hash"],
            },
        }
        stage.ok(
            "apply_project_commands",
            {
                "project_id": address["project_id"],
                "commands": [
                    {
                        "kind": "update_origin",
                        "origin": replacement_origin,
                        "expected_origin": expected_origin,
                    }
                ],
            },
            token=stage.editor_token,
        )

        pending = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "limit": 25},
                token=stage.reader_token,
            ),
        )
        exact = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "record_key": "p01"},
                token=stage.reader_token,
            ),
        )
        unfiltered = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "status": None, "limit": 25},
                token=stage.reader_token,
            ),
        )

        assert pending["counts"]["pending"] == 1
        assert pending["total_matching"] == 1
        assert [item["record_key"] for item in pending["items"]] == ["osada/50"]
        assert pending["items"][0]["orphan"] is False
        assert exact["total_matching"] == 1
        orphan = exact["items"][0]
        assert orphan["record_key"] == "p01"
        assert orphan["orphan"] is True
        assert orphan["status"] == "pending"
        assert orphan["rows"] == []
        assert orphan["candidates"] == []
        assert orphan["evidence_hashes"] is None
        assert orphan["decision"]["decision_status"] == "approved"
        assert orphan["decision"]["needs_review"] is True
        assert unfiltered["total_matching"] == 2
        assert {item["record_key"]: item["orphan"] for item in unfiltered["items"]} == {
            "osada/50": False,
            "p01": True,
        }


def test_related_candidate_id_and_hash_feed_a_proposal(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-inspect-related.sqlite3") as stage:
        address, _, candidates_table = _setup_review(
            stage,
            _places(2),
            candidates=_related_candidates(),
            config_overrides={
                "candidate_key_column": "seat_id",
                "candidate_id_column": "candidate_id",
                "candidate_lon_column": "longitude",
                "candidate_lat_column": "latitude",
            },
        )
        assert candidates_table is not None

        inspected = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "record_key": "p01"},
                token=stage.reader_token,
            ),
        )

        assert inspected["candidates_artifact_id"] == candidates_table["artifact_id"]
        candidates = inspected["items"][0]["candidates"]
        assert [candidate["id"] for candidate in candidates] == ["c1", "c2"]
        assert [candidate["row_index"] for candidate in candidates] == [0, 1]
        selected = candidates[1]
        assert selected["source"] == "related"
        assert selected["cells"]["name"]["display"] == "Candidate Two"
        assert len(selected["evidence_hash"]) == 64
        assert (
            selected["evidence_hash"]
            == inspected["items"][0]["evidence_hashes"]["related"]["c2"]
        )

        filed = cast(
            dict[str, Any],
            stage.ok(
                "propose_review_decisions",
                {
                    **address,
                    "proposals": [
                        {
                            "record_key": "p01",
                            "picked_candidate": selected["id"],
                            "picked_candidate_source": selected["source"],
                            "based_on_hash": selected["evidence_hash"],
                            "evidence": {
                                "summary": "Candidate Two matches the source",
                                "confidence": 0.9,
                                "sources": [],
                            },
                        }
                    ],
                },
                token=stage.editor_token,
            ),
        )

        assert filed["proposed_keys"] == ["p01"]
        assert filed["counts"]["proposed"] == 1


def test_inspect_review_items_accepts_a_slash_key_and_rejects_an_unknown_key(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "mcp-inspect-keys.sqlite3") as stage:
        address, _, _ = _setup_review(stage, _places(2))

        inspected = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "record_key": "osada/50", "status": "approved"},
                token=stage.reader_token,
            ),
        )

        assert inspected["total_matching"] == 1
        assert inspected["items"][0]["record_key"] == "osada/50"
        assert inspected["items"][0]["status"] == "pending"
        assert (
            inspected["items"][0]["rows"][0]["cells"]["name"]["display"] == "Osada 50"
        )

        unknown = stage.tool(
            "inspect_review_items",
            {**address, "record_key": "missing/key"},
            token=stage.reader_token,
        )

        message = _error(unknown)
        assert "missing/key" in message
        assert "does not exist in the queue or saved decisions" in message


def test_inspect_review_items_batches_group_rows_and_stops_at_the_budget(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with stage_for(tmp_path, "mcp-inspect-group-caps.sqlite3") as stage:
        address, items_table, _ = _setup_review(
            stage,
            _group_items(),
            config_overrides={
                "mode": "candidate_groups",
                "candidate_source_column": "candidate_id",
            },
        )
        calls = _record_table_queries(monkeypatch)

        first_page = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "limit": 6},
                token=stage.reader_token,
            ),
        )

        items = first_page["items"]
        assert [item["record_key"] for item in items] == [
            f"k{index}" for index in range(5)
        ]
        assert [len(item["rows"]) for item in items] == [20] * 5
        assert [len(item["candidates"]) for item in items] == [20] * 5
        assert all(item["truncated"] is True for item in items)
        assert first_page["total_matching"] == 6
        assert first_page["next_offset"] == 5
        assert first_page["truncated"] is True
        candidate = items[0]["candidates"][0]
        assert candidate["id"] == "k0-c0"
        assert candidate["source"] == "group"
        assert candidate["row_index"] == 0
        assert candidate["cells"]["candidate_id"]["display"] == "k0-c0"
        assert candidate["evidence_hash"] == items[0]["evidence_hashes"]["item"]
        expected_indices = tuple(
            row_index
            for key_index in range(5)
            for row_index in range(key_index * 25, key_index * 25 + 20)
        )
        assert calls == [(UUID(items_table["artifact_id"]), expected_indices, 100)]

        second_page = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "offset": first_page["next_offset"], "limit": 6},
                token=stage.reader_token,
            ),
        )

        assert [item["record_key"] for item in second_page["items"]] == ["k5"]
        assert len(second_page["items"][0]["rows"]) == 20
        assert len(second_page["items"][0]["candidates"]) == 20
        assert second_page["next_offset"] is None
        assert len(calls) == 2
        assert calls[1] == (
            UUID(items_table["artifact_id"]),
            tuple(range(125, 145)),
            20,
        )


def test_inspect_review_items_batches_related_candidate_queries(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with stage_for(tmp_path, "mcp-inspect-related-batch.sqlite3") as stage:
        address, items_table, candidates_table = _setup_review(
            stage,
            _places(4),
            candidates=_related_candidates(),
            config_overrides={
                "candidate_key_column": "seat_id",
                "candidate_id_column": "candidate_id",
                "candidate_lon_column": "longitude",
                "candidate_lat_column": "latitude",
            },
        )
        assert candidates_table is not None
        calls = _record_table_queries(monkeypatch)

        inspected = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "limit": 4},
                token=stage.reader_token,
            ),
        )

        assert [len(item["candidates"]) for item in inspected["items"]] == [
            2,
            0,
            0,
            1,
        ]
        assert inspected["next_offset"] is None
        assert inspected["truncated"] is False
        assert calls == [
            (UUID(items_table["artifact_id"]), (0, 1, 2, 3), 4),
            (UUID(candidates_table["artifact_id"]), (0, 1, 2), 3),
        ]


def test_inspect_review_items_marks_column_and_cell_caps(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-inspect-cell-caps.sqlite3") as stage:
        payload = _places(2)
        payload["rows"] = payload["rows"][:1]
        payload["columns"].extend(
            {"id": f"c{index:02d}", "title": f"C{index}", "value_type": "text"}
            for index in range(26)
        )
        payload["rows"][0].update(
            {f"c{index:02d}": f"value-{index}" for index in range(26)}
        )
        payload["rows"][0]["c00"] = "x" * 300
        address, _, _ = _setup_review(stage, payload)

        inspected = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "record_key": "p01"},
                token=stage.reader_token,
            ),
        )

        item = inspected["items"][0]
        cells = item["rows"][0]["cells"]
        assert len(cells) == 25
        assert cells["c00"]["truncated"] is True
        assert cells["c00"]["original_length"] == 300
        assert cells["c00"]["display"].endswith("…")
        assert item["truncated"] is True
        assert inspected["truncated"] is True


def test_inspect_review_items_scopes_cell_truncation_to_the_affected_item(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "mcp-inspect-cell-scoping.sqlite3") as stage:
        payload = _places(2)
        payload["rows"][0]["name"] = "x" * 300
        address, _, _ = _setup_review(stage, payload)

        inspected = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "limit": 2},
                token=stage.reader_token,
            ),
        )

        first, second = inspected["items"]
        assert first["rows"][0]["cells"]["name"]["truncated"] is True
        assert first["truncated"] is True
        assert second["truncated"] is False
        assert inspected["truncated"] is True


def test_human_submit_has_no_mcp_tool_and_a_pat_is_refused(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-no-human-submit.sqlite3") as stage:
        address, _, _ = _setup_review(stage, _places(2))
        listed = stage.rpc("tools/list", {}, token=stage.reader_token)
        names = {tool["name"] for tool in listed.json()["result"]["tools"]}
        inspected = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "record_key": "p01"},
                token=stage.reader_token,
            ),
        )

        assert "inspect_review_items" in names
        assert not any("submit" in name for name in names)

        response = stage.client.post(
            f"/v1/workspaces/{stage.workspace.id}/projects/{address['project_id']}"
            "/reviews/review/decisions",
            headers={"Authorization": f"Bearer {stage.editor_token}"},
            json={
                "expected_decisions_artifact_id": None,
                "changes": [
                    {
                        "record_key": "p01",
                        "decision_status": "approved",
                        "based_on_hash": inspected["items"][0]["evidence_hashes"][
                            "item"
                        ],
                    }
                ],
                "reset_keys": [],
            },
        )

        assert response.status_code == 403, response.text


def test_patch_diff_inspect_propose_browser_accept_and_apply(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-review-end-to-end.sqlite3") as stage:
        token = stage.editor_token
        project_id = cast(
            str, stage.ok("create_project", {"name": "End to end"}, token=token)["id"]
        )
        base_table = cast(
            dict[str, Any],
            stage.ok(
                "create_artifact",
                {"artifact_type": "table.data", "payload": _places(2)},
                token=token,
            ),
        )

        patch_result = stage.tool(
            "patch_table",
            {
                "artifact_id": base_table["artifact_id"],
                "ops": [
                    {
                        "op": "set_cell",
                        "row_index": 0,
                        "column": "name",
                        "value": "Patched name",
                    }
                ],
            },
            token=token,
        )
        assert not patch_result.get("isError"), patch_result
        receipt = cast(dict[str, Any], patch_result["structuredContent"])
        patched_id = cast(str, receipt["artifact_id"])

        diff = cast(
            dict[str, Any],
            stage.ok(
                "diff_table",
                {
                    "artifact_id": patched_id,
                    "against": base_table["artifact_id"],
                },
                token=stage.reader_token,
            ),
        )
        assert diff["base_artifact_id"] == base_table["artifact_id"]
        assert diff["target_artifact_id"] == patched_id
        assert diff["summary"]["modified_cells"] == 1

        _wire_review(
            stage,
            project_id,
            {
                "artifact_id": patched_id,
                "content_hash": receipt["content_hash"],
            },
            token,
        )
        address = {"project_id": project_id, "node_id": "review"}
        inspected = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "record_key": "p01"},
                token=stage.reader_token,
            ),
        )
        item = inspected["items"][0]
        assert item["rows"][0]["cells"]["name"]["display"] == "Patched name"
        evidence_hash = item["evidence_hashes"]["item"]

        proposal = cast(
            dict[str, Any],
            stage.ok(
                "propose_review_decisions",
                {
                    **address,
                    "proposals": [
                        {
                            "record_key": "p01",
                            "field_overrides": {"name": "Accepted name"},
                            "based_on_hash": evidence_hash,
                            "evidence": {
                                "summary": "The patched row was checked",
                                "confidence": 0.95,
                                "sources": [],
                            },
                        }
                    ],
                },
                token=token,
            ),
        )
        assert proposal["proposed_keys"] == ["p01"]

        stage.client.cookies.set(SESSION_COOKIE, stage.session_cookie)
        stage.client.cookies.set(CSRF_COOKIE, stage.csrf_value)
        try:
            accepted = stage.client.post(
                f"/v1/workspaces/{stage.workspace.id}/projects/{project_id}"
                "/reviews/review/decisions",
                headers={
                    "Origin": "http://testserver",
                    "X-CSRF-Token": stage.csrf_value,
                },
                json={
                    "expected_decisions_artifact_id": proposal["decisions_artifact_id"],
                    "changes": [
                        {
                            "record_key": "p01",
                            "decision_status": "edited",
                            "field_overrides": {"name": "Accepted name"},
                            "based_on_hash": evidence_hash,
                        }
                    ],
                    "reset_keys": [],
                },
            )
        finally:
            stage.client.cookies.clear()
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["decisions"][0]["decision_status"] == "edited"

        run = stage.ok("start_run", {"project_id": project_id}, token=token)
        finished = stage.ok(
            "wait_for_run",
            {
                "project_id": project_id,
                "run_id": run["id"],
                "timeout_seconds": 60,
            },
            token=token,
        )
        assert finished["status"] == "succeeded", finished

        result = cast(
            dict[str, Any],
            stage.ok(
                "get_instance_result",
                {"project_id": project_id, "node_id": "review"},
                token=token,
            ),
        )
        resolved_id = result["outputs"]["resolved"]["artifact_id"]
        page = cast(
            dict[str, Any],
            stage.ok(
                "read_table_page",
                {"artifact_id": resolved_id, "limit": 100},
                token=stage.reader_token,
            ),
        )

        row = next(row for row in page["rows"] if row["seat_id"]["display"] == "p01")
        assert row["name"]["display"] == "Accepted name"
        assert row["decision_status"]["display"] == "edited"


def test_review_tools_wait_for_wired_candidates(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-waiting.sqlite3") as stage:
        address, table, _ = _setup_review(stage, _places(2))
        project = {"project_id": address["project_id"]}
        stage.ok(
            "add_nodes",
            {
                **project,
                "nodes": [
                    {
                        "id": "source",
                        "operator_id": "table.apply_decisions",
                        "config": {"key_column": "seat_id"},
                    }
                ],
            },
            token=stage.editor_token,
        )
        stage.ok(
            "apply_project_commands",
            {
                **project,
                "commands": [
                    {
                        "kind": "add_edge",
                        "edge": {
                            "id": "matches",
                            "from_node": "source",
                            "from_port": "resolved",
                            "to_node": "review",
                            "to_port": "candidates",
                        },
                    }
                ],
            },
            token=stage.editor_token,
        )

        listed = cast(
            dict[str, Any],
            stage.ok("list_review_decisions", address, token=stage.reader_token),
        )
        inspected = cast(
            dict[str, Any],
            stage.ok(
                "inspect_review_items",
                {**address, "record_key": "p01"},
                token=stage.reader_token,
            ),
        )

        assert listed["waiting_for"] == inspected["waiting_for"] == "candidates"
        assert inspected["items_artifact_id"] == table["artifact_id"]
        assert listed["evidence_hashes"] == {}
        assert inspected["items"] == []

        refused = stage.tool(
            "propose_review_decisions",
            {**address, "proposals": [{"record_key": "p01"}]},
            token=stage.editor_token,
        )

        assert "Waiting for the candidates input" in _error(refused)
