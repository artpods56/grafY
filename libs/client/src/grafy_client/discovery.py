from uuid import UUID

from grafy_client.errors import GrafyClientError
from grafy_client.models import (
    CatalogPack,
    NodeCatalog,
    Workspace,
    array_items,
)
from grafy_client.transport import HttpTransport


class WorkspaceClient:
    def __init__(self, transport: HttpTransport) -> None:
        self._transport = transport

    async def list(self) -> list[Workspace]:
        """Every Workspace the credential reaches; a token reaches exactly one."""
        payload = await self._transport.request_json(
            operation="list workspaces",
            method="GET",
            path="/v1/workspaces",
        )
        return [Workspace.model_validate(item) for item in array_items(payload)]

    async def current(self) -> Workspace:
        """The one Workspace a personal access token is bound to."""
        workspaces = await self.list()
        if len(workspaces) != 1:
            raise GrafyClientError(
                operation="resolve token workspace",
                detail=(
                    f"Expected the token to reach exactly one Workspace, "
                    f"found {len(workspaces)}"
                ),
            )
        return workspaces[0]


class CatalogClient:
    def __init__(self, transport: HttpTransport) -> None:
        self._transport = transport

    async def get(self, workspace_id: UUID) -> NodeCatalog:
        payload = await self._transport.request_json(
            operation="get workspace node catalog",
            method="GET",
            path=f"/v1/workspaces/{workspace_id}/nodes",
        )
        return NodeCatalog.model_validate(payload)

    async def packs(self, workspace_id: UUID) -> list[CatalogPack]:
        payload = await self._transport.request_json(
            operation="list workspace catalog packs",
            method="GET",
            path=f"/v1/workspaces/{workspace_id}/packs",
        )
        return [CatalogPack.model_validate(item) for item in array_items(payload)]
