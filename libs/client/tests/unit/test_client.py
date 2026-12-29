import asyncio
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast
from uuid import UUID

import httpx
import pytest
from grafy_client import (
    ExecutionTimeoutError,
    GrafyClient,
    GrafyClientError,
    ProjectHead,
    RunTarget,
)
from grafy_client.errors import error_body
from grafy_core.artifacts import ArtifactRef
from grafy_core.domain.collaboration import RenameProjectCommand
from grafy_core.domain.graph_documents import (
    CanvasNode,
    CanvasOrigin,
    CardSourceArtifact,
    GraphPoint,
)
from grafy_core.kernel.project import CanvasDocument
from grafy_testkit.http.transport import FakeTransport
from pydantic import SecretStr, ValidationError

WORKSPACE_ID = UUID("11111111-1111-4111-8111-111111111111")


def _catalog_payload() -> dict[str, object]:
    """A trimmed ``GET /workspaces/{id}/nodes`` body: packs, roles, service ports.

    Fields the server always sends but this test does not exercise stay out; the
    full-body parity check lives in ``test_openapi_contract.py``.
    """
    document_ocr = {"id": "ocr.document", "version": 1}
    return {
        "areas": [{"slug": "documents", "title": "Documents"}],
        "tasks": [
            {
                "slug": "read_document",
                "title": "Read text from a document",
                "description": "Turn scanned pages and PDFs into text.",
                "area": "documents",
                "operator_ids": ["ocr.read_document"],
                "engine_contracts": [document_ocr],
                "pack_slugs": ["document_ocr"],
                "includes_project_graphs": False,
                "catalog_visible": False,
                "assembly": [],
                "links": [],
            }
        ],
        "packs": [
            {
                "slug": "essentials",
                "title": "Essentials",
                "description": "Import tables, work with images, and handle sequences.",
                "always_on": True,
                "subscribed": True,
                "operator_count": 8,
                "provider_count": 0,
                "includes_project_graphs": False,
            },
            {
                "slug": "document_ocr",
                "title": "Document OCR",
                "description": "Read scanned documents and extract tables from Markdown.",
                "always_on": False,
                "subscribed": False,
                "operator_count": 2,
                "provider_count": 1,
                "includes_project_graphs": False,
            },
        ],
        "plugins": [],
        "artifact_types": [],
        "service_contracts": [
            {"id": "ocr.document", "version": 1, "title": "Document OCR"}
        ],
        "nodes": [
            {
                "operator_id": "text.input",
                "operator_version": 1,
                "plugin_slug": "text",
                "pack_slugs": ["essentials"],
                "task_slugs": ["work_with_tables"],
                "title": "Text",
                "description": "Produces text.",
                "config_schema": {},
                "input_schema": {},
                "output_schema": {},
                "inputs": [],
                "outputs": [
                    {
                        "name": "text",
                        "direction": "output",
                        "artifact_type": {
                            "id": "scalar.text",
                            "schema_version": 1,
                        },
                        "shape": "one",
                        "accepted_shapes": ["one"],
                    }
                ],
                "origin": "builtin",
                "role": "operator",
                "runnable": True,
            },
            {
                "operator_id": "ocr.read_document",
                "operator_version": 1,
                "plugin_slug": "ocr",
                "pack_slugs": ["document_ocr"],
                "task_slugs": ["read_document"],
                "title": "Read document",
                "description": "Reads a scan or PDF with the connected engine.",
                "config_schema": {},
                "input_schema": {},
                "output_schema": {},
                "inputs": [
                    {
                        "name": "document",
                        "direction": "input",
                        "artifact_type": {
                            "id": "image.raster",
                            "schema_version": 1,
                        },
                        "also_accepts": [{"id": "file.pdf", "schema_version": 1}],
                        "shape": "one",
                        "accepted_shapes": ["one"],
                    },
                    {
                        "name": "engine",
                        "direction": "input",
                        "kind": "service",
                        "service_contracts": [document_ocr],
                        "shape": "one",
                        "accepted_shapes": ["one"],
                        "agent_default": "hidden",
                    },
                ],
                "outputs": [
                    {
                        "name": "regions",
                        "direction": "output",
                        "artifact_type": {
                            "id": "image.regions",
                            "schema_version": 1,
                        },
                        "requires_service_feature": {
                            "input_port": "engine",
                            "feature": "regions",
                        },
                        "shape": "one",
                        "accepted_shapes": ["one"],
                        "required": False,
                    }
                ],
                "origin": "builtin",
                "role": "operator",
                "runnable": True,
            },
            {
                "operator_id": "reducto.ocr.provider",
                "operator_version": 1,
                "plugin_slug": "reducto",
                "pack_slugs": ["document_ocr"],
                "task_slugs": ["read_document"],
                "title": "Reducto",
                "description": "Supplies a Reducto OCR reader.",
                "config_schema": {},
                "input_schema": {},
                "output_schema": {},
                "inputs": [],
                "outputs": [
                    {
                        "name": "engine",
                        "direction": "output",
                        "kind": "service",
                        "service_contracts": [document_ocr],
                        "service_features": [
                            {"contract": document_ocr, "features": ["blocks"]}
                        ],
                        "shape": "one",
                        "accepted_shapes": ["one"],
                    }
                ],
                "secret_inputs": [
                    {
                        "name": "api_key",
                        "config_dependencies": [],
                        "provider_kind": "reducto",
                        "supports_verification": True,
                        "title": "API key",
                        "description": "Write-only bearer credential for Reducto.",
                    }
                ],
                "origin": "builtin",
                "role": "provider",
                "runnable": True,
            },
        ],
        "artifact_conversions": [
            {
                "key": {"id": "text.to_markdown", "version": 1},
                "source_artifact_type": {
                    "id": "scalar.text",
                    "schema_version": 1,
                },
                "target_artifact_type": {
                    "id": "text.markdown",
                    "schema_version": 1,
                },
                "title": "Text to Markdown",
            }
        ],
    }


@pytest.mark.parametrize(
    ("base_url", "message"),
    [
        ("ftp://grafy.test", "must use HTTP or HTTPS"),
        ("http://grafy.test", "must use HTTPS unless it targets localhost"),
        ("https://user:password@grafy.test", "must not contain user information"),
    ],
)
def test_client_rejects_unsafe_base_urls(base_url: str, message: str) -> None:
    with pytest.raises(ValueError, match=message):
        GrafyClient(
            base_url=base_url,
            token=SecretStr("nrt_live_secret"),
        )


@pytest.mark.asyncio
async def test_client_allows_plain_http_only_for_loopback_development(
    transport: FakeTransport,
) -> None:
    async with GrafyClient(
        base_url="http://127.0.0.1:8000",
        token=SecretStr("nrt_live_secret"),
        transport=transport,
    ) as client:
        assert "http://127.0.0.1:8000" in repr(client)


@pytest.mark.asyncio
async def test_catalog_uses_bearer_pat_and_returns_typed_snapshot(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(httpx.Response(200, json=_catalog_payload()))

    catalog = await client.catalog.get(WORKSPACE_ID)

    (request,) = transport.calls
    assert request.method == "GET"
    assert request.url.path == f"/v1/workspaces/{WORKSPACE_ID}/nodes"
    assert request.headers["Authorization"] == "Bearer nrt_live_secret"

    assert [(pack.slug, pack.always_on, pack.subscribed) for pack in catalog.packs] == [
        ("essentials", True, True),
        ("document_ocr", False, False),
    ]
    assert catalog.nodes[0].operator_id == "text.input"
    assert catalog.nodes[0].role == "operator"
    assert catalog.nodes[0].pack_slugs == ("essentials",)

    reader = catalog.nodes[1]
    assert reader.role == "operator"
    assert reader.pack_slugs == ("document_ocr",)
    assert reader.task_slugs == ("read_document",)
    assert catalog.tasks[0].engine_contracts[0].id == "ocr.document"
    engine = next(port for port in reader.inputs if port.name == "engine")
    assert [(key.id, key.version) for key in engine.service_contracts] == [
        ("ocr.document", 1)
    ]
    assert [
        (contract.id, contract.title) for contract in catalog.service_contracts
    ] == [("ocr.document", "Document OCR")]
    regions = next(port for port in reader.outputs if port.name == "regions")
    requirement = regions.requires_service_feature
    assert requirement is not None
    assert (requirement.input_port, requirement.feature) == ("engine", "regions")

    provider = catalog.nodes[2]
    assert provider.role == "provider"
    (supplied,) = provider.outputs[0].service_features
    assert supplied.contract.id == "ocr.document"
    assert supplied.features == ("blocks",)

    assert catalog.artifact_conversions[0].source.id == "scalar.text"
    assert catalog.artifact_conversions[0].target.id == "text.markdown"
    assert "nrt_live_secret" not in repr(client)


PROJECT_ID = UUID("22222222-2222-4222-8222-222222222222")
ROOM_EPOCH = UUID("44444444-4444-4444-8444-444444444444")
RUN_ID = UUID("55555555-5555-4555-8555-555555555555")


def _head_payload(sequence: int = 0) -> dict[str, object]:
    return {
        "project_id": str(PROJECT_ID),
        "room_epoch": str(ROOM_EPOCH),
        "collaboration_sequence": sequence,
        "checkpoint_sequence": 0,
        "checkpoint_revision": 1,
        "name": "Vision E2E",
        "updated_at": "2026-09-01T10:00:00Z",
        "document": {"schema_version": 8},
    }


def _run_payload(status: str) -> dict[str, object]:
    return {
        "id": str(RUN_ID),
        "workspace_id": str(WORKSPACE_ID),
        "project_id": str(PROJECT_ID),
        "scope_graph_id": None,
        "targets": [{"node_id": "text", "call_path": []}],
        "started_by_user_id": None,
        "started_by": None,
        "status": status,
        "created_at": "2026-09-01T10:00:00Z",
        "finished_at": None if status == "running" else "2026-09-01T10:00:01Z",
        "error": None,
        "error_code": None,
        "error_detail": None,
    }


async def test_create_artifact_returns_an_exact_typed_reference(
    client: GrafyClient, transport: FakeTransport
) -> None:
    prior = UUID(int=10)
    artifact_id = UUID(int=11)
    digest = "f" * 64

    transport.replies.append(
        httpx.Response(
            201,
            json={
                "artifact_id": str(artifact_id),
                "artifact_type": "scalar.text",
                "schema_version": 1,
                "content_hash": digest,
                "derived_from_artifact_id": str(prior),
                "created_at": "2026-09-01T10:00:00Z",
            },
        )
    )

    created = await client.artifacts.create_artifact(
        WORKSPACE_ID,
        artifact_type="scalar.text",
        payload={"value": "Revised"},
        derived_from_artifact_id=prior,
        title="Second draft",
    )

    (request,) = transport.calls
    assert request.method == "POST"
    assert request.url.path == f"/v1/workspaces/{WORKSPACE_ID}/artifacts"
    assert json.loads(request.content) == {
        "artifact_type": "scalar.text",
        "schema_version": 1,
        "payload": {"value": "Revised"},
        "derived_from_artifact_id": str(prior),
        "title": "Second draft",
    }

    assert created.artifact_id == artifact_id
    assert created.content_hash == digest
    assert created.derived_from_artifact_id == prior
    assert created.created_at == datetime(2026, 9, 1, 10, tzinfo=UTC)


@pytest.mark.asyncio
async def test_create_places_a_source_only_for_the_artifact_input(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.extend(
        [
            httpx.Response(200, json=_catalog_payload()),
            httpx.Response(
                201,
                json={
                    "id": str(PROJECT_ID),
                    "name": "Review",
                    "created_at": "2026-09-01T10:00:00Z",
                    "updated_at": "2026-09-01T10:00:00Z",
                },
            ),
        ]
    )
    table = ArtifactRef(
        artifact_id=UUID(int=1), artifact_type="table.data", schema_version=1
    )
    setting = ArtifactRef(
        artifact_id=UUID(int=2), artifact_type="scalar.text", schema_version=1
    )
    node = CanvasNode(
        kind="builtin",
        id="review",
        operator_id="table.apply_decisions",
        operator_version=1,
        position=GraphPoint(x=0, y=0),
    )
    document = CanvasDocument(
        nodes=(node,),
        origins=(
            CanvasOrigin(id="items", to_node=node.id, to_port="items", value=table),
            CanvasOrigin(
                id="setting",
                to_node=node.id,
                to_port="config.key_column",
                value=setting,
            ),
            CanvasOrigin(
                id="reviewed", to_node=node.id, to_port="decisions", value=table
            ),
            CanvasOrigin(
                id="inline",
                to_node=node.id,
                to_port="candidates",
                value=table,
                source_card_ids=(None,),
            ),
        ),
    )

    _ = await client.projects.create(WORKSPACE_ID, name="Review", document=document)
    submitted = CanvasDocument.model_validate(
        json.loads(transport.calls[-1].content)["document"]
    )

    (card,) = submitted.cards
    assert card.source == CardSourceArtifact(artifact_ref=table)
    assert submitted.origins[0].source_card_ids == (card.id,)
    assert submitted.origins[1:] == document.origins[1:]


@pytest.mark.asyncio
async def test_project_create_and_commands_use_the_project_contract(
    client: GrafyClient, transport: FakeTransport
) -> None:
    base = f"/v1/workspaces/{WORKSPACE_ID}/projects"

    def accept(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "head": _head_payload(1),
                "receipt": {
                    "command_id": body["command_id"],
                    "outcome": "accepted",
                    "accepted_sequence": 1,
                    "room_epoch": str(ROOM_EPOCH),
                    "deduplicated": False,
                },
            },
        )

    transport.replies.extend(
        [
            httpx.Response(
                201,
                json={
                    "id": str(PROJECT_ID),
                    "name": "Vision E2E",
                    "created_at": "2026-09-01T10:00:00Z",
                    "updated_at": "2026-09-01T10:00:00Z",
                },
            ),
            httpx.Response(200, json=_head_payload()),
            accept,
        ]
    )

    project = await client.projects.create(WORKSPACE_ID, name="Vision E2E")
    head = await client.projects.head(WORKSPACE_ID, project.id)
    submitted = await client.projects.submit_commands(
        WORKSPACE_ID,
        project.id,
        head=head,
        commands=[RenameProjectCommand(name="Renamed", expected_name="Vision E2E")],
    )

    create, read, submit = transport.calls
    assert create.method == "POST"
    assert create.url.path == base
    assert json.loads(create.content) == {"name": "Vision E2E"}
    assert read.method == "GET"
    assert read.url.path == f"{base}/{PROJECT_ID}/head"
    assert submit.method == "POST"
    assert submit.url.path == f"{base}/{PROJECT_ID}/commands"
    body = json.loads(submit.content)
    assert body["room_epoch"] == str(ROOM_EPOCH)
    assert body["observed_sequence"] == 0
    assert body["commands"] == [
        {
            "kind": "rename_project",
            "name": "Renamed",
            "expected_name": "Vision E2E",
        }
    ]
    assert str(submitted.receipt.command_id) == body["command_id"]

    assert project.id == PROJECT_ID
    assert submitted.head.collaboration_sequence == 1
    assert submitted.receipt.outcome == "accepted"


@pytest.mark.asyncio
async def test_empty_command_batch_is_refused_before_the_request(
    client: GrafyClient, transport: FakeTransport
) -> None:
    head = ProjectHead.model_validate(_head_payload())

    with pytest.raises(ValueError, match="must not be empty"):
        await client.projects.submit_commands(
            WORKSPACE_ID,
            PROJECT_ID,
            head=head,
            commands=[],
        )

    assert transport.calls == []


UPLOAD_ID = "77777777-7777-4777-8777-777777777777"
ARTIFACT_ID = "88888888-8888-4888-8888-888888888888"


def _upload_item() -> dict[str, object]:
    return {
        "upload_key": UPLOAD_ID,
        "filename": "scan.tif",
        "byte_size": 9,
        "artifact_id": ARTIFACT_ID,
        "artifact_type": "file.tiff@1",
    }


@pytest.mark.asyncio
async def test_upload_streams_a_file_to_the_api_target_then_completes(
    tmp_path: Path, client: GrafyClient, transport: FakeTransport
) -> None:
    source = tmp_path / "scan.tif"
    source.write_bytes(b"TIFFBYTES")
    uploads = f"/v1/workspaces/{WORKSPACE_ID}/uploads"

    transport.replies.extend(
        [
            httpx.Response(
                201,
                json={
                    "kind": "api",
                    "upload_id": UPLOAD_ID,
                    "url": f"{uploads}/{UPLOAD_ID}/content",
                    "method": "PUT",
                    "expires_at": "2026-09-01T10:15:00Z",
                    "headers": {},
                },
            ),
            httpx.Response(204),
            httpx.Response(200, json=_upload_item()),
        ]
    )

    upload = await client.uploads.upload(WORKSPACE_ID, source, chunk_bytes=4)

    assert [(request.method, request.url.path) for request in transport.calls] == [
        ("POST", uploads),
        ("PUT", f"{uploads}/{UPLOAD_ID}/content"),
        ("POST", f"{uploads}/{UPLOAD_ID}/complete"),
    ]
    for request in transport.calls:
        assert request.headers["Authorization"] == "Bearer nrt_live_secret"
    start, content, _ = transport.calls
    assert json.loads(start.content) == {
        "filename": "scan.tif",
        "byte_size": 9,
        "content_type": "image/tiff",
    }
    assert content.headers["Content-Length"] == "9"
    assert content.content == b"TIFFBYTES"
    assert upload.artifact_type == "file.tiff@1"


@pytest.mark.asyncio
async def test_upload_to_signed_storage_never_sends_the_bearer_token(
    client: GrafyClient, transport: FakeTransport
) -> None:
    signed = "https://storage.test/workbench-artifacts/objects/x?X-Amz-Signature=s"

    transport.replies.extend(
        [
            httpx.Response(
                201,
                json={
                    "kind": "storage",
                    "upload_id": UPLOAD_ID,
                    "url": signed,
                    "method": "PUT",
                    "expires_at": "2026-09-01T10:15:00Z",
                    "headers": {"If-None-Match": "*"},
                },
            ),
            httpx.Response(200),
            httpx.Response(200, json={**_upload_item(), "filename": "t.csv"}),
        ]
    )

    upload = await client.uploads.upload(WORKSPACE_ID, b"a,b\n1,2\n", filename="t.csv")

    start, put, complete = transport.calls
    assert start.url.path == f"/v1/workspaces/{WORKSPACE_ID}/uploads"
    assert put.method == "PUT"
    assert str(put.url) == signed
    assert "Authorization" not in put.headers
    assert put.headers["If-None-Match"] == "*"
    assert put.content == b"a,b\n1,2\n"
    assert (
        complete.url.path
        == f"/v1/workspaces/{WORKSPACE_ID}/uploads/{UPLOAD_ID}/complete"
    )
    assert upload.filename == "t.csv"


@pytest.mark.asyncio
async def test_a_token_resolves_its_one_workspace(
    client: GrafyClient, transport: FakeTransport
) -> None:
    workspace = {
        "id": str(WORKSPACE_ID),
        "slug": "lab",
        "name": "Lab",
        "kind": "shared",
        "role": "editor",
        "capabilities": ["view_project"],
    }

    transport.replies.append(httpx.Response(200, json=[workspace]))

    current = await client.workspaces.current()

    (request,) = transport.calls
    assert request.url.path == "/v1/workspaces"

    assert current.id == WORKSPACE_ID
    assert current.capabilities == ("view_project",)


def _head_with_graph(
    sequence: int, *, name: str, nodes: list[dict[str, object]]
) -> dict[str, object]:
    """A canvas with the Graph ``main`` around ``nodes`` and a loose step beside it."""
    loose = _text_node("loose", graph_id=None, x=900)
    return {
        **_head_payload(sequence),
        "document": {
            "schema_version": 8,
            "graphs": [{"id": "main", "name": name}],
            "nodes": [*nodes, loose],
        },
    }


def _text_node(node_id: str, *, graph_id: str | None, x: int = 0) -> dict[str, object]:
    return {
        "kind": "builtin",
        "id": node_id,
        "graph_id": graph_id,
        "operator_id": "text.input",
        "operator_version": 1,
        "config": {"text": "x"},
        "position": {"x": x, "y": 0},
    }


@pytest.mark.asyncio
async def test_upsert_graph_replaces_its_contents_and_checkpoints(
    client: GrafyClient, transport: FakeTransport
) -> None:
    base = f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}"

    def accept(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "head": after,
                "receipt": {
                    "command_id": body["command_id"],
                    "outcome": "accepted",
                    "accepted_sequence": 1,
                    "room_epoch": str(ROOM_EPOCH),
                    "deduplicated": False,
                },
            },
        )

    before = _head_with_graph(
        0, name="Main", nodes=[_text_node("old", graph_id="main")]
    )
    after = _head_with_graph(
        1, name="Renamed", nodes=[_text_node("text", graph_id="main")]
    )
    transport.replies.extend(
        [
            httpx.Response(200, json=before),
            accept,
            httpx.Response(200, json={"head": {**after, "checkpoint_sequence": 1}}),
        ]
    )

    contents = CanvasDocument(
        nodes=(
            CanvasNode(
                kind="builtin",
                id="text",
                operator_id="text.input",
                operator_version=1,
                config={"text": "x"},
                position=GraphPoint(x=0, y=0),
            ),
        )
    )

    head = await client.projects.upsert_graph(
        WORKSPACE_ID,
        PROJECT_ID,
        graph_id="main",
        contents=contents,
        name="Renamed",
    )

    read, submit, checkpoint = transport.calls
    assert read.url.path == f"{base}/head"
    assert submit.url.path == f"{base}/commands"
    assert checkpoint.url.path == f"{base}/checkpoints"
    assert json.loads(checkpoint.content)["expected_sequence"] == 1
    commands = json.loads(submit.content)["commands"]
    assert [command["kind"] for command in commands] == [
        "remove_nodes",
        "rename_graph",
        "add_node",
    ]
    assert commands[0]["node_ids"] == ["old"]
    assert commands[1] == {
        "kind": "rename_graph",
        "graph_id": "main",
        "name": "Renamed",
        "expected_name": "Main",
    }
    assert commands[2]["node"]["id"] == "text"
    assert commands[2]["node"]["graph_id"] == "main"
    assert head.checkpoint_sequence == 1


@pytest.mark.asyncio
async def test_table_query_and_geo_render_use_the_artifact_routes(
    client: GrafyClient, transport: FakeTransport
) -> None:
    artifact = f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{ARTIFACT_ID}"

    transport.replies.extend(
        [
            httpx.Response(
                200,
                json={
                    "columns": [
                        {"id": "column_2", "title": "period", "value_type": "text"}
                    ],
                    "rows": [{"column_2": {"display": "roman", "truncated": False}}],
                    "row_indices": [0],
                    "highlighted_row_indices": [],
                    "offset": 0,
                    "limit": 50,
                    "total_rows": 1,
                    "column_offset": 0,
                    "column_limit": 25,
                    "total_columns": 1,
                },
            ),
            httpx.Response(
                200,
                json={
                    "artifact_id": ARTIFACT_ID,
                    "kind": "raster_scan",
                    "basemap": "none",
                    "initial_bounds": [14.0, 49.0, 24.0, 55.0],
                    "layers": [{"id": "scan"}],
                },
            ),
        ]
    )

    page = await client.artifacts.table_query(
        WORKSPACE_ID, UUID(ARTIFACT_ID), filter_rows=[{"column_2": "roman"}]
    )
    render = await client.artifacts.geo_render(WORKSPACE_ID, UUID(ARTIFACT_ID))

    query, geo = transport.calls
    assert query.url.path == f"{artifact}/table/query"
    body = json.loads(query.content)
    assert body["filter_groups"] == [{"rows": [{"values": {"column_2": "roman"}}]}]
    assert body["highlight_groups"] == []
    assert geo.url.path == f"{artifact}/geo/render"
    assert page.row_indices == (0,)
    assert page.rows[0]["column_2"].display == "roman"
    assert render.initial_bounds == (14.0, 49.0, 24.0, 55.0)


def test_error_body_preserves_problem_extensions(
    validation_problem: dict[str, object],
) -> None:
    errors = [{"loc": ["body", "name"], "msg": "Field required"}]
    response = httpx.Response(422, json={**validation_problem, "errors": errors})

    problem = error_body(response)

    assert problem.error_id == UUID("ea463fdc-b71e-43c6-b2e1-1f93a0e91cc1")
    assert problem.detail == "Invalid request"
    assert problem.model_extra == {"errors": errors}


@pytest.mark.parametrize(
    "field", ["type", "title", "status", "detail", "instance", "code", "error_id"]
)
def test_error_body_requires_each_problem_field(
    validation_problem: dict[str, object], field: str
) -> None:
    del validation_problem[field]
    response = httpx.Response(422, json=validation_problem)

    with pytest.raises(ValidationError) as caught:
        error_body(response)

    assert caught.value.errors()[0]["loc"] == (field,)


def test_error_body_rejects_detail_only() -> None:
    response = httpx.Response(404, json={"detail": "Not found"})

    with pytest.raises(ValidationError):
        error_body(response)


def test_error_body_requires_text_detail(validation_problem: dict[str, object]) -> None:
    response = httpx.Response(422, json={**validation_problem, "detail": []})

    with pytest.raises(ValidationError, match="detail"):
        error_body(response)


@pytest.mark.asyncio
async def test_secret_verification_error_keeps_context_and_redacts_secrets(
    client: GrafyClient, transport: FakeTransport, validation_problem: dict[str, object]
) -> None:
    request_id = "33333333-3333-4333-8333-333333333333"

    transport.replies.append(
        httpx.Response(
            422,
            headers={"X-Request-ID": request_id},
            json={
                **validation_problem,
                "detail": "Provider rejected sk-test-sensitive",
            },
        )
    )

    with pytest.raises(GrafyClientError) as caught:
        await client.projects.verify_secret(
            WORKSPACE_ID,
            PROJECT_ID,
            node_id="llm",
            secret_name="api_key",
            value=SecretStr("sk-test-sensitive"),
        )

    (request,) = transport.calls
    assert request.method == "POST"
    assert request.url.path == (
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}/"
        "nodes/llm/secrets/api_key/verify"
    )
    assert json.loads(request.content) == {
        "value": "sk-test-sensitive",
    }

    error = caught.value
    assert error.operation == "verify node secret"
    assert error.status_code == 422
    assert error.request_id == request_id
    assert "<redacted>" in str(error)
    assert "sk-test-sensitive" not in str(error)
    assert "nrt_live_secret" not in str(error)
    assert "sk-test-sensitive" not in repr(error)


@pytest.mark.asyncio
async def test_run_start_wait_and_cancel(
    client: GrafyClient, transport: FakeTransport
) -> None:
    runs = f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}/runs"

    transport.replies.extend(
        [
            httpx.Response(
                201, json={**_run_payload("running"), "skipped_node_ids": ["spare"]}
            ),
            httpx.Response(200, json={**_run_payload("running"), "steps": []}),
            httpx.Response(200, json={**_run_payload("succeeded"), "steps": []}),
        ]
    )

    run = await client.runs.start(
        WORKSPACE_ID, PROJECT_ID, targets=[RunTarget(node_id="text")]
    )
    finished = await client.runs.wait(
        WORKSPACE_ID, PROJECT_ID, run.id, timeout=5, poll_interval=0
    )

    start, first_poll, second_poll = transport.calls
    assert start.method == "POST"
    assert start.url.path == runs
    assert json.loads(start.content) == {
        "graph_id": None,
        "targets": [{"node_id": "text", "call_path": []}],
    }
    for poll in (first_poll, second_poll):
        assert poll.method == "GET"
        assert poll.url.path == f"{runs}/{RUN_ID}"
    assert not run.terminal
    assert run.skipped_node_ids == ("spare",)
    assert finished.status == "succeeded"
    assert finished.terminal


@pytest.mark.asyncio
async def test_run_wait_reports_id_and_last_status_on_timeout(
    client: GrafyClient, transport: FakeTransport, monkeypatch: pytest.MonkeyPatch
) -> None:
    loop = asyncio.get_running_loop()
    start = loop.time()
    transport.replies.append(
        httpx.Response(200, json={**_run_payload("running"), "steps": []})
    )

    with monkeypatch.context() as clock:
        clock.setattr(loop, "time", lambda: start + len(transport.calls))
        with pytest.raises(ExecutionTimeoutError) as caught:
            await client.runs.wait(
                WORKSPACE_ID, PROJECT_ID, RUN_ID, timeout=1, poll_interval=0
            )

    assert str(RUN_ID) in str(caught.value)
    assert "running" in str(caught.value)


@pytest.mark.asyncio
async def test_run_cancel_and_instance_states(
    client: GrafyClient, transport: FakeTransport
) -> None:
    base = f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}"

    transport.replies.extend(
        [
            httpx.Response(200, json=_run_payload("cancelled")),
            httpx.Response(
                200,
                json={
                    "instances": [
                        {
                            "key": {
                                "project_id": str(PROJECT_ID),
                                "call_path": [],
                                "node_id": "text",
                                "map_index": None,
                            },
                            "state": "stale",
                            "fingerprint": "abc",
                            "last_result_fingerprint": None,
                            "error": None,
                            "error_code": None,
                            "error_detail": None,
                        }
                    ]
                },
            ),
        ]
    )

    cancelled = await client.runs.cancel(WORKSPACE_ID, PROJECT_ID, RUN_ID)
    states = await client.runs.instances(WORKSPACE_ID, PROJECT_ID)

    cancel, instances = transport.calls
    assert cancel.method == "POST"
    assert cancel.url.path == f"{base}/runs/{RUN_ID}/cancel"
    assert instances.url.path == f"{base}/instances"
    assert cancelled.status == "cancelled"
    assert [(state.key.node_id, state.state) for state in states] == [("text", "stale")]


async def test_failed_runs_and_instances_say_why(
    client: GrafyClient, transport: FakeTransport
) -> None:
    """MCP reads Runs and instances through these models: the codes must parse."""

    base = f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}"
    detail: dict[str, object] = {"secret_name": "api_key", "node_id": "engine"}

    transport.replies.extend(
        [
            httpx.Response(
                200,
                json={
                    **_run_payload("failed"),
                    "error": "engine could not resolve its API key",
                    "error_code": "missing_key",
                    "error_detail": {**detail, "failed_steps": 1},
                },
            ),
            httpx.Response(
                200,
                json={
                    "instances": [
                        {
                            "key": {
                                "project_id": str(PROJECT_ID),
                                "call_path": [],
                                "node_id": "text",
                                "map_index": None,
                            },
                            "state": "failed",
                            "fingerprint": "abc",
                            "last_result_fingerprint": None,
                            "error": "engine could not resolve its API key",
                            "error_code": "missing_key",
                            "error_detail": detail,
                        }
                    ]
                },
            ),
        ]
    )

    run = await client.runs.cancel(WORKSPACE_ID, PROJECT_ID, RUN_ID)
    (state,) = await client.runs.instances(WORKSPACE_ID, PROJECT_ID)

    cancel, instances = transport.calls
    assert cancel.method == "POST"
    assert cancel.url.path == f"{base}/runs/{RUN_ID}/cancel"
    assert instances.url.path == f"{base}/instances"
    assert run.error_code == "missing_key"
    assert run.error_detail == {**detail, "failed_steps": 1}
    assert state.error_code == "missing_key"
    assert state.error_detail == detail


async def test_runs_page_back_through_one_graph_and_name_their_starter(
    client: GrafyClient, transport: FakeTransport
) -> None:
    starter = UUID(int=0xA1)

    transport.replies.extend(
        httpx.Response(
            200,
            json={
                "runs": [
                    {
                        **_run_payload("succeeded"),
                        "source_names": ["Kraków 1934.tif", "Gazetteer"],
                        "started_by_user_id": str(starter),
                        "started_by": {"id": str(starter), "display_name": None},
                    }
                ]
            },
        )
        for _ in range(2)
    )

    (run,) = await client.runs.list(
        WORKSPACE_ID, PROJECT_ID, graph_id="main", before=RUN_ID
    )
    await client.runs.list(WORKSPACE_ID, PROJECT_ID)

    seen = [dict(request.url.params) for request in transport.calls]
    assert seen == [{"graph_id": "main", "before": str(RUN_ID)}, {}]
    assert run.started_by is not None
    assert run.started_by.id == starter
    assert run.started_by.display_name is None
    assert run.source_names == ("Kraków 1934.tif", "Gazetteer")


async def test_an_in_process_client_refuses_a_signed_url_it_cannot_reach() -> None:
    """A presigned storage URL is a different host: an in-process client must say so.

    `httpx.ASGITransport` delivers every request to the app it wraps, whatever host
    the URL names. Sending bytes to a signed object-storage URL that way hands them
    to the API instead of the bucket, where they fail as a confusing 404.
    """

    delivered: list[str] = []

    async def app(scope: Any, receive: Any, send: Any) -> None:
        path = cast(str, scope["path"])
        delivered.append(path)
        if path.endswith("/uploads"):
            body = json.dumps(
                {
                    "kind": "storage",
                    "upload_id": "8c9b0e56e7a74de8a1a2b3c4d5e6f701",
                    "url": (
                        "http://minio:9000/workbench-artifacts/objects/2f1e/scan.tif"
                        "?X-Amz-Signature=deadbeef"
                    ),
                    "method": "PUT",
                    "expires_at": "2026-11-18T00:05:00Z",
                    "headers": {"Content-Type": "image/tiff"},
                }
            ).encode()
        else:  # pragma: no cover - the upload must never get this far
            raise AssertionError(f"Unexpected upload request to {path}")
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [(b"content-type", b"application/json")],
            }
        )
        await send({"type": "http.response.body", "body": body})

    async with GrafyClient(
        base_url="http://127.0.0.1",
        token=SecretStr("grafy_pat_test"),
        transport=httpx.ASGITransport(app=app),
    ) as client:
        with pytest.raises(GrafyClientError) as excinfo:
            await client.uploads.upload(WORKSPACE_ID, b"tiff", filename="scan.tif")

    assert delivered == [f"/v1/workspaces/{WORKSPACE_ID}/uploads"]
    assert "minio:9000" in excinfo.value.detail
    assert "X-Amz-Signature" not in str(excinfo.value)


async def test_an_in_process_client_still_sends_bytes_to_its_own_api_route() -> None:
    """The guard must not touch a local-storage deployment, whose target is this API."""

    delivered: list[str] = []
    upload_id = "8c9b0e56e7a74de8a1a2b3c4d5e6f701"

    async def app(scope: Any, receive: Any, send: Any) -> None:
        path = cast(str, scope["path"])
        delivered.append(path)
        if path.endswith("/uploads"):
            body = json.dumps(
                {
                    "kind": "api",
                    "upload_id": upload_id,
                    "url": f"/v1/workspaces/{WORKSPACE_ID}/uploads/{upload_id}/content",
                    "method": "PUT",
                    "expires_at": "2026-11-18T00:05:00Z",
                    "headers": {},
                }
            ).encode()
        elif path.endswith("/complete"):
            body = json.dumps(
                {
                    "upload_key": f"objects/{upload_id}",
                    "filename": "scan.tif",
                    "byte_size": 4,
                    "artifact_id": str(UUID("22222222-2222-4222-8222-222222222222")),
                    "artifact_type": "file.tiff@1",
                    "notice": None,
                }
            ).encode()
        else:
            body = b"{}"
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [(b"content-type", b"application/json")],
            }
        )
        await send({"type": "http.response.body", "body": body})

    async with GrafyClient(
        base_url="http://127.0.0.1",
        token=SecretStr("grafy_pat_test"),
        transport=httpx.ASGITransport(app=app),
    ) as client:
        uploaded = await client.uploads.upload(
            WORKSPACE_ID, b"tiff", filename="scan.tif"
        )

    assert uploaded.artifact_type == "file.tiff@1"
    assert delivered == [
        f"/v1/workspaces/{WORKSPACE_ID}/uploads",
        f"/v1/workspaces/{WORKSPACE_ID}/uploads/{upload_id}/content",
        f"/v1/workspaces/{WORKSPACE_ID}/uploads/{upload_id}/complete",
    ]


async def test_project_export_and_import_client_methods(
    client: GrafyClient, transport: FakeTransport
) -> None:
    project_id = UUID("33333333-3333-4333-8333-333333333333")
    imported_id = UUID("44444444-4444-4444-8444-444444444444")
    command_id = UUID("55555555-5555-4555-8555-555555555555")

    transport.replies.extend(
        [
            httpx.Response(
                200,
                json={
                    "format": "grafy.project",
                    "format_version": 4,
                    "name": "Dev Project",
                    "document": {"schema_version": 8},
                },
            ),
            httpx.Response(
                201,
                json={
                    "project": {
                        "id": str(imported_id),
                        "name": "Prod Project",
                        "created_at": "2026-11-25T10:00:00Z",
                        "updated_at": "2026-11-25T10:00:00Z",
                    },
                    "warnings": [
                        {
                            "code": "unknown_operator",
                            "message": "Operator custom.op@1 is not installed.",
                            "graph_id": "main",
                            "node_id": "n1",
                            "operator_id": "custom.op",
                            "operator_version": 1,
                        }
                    ],
                },
            ),
        ]
    )

    exported = await client.projects.export_project(
        WORKSPACE_ID, project_id, revision=2
    )
    imported = await client.projects.import_project(
        WORKSPACE_ID,
        exported,
        name="Prod Project",
        project_id=imported_id,
        command_id=command_id,
    )

    assert exported.format == "grafy.project"
    assert exported.format_version == 4
    assert exported.name == "Dev Project"
    assert imported.project.id == imported_id
    assert imported.project.name == "Prod Project"
    assert len(imported.warnings) == 1
    assert imported.warnings[0].code == "unknown_operator"

    export_request, import_request = transport.calls
    assert export_request.method == "GET"
    assert export_request.url.raw_path.decode() == (
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}/export?revision=2"
    )
    assert import_request.method == "POST"
    assert (
        import_request.url.raw_path.decode()
        == f"/v1/workspaces/{WORKSPACE_ID}/projects/import"
    )
    body = json.loads(import_request.content)
    assert body is not None
    assert body["format"] == "grafy.project"
    assert body["name"] == "Prod Project"
    assert body["project_id"] == str(imported_id)
    assert body["command_id"] == str(command_id)
