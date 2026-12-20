"""Wire tests use independent HTTP payloads, never the API's serializers."""

import json
from uuid import UUID

import httpx
import pytest
from pydantic import ValidationError

from grafy_client import GrafyClient, wire
from grafy_client.errors import InvalidResponseError, RequestValidationError

WORKSPACE = UUID(int=4)
PROJECT = UUID(int=7)


async def test_typed_response_keeps_http_metadata_and_omission() -> None:
    def create(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        assert request.url.path == f"/v1/workspaces/{WORKSPACE}/projects"
        assert json.loads(request.content) == {"name": "First", "command_id": None}
        assert request.headers["x-request-id"] == "new-project"
        return httpx.Response(
            201,
            headers={"etag": "rev1"},
            json={
                "id": str(PROJECT),
                "name": "First",
                "created_at": "2026-03-01T10:00:00Z",
                "updated_at": "2026-03-01T10:00:00Z",
            },
        )

    async with GrafyClient(
        base_url="https://grafy.test", transport=httpx.MockTransport(create)
    ) as client:
        created = await client.endpoints.projects.create_project(
            workspace_id=WORKSPACE,
            body=wire.CreateProjectRequest(name="First", command_id=None),
            headers={"X-Request-ID": "new-project"},
        )
    assert created.data.id == PROJECT
    assert created.data.created_at.year == 2026
    assert created.data.name == "First"
    assert created.status_code == 201
    assert created.headers["etag"] == "rev1"


async def test_invalid_success_does_not_expose_private_fields() -> None:
    def invalid(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, json={"name": "private"}, headers={"X-Request-ID": "trace"}
        )

    async with GrafyClient(
        base_url="https://grafy.test", transport=httpx.MockTransport(invalid)
    ) as client:
        with pytest.raises(InvalidResponseError) as caught:
            await client.endpoints.projects.get_project(
                workspace_id=WORKSPACE, project_id=PROJECT
            )
    assert caught.value.status_code == 200
    assert caught.value.request_id == "trace"
    assert "private" not in str(caught.value)


async def test_redact_credential_input_and_validate_request_constraints() -> None:
    body = wire.CreateCredentialRequest(
        label="Office", provider_kind="demo", value="private"
    )
    assert "private" not in repr(body)
    with pytest.raises(ValidationError):
        wire.CreateProjectRequest(name="")

    def refuse(request: httpx.Request) -> httpx.Response:
        assert json.loads(request.content)["value"] == "private"
        return httpx.Response(422, json={"detail": "Rejected private"})

    async with GrafyClient(
        base_url="https://grafy.test", transport=httpx.MockTransport(refuse)
    ) as client:
        with pytest.raises(RequestValidationError) as caught:
            await client.credentials.create_shared_credential(
                workspace_id=WORKSPACE, body=body
            )
    assert caught.value.detail == "Rejected <redacted>"


async def test_segments_and_repeated_query_arguments_are_encoded_once() -> None:
    def render(request: httpx.Request) -> httpx.Response:
        assert b"/graphs/a%20b%2Fc%3F/render" in request.url.raw_path
        assert request.url.params.get_list("node_ids") == ["one", "two"]
        assert "height" not in request.url.params
        return httpx.Response(200, content=b"png")

    async with GrafyClient(
        base_url="https://grafy.test", transport=httpx.MockTransport(render)
    ) as client:
        result = await client.endpoints.renders.render_canvas(
            workspace_id=WORKSPACE,
            project_id=PROJECT,
            graph_id="a b/c?",
            node_ids=["one", "two"],
        )
        assert result.data == b"png"
        with pytest.raises(ValueError):
            await client.endpoints.renders.render_canvas(
                workspace_id=WORKSPACE, project_id=PROJECT, graph_id=".."
            )


async def test_nullable_success_and_json_lists() -> None:
    def fetch(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/active-turn"):
            return httpx.Response(200, content=b"null")
        return httpx.Response(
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
        )

    async with GrafyClient(
        base_url="https://grafy.test", transport=httpx.MockTransport(fetch)
    ) as client:
        listed = await client.endpoints.workspaces.list_workspaces()
        assert listed.data[0].id == WORKSPACE
        active = await client.endpoints.agents.get_active_agent_turn(
            workspace_id=WORKSPACE,
            project_id=PROJECT,
            graph_id="main",
            agent_id="a",
            conversation_id=UUID(int=42),
        )
        assert active.data is None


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
