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
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from grafy_api.bootstrap.resources import get_resources
from grafy_api.bootstrap.workbench import build_workbench_components
from grafy_api.features.projects.document_schemas import SubmitProjectCommandRequest
from grafy_api.features.projects.schemas import CreateProjectRequest
from grafy_api.shared.settings import Settings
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
from grafy_testkit.api.app import client_with_overrides
from grafy_testkit.api.clients import GrafyApi
from grafy_testkit.api.system_plugins import build_selected_system_plugin_deployment
from grafy_testkit.api.workbench import workbench_dependency_overrides
from grafy_testkit.identity import WORKSPACE_ID, create_schema
from pydantic import SecretStr

TEXT = ArtifactTypeKey("scalar.text", 1)


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    database_url = f"sqlite+aiosqlite:///{tmp_path / 'api.sqlite3'}"
    asyncio.run(create_schema(database_url))
    deployment = build_selected_system_plugin_deployment()
    components = build_workbench_components(
        plugin_registry=deployment.registry,
        workspace=tmp_path / "workbench",
        unit_of_work=SqlAlchemyUnitOfWork(create_database(database_url).sessions),
    )
    with client_with_overrides(
        settings=Settings(
            app=AppConfig(
                workspace=tmp_path / "workbench",
                database_url=SecretStr(database_url),
            )
        ),
        overrides=workbench_dependency_overrides(components),
    ) as test_client:
        yield test_client


def _create_text(
    client: TestClient, value: str, *, derived_from: UUID | None = None
) -> ArtifactRef:
    response = client.post(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts",
        json={
            "artifact_type": TEXT.id,
            "schema_version": TEXT.schema_version,
            "payload": {"value": value},
            "derived_from_artifact_id": (
                None if derived_from is None else str(derived_from)
            ),
            "title": "Letter · page 1 (corrected)",
        },
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["derived_from_artifact_id"] == (
        None if derived_from is None else str(derived_from)
    )
    return ArtifactRef.from_key(artifact_id=UUID(body["artifact_id"]), key=TEXT)


def test_a_cardless_origin_of_a_fresh_artifact_is_accepted_and_rederived(
    client: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    api = GrafyApi(client)
    projects = api.workspace(WORKSPACE_ID).projects
    project = projects.create_ok(CreateProjectRequest(name="Parish letters"))
    head = projects.get_head_ok(project.id)
    reading = _create_text(client, "Machine readng")
    corrected = _create_text(
        client, "Machine reading", derived_from=reading.artifact_id
    )
    origin = GraphOrigin(
        id="corrections-corrected",
        to_node="corrected-pages",
        to_port="items",
        value=ArtifactRefSequence.from_key(key=TEXT, item_refs=[corrected]),
        source_card_ids=None,
    )

    with caplog.at_level(logging.ERROR, logger="grafy_api.realtime.publish"):
        submitted = projects.submit_commands_ok(
            project.id,
            SubmitProjectCommandRequest(
                command_id=uuid4(),
                room_epoch=head.room_epoch,
                observed_sequence=head.collaboration_sequence,
                commands=(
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
                    InGraphCommand(
                        graph_id="main", command=AddOriginCommand(origin=origin)
                    ),
                ),
            ),
        )

    # The submit route re-derives instances after the batch and only logs a failure.
    assert not [
        record
        for record in caplog.records
        if "project_http_instance_publish_failed" in record.getMessage()
    ]
    assert submitted.head.collaboration_sequence == head.collaboration_sequence + 1
    graph = projects.get_head_ok(project.id).document.get_graph("main")
    assert graph.document.origins == (origin,)

    # Re-deriving again, directly, raises nothing and keeps the instance readable.
    from fastapi import FastAPI

    assert isinstance(client.app, FastAPI)
    runs = get_resources(client.app).runs
    assert client.portal is not None
    client.portal.call(
        partial(runs.project_changed, workspace_id=WORKSPACE_ID, project_id=project.id)
    )
    instances = client.get(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{project.id}/graphs/main/instances"
    )
    assert instances.status_code == 200, instances.text
    [instance] = instances.json()["instances"]
    assert instance["key"]["node_id"] == "corrected-pages"
    assert instance["state"] == "stale"
    assert instance["error_code"] is None
