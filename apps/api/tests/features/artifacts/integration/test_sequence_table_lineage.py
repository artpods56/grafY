"""An ordered file sequence can participate in manually joined record lineage."""

from contextlib import closing
from collections.abc import Sequence
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from grafy_api.features.collaboration.router import websocket_browser_actor
from grafy_client import wire
from grafy_testkit.api.runs import Room
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID, browser_actor_override

FILE_PNG = wire.ArtifactTypeKey(id="file.png", schema_version=1)
PNG_BYTES = b"\x89PNG\r\n\x1a\nlineage test"


def _upload_png(api: TestSDK, filename: str) -> wire.ArtifactRef:
    content = PNG_BYTES + filename.encode()
    reserved = api.uploads.create_upload(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateUploadRequest(
            filename=filename,
            byte_size=len(content),
            content_type="image/png",
        ),
    )
    assert reserved.status_code == 201, reserved.text
    target = reserved.data
    sent = api.uploads.receive_upload_content(
        workspace_id=WORKSPACE_ID,
        upload_id=target.upload_id,
        content=content,
        headers=target.headers or None,
    )
    assert sent.status_code == 204, sent.text
    completed = api.uploads.complete_upload(
        workspace_id=WORKSPACE_ID,
        upload_id=target.upload_id,
    )
    assert completed.status_code == 200, completed.text
    assert completed.data.artifact_id is not None
    saved = api.library.save_library_artifact_from_upload(
        workspace_id=WORKSPACE_ID,
        body=wire.SaveUploadedArtifactRequest(
            artifact_id=completed.data.artifact_id,
            original_filename=completed.data.filename,
        ),
    )
    assert saved.status_code == 200, saved.text
    assert saved.data.artifact.sha256 is not None
    return wire.ArtifactRef(
        artifact_id=completed.data.artifact_id,
        artifact_type=FILE_PNG.id,
        schema_version=1,
        content_hash=saved.data.artifact.sha256,
    )


def _submit(
    api: TestSDK,
    project_id: UUID,
    commands: Sequence[
        wire.AddNodeCommand | wire.AddOriginCommand | wire.AddEdgeCommand
    ],
) -> None:
    head = api.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    response = api.projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=head.data.room_epoch,
            observed_sequence=head.data.collaboration_sequence,
            commands=cast("Any", list(commands)),
        ),
    )
    assert response.status_code == 200, response.text


def _run_target(
    api: TestSDK,
    monkeypatch: pytest.MonkeyPatch,
    project_id: UUID,
    node_id: str,
) -> None:
    app = cast("FastAPI", api.browser.app)
    monkeypatch.setitem(
        app.dependency_overrides, websocket_browser_actor, browser_actor_override
    )
    room_path = f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}/room"
    with (
        api.browser.websocket_connect(
            room_path, headers={"Origin": "http://localhost:3000"}
        ) as websocket,
        closing(Room(websocket)) as room,
    ):
        room.expect("room.ready")
        started = api.runs.start_run(
            workspace_id=WORKSPACE_ID,
            project_id=project_id,
            body=wire.StartRunRequest(targets=[wire.RunTargetRequest(node_id=node_id)]),
        )
        assert started.status_code == 201, started.text
        finished = room.until("run.finished")

    assert finished["run_id"] == str(started.data.id)
    assert finished["status"] == "succeeded", finished


def test_join_links_table_rows_directly_to_ordered_scan_items(
    builtin_sdk: TestSDK,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    project = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateProjectRequest(name="Register and scans"),
    )
    assert project.status_code == 201, project.text
    project_id = project.data.id
    register = builtin_sdk.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest(
            artifact_type="table.data",
            payload={
                "columns": [{"id": "page", "title": "Page", "value_type": "integer"}],
                "rows": [
                    {"page": 3},
                    {"page": 1},
                    {"page": 3},
                    {"page": None},
                    {"page": 8},
                ],
            },
            title="Register",
        ),
    )
    assert register.status_code == 201, register.text
    scan_refs = [
        _upload_png(builtin_sdk, name) for name in ("one.png", "two.png", "three.png")
    ]
    register_ref = wire.ArtifactRef(
        artifact_id=register.data.artifact_id,
        artifact_type=register.data.artifact_type,
        schema_version=register.data.schema_version,
        content_hash=register.data.content_hash,
    )
    scan_sequence = wire.ArtifactRefSequence(
        artifact_type=FILE_PNG.id,
        schema_version=1,
        item_refs=scan_refs,
    )
    link_node = wire.CanvasNodeDraft(
        kind="builtin",
        id="page-links",
        operator_id="table.join",
        operator_version=1,
        config={
            "how": "links_only",
            "keys": [{"left": "page", "right": "position"}],
            "cardinality": "many_to_one",
        },
        position=wire.GraphPoint(x=0, y=0),
    )
    _submit(
        builtin_sdk,
        project_id,
        [
            wire.AddNodeCommand(kind="add_node", node=link_node),
            wire.AddOriginCommand(
                kind="add_origin",
                origin=wire.CanvasOrigin(
                    id="scans",
                    source_card_ids=None,
                    to_node=link_node.id,
                    to_port="scans",
                    value=scan_sequence,
                ),
            ),
            wire.AddOriginCommand(
                kind="add_origin",
                origin=wire.CanvasOrigin(
                    id="register",
                    source_card_ids=None,
                    to_node=link_node.id,
                    to_port="left",
                    value=register_ref,
                ),
            ),
        ],
    )

    _run_target(builtin_sdk, monkeypatch, project_id, link_node.id)

    link_result = builtin_sdk.runs.get_instance_result(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        node_id=link_node.id,
        call_path=[],
    )
    assert link_result.status_code == 200, link_result.text
    assert link_result.data.outputs is not None
    link_ref = link_result.data.outputs["table"]
    assert isinstance(link_ref, wire.ArtifactRef)
    graph_ids = [link_ref.artifact_id]

    forward = builtin_sdk.artifacts.resolve_artifact_lineage(
        workspace_id=WORKSPACE_ID,
        body=wire.ResolveLineageRequest(
            source_artifact_id=register_ref.artifact_id,
            items=[wire.LineageItemLocatorModel(kind="row", index=0)],
            target_artifact_ids=[ref.artifact_id for ref in scan_refs],
            graph_artifact_ids=graph_ids,
        ),
    )
    assert forward.status_code == 200, forward.text
    first_scan = forward.data.targets[str(scan_refs[0].artifact_id)]
    second_scan = forward.data.targets[str(scan_refs[1].artifact_id)]
    third_scan = forward.data.targets[str(scan_refs[2].artifact_id)]
    assert first_scan.status == "resolved"
    assert first_scan.matches == []
    assert second_scan.status == "resolved"
    assert second_scan.matches == []
    assert third_scan.status == "resolved"
    assert [(match.kind, match.index) for match in third_scan.matches] == [("item", 0)]

    unmatched = builtin_sdk.artifacts.resolve_artifact_lineage(
        workspace_id=WORKSPACE_ID,
        body=wire.ResolveLineageRequest(
            source_artifact_id=register_ref.artifact_id,
            items=[
                wire.LineageItemLocatorModel(kind="row", index=3),
                wire.LineageItemLocatorModel(kind="row", index=4),
            ],
            target_artifact_ids=[ref.artifact_id for ref in scan_refs],
            graph_artifact_ids=graph_ids,
        ),
    )
    assert unmatched.status_code == 200, unmatched.text
    unmatched_statuses = [
        unmatched.data.targets[str(ref.artifact_id)].status for ref in scan_refs
    ]
    assert unmatched_statuses == ["resolved", "resolved", "resolved"]
    assert all(
        unmatched.data.targets[str(ref.artifact_id)].matches == [] for ref in scan_refs
    )

    reverse = builtin_sdk.artifacts.resolve_artifact_lineage(
        workspace_id=WORKSPACE_ID,
        body=wire.ResolveLineageRequest(
            source_artifact_id=scan_refs[2].artifact_id,
            items=[wire.LineageItemLocatorModel(kind="item", index=0)],
            target_artifact_ids=[register_ref.artifact_id],
            graph_artifact_ids=graph_ids,
        ),
    )
    assert reverse.status_code == 200, reverse.text
    register_target = reverse.data.targets[str(register_ref.artifact_id)]
    assert register_target.status == "resolved"
    assert [(match.kind, match.index) for match in register_target.matches] == [
        ("row", 0),
        ("row", 2),
    ]


def test_sequence_table_lists_positions_and_filenames(
    builtin_sdk: TestSDK,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    project = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateProjectRequest(name="Scan index"),
    )
    assert project.status_code == 201, project.text
    project_id = project.data.id
    scan_refs = [_upload_png(builtin_sdk, name) for name in ("one.png", "two.png")]
    scan_sequence = wire.ArtifactRefSequence(
        artifact_type=FILE_PNG.id,
        schema_version=1,
        item_refs=scan_refs,
    )
    sequence_node = wire.CanvasNodeDraft(
        kind="builtin",
        id="scan-index",
        operator_id="sequence.to_table",
        operator_version=1,
        position=wire.GraphPoint(x=0, y=0),
        artifact_type_bindings=[
            wire.GraphArtifactTypeBinding(variable="T", artifact_type=FILE_PNG),
        ],
    )
    _submit(
        builtin_sdk,
        project_id,
        [
            wire.AddNodeCommand(kind="add_node", node=sequence_node),
            wire.AddOriginCommand(
                kind="add_origin",
                origin=wire.CanvasOrigin(
                    id="scans",
                    source_card_ids=None,
                    to_node=sequence_node.id,
                    to_port="items",
                    value=scan_sequence,
                ),
            ),
        ],
    )

    _run_target(builtin_sdk, monkeypatch, project_id, sequence_node.id)

    result = builtin_sdk.runs.get_instance_result(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        node_id=sequence_node.id,
        call_path=[],
    )
    assert result.status_code == 200, result.text
    assert result.data.outputs is not None
    index_ref = result.data.outputs["table"]
    assert isinstance(index_ref, wire.ArtifactRef)
    page = builtin_sdk.artifacts.get_table_artifact_page(
        workspace_id=WORKSPACE_ID,
        artifact_id=index_ref.artifact_id,
    )
    assert page.status_code == 200, page.text
    assert [column.id for column in page.data.columns] == ["position", "filename"]
    assert [row["position"].display for row in page.data.rows] == ["1", "2"]
    assert [row["filename"].display for row in page.data.rows] == [
        "one.png",
        "two.png",
    ]
