"""An ordered file sequence can participate in manually joined record lineage."""

from contextlib import closing
from typing import cast
from uuid import uuid4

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
    reserved = api.uploads.create_upload(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateUploadRequest(
            filename=filename,
            byte_size=len(PNG_BYTES),
            content_type="image/png",
        ),
    )
    assert reserved.status_code == 201, reserved.text
    target = reserved.data
    sent = api.uploads.receive_upload_content(
        workspace_id=WORKSPACE_ID,
        upload_id=target.upload_id,
        content=PNG_BYTES,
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


def test_manual_join_links_table_rows_to_ordered_scan_items(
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
                "rows": [{"page": 2}, {"page": 1}, {"page": 2}, {"page": None}],
            },
            title="Register",
        ),
    )
    assert register.status_code == 201, register.text
    scan_refs = [_upload_png(builtin_sdk, name) for name in ("one.png", "two.png")]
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
        position=wire.GraphPoint(x=400, y=0),
    )
    head = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    response = builtin_sdk.projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=head.data.room_epoch,
            observed_sequence=head.data.collaboration_sequence,
            commands=[
                wire.AddNodeCommand(kind="add_node", node=sequence_node),
                wire.AddNodeCommand(kind="add_node", node=link_node),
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
                wire.AddEdgeCommand(
                    kind="add_edge",
                    edge=wire.CanvasEdge(
                        id="index-to-links",
                        from_node=sequence_node.id,
                        from_port="table",
                        to_node=link_node.id,
                        to_port="right",
                    ),
                ),
            ],
        ),
    )
    assert response.status_code == 200, response.text

    app = cast("FastAPI", builtin_sdk.browser.app)
    monkeypatch.setitem(
        app.dependency_overrides, websocket_browser_actor, browser_actor_override
    )
    room_path = f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}/room"
    with (
        builtin_sdk.browser.websocket_connect(
            room_path, headers={"Origin": "http://localhost:3000"}
        ) as websocket,
        closing(Room(websocket)) as room,
    ):
        room.expect("room.ready")
        started = builtin_sdk.runs.start_run(
            workspace_id=WORKSPACE_ID,
            project_id=project_id,
            body=wire.StartRunRequest(
                targets=[wire.RunTargetRequest(node_id=link_node.id)]
            ),
        )
        assert started.status_code == 201, started.text
        finished = room.until("run.finished")

    assert finished["run_id"] == str(started.data.id)
    assert finished["status"] == "succeeded", finished
    index_result = builtin_sdk.runs.get_instance_result(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        node_id=sequence_node.id,
        call_path=[],
    )
    assert index_result.status_code == 200, index_result.text
    assert index_result.data.outputs is not None
    index_ref = index_result.data.outputs["table"]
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
    graph_ids = [index_ref.artifact_id, link_ref.artifact_id]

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
    assert first_scan.status == "resolved"
    assert first_scan.matches == []
    assert second_scan.status == "resolved"
    assert [(match.kind, match.index) for match in second_scan.matches] == [("item", 0)]

    unmatched = builtin_sdk.artifacts.resolve_artifact_lineage(
        workspace_id=WORKSPACE_ID,
        body=wire.ResolveLineageRequest(
            source_artifact_id=register_ref.artifact_id,
            items=[wire.LineageItemLocatorModel(kind="row", index=3)],
            target_artifact_ids=[ref.artifact_id for ref in scan_refs],
            graph_artifact_ids=graph_ids,
        ),
    )
    assert unmatched.status_code == 200, unmatched.text
    for ref in scan_refs:
        target = unmatched.data.targets[str(ref.artifact_id)]
        assert target.status == "resolved"
        assert target.matches == []

    reverse = builtin_sdk.artifacts.resolve_artifact_lineage(
        workspace_id=WORKSPACE_ID,
        body=wire.ResolveLineageRequest(
            source_artifact_id=scan_refs[1].artifact_id,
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
