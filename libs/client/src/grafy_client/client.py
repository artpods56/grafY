from collections.abc import Mapping
from types import TracebackType
from typing import Self

import httpx
from pydantic import SecretStr

from grafy_client._endpoints.resources import Resources
from grafy_client.agents import AgentClient
from grafy_client.artifacts import ArtifactClient
from grafy_client.discovery import CatalogClient, WorkspaceClient
from grafy_client.library import LibraryClient
from grafy_client.projects import ProjectClient
from grafy_client.renders import RendersClient
from grafy_client.reviews import ReviewsClient
from grafy_client.runs import RunClient
from grafy_client.transport import HttpTransport
from grafy_client.uploads import UploadClient
from grafy_client.view_sessions import ViewSessionClient


class GrafyClient:
    def __init__(
        self,
        *,
        base_url: str,
        token: SecretStr | None = None,
        headers: Mapping[str, str] | None = None,
        cookies: Mapping[str, str] | None = None,
        timeout: float = 30.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._transport = HttpTransport(
            base_url=base_url,
            token=token,
            headers=headers,
            cookies=cookies,
            timeout=timeout,
            transport=transport,
        )
        self.raw = self._transport.raw
        self.endpoints = Resources(self._transport)
        self.auth = self.endpoints.auth
        self.admin = self.endpoints.admin
        self.feedback = self.endpoints.feedback
        self.credentials = self.endpoints.credentials
        self.node_secrets = self.endpoints.node_secrets
        self.workspaces = WorkspaceClient(self._transport)
        self.catalog = CatalogClient(self._transport)
        self.projects = ProjectClient(self._transport)
        self.view_sessions = ViewSessionClient(self._transport)
        self.renders = RendersClient(self._transport)
        self.runs = RunClient(self._transport)
        self.uploads = UploadClient(self._transport)
        self.library = LibraryClient(self._transport)
        self.artifacts = ArtifactClient(self._transport)
        self.agents = AgentClient(self._transport)
        self.reviews = ReviewsClient(self._transport)

    def __repr__(self) -> str:
        return f"GrafyClient(base_url={self._transport.base_url!r}, token=<redacted>)"

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc_value: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        await self.close()

    async def close(self) -> None:
        await self._transport.close()
