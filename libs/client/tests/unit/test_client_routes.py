import base64
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any
from urllib.parse import parse_qs
from uuid import UUID

import httpx
import pytest
from grafy_client import (
    EvidenceSource,
    GrafyClient,
    GrafyClientError,
    InlineToolArgument,
    InspectionContext,
    PanePatch,
    ProjectHead,
    ProposalEvidence,
    ReviewProposalItem,
    SessionPane,
    ToolCallArgument,
    wire,
)
from grafy_core.domain.credentials import (
    SharedCredentialBindingMode,
)
from grafy_testkit.http.transport import FakeTransport
from pydantic import SecretStr

WORKSPACE_ID = UUID("11111111-1111-4111-8111-111111111111")
SOURCE_WORKSPACE_ID = UUID("12121212-1212-4121-8121-121212121212")
PROJECT_ID = UUID("22222222-2222-4222-8222-222222222222")
COPIED_PROJECT_ID = UUID("23232323-2323-4232-8232-232323232323")
FOLDER_ID = UUID("33333333-3333-4333-8333-333333333333")
PARENT_FOLDER_ID = UUID("34343434-3434-4343-8343-343434343434")
ROOM_EPOCH = UUID("44444444-4444-4444-8444-444444444444")
COMMAND_ID = UUID("55555555-5555-4555-8555-555555555555")
ARTIFACT_ID = UUID("66666666-6666-4666-8666-666666666666")
PATCHED_ARTIFACT_ID = UUID("67676767-6767-4767-8767-676767676767")
CREDENTIAL_ID = UUID("77777777-7777-4777-8777-777777777777")
CONVERSATION_ID = UUID("88888888-8888-4888-8888-888888888888")
TURN_ID = UUID("99999999-9999-4999-8999-999999999999")
USER_ID = UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
MESSAGE_ID = UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")

STAMP = "2026-11-26T04:00:00Z"


def _head(sequence: int = 3) -> ProjectHead:
    return ProjectHead.model_validate(
        {
            "project_id": str(PROJECT_ID),
            "room_epoch": str(ROOM_EPOCH),
            "collaboration_sequence": sequence,
            "checkpoint_sequence": 1,
            "checkpoint_revision": 1,
            "name": "Project",
            "updated_at": STAMP,
            "document": {"graphs": []},
        }
    )


def _folder_payload(folder_id: UUID = FOLDER_ID, name: str = "Maps") -> dict[str, Any]:
    return {
        "id": str(folder_id),
        "name": name,
        "created_at": STAMP,
        "updated_at": STAMP,
    }


def _library_folder_payload(
    folder_id: UUID = FOLDER_ID,
    parent_id: UUID | None = None,
    name: str = "Scans",
) -> dict[str, Any]:
    return {
        "folder_id": str(folder_id),
        "workspace_id": str(WORKSPACE_ID),
        "parent_id": str(parent_id) if parent_id is not None else None,
        "name": name,
        "created_at": STAMP,
        "updated_at": STAMP,
    }


def _organization_payload(
    *,
    folder_id: UUID | None = FOLDER_ID,
    archived: bool = False,
) -> dict[str, Any]:
    return {
        "folder_id": str(folder_id) if folder_id is not None else None,
        "archived": archived,
        "archived_at": STAMP if archived else None,
        "updated_at": STAMP,
    }


def _node_secret_detail_payload(
    *,
    shared_mode: str = "none",
) -> dict[str, Any]:
    return {
        "node_id": "llm",
        "name": "api_key",
        "configured": shared_mode != "none",
        "provider_kind": "openai",
        "effective_source": "shared_credential" if shared_mode != "none" else "none",
        "effective_credential_id": (
            str(CREDENTIAL_ID) if shared_mode == "credential" else None
        ),
        "effective_credential_label": (
            "Team Key" if shared_mode == "credential" else None
        ),
        "effective_verification_status": (
            "valid" if shared_mode == "credential" else None
        ),
        "shared_binding_mode": shared_mode,
        "shared_credential_id": (
            str(CREDENTIAL_ID) if shared_mode == "credential" else None
        ),
        "shared_credential_label": "Team Key" if shared_mode == "credential" else None,
        "shared_credential_missing": False,
        "deployment_default_available": True,
        "supports_verification": True,
    }


def _conversation_payload(title: str = "Research") -> dict[str, Any]:
    return {
        "id": str(CONVERSATION_ID),
        "workspace_id": str(WORKSPACE_ID),
        "project_id": str(PROJECT_ID),
        "graph_id": "main",
        "agent_id": "agent-1",
        "author_user_id": str(USER_ID),
        "title": title,
        "source_conversation_id": None,
        "source_sequence": None,
        "last_sequence": 2,
        "created_at": STAMP,
        "updated_at": STAMP,
    }


def _turn_payload(status: str = "running") -> dict[str, Any]:
    return {
        "id": str(TURN_ID),
        "conversation_id": str(CONVERSATION_ID),
        "client_turn_id": "turn-1",
        "status": status,
        "model_source": "deployment",
        "model_name": "gpt-5",
        "requested_by_user_id": str(USER_ID),
        "user_message_sequence": 1,
        "outcome_detail": None,
        "created_at": STAMP,
        "finished_at": None if status == "running" else STAMP,
    }


CANVAS_RENDER = {
    "kind": "canvas",
    "project_id": str(PROJECT_ID),
    "graph_id": "main",
    "width": 640,
    "height": 400,
    "world_bounds": {"min_x": -100.0, "min_y": -50.0, "max_x": 900.0, "max_y": 750.0},
    "node_count": 2,
    "card_count": 1,
    "edge_count": 1,
    "annotation_count": 0,
    "visible_node_ids": ["n1", "n2"],
    "visible_card_ids": ["c1"],
    "truncated": False,
}

VIEW_RENDER = {
    "kind": "view",
    "project_id": str(PROJECT_ID),
    "graph_id": "main",
    "view_id": "v1",
    "view_title": "Places",
    "width": 640,
    "height": 400,
    "session_id": str(ROOM_EPOCH),
    "session_revision": 3,
    "active_pane_id": "p1",
    "panes": [
        {
            "pane_id": "p1",
            "title": "Table",
            "source_kind": "node_output",
            "content_kind": "table",
            "rect": {"x": 0, "y": 0, "width": 320, "height": 400},
            "active": True,
            "selected_count": 2,
            "filter_count": 1,
            "candidate_count": 0,
            "summary": "12 rows",
        }
    ],
    "truncated": False,
}


def _review_record_payload(
    record_key: str = "site-1",
    status: str = "proposed",
) -> dict[str, Any]:
    return {
        "record_key": record_key,
        "decision_status": status,
        "picked_candidate": "c2",
        "picked_candidate_source": "related",
        "decision_lon": None,
        "decision_lat": None,
        "decision_note": "north bank",
        "field_overrides": {"name": "Novi Dvor"},
        "based_on_hash": "a" * 64,
        "decided_by": None,
        "decided_at": "",
        "evidence": {
            "summary": "Toponym on plate 12 matches the candidate.",
            "confidence": 0.82,
            "sources": [
                {
                    "kind": "source_region",
                    "label": "plate 12, crop",
                    "artifact_id": str(ARTIFACT_ID),
                    "content_hash": "b" * 64,
                    "page": 3,
                    "region": {
                        "x": 10,
                        "y": 20,
                        "width": 300,
                        "height": 200,
                    },
                    "candidate_id": None,
                    "row_index": None,
                    "url": None,
                    "quote": None,
                }
            ],
        },
        "inspection_context": {
            "graph_id": "main",
            "view_id": "v1",
            "view_version": "7",
            "view_title": "Places",
            "active_pane_id": "p1",
            "captured_at": STAMP,
            "panes": [{"pane_id": "p1"}],
        },
    }


REVIEW_COUNTS = {
    "pending": 3,
    "proposed": 1,
    "handback": 0,
    "verified": 2,
    "rejected": 1,
    "total": 7,
}


def _decisions_payload(record_key: str = "site-1") -> dict[str, Any]:
    return {
        "project_id": str(PROJECT_ID),
        "graph_id": "main",
        "node_id": "lookup",
        "decisions_artifact_id": str(ARTIFACT_ID),
        "items_artifact_id": str(ARTIFACT_ID),
        "candidates_artifact_id": str(ROOM_EPOCH),
        "item_keys": [record_key],
        "group_candidate_ids": [],
        "related_candidate_keys": [[record_key, "c2"]],
        "evidence_hashes": {
            record_key: {"item": "b" * 64, "related": {"c2": "a" * 64}}
        },
        "counts": REVIEW_COUNTS,
        "decisions": [_review_record_payload(record_key=record_key)],
    }


def _handback_payload(record_key: str = "site-1") -> dict[str, Any]:
    return {
        "decisions_artifact_id": str(ARTIFACT_ID),
        "content_hash": "c" * 64,
        "decision": _review_record_payload(record_key=record_key, status="handback"),
    }


PANE_RENDER = {
    "kind": "pane",
    "project_id": str(PROJECT_ID),
    "graph_id": "main",
    "view_id": "v1",
    "view_title": "Places",
    "pane_id": "p1",
    "title": "Table",
    "source_kind": "node_output",
    "content_kind": "table",
    "width": 1024,
    "height": 768,
    "session_id": str(ROOM_EPOCH),
    "session_revision": 3,
    "selected_count": 2,
    "filter_count": 1,
    "candidate_count": 0,
    "truncated": False,
    "summary": "12 rows",
}

REGION_PNG = b"\x89PNG-region-picture"

REGION_INSPECTION = {
    "artifact_id": str(ARTIFACT_ID),
    "artifact_type": "ocr.tiff_recognized_text",
    "content_hash": "a" * 64,
    "total_regions": 2,
    "window": {"page": 0, "col": 0, "row": 0, "width": 600, "height": 400},
    "crop": {
        "x": 100,
        "y": 20,
        "width": 80,
        "height": 40,
        "output_width": 80,
        "output_height": 40,
        "scale": 1.0,
    },
    "drawn_on": "source",
    "detail": "native",
    "visible_regions": [
        {
            "index": 0,
            "bbox": [50.0, 50.0, 150.0, 80.0],
            "polygon": [[50, 50], [150, 50], [150, 80], [50, 80]],
            "text": "N0wa",
            "score": 0.5,
            "reading_text": None,
            "reading_confidence": None,
            "reading_model": None,
            "clipped": False,
        }
    ],
    "visible_truncated": False,
    "suggested_tiles": [
        {"x": 0, "y": 0, "width": 600, "height": 400, "region_count": 2}
    ],
    "tiles_truncated": False,
}

REGION_PATCH_RECEIPT = {
    "artifact_id": str(PATCHED_ARTIFACT_ID),
    "artifact_type": "ocr.tiff_recognized_text",
    "content_hash": "b" * 64,
    "derived_from_artifact_id": str(ARTIFACT_ID),
    "total_regions": 3,
    "index_map": [0, 1],
    "added_indices": [2],
    "modified_indices": [0],
    "deleted_base_indices": [],
    "op_counts": {"set_text": 1, "add": 1},
    "created_at": STAMP,
}

GEO_PATCH_RECEIPT = {
    "artifact_id": str(PATCHED_ARTIFACT_ID),
    "artifact_type": "geo.feature_collection",
    "content_hash": "b" * 64,
    "derived_from_artifact_id": str(ARTIFACT_ID),
    "total_features": 3,
    "bounds": [2.0, 2.0, 10.0, 20.0],
    "added_indices": [2],
    "modified_indices": [0, 1],
    "deleted_base_indices": [2],
    "op_counts": {"move_point": 1, "set_properties": 1, "add": 1, "delete": 1},
    "created_at": STAMP,
}

TABLE_PATCH_RECEIPT: dict[str, Any] = {
    "artifact_id": str(PATCHED_ARTIFACT_ID),
    "artifact_type": "table.data",
    "content_hash": "b" * 64,
    "derived_from_artifact_id": str(ARTIFACT_ID),
    "row_count": 2,
    "column_count": 1,
    "op_counts": {"set_cell": 1},
    "row_index_map": [{"base_start": 0, "target_start": 0, "count": 2}],
    "added_row_indices": [],
    "modified_row_indices": [0],
    "deleted_base_row_indices": [],
    "column_renames": {},
    "added_columns": [],
    "deleted_columns": [],
    "created_at": STAMP,
}

TABLE_DIFF: dict[str, Any] = {
    "base_artifact_id": str(ARTIFACT_ID),
    "target_artifact_id": str(PATCHED_ARTIFACT_ID),
    "method": "patch_metadata",
    "summary": {
        "base_rows": 2,
        "target_rows": 2,
        "added_rows": 0,
        "deleted_rows": 0,
        "modified_rows": 1,
        "modified_cells": 1,
        "unchanged_rows": 1,
    },
    "columns": {"added": [], "removed": [], "renamed": [], "retyped": []},
    "added_rows": [],
    "deleted_rows": [],
    "modified_cells": [],
    "truncated": False,
}

REGION_DIFF = {
    "base_artifact_id": str(ARTIFACT_ID),
    "target_artifact_id": str(PATCHED_ARTIFACT_ID),
    "base_artifact_type": "ocr.tiff_recognized_text",
    "target_artifact_type": "ocr.tiff_recognized_text",
    "method": "patch_metadata",
    "summary": {
        "added": 1,
        "deleted": 0,
        "modified": 1,
        "unchanged": 1,
        "base_total": 2,
        "target_total": 3,
    },
    "added": [
        {
            "index": 2,
            "polygon": [[320, 50], [400, 50], [400, 80], [320, 80]],
            "text": None,
            "reading_text": None,
        }
    ],
    "deleted": [],
    "modified": [
        {
            "base_index": 0,
            "target_index": 0,
            "geometry_changed": False,
            "text_changed": True,
            "base_polygon": [[50, 50], [150, 50], [150, 80], [50, 80]],
            "target_polygon": [[50, 50], [150, 50], [150, 80], [50, 80]],
            "base_text": "N0wa",
            "target_text": "Nowa",
            "base_reading_text": "Nowa",
            "target_reading_text": "Nowa",
        }
    ],
}


@dataclass(frozen=True)
class RouteCase:
    name: str
    call: Callable[[GrafyClient], Awaitable[Any]]
    expected_method: str
    expected_path: str
    expected_query: dict[str, list[str]] | None = None
    expected_json: dict[str, Any] | None = None
    expect_empty_body: bool = False
    response_status: int = 200
    response_json: Any = None
    response_content: bytes | None = None
    response_headers: dict[str, str] | None = None
    assert_result: Callable[[Any], Any] | None = None


BASE = f"/v1/workspaces/{WORKSPACE_ID}"
PROJECTS = f"{BASE}/projects"
LIBRARY = f"{BASE}/library"
AGENTS = f"{PROJECTS}/{PROJECT_ID}/graphs/main/agents/agent-1"
REVIEWS = f"{PROJECTS}/{PROJECT_ID}/graphs/main/reviews/lookup"


ROUTE_CASES: tuple[RouteCase, ...] = (
    # Project folders
    RouteCase(
        name="projects.list_folders",
        call=lambda c: c.projects.list_folders(WORKSPACE_ID),
        expected_method="GET",
        expected_path=f"{BASE}/project-folders",
        response_json={"folders": [_folder_payload()]},
        assert_result=lambda r: (
            assert_eq(len(r), 1),
            assert_eq(r[0].id, FOLDER_ID),
            assert_eq(r[0].name, "Maps"),
        ),
    ),
    RouteCase(
        name="projects.create_folder",
        call=lambda c: c.projects.create_folder(WORKSPACE_ID, name="Maps"),
        expected_method="POST",
        expected_path=f"{BASE}/project-folders",
        expected_json={"name": "Maps"},
        response_status=201,
        response_json=_folder_payload(),
        assert_result=lambda r: assert_eq(r.id, FOLDER_ID),
    ),
    RouteCase(
        name="projects.rename_folder",
        call=lambda c: c.projects.rename_folder(WORKSPACE_ID, FOLDER_ID, name="Charts"),
        expected_method="PATCH",
        expected_path=f"{BASE}/project-folders/{FOLDER_ID}",
        expected_json={"name": "Charts"},
        response_json=_folder_payload(name="Charts"),
        assert_result=lambda r: assert_eq(r.name, "Charts"),
    ),
    RouteCase(
        name="projects.delete_folder",
        call=lambda c: c.projects.delete_folder(WORKSPACE_ID, FOLDER_ID),
        expected_method="DELETE",
        expected_path=f"{BASE}/project-folders/{FOLDER_ID}",
        response_status=204,
        assert_result=lambda r: assert_eq(r, None),
    ),
    RouteCase(
        name="projects.assign_folder",
        call=lambda c: c.projects.assign_folder(
            WORKSPACE_ID, PROJECT_ID, folder_id=FOLDER_ID
        ),
        expected_method="PUT",
        expected_path=f"{PROJECTS}/{PROJECT_ID}/folder",
        expected_json={"folder_id": str(FOLDER_ID)},
        response_json=_organization_payload(folder_id=FOLDER_ID),
        assert_result=lambda r: assert_eq(r.folder_id, FOLDER_ID),
    ),
    RouteCase(
        name="projects.assign_folder.clear",
        call=lambda c: c.projects.assign_folder(
            WORKSPACE_ID, PROJECT_ID, folder_id=None
        ),
        expected_method="PUT",
        expected_path=f"{PROJECTS}/{PROJECT_ID}/folder",
        expected_json={"folder_id": None},
        response_json=_organization_payload(folder_id=None),
        assert_result=lambda r: assert_eq(r.folder_id, None),
    ),
    # Archive & Star
    RouteCase(
        name="projects.archive",
        call=lambda c: c.projects.archive(WORKSPACE_ID, PROJECT_ID),
        expected_method="PUT",
        expected_path=f"{PROJECTS}/{PROJECT_ID}/archive",
        response_json=_organization_payload(archived=True),
        assert_result=lambda r: assert_eq(r.archived, True),
    ),
    RouteCase(
        name="projects.unarchive",
        call=lambda c: c.projects.unarchive(WORKSPACE_ID, PROJECT_ID),
        expected_method="DELETE",
        expected_path=f"{PROJECTS}/{PROJECT_ID}/archive",
        response_json=_organization_payload(archived=False),
        assert_result=lambda r: assert_eq(r.archived, False),
    ),
    RouteCase(
        name="projects.star",
        call=lambda c: c.projects.star(WORKSPACE_ID, PROJECT_ID),
        expected_method="PUT",
        expected_path=f"{PROJECTS}/{PROJECT_ID}/star",
        response_json={"starred": True, "last_opened_at": STAMP},
        assert_result=lambda r: assert_eq(r.starred, True),
    ),
    RouteCase(
        name="projects.unstar",
        call=lambda c: c.projects.unstar(WORKSPACE_ID, PROJECT_ID),
        expected_method="DELETE",
        expected_path=f"{PROJECTS}/{PROJECT_ID}/star",
        response_json={"starred": False, "last_opened_at": None},
        assert_result=lambda r: (
            assert_eq(r.starred, False),
            assert_eq(r.last_opened_at, None),
        ),
    ),
    # Copy
    RouteCase(
        name="projects.copy",
        call=lambda c: c.projects.copy(
            WORKSPACE_ID,
            PROJECT_ID,
            head=_head(5),
            source_workspace_id=SOURCE_WORKSPACE_ID,
            name="Copy",
            project_id=COPIED_PROJECT_ID,
            command_id=COMMAND_ID,
        ),
        expected_method="POST",
        expected_path=f"{PROJECTS}/copies",
        expected_json={
            "source_workspace_id": str(SOURCE_WORKSPACE_ID),
            "source_project_id": str(PROJECT_ID),
            "project_id": str(COPIED_PROJECT_ID),
            "expected_room_epoch": str(ROOM_EPOCH),
            "expected_sequence": 5,
            "command_id": str(COMMAND_ID),
            "name": "Copy",
        },
        response_status=201,
        response_json={
            "id": str(COPIED_PROJECT_ID),
            "name": "Copy",
            "created_at": STAMP,
            "updated_at": STAMP,
        },
        assert_result=lambda r: assert_eq(r.id, COPIED_PROJECT_ID),
    ),
    # Checkpoints
    RouteCase(
        name="projects.list_checkpoints",
        call=lambda c: c.projects.list_checkpoints(WORKSPACE_ID, PROJECT_ID),
        expected_method="GET",
        expected_path=f"{PROJECTS}/{PROJECT_ID}/checkpoints",
        response_json={
            "checkpoints": [
                {"revision": 1, "name": "Init", "created_at": STAMP},
                {"revision": 2, "name": "Step 2", "created_at": STAMP},
            ]
        },
        assert_result=lambda r: assert_eq([item.revision for item in r], [1, 2]),
    ),
    RouteCase(
        name="projects.get_checkpoint",
        call=lambda c: c.projects.get_checkpoint(WORKSPACE_ID, PROJECT_ID, 2),
        expected_method="GET",
        expected_path=f"{PROJECTS}/{PROJECT_ID}/checkpoints/2",
        response_json={
            "revision": 2,
            "name": "Step 2",
            "created_at": STAMP,
            "document": {"graphs": []},
        },
        assert_result=lambda r: (
            assert_eq(r.revision, 2),
            assert_eq(r.document.graphs, ()),
        ),
    ),
    RouteCase(
        name="projects.restore_checkpoint",
        call=lambda c: c.projects.restore_checkpoint(
            WORKSPACE_ID, PROJECT_ID, 1, head=_head(4)
        ),
        expected_method="POST",
        expected_path=f"{PROJECTS}/{PROJECT_ID}/checkpoints/1/restore",
        expected_json={
            "expected_room_epoch": str(ROOM_EPOCH),
            "expected_sequence": 4,
        },
        response_json={
            "head": {
                **_head(5).model_dump(mode="json"),
                "checkpoint_sequence": 5,
                "checkpoint_revision": 3,
            },
            "checkpoint_revision": 3,
        },
        assert_result=lambda r: assert_eq(r.checkpoint_revision, 3),
    ),
    # Node secrets
    RouteCase(
        name="projects.secret_status",
        call=lambda c: c.projects.secret_status(
            WORKSPACE_ID, PROJECT_ID, graph_id="sub"
        ),
        expected_method="GET",
        expected_path=f"{PROJECTS}/{PROJECT_ID}/node-secrets",
        expected_query={"graph_id": ["sub"]},
        response_json={
            "project_id": str(PROJECT_ID),
            "graph_id": "sub",
            "head_sequence": 3,
            "secrets": [_node_secret_detail_payload(shared_mode="credential")],
            "unresolved_nodes": [
                {
                    "node_id": "ocr",
                    "status": "unresolved",
                    "reason": "contract_unavailable",
                }
            ],
        },
        assert_result=lambda r: (
            assert_eq(r.graph_id, "sub"),
            assert_eq(r.secrets[0].effective_credential_id, CREDENTIAL_ID),
            assert_eq(r.unresolved_nodes[0].reason, "contract_unavailable"),
        ),
    ),
    RouteCase(
        name="projects.set_secret_shared_binding",
        call=lambda c: c.projects.set_secret_shared_binding(
            WORKSPACE_ID,
            PROJECT_ID,
            graph_id="main",
            node_id="llm",
            secret_name="api_key",
            mode=SharedCredentialBindingMode.CREDENTIAL,
            credential_id=CREDENTIAL_ID,
            head=_head(7),
        ),
        expected_method="PUT",
        expected_path=(
            f"{PROJECTS}/{PROJECT_ID}/graphs/main/nodes/llm/secrets/api_key"
            "/shared-binding"
        ),
        expected_json={
            "mode": "credential",
            "credential_id": str(CREDENTIAL_ID),
            "expected_head_sequence": 7,
        },
        response_json=_node_secret_detail_payload(shared_mode="credential"),
        assert_result=lambda r: assert_eq(r.shared_credential_id, CREDENTIAL_ID),
    ),
    RouteCase(
        name="projects.verify_secret.saved",
        call=lambda c: c.projects.verify_secret(
            WORKSPACE_ID,
            PROJECT_ID,
            graph_id="main",
            node_id="llm",
            secret_name="api_key",
        ),
        expected_method="POST",
        expected_path=(
            f"{PROJECTS}/{PROJECT_ID}/graphs/main/nodes/llm/secrets/api_key/verify"
        ),
        expect_empty_body=True,
        response_json={
            "status": "valid",
            "message": "Key verified.",
            "account_hint": "acct-1",
        },
        assert_result=lambda r: assert_eq(r.account_hint, "acct-1"),
    ),
    RouteCase(
        name="projects.verify_secret.candidate",
        call=lambda c: c.projects.verify_secret(
            WORKSPACE_ID,
            PROJECT_ID,
            graph_id="main",
            node_id="llm",
            secret_name="api_key",
            value=SecretStr("sk-candidate"),
        ),
        expected_method="POST",
        expected_path=(
            f"{PROJECTS}/{PROJECT_ID}/graphs/main/nodes/llm/secrets/api_key/verify"
        ),
        expected_json={"value": "sk-candidate"},
        response_json={
            "status": "valid",
            "message": "Key verified.",
            "account_hint": None,
        },
        assert_result=lambda r: assert_eq(r.status, "valid"),
    ),
    # Library
    RouteCase(
        name="library.delete",
        call=lambda c: c.library.delete(WORKSPACE_ID, ARTIFACT_ID),
        expected_method="DELETE",
        expected_path=f"{LIBRARY}/artifacts/{ARTIFACT_ID}",
        response_status=204,
    ),
    RouteCase(
        name="library.list_folders",
        call=lambda c: c.library.list_folders(WORKSPACE_ID),
        expected_method="GET",
        expected_path=f"{LIBRARY}/folders",
        response_json={"folders": [_library_folder_payload()]},
        assert_result=lambda r: assert_eq(r[0].folder_id, FOLDER_ID),
    ),
    RouteCase(
        name="library.create_folder",
        call=lambda c: c.library.create_folder(
            WORKSPACE_ID, name="Scans", parent_id=PARENT_FOLDER_ID
        ),
        expected_method="POST",
        expected_path=f"{LIBRARY}/folders",
        expected_json={"name": "Scans", "parent_id": str(PARENT_FOLDER_ID)},
        response_status=201,
        response_json=_library_folder_payload(parent_id=PARENT_FOLDER_ID),
        assert_result=lambda r: assert_eq(r.parent_id, PARENT_FOLDER_ID),
    ),
    RouteCase(
        name="library.rename_folder",
        call=lambda c: c.library.rename_folder(WORKSPACE_ID, FOLDER_ID, name="Plates"),
        expected_method="PATCH",
        expected_path=f"{LIBRARY}/folders/{FOLDER_ID}",
        expected_json={"name": "Plates"},
        response_json=_library_folder_payload(name="Plates"),
        assert_result=lambda r: assert_eq(r.name, "Plates"),
    ),
    RouteCase(
        name="library.delete_folder",
        call=lambda c: c.library.delete_folder(WORKSPACE_ID, FOLDER_ID),
        expected_method="DELETE",
        expected_path=f"{LIBRARY}/folders/{FOLDER_ID}",
        response_status=204,
    ),
    RouteCase(
        name="library.move_folder",
        call=lambda c: c.library.move_folder(WORKSPACE_ID, FOLDER_ID, parent_id=None),
        expected_method="PUT",
        expected_path=f"{LIBRARY}/folders/{FOLDER_ID}/parent",
        expected_json={"parent_id": None},
        response_json=_library_folder_payload(parent_id=None),
        assert_result=lambda r: assert_eq(r.parent_id, None),
    ),
    RouteCase(
        name="library.move_artifacts",
        call=lambda c: c.library.move_artifacts(
            WORKSPACE_ID, artifact_ids=[ARTIFACT_ID], folder_id=FOLDER_ID
        ),
        expected_method="PUT",
        expected_path=f"{LIBRARY}/placements",
        expected_json={
            "artifact_ids": [str(ARTIFACT_ID)],
            "folder_id": str(FOLDER_ID),
        },
        response_status=204,
    ),
    # Catalog
    RouteCase(
        name="catalog.packs",
        call=lambda c: c.catalog.packs(WORKSPACE_ID),
        expected_method="GET",
        expected_path=f"{BASE}/packs",
        response_json=[
            {
                "slug": "essentials",
                "title": "Essentials",
                "description": "Core tools.",
                "always_on": True,
                "subscribed": True,
                "operator_count": 8,
                "provider_count": 0,
                "includes_project_graphs": False,
            }
        ],
        assert_result=lambda r: assert_eq(r[0].slug, "essentials"),
    ),
    # Artifacts
    RouteCase(
        name="artifacts.table_cell",
        call=lambda c: c.artifacts.table_cell(
            WORKSPACE_ID, ARTIFACT_ID, row_index=4, column_id="col_1"
        ),
        expected_method="GET",
        expected_path=f"{BASE}/artifacts/{ARTIFACT_ID}/table/cell",
        expected_query={"row_index": ["4"], "column_id": ["col_1"]},
        response_json={
            "row_index": 4,
            "column_id": "col_1",
            "value": "12345",
            "encoding": "integer",
        },
        assert_result=lambda r: (
            assert_eq(r.value, "12345"),
            assert_eq(r.encoding, "integer"),
        ),
    ),
    RouteCase(
        name="artifacts.image_info",
        call=lambda c: c.artifacts.image_info(WORKSPACE_ID, ARTIFACT_ID, page=2),
        expected_method="GET",
        expected_path=f"{BASE}/artifacts/{ARTIFACT_ID}/image/info",
        expected_query={"page": ["2"]},
        response_json={
            "width": 2048,
            "height": 1024,
            "page_count": 4,
            "has_alpha": False,
            "tile_size": 256,
            "min_level": 0,
            "max_level": 3,
            "tile_format": "png",
            "georeferenced": True,
            "bounds_wgs84": [14.0, 49.0, 24.0, 55.0],
        },
        assert_result=lambda r: (
            assert_eq(r.width, 2048),
            assert_eq(r.tile_size, 256),
            assert_eq(r.bounds_wgs84, (14.0, 49.0, 24.0, 55.0)),
        ),
    ),
    RouteCase(
        name="artifacts.inspect_tiff_regions",
        call=lambda c: c.artifacts.inspect_tiff_regions(
            WORKSPACE_ID,
            ARTIFACT_ID,
            wire.InspectTiffRegionsRequest(x=100, y=20, width=80, height=40),
        ),
        expected_method="POST",
        expected_path=f"{BASE}/artifacts/{ARTIFACT_ID}/regions/inspect",
        expected_json={"x": 100, "y": 20, "width": 80, "height": 40},
        response_json={
            "png_base64": base64.b64encode(REGION_PNG).decode(),
            "inspection": REGION_INSPECTION,
        },
        assert_result=lambda r: (
            assert_eq(r.png, REGION_PNG),
            assert_eq(r.inspection.artifact_id, ARTIFACT_ID),
            assert_eq(r.inspection.crop.width, 80),
        ),
    ),
    RouteCase(
        name="artifacts.patch_tiff_regions",
        call=lambda c: c.artifacts.patch_tiff_regions(
            WORKSPACE_ID,
            ARTIFACT_ID,
            wire.PatchTiffRegionsRequest(
                ops=[wire.SetRegionTextOp(op="set_text", index=0, text=None)]
            ),
        ),
        expected_method="POST",
        expected_path=f"{BASE}/artifacts/{ARTIFACT_ID}/regions/patch",
        expected_json={"ops": [{"op": "set_text", "index": 0, "text": None}]},
        response_status=201,
        response_json={
            "receipt": REGION_PATCH_RECEIPT,
            "preview": {
                "png_base64": base64.b64encode(REGION_PNG).decode(),
                "inspection": REGION_INSPECTION,
            },
            "preview_error": None,
        },
        assert_result=lambda r: (
            assert_eq(r.receipt.artifact_id, PATCHED_ARTIFACT_ID),
            assert_eq(r.receipt.index_map, [0, 1]),
            assert_eq(r.preview.png, REGION_PNG),
            assert_eq(r.preview.inspection.total_regions, 2),
            assert_eq(r.preview_error, None),
        ),
    ),
    RouteCase(
        name="artifacts.patch_geo_features",
        call=lambda c: c.artifacts.patch_geo_features(
            WORKSPACE_ID,
            ARTIFACT_ID,
            wire.PatchGeoFeaturesRequest(
                ops=[
                    wire.MovePointOp(op="move_point", index=0, lon=10.0, lat=20.0),
                    wire.SetPropertiesOp(
                        op="set_properties",
                        index=1,
                        properties={"name": "edited", "note": None},
                    ),
                    wire.SetGeometryOp(op="set_geometry", index=1, geometry=None),
                    wire.AddFeatureOp(
                        op="add",
                        geometry={"type": "Point", "coordinates": [5.0, 5.0]},
                        properties={"name": "added"},
                    ),
                    wire.DeleteFeatureOp(op="delete", index=2),
                ],
                expected_content_hash="a" * 64,
                note="Checked against the source",
            ),
        ),
        expected_method="POST",
        expected_path=f"{BASE}/artifacts/{ARTIFACT_ID}/geo/patch",
        expected_json={
            "expected_content_hash": "a" * 64,
            "ops": [
                {"op": "move_point", "index": 0, "lon": 10.0, "lat": 20.0},
                {
                    "op": "set_properties",
                    "index": 1,
                    "properties": {"name": "edited", "note": None},
                },
                {"op": "set_geometry", "index": 1, "geometry": None},
                {
                    "op": "add",
                    "geometry": {"type": "Point", "coordinates": [5.0, 5.0]},
                    "properties": {"name": "added"},
                },
                {"op": "delete", "index": 2},
            ],
            "note": "Checked against the source",
        },
        response_status=201,
        response_json=GEO_PATCH_RECEIPT,
        assert_result=lambda r: (
            assert_eq(r.artifact_id, PATCHED_ARTIFACT_ID),
            assert_eq(r.derived_from_artifact_id, ARTIFACT_ID),
            assert_eq(r.total_features, 3),
            assert_eq(r.bounds, (2.0, 2.0, 10.0, 20.0)),
            assert_eq(r.added_indices, [2]),
            assert_eq(r.modified_indices, [0, 1]),
            assert_eq(r.deleted_base_indices, [2]),
        ),
    ),
    RouteCase(
        name="artifacts.patch_table",
        call=lambda c: c.artifacts.patch_table(
            WORKSPACE_ID,
            ARTIFACT_ID,
            wire.PatchTableRequest(
                ops=[
                    wire.SetTableCellOp(
                        op="set_cell", row_index=0, column="name", value=None
                    )
                ]
            ),
        ),
        expected_method="POST",
        expected_path=f"{BASE}/artifacts/{ARTIFACT_ID}/table/patch",
        expected_json={
            "ops": [{"op": "set_cell", "row_index": 0, "column": "name", "value": None}]
        },
        response_status=201,
        response_json=TABLE_PATCH_RECEIPT,
        assert_result=lambda r: (
            assert_eq(r.artifact_id, PATCHED_ARTIFACT_ID),
            assert_eq(r.derived_from_artifact_id, ARTIFACT_ID),
            assert_eq(r.modified_row_indices, [0]),
        ),
    ),
    RouteCase(
        name="artifacts.diff_table",
        call=lambda c: c.artifacts.diff_table(WORKSPACE_ID, ARTIFACT_ID),
        expected_method="GET",
        expected_path=f"{BASE}/artifacts/{ARTIFACT_ID}/table/diff",
        expected_query={"baseline": ["parent"], "limit": ["500"]},
        response_json=TABLE_DIFF,
        assert_result=lambda r: (
            assert_eq(r.base_artifact_id, ARTIFACT_ID),
            assert_eq(r.target_artifact_id, PATCHED_ARTIFACT_ID),
            assert_eq(r.summary.modified_cells, 1),
        ),
    ),
    RouteCase(
        name="artifacts.diff_tiff_regions",
        call=lambda c: c.artifacts.diff_tiff_regions(WORKSPACE_ID, ARTIFACT_ID),
        expected_method="GET",
        expected_path=f"{BASE}/artifacts/{ARTIFACT_ID}/regions/diff",
        expected_query={"baseline": ["parent"]},
        response_json=REGION_DIFF,
        assert_result=lambda r: (
            assert_eq(r.base_artifact_id, ARTIFACT_ID),
            assert_eq(r.target_artifact_id, PATCHED_ARTIFACT_ID),
            assert_eq(r.method, "patch_metadata"),
            assert_eq(r.summary.added, 1),
            assert_eq(r.summary.modified, 1),
            assert_eq(len(r.added), 1),
            assert_eq(len(r.modified), 1),
        ),
    ),
    RouteCase(
        name="artifacts.diff_tiff_regions.against",
        call=lambda c: c.artifacts.diff_tiff_regions(
            WORKSPACE_ID,
            ARTIFACT_ID,
            against=PATCHED_ARTIFACT_ID,
            baseline="origin",
        ),
        expected_method="GET",
        expected_path=f"{BASE}/artifacts/{ARTIFACT_ID}/regions/diff",
        expected_query={
            "against": [str(PATCHED_ARTIFACT_ID)],
            "baseline": ["origin"],
        },
        response_json=REGION_DIFF,
        assert_result=lambda r: assert_eq(r.method, "patch_metadata"),
    ),
    # Agents
    RouteCase(
        name="agents.start_conversation",
        call=lambda c: c.agents.start_conversation(
            WORKSPACE_ID,
            PROJECT_ID,
            graph_id="main",
            agent_id="agent-1",
            title="Research",
        ),
        expected_method="POST",
        expected_path=f"{AGENTS}/conversations",
        expected_json={"title": "Research"},
        response_status=201,
        response_json=_conversation_payload(),
        assert_result=lambda r: assert_eq(r.id, CONVERSATION_ID),
    ),
    RouteCase(
        name="agents.list_conversations",
        call=lambda c: c.agents.list_conversations(
            WORKSPACE_ID, PROJECT_ID, graph_id="main", agent_id="agent-1"
        ),
        expected_method="GET",
        expected_path=f"{AGENTS}/conversations",
        response_json={"conversations": [_conversation_payload()]},
        assert_result=lambda r: assert_eq([item.id for item in r], [CONVERSATION_ID]),
    ),
    RouteCase(
        name="agents.get_conversation",
        call=lambda c: c.agents.get_conversation(
            WORKSPACE_ID,
            PROJECT_ID,
            graph_id="main",
            agent_id="agent-1",
            conversation_id=CONVERSATION_ID,
        ),
        expected_method="GET",
        expected_path=f"{AGENTS}/conversations/{CONVERSATION_ID}",
        response_json=_conversation_payload(),
        assert_result=lambda r: assert_eq(r.last_sequence, 2),
    ),
    RouteCase(
        name="agents.send_turn",
        call=lambda c: c.agents.send_turn(
            WORKSPACE_ID,
            PROJECT_ID,
            graph_id="main",
            agent_id="agent-1",
            conversation_id=CONVERSATION_ID,
            text="Hello",
            client_turn_id="turn-1",
        ),
        expected_method="POST",
        expected_path=f"{AGENTS}/conversations/{CONVERSATION_ID}/turns",
        expected_json={"client_turn_id": "turn-1", "text": "Hello"},
        response_status=201,
        response_json=_turn_payload("running"),
        assert_result=lambda r: (
            assert_eq(r.id, TURN_ID),
            assert_eq(r.terminal, False),
        ),
    ),
    RouteCase(
        name="agents.active_turn.running",
        call=lambda c: c.agents.active_turn(
            WORKSPACE_ID,
            PROJECT_ID,
            graph_id="main",
            agent_id="agent-1",
            conversation_id=CONVERSATION_ID,
        ),
        expected_method="GET",
        expected_path=f"{AGENTS}/conversations/{CONVERSATION_ID}/active-turn",
        response_json={
            "turn": _turn_payload("running"),
            "message_id": str(MESSAGE_ID),
            "partial_offset": 5,
            "partial_text": "Hello",
        },
        assert_result=lambda r: (
            assert_eq(r.message_id, MESSAGE_ID),
            assert_eq(r.partial_text, "Hello"),
        ),
    ),
    RouteCase(
        name="agents.active_turn.idle",
        call=lambda c: c.agents.active_turn(
            WORKSPACE_ID,
            PROJECT_ID,
            graph_id="main",
            agent_id="agent-1",
            conversation_id=CONVERSATION_ID,
        ),
        expected_method="GET",
        expected_path=f"{AGENTS}/conversations/{CONVERSATION_ID}/active-turn",
        response_content=b"null",
        assert_result=lambda r: assert_eq(r, None),
    ),
    RouteCase(
        name="agents.list_events",
        call=lambda c: c.agents.list_events(
            WORKSPACE_ID,
            PROJECT_ID,
            graph_id="main",
            agent_id="agent-1",
            conversation_id=CONVERSATION_ID,
            after_sequence=1,
            limit=50,
        ),
        expected_method="GET",
        expected_path=f"{AGENTS}/conversations/{CONVERSATION_ID}/events",
        expected_query={"after_sequence": ["1"], "limit": ["50"]},
        response_json={
            "events": [
                {
                    "sequence": 2,
                    "turn_id": str(TURN_ID),
                    "payload": {"kind": "assistant_message", "text": "Hi there"},
                    "created_at": STAMP,
                }
            ],
            "next_sequence": 2,
            "last_sequence": 2,
        },
        assert_result=lambda r: (
            assert_eq(r.next_sequence, 2),
            assert_eq(r.events[0].payload.kind, "assistant_message"),
        ),
    ),
    RouteCase(
        name="agents.cancel_turn.default",
        call=lambda c: c.agents.cancel_turn(
            WORKSPACE_ID,
            PROJECT_ID,
            graph_id="main",
            agent_id="agent-1",
            conversation_id=CONVERSATION_ID,
        ),
        expected_method="POST",
        expected_path=f"{AGENTS}/conversations/{CONVERSATION_ID}/cancel",
        expect_empty_body=True,
        response_json=_turn_payload("cancelled"),
        assert_result=lambda r: (
            assert_eq(r.status, "cancelled"),
            assert_eq(r.terminal, True),
        ),
    ),
    RouteCase(
        name="agents.cancel_turn.explicit",
        call=lambda c: c.agents.cancel_turn(
            WORKSPACE_ID,
            PROJECT_ID,
            graph_id="main",
            agent_id="agent-1",
            conversation_id=CONVERSATION_ID,
            turn_id=TURN_ID,
        ),
        expected_method="POST",
        expected_path=f"{AGENTS}/conversations/{CONVERSATION_ID}/cancel",
        expected_json={"turn_id": str(TURN_ID)},
        response_json=_turn_payload("cancelled"),
        assert_result=lambda r: assert_eq(r.id, TURN_ID),
    ),
    RouteCase(
        name="agents.get_model",
        call=lambda c: c.agents.get_model(
            WORKSPACE_ID, PROJECT_ID, graph_id="main", agent_id="agent-1"
        ),
        expected_method="GET",
        expected_path=f"{AGENTS}/model",
        response_json={
            "source": "deployment",
            "model_name": "gpt-5",
            "base_url": "https://api.openai.com/v1",
            "key_configured": True,
        },
        assert_result=lambda r: (
            assert_eq(r.model_name, "gpt-5"),
            assert_eq(r.key_configured, True),
        ),
    ),
    # Headless renders (X-Grafy-Render description header over image/png)
    RouteCase(
        name="renders.canvas",
        call=lambda c: c.renders.canvas(
            WORKSPACE_ID,
            PROJECT_ID,
            "main",
            width=640,
            height=400,
            node_ids=["n1", "n2"],
        ),
        expected_method="GET",
        expected_path=f"{PROJECTS}/{PROJECT_ID}/graphs/main/render",
        expected_query={"width": ["640"], "height": ["400"], "node_ids": ["n1", "n2"]},
        response_content=b"\x89PNG-canvas",
        response_headers={
            "Content-Type": "image/png",
            "X-Grafy-Render": json.dumps(CANVAS_RENDER),
        },
        assert_result=lambda r: (
            assert_eq(r.png, b"\x89PNG-canvas"),
            assert_eq(r.meta.width, 640),
            assert_eq(r.meta.world_bounds.max_x, 900.0),
            assert_eq(r.meta.visible_node_ids, ("n1", "n2")),
        ),
    ),
    RouteCase(
        name="renders.view",
        call=lambda c: c.renders.view(
            WORKSPACE_ID,
            PROJECT_ID,
            "main",
            "v1",
            width=640,
            height=400,
            session_id=ROOM_EPOCH,
        ),
        expected_method="GET",
        expected_path=f"{PROJECTS}/{PROJECT_ID}/graphs/main/views/v1/render",
        expected_query={
            "width": ["640"],
            "height": ["400"],
            "session_id": [str(ROOM_EPOCH)],
        },
        response_content=b"\x89PNG-view",
        response_headers={
            "Content-Type": "image/png",
            "X-Grafy-Render": json.dumps(VIEW_RENDER),
        },
        assert_result=lambda r: (
            assert_eq(r.meta.session_id, ROOM_EPOCH),
            assert_eq(r.meta.session_revision, 3),
            assert_eq(r.meta.panes[0].pane_id, "p1"),
            assert_eq(r.meta.panes[0].rect.width, 320),
        ),
    ),
    RouteCase(
        name="renders.pane",
        call=lambda c: c.renders.pane(
            WORKSPACE_ID, PROJECT_ID, "main", "v1", "p1", session_id=ROOM_EPOCH
        ),
        expected_method="GET",
        expected_path=f"{PROJECTS}/{PROJECT_ID}/graphs/main/views/v1/panes/p1/render",
        expected_query={
            "width": ["1024"],
            "height": ["768"],
            "session_id": [str(ROOM_EPOCH)],
        },
        response_content=b"\x89PNG-pane",
        response_headers={
            "Content-Type": "image/png",
            "X-Grafy-Render": json.dumps(PANE_RENDER),
        },
        assert_result=lambda r: (
            assert_eq(r.meta.pane_id, "p1"),
            assert_eq(r.meta.title, "Table"),
            assert_eq(r.meta.session_id, ROOM_EPOCH),
            assert_eq(r.meta.summary, "12 rows"),
        ),
    ),
    RouteCase(
        name="renders.pane.label_features",
        call=lambda c: c.renders.pane(
            WORKSPACE_ID,
            PROJECT_ID,
            "main",
            "v1",
            "p1",
            label_features="index",
        ),
        expected_method="GET",
        expected_path=f"{PROJECTS}/{PROJECT_ID}/graphs/main/views/v1/panes/p1/render",
        expected_query={
            "width": ["1024"],
            "height": ["768"],
            "label_features": ["index"],
        },
        response_content=b"\x89PNG-pane",
        response_headers={
            "Content-Type": "image/png",
            "X-Grafy-Render": json.dumps(PANE_RENDER),
        },
        assert_result=lambda r: assert_eq(r.meta.pane_id, "p1"),
    ),
    # Reviews (issue #503 stage 6)
    RouteCase(
        name="reviews.list_decisions",
        call=lambda c: c.reviews.list_decisions(
            WORKSPACE_ID, PROJECT_ID, "main", "lookup", status="proposed"
        ),
        expected_method="GET",
        expected_path=f"{REVIEWS}/decisions",
        expected_query={"status": ["proposed"]},
        response_json=_decisions_payload(),
        assert_result=lambda r: (
            assert_eq(r.decisions_artifact_id, ARTIFACT_ID),
            assert_eq(r.item_keys, ("site-1",)),
            assert_eq(r.evidence_hashes["site-1"].related["c2"], "a" * 64),
            assert_eq(r.decisions[0].picked_candidate_source, "related"),
            assert_eq(r.counts.total, 7),
            assert_eq(r.counts.proposed, 1),
            assert_eq(r.decisions[0].decision_status, "proposed"),
            assert_eq(r.decisions[0].field_overrides, {"name": "Novi Dvor"}),
            assert_eq(r.decisions[0].evidence.confidence, 0.82),
            assert_eq(r.decisions[0].evidence.sources[0].region.width, 300),
            assert_eq(r.decisions[0].inspection_context.view_id, "v1"),
            assert_eq(r.decisions[0].inspection_context.panes[0].pane_id, "p1"),
        ),
    ),
    RouteCase(
        name="reviews.propose",
        call=lambda c: c.reviews.propose(
            WORKSPACE_ID,
            PROJECT_ID,
            "main",
            "lookup",
            [
                ReviewProposalItem(
                    record_key="site-1",
                    picked_candidate="c2",
                    picked_candidate_source="related",
                    note="north bank",
                    based_on_hash="a" * 64,
                    evidence=ProposalEvidence(
                        summary="Toponym on plate 12 matches the candidate.",
                        confidence=0.8,
                        sources=(
                            EvidenceSource(
                                kind="candidate",
                                label="c2",
                                candidate_id="c2",
                            ),
                        ),
                    ),
                )
            ],
            session_id=ROOM_EPOCH,
        ),
        expected_method="POST",
        expected_path=f"{REVIEWS}/proposals",
        expected_json={
            "proposals": [
                {
                    "record_key": "site-1",
                    "picked_candidate": "c2",
                    "picked_candidate_source": "related",
                    "note": "north bank",
                    "field_overrides": {},
                    "based_on_hash": "a" * 64,
                    "evidence": {
                        "summary": "Toponym on plate 12 matches the candidate.",
                        "confidence": 0.8,
                        "sources": [
                            {"kind": "candidate", "label": "c2", "candidate_id": "c2"}
                        ],
                    },
                }
            ],
            "session_id": str(ROOM_EPOCH),
        },
        response_json={
            "decisions_artifact_id": str(ARTIFACT_ID),
            "content_hash": "c" * 64,
            "proposed_keys": ["site-1"],
            "counts": REVIEW_COUNTS,
        },
        assert_result=lambda r: (
            assert_eq(r.decisions_artifact_id, ARTIFACT_ID),
            assert_eq(r.proposed_keys, ("site-1",)),
            assert_eq(r.counts.pending, 3),
        ),
    ),
    RouteCase(
        name="reviews.handback",
        call=lambda c: c.reviews.handback(
            WORKSPACE_ID,
            PROJECT_ID,
            "main",
            "lookup",
            "site-1",
            note="Two plates disagree.",
        ),
        expected_method="POST",
        expected_path=f"{REVIEWS}/decisions/handback",
        expected_json={"record_key": "site-1", "note": "Two plates disagree."},
        response_json=_handback_payload(),
        assert_result=lambda r: (
            assert_eq(r.decisions_artifact_id, ARTIFACT_ID),
            assert_eq(r.decision.decision_status, "handback"),
        ),
    ),
)


@pytest.mark.asyncio
async def test_handback_sends_a_slash_key_in_the_body(
    client: GrafyClient, transport: FakeTransport
) -> None:
    """A key with spaces and slashes addresses one record, never a path detour."""

    transport.replies.append(
        httpx.Response(200, json=_handback_payload(record_key="Site A / plan 3"))
    )

    result = await client.reviews.handback(
        WORKSPACE_ID,
        PROJECT_ID,
        "main",
        "lookup",
        "Site A / plan 3",
        note="Needs a paleographer.",
    )

    (request,) = transport.calls
    assert (
        request.url.raw_path
        == (
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}"
            "/graphs/main/reviews/lookup/decisions/handback"
        ).encode()
    )
    assert b"Site A / plan 3" in request.content
    assert result.decision.record_key == "Site A / plan 3"


def assert_eq(actual: Any, expected: Any) -> None:
    assert actual == expected


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ROUTE_CASES, ids=[case.name for case in ROUTE_CASES])
async def test_client_route_contracts(
    case: RouteCase, client: GrafyClient, transport: FakeTransport
) -> None:
    if case.response_status == 204:
        response = httpx.Response(204)
    elif case.response_content is not None:
        response = httpx.Response(
            case.response_status,
            content=case.response_content,
            headers=case.response_headers or {"content-type": "application/json"},
        )
    else:
        response = httpx.Response(case.response_status, json=case.response_json)
    transport.replies.append(response)

    result = await case.call(client)

    (request,) = transport.calls
    assert request.headers["Authorization"] == "Bearer nrt_live_secret"
    assert request.method == case.expected_method
    assert request.url.path == case.expected_path
    if case.expected_query is not None:
        assert parse_qs(request.url.query.decode()) == case.expected_query
    if case.expected_json is not None:
        assert json.loads(request.content) == case.expected_json
    elif case.expect_empty_body:
        assert request.content == b""
    if case.assert_result is not None:
        case.assert_result(result)


@pytest.mark.asyncio
async def test_review_proposal_keeps_explicit_nulls_in_a_view_session(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(
        httpx.Response(
            200,
            json={
                "decisions_artifact_id": str(ARTIFACT_ID),
                "content_hash": "c" * 64,
                "proposed_keys": ["a", "b"],
                "counts": REVIEW_COUNTS,
            },
        )
    )

    await client.reviews.propose(
        WORKSPACE_ID,
        PROJECT_ID,
        "main",
        "lookup",
        [
            ReviewProposalItem(record_key="a", field_overrides={"name": None}),
            ReviewProposalItem(
                record_key="b",
                inspection_context=InspectionContext(
                    graph_id="main",
                    view_id="v1",
                    panes=(SessionPane(pane_id="p1"),),
                ),
            ),
        ],
    )

    (request,) = transport.calls
    body = json.loads(request.content)
    first, second = body["proposals"]
    assert "inspection_context" not in first
    assert first["field_overrides"] == {"name": None}
    assert second["inspection_context"]["panes"] == [
        {
            "pane_id": "p1",
            "filters": [],
            "selection": None,
            "viewport": None,
            "candidates": None,
        }
    ]


@pytest.mark.asyncio
async def test_verify_secret_redacts_candidate_secret_on_error(
    client: GrafyClient, transport: FakeTransport, validation_problem: dict[str, object]
) -> None:
    transport.replies.append(
        httpx.Response(
            422,
            json={**validation_problem, "detail": "Rejected sk-candidate-secret"},
        )
    )

    with pytest.raises(GrafyClientError) as caught:
        await client.projects.verify_secret(
            WORKSPACE_ID,
            PROJECT_ID,
            graph_id="main",
            node_id="llm",
            secret_name="api_key",
            value=SecretStr("sk-candidate-secret"),
        )

    assert "sk-candidate-secret" not in str(caught.value)
    assert "<redacted>" in str(caught.value)


@pytest.mark.asyncio
async def test_client_guards_reject_empty_inputs_before_request(
    client: GrafyClient, transport: FakeTransport
) -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        await client.projects.verify_secret(
            WORKSPACE_ID,
            PROJECT_ID,
            graph_id="main",
            node_id="llm",
            secret_name="api_key",
            value=SecretStr(""),
        )

    with pytest.raises(ValueError, match="artifact_id"):
        await client.library.move_artifacts(
            WORKSPACE_ID,
            artifact_ids=[],
            folder_id=None,
        )

    assert transport.calls == []


@pytest.mark.asyncio
async def test_send_turn_generates_client_turn_id_when_omitted(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(httpx.Response(201, json=_turn_payload("running")))

    await client.agents.send_turn(
        WORKSPACE_ID,
        PROJECT_ID,
        graph_id="main",
        agent_id="agent-1",
        conversation_id=CONVERSATION_ID,
        text="Hi",
    )

    assert len(transport.calls) == 1
    body = json.loads(transport.calls[0].content)
    assert UUID(body["client_turn_id"]).version == 4


SOURCE_VIEW = {
    "artifact_id": str(ARTIFACT_ID),
    "source_kind": "tiff",
    "media_type": "image/tiff",
    "page": 1,
    "page_count": 3,
    "source_width": 40000,
    "source_height": 30000,
    "region": {"x": 100, "y": 200, "width": 300, "height": 400},
    "output_width": 150,
    "output_height": 200,
    "scale": 0.5,
    "georeferenced": True,
    "bounds_wgs84": [14.0, 49.0, 24.0, 55.0],
    "placement": {"affine": [2.0, 0.0, 10.0, 0.0, -2.0, 20.0], "crs": "EPSG:2180"},
}


@pytest.mark.asyncio
async def test_source_info_reads_the_pixel_space(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(
        httpx.Response(
            200,
            json={
                "source_kind": "pdf",
                "media_type": "application/pdf",
                "page": 2,
                "page_count": 5,
                "width": 1190,
                "height": 1684,
                "georeferenced": False,
                "bounds_wgs84": None,
                "max_region_pixels": 1000000,
                "max_output_edge": 1024,
            },
        )
    )

    info = await client.artifacts.source_info(WORKSPACE_ID, ARTIFACT_ID, page=2)

    (request,) = transport.calls
    assert request.method == "GET"
    assert request.url.path == (
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{ARTIFACT_ID}/source/info"
    )
    assert parse_qs(request.url.query.decode()) == {"page": ["2"]}
    assert (info.source_kind, info.page_count, info.width) == ("pdf", 5, 1190)


@pytest.mark.asyncio
@pytest.mark.parametrize("region", [False, True])
async def test_source_picture_carries_png_bytes_and_its_description(
    region: bool, client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(
        httpx.Response(
            200,
            content=b"\x89PNG-bytes",
            headers={
                "Content-Type": "image/png",
                "X-Grafy-Source-View": json.dumps(SOURCE_VIEW),
            },
        )
    )

    if region:
        image = await client.artifacts.source_region(
            WORKSPACE_ID,
            ARTIFACT_ID,
            x=100,
            y=200,
            width=300,
            height=400,
            page=1,
            max_edge=200,
        )
    else:
        image = await client.artifacts.source_view(
            WORKSPACE_ID, ARTIFACT_ID, page=1, max_edge=200
        )

    (request,) = transport.calls
    suffix = "region" if region else "view"
    assert request.url.path == (
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{ARTIFACT_ID}/source/{suffix}"
    )
    query = parse_qs(request.url.query.decode())
    assert query["page"] == ["1"] and query["max_edge"] == ["200"]
    assert (query.get("x"), query.get("width")) == (
        (["100"], ["300"]) if region else (None, None)
    )
    assert image.png == b"\x89PNG-bytes"
    assert image.view.region.width == 300
    assert image.view.placement is not None and image.view.placement.crs == "EPSG:2180"
    assert image.view.scale == 0.5


@pytest.mark.asyncio
async def test_source_picture_without_a_valid_description_is_an_error(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(
        httpx.Response(200, content=b"png", headers={"Content-Type": "image/png"})
    )

    with pytest.raises(GrafyClientError, match="without a valid description"):
        await client.artifacts.source_view(WORKSPACE_ID, ARTIFACT_ID)


@pytest.mark.asyncio
async def test_render_without_a_valid_description_is_an_error(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(
        httpx.Response(200, content=b"png", headers={"Content-Type": "image/png"})
    )

    with pytest.raises(GrafyClientError, match="without a valid description"):
        await client.renders.canvas(WORKSPACE_ID, PROJECT_ID, "main")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("label_features", "expected_query"),
    [
        pytest.param("none", None, id="none-omitted"),
        pytest.param("index", ["index"], id="index-sent"),
        pytest.param("id", ["id"], id="id-sent"),
    ],
)
async def test_render_pane_sends_label_features_only_when_not_none(
    label_features: str,
    expected_query: list[str] | None,
    client: GrafyClient,
    transport: FakeTransport,
) -> None:
    transport.replies.append(
        httpx.Response(
            200,
            content=b"\x89PNG-pane",
            headers={
                "Content-Type": "image/png",
                "X-Grafy-Render": json.dumps(PANE_RENDER),
            },
        )
    )

    await client.renders.pane(
        WORKSPACE_ID,
        PROJECT_ID,
        "main",
        "v1",
        "p1",
        label_features=label_features,  # pyright: ignore[reportArgumentType]
    )

    (request,) = transport.calls
    query = parse_qs(request.url.query.decode())
    if expected_query is None:
        assert "label_features" not in query
    else:
        assert query["label_features"] == expected_query


@pytest.mark.asyncio
async def test_render_that_is_not_a_png_is_an_error(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(
        httpx.Response(
            200,
            content=b"not a picture",
            headers={
                "Content-Type": "image/jpeg",
                "X-Grafy-Render": json.dumps(CANVAS_RENDER),
            },
        )
    )

    with pytest.raises(GrafyClientError, match="not a PNG"):
        await client.renders.canvas(WORKSPACE_ID, PROJECT_ID, "main")


@pytest.mark.asyncio
@pytest.mark.parametrize("outputs", [(), ("candidates",)], ids=["all", "named"])
async def test_live_calls_post_to_the_node_and_graph_routes(
    client: GrafyClient, transport: FakeTransport, outputs: tuple[str, ...]
) -> None:
    output = {
        "artifact_id": str(ARTIFACT_ID),
        "artifact_type": "table.data",
        "schema_version": 1,
        "content_hash": None,
    }

    base = f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}"
    inline = ToolCallArgument(
        to_port="name",
        inline=InlineToolArgument(artifact_type="scalar.text", payload={"value": "x"}),
    )

    transport.replies.extend(
        httpx.Response(
            200,
            json={
                "fingerprint": "f" * 64,
                "outputs": {"candidates": output},
                "output_fingerprints": None,
            },
        )
        for _ in range(2)
    )

    node = await client.runs.call_node(
        WORKSPACE_ID,
        PROJECT_ID,
        graph_id="lookup",
        node_id="geonames",
        arguments=[inline],
        config_overrides={"limit": 3},
        outputs=outputs,
    )
    graph = await client.runs.call_graph(
        WORKSPACE_ID,
        PROJECT_ID,
        graph_id="lookup",
        arguments=[inline],
        outputs=outputs,
    )

    node_request, graph_request = transport.calls
    assert node_request.url.path == f"{base}/graphs/lookup/nodes/geonames/call"
    assert graph_request.url.path == f"{base}/graphs/lookup/call"
    arguments = [
        {
            "to_port": "name",
            "inline": {
                "artifact_type": "scalar.text",
                "schema_version": 1,
                "payload": {"value": "x"},
            },
        }
    ]
    assert json.loads(node_request.content) == {
        "call_path": [],
        "arguments": arguments,
        "config_overrides": {"limit": 3},
        "outputs": list(outputs),
    }
    assert json.loads(graph_request.content) == {
        "arguments": arguments,
        "outputs": list(outputs),
    }
    assert node.outputs["candidates"] == graph.outputs["candidates"]


def test_a_call_argument_takes_exactly_one_source() -> None:
    with pytest.raises(ValueError, match="exactly one of value or inline"):
        _ = ToolCallArgument(to_port="name")


@pytest.mark.asyncio
async def test_view_sessions_patch_only_the_supplied_fields(
    client: GrafyClient, transport: FakeTransport
) -> None:
    base = f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}/view-sessions"
    session = f"{base}/{ROOM_EPOCH}"
    payload: dict[str, object] = {
        "session_id": str(ROOM_EPOCH),
        "graph_id": "g",
        "view_id": "v",
        "view_title": "Places",
        "revision": 1,
        "active_pane_id": "p",
        "expires_at": STAMP,
        "panes": [
            {
                "pane_id": "p",
                "filters": [],
                "selection": None,
                "viewport": None,
                "candidates": None,
            }
        ],
    }

    transport.replies.extend(
        [
            httpx.Response(201, json=payload),
            httpx.Response(200, json=payload),
            httpx.Response(200, json=payload),
            httpx.Response(204),
        ]
    )

    sessions = client.view_sessions
    opened = await sessions.open(
        WORKSPACE_ID, PROJECT_ID, graph_id="g", view_id="v", active_pane_id="p"
    )
    current = await sessions.get(WORKSPACE_ID, PROJECT_ID, opened.session_id)

    assert current == opened

    _ = await sessions.update(
        WORKSPACE_ID,
        PROJECT_ID,
        opened.session_id,
        expected_revision=opened.revision,
        panes=[PanePatch(pane_id="p", selection=None)],
    )
    await sessions.close(WORKSPACE_ID, PROJECT_ID, opened.session_id)

    seen = [
        (
            request.method,
            request.url.path,
            json.loads(request.content) if request.content else None,
        )
        for request in transport.calls
    ]
    assert seen == [
        ("POST", base, {"graph_id": "g", "view_id": "v", "active_pane_id": "p"}),
        ("GET", session, None),
        (
            "PATCH",
            session,
            {"expected_revision": 1, "panes": [{"pane_id": "p", "selection": None}]},
        ),
        ("DELETE", session, None),
    ]
