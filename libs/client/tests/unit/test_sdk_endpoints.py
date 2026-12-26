"""Wire tests use independent HTTP payloads, never the API's serializers."""

import json
from uuid import UUID

import httpx
import pytest
from grafy_client import GrafyClient, wire
from grafy_client.errors import InvalidResponseError, RequestValidationError
from grafy_testkit.http.transport import FakeTransport
from pydantic import ValidationError

WORKSPACE = UUID(int=4)
PROJECT = UUID(int=7)


async def test_typed_response_keeps_http_metadata_and_omission(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(
        httpx.Response(
            201,
            headers={"etag": "rev1"},
            json={
                "id": str(PROJECT),
                "name": "First",
                "created_at": "2026-03-01T10:00:00Z",
                "updated_at": "2026-03-01T10:00:00Z",
            },
        )
    )

    created = await client.endpoints.projects.create_project(
        workspace_id=WORKSPACE,
        body=wire.CreateProjectRequest(name="First", command_id=None),
        headers={"X-Request-ID": "new-project"},
    )

    (request,) = transport.calls
    assert request.method == "POST"
    assert request.url.path == f"/v1/workspaces/{WORKSPACE}/projects"
    assert json.loads(request.content) == {"name": "First", "command_id": None}
    assert request.headers["x-request-id"] == "new-project"

    assert created.data.id == PROJECT
    assert created.data.created_at.year == 2026
    assert created.data.name == "First"
    assert created.status_code == 201
    assert created.headers["etag"] == "rev1"


async def test_invalid_success_does_not_expose_private_fields(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(
        httpx.Response(200, json={"name": "private"}, headers={"X-Request-ID": "trace"})
    )

    with pytest.raises(InvalidResponseError) as caught:
        await client.endpoints.projects.get_project(
            workspace_id=WORKSPACE, project_id=PROJECT
        )

    assert caught.value.status_code == 200
    assert caught.value.request_id == "trace"
    assert "private" not in str(caught.value)


async def test_redact_credential_input_and_validate_request_constraints(
    client: GrafyClient, transport: FakeTransport, validation_problem: dict[str, object]
) -> None:
    body = wire.CreateCredentialRequest(
        label="Office", provider_kind="demo", value="private"
    )
    assert "private" not in repr(body)
    with pytest.raises(ValidationError):
        wire.CreateProjectRequest(name="")

    transport.replies.append(
        httpx.Response(422, json={**validation_problem, "detail": "Rejected private"})
    )

    with pytest.raises(RequestValidationError) as caught:
        await client.credentials.create_shared_credential(
            workspace_id=WORKSPACE, body=body
        )

    (request,) = transport.calls
    assert json.loads(request.content)["value"] == "private"

    assert caught.value.detail == "Rejected <redacted>"


async def test_segments_and_repeated_query_arguments_are_encoded_once(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.extend(httpx.Response(200, content=b"png") for _ in range(2))

    view = await client.endpoints.renders.render_view(
        workspace_id=WORKSPACE, project_id=PROJECT, view_id="a b/c?"
    )
    canvas = await client.endpoints.renders.render_canvas(
        workspace_id=WORKSPACE, project_id=PROJECT, node_ids=["one", "two"]
    )

    view_request, canvas_request = transport.calls
    assert b"/views/a%20b%2Fc%3F/render" in view_request.url.raw_path
    assert canvas_request.url.params.get_list("node_ids") == ["one", "two"]
    assert "height" not in canvas_request.url.params
    assert (view.data, canvas.data) == (b"png", b"png")

    with pytest.raises(ValueError):
        await client.endpoints.renders.render_view(
            workspace_id=WORKSPACE, project_id=PROJECT, view_id=".."
        )

    assert len(transport.calls) == 2


async def test_json_lists_are_parsed(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.extend(
        [
            httpx.Response(
                200,
                json=[
                    {
                        "id": str(WORKSPACE),
                        "slug": "home",
                        "name": "Home",
                        "kind": "shared",
                        "role": "editor",
                        "capabilities": [],
                    }
                ],
            ),
        ]
    )

    listed = await client.endpoints.workspaces.list_workspaces()

    assert listed.data[0].id == WORKSPACE


def test_server_defaults_are_optional_but_cannot_be_sent_as_null() -> None:
    omitted = wire.ArtifactRefSequence.model_fields["sequence_id"]
    assert not omitted.is_required()
    invalid = {"sequence_id": None}
    with pytest.raises(ValidationError) as caught:
        wire.ArtifactRefSequence.model_validate(invalid)
    assert ("sequence_id",) in [error["loc"] for error in caught.value.errors()]


def test_signed_upload_credentials_are_not_in_response_reprs() -> None:
    target = wire.StorageUploadTargetResponse.model_validate(
        {
            "url": "https://bucket.test/file?signature=private",
            "method": "PUT",
            "headers": {"X-Storage-Key": "private"},
            "upload_id": "an-upload",
            "expires_at": "2026-03-01T10:00:00Z",
        }
    )
    assert "private" not in repr(target)
    assert target.url.endswith("signature=private")


async def test_python_apply_exposes_redacted_diagnostics_without_replaying(
    client: GrafyClient, transport: FakeTransport, validation_problem: dict[str, object]
) -> None:
    transport.replies.append(
        httpx.Response(
            422,
            json={
                **validation_problem,
                "code": "python.invalid_python_code",
                "diagnostics": [
                    {
                        "code": "unsupported_annotation",
                        "message": "Unsupported nrt_live_secret",
                        "line": 1,
                        "column": 12,
                    }
                ],
            },
        )
    )
    body = wire.PythonApplyRequest(
        code="def run(x: Unknown) -> str: return x",
        renames=wire.PythonPortRenames(inputs={"text": "x"}),
    )

    with pytest.raises(RequestValidationError) as caught:
        await client.endpoints.catalog.apply_python_code(
            workspace_id=WORKSPACE, project_id=PROJECT, node_id="script", body=body
        )

    (request,) = transport.calls
    assert (
        request.url.path
        == f"/v1/workspaces/{WORKSPACE}/projects/{PROJECT}/nodes/script/python/apply"
    )
    assert json.loads(request.content) == {
        "code": body.code,
        "renames": {"inputs": {"text": "x"}},
    }
    problem = caught.value.problem
    assert problem is not None
    assert problem.code == "python.invalid_python_code"
    (diagnostic,) = problem.diagnostics
    assert diagnostic.code == "unsupported_annotation"
    assert diagnostic.message == "Unsupported <redacted>"
    assert (diagnostic.line, diagnostic.column) == (1, 12)
