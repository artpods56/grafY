from __future__ import annotations

from typing import Mapping
from uuid import UUID

from httpx import Response
from starlette.testclient import TestClient

from grafy_api.v1.routes.node_secrets.models import (
    SharedCredentialBindingRequest,
    NodeSecretStatusResponse,
    ProjectNodeSecretsResponse,
)
from tests.support.clients._http import _expect, _parse


class NodeSecretsApi:
    """Node secrets under ``/v1/workspaces/{workspace_id}/projects``."""

    __slots__ = ("_client", "_workspace_id")

    def __init__(self, client: TestClient, workspace_id: UUID) -> None:
        self._client = client
        self._workspace_id = workspace_id

    def _base(self, project_id: UUID) -> str:
        return f"/v1/workspaces/{self._workspace_id}/projects/{project_id}"

    # -- Project-scoped secret status -----------------------------------------

    def list_secrets(
        self,
        project_id: UUID,
        *,
        graph_id: str | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> Response:
        params = {} if graph_id is None else {"graph_id": graph_id}
        return self._client.get(
            f"{self._base(project_id)}/node-secrets",
            params=params,
            headers=headers,
        )

    def list_secrets_ok(
        self,
        project_id: UUID,
        *,
        graph_id: str | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ProjectNodeSecretsResponse:
        return _parse(
            ProjectNodeSecretsResponse,
            _expect(
                self.list_secrets(project_id, graph_id=graph_id, headers=headers), 200
            ),
        )

    def set_shared_binding(
        self,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        name: str,
        payload: SharedCredentialBindingRequest,
        *,
        headers: Mapping[str, str] | None = None,
    ) -> Response:
        return self._client.put(
            f"{self._base(project_id)}/graphs/{graph_id}/nodes/{node_id}/secrets/{name}/shared-binding",
            json=payload.model_dump(mode="json"),
            headers=headers,
        )

    def set_shared_binding_ok(
        self,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        name: str,
        payload: SharedCredentialBindingRequest,
    ) -> NodeSecretStatusResponse:
        return _parse(
            NodeSecretStatusResponse,
            _expect(
                self.set_shared_binding(project_id, graph_id, node_id, name, payload),
                200,
            ),
        )
