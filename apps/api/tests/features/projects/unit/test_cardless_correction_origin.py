"""A corrected page reaches a step as a cardless origin (§14 R6 of the shell rebuild).

Review saves a correction as a fresh artifact, made with ``POST /artifacts`` and derived
from the reading it corrects, and hands it to the Corrections step on an origin that no
canvas card owns (``source_card_ids=None``). The document comment on ``GraphOrigin``
describes a cardless origin as a Library contribution, and the corrected artifact is not
in the Library. So this pins what the save path depends on: the room accepts such an
origin, and re-deriving the Project's instances over it neither fails nor drops it.

If this ever fails, the corrections save path must also file each corrected artifact in a
Library folder, and the Review copy has to say so (spec §17.7 K3).
"""

import asyncio
import logging
from collections.abc import Iterator
from functools import partial
from pathlib import Path
from uuid import uuid4

import pytest
from grafy_api.bootstrap.resources import get_resources
from grafy_api.bootstrap.workbench import build_workbench_components
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.domain.collaboration import (
    AddNodeCommand,
    AddOriginCommand,
    InGraphCommand,
)
from grafy_core.domain.graph_documents import GraphNode, GraphOrigin, GraphPoint
from grafy_persistence.database import create_database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig
from grafy_testkit.api.app import sdk_with_overrides
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.api.system_plugins import build_selected_system_plugin_deployment
from grafy_testkit.api.workbench import workbench_dependency_overrides
from grafy_testkit.identity import WORKSPACE_ID, create_schema
from pydantic import SecretStr

TEXT = ArtifactTypeKey("scalar.text", 1)


@pytest.fixture
def api(tmp_path: Path) -> Iterator[TestSDK]:
    database_url = f"sqlite+aiosqlite:///{tmp_path / 'api.sqlite3'}"
    asyncio.run(create_schema(database_url))
    deployment = build_selected_system_plugin_deployment()
    components = build_workbench_components(
        plugin_registry=deployment.registry,
        workspace=tmp_path / "workbench",
        unit_of_work=SqlAlchemyUnitOfWork(create_database(database_url).sessions),
    )
    with sdk_with_overrides(
        settings=Settings(
            app=AppConfig(
                workspace=tmp_path / "workbench",
                database_url=SecretStr(database_url),
            )
        ),
        overrides=workbench_dependency_overrides(components),
    ) as test_api:
        yield test_api


def test_a_cardless_origin_of_a_fresh_artifact_is_accepted_and_rederived(
    api: TestSDK, caplog: pytest.LogCaptureFixture
) -> None:
    project = api.projects.create_project(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateProjectRequest(name="Parish letters"),
    ).data
    head = api.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project.id
    ).data
    reading_response = api.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TEXT.id,
                "schema_version": TEXT.schema_version,
                "payload": {"value": "Machine readng"},
                "derived_from_artifact_id": None,
                "title": "Letter · page 1 (corrected)",
            }
        ),
    )
    assert reading_response.status_code == 201, reading_response.text
    reading_body = reading_response.data
    assert reading_body.derived_from_artifact_id is None
    reading = ArtifactRef.from_key(artifact_id=reading_body.artifact_id, key=TEXT)
    corrected_response = api.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TEXT.id,
                "schema_version": TEXT.schema_version,
                "payload": {"value": "Machine reading"},
                "derived_from_artifact_id": reading.artifact_id,
                "title": "Letter · page 1 (corrected)",
            }
        ),
    )
    assert corrected_response.status_code == 201, corrected_response.text
    corrected_body = corrected_response.data
    assert corrected_body.derived_from_artifact_id == reading.artifact_id
    corrected = ArtifactRef.from_key(artifact_id=corrected_body.artifact_id, key=TEXT)
    origin = GraphOrigin(
        id="corrections-corrected",
        to_node="corrected-pages",
        to_port="items",
        value=ArtifactRefSequence.from_key(key=TEXT, item_refs=[corrected]),
        source_card_ids=None,
    )

    expected_origin = origin.model_dump(mode="json")
    commands = (
        InGraphCommand(
            graph_id="main",
            command=AddNodeCommand(
                node=GraphNode(
                    kind="builtin",
                    id="corrected-pages",
                    operator_id="sequence.slice",
                    operator_version=1,
                    config={},
                    position=GraphPoint(x=0, y=0),
                )
            ),
        ),
        InGraphCommand(graph_id="main", command=AddOriginCommand(origin=origin)),
    )
    with caplog.at_level(logging.ERROR, logger="grafy_api.realtime.publish"):
        submitted = api.projects.submit_project_commands(
            workspace_id=WORKSPACE_ID,
            project_id=project.id,
            body=wire.SubmitProjectCommandRequest.model_validate(
                {
                    "command_id": uuid4(),
                    "room_epoch": head.room_epoch,
                    "observed_sequence": head.collaboration_sequence,
                    "commands": [
                        command.model_dump(mode="json") for command in commands
                    ],
                }
            ),
        ).data

    # The submit route re-derives instances after the batch and only logs a failure.
    assert not [
        record
        for record in caplog.records
        if "project_http_instance_publish_failed" in record.getMessage()
    ]
    assert submitted.head.collaboration_sequence == head.collaboration_sequence + 1
    current = api.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project.id
    )
    graph = next(graph for graph in current.data.document.graphs if graph.id == "main")
    [stored] = graph.document.origins
    graphs = current.response.json()["document"]["graphs"]
    main = next(g for g in graphs if g["id"] == "main")
    assert main["document"]["origins"] == [expected_origin]
    assert stored.id == origin.id
    assert stored.to_node == "corrected-pages"
    assert stored.to_port == "items"
    assert stored.source_card_ids is None
    assert isinstance(stored.value, wire.ArtifactRefSequence)
    [item] = stored.value.item_refs
    assert item.artifact_id == corrected.artifact_id
    assert item.artifact_type == TEXT.id
    assert item.schema_version == TEXT.schema_version

    # Re-deriving again, directly, raises nothing and keeps the instance readable.
    from fastapi import FastAPI

    assert isinstance(api.browser.app, FastAPI)
    runs = get_resources(api.browser.app).runs
    assert api.browser.portal is not None
    api.browser.portal.call(
        partial(runs.project_changed, workspace_id=WORKSPACE_ID, project_id=project.id)
    )
    instances = api.runs.list_graph_instances(
        workspace_id=WORKSPACE_ID, project_id=project.id, graph_id="main"
    )
    assert instances.status_code == 200, instances.text
    [instance] = instances.data.instances
    assert instance.key.node_id == "corrected-pages"
    assert instance.state == "stale"
    assert instance.error_code is None
