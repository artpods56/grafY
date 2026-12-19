"""Inspect and bind provider credentials for Graph nodes."""

from typing import Annotated, Any, Final, Literal
from uuid import UUID

from grafy_core.domain.credentials import (
    SharedCredentialBindingMode,
)
from pydantic import Field

from grafy_api.adapters.mcp.context import IDEMPOTENT_EDIT, READ, dump, grafy, tool


async def get_node_secrets(project_id: UUID, graph_id: str) -> dict[str, Any]:
    """Which secrets each node of a Graph needs and how each is resolved
    (Workspace credential or deployment default)."""
    async with grafy() as (client, workspace_id):
        return dump(
            await client.projects.secret_status(
                workspace_id, project_id, graph_id=graph_id
            )
        )


async def bind_node_secret(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    secret_name: str,
    mode: Annotated[
        SharedCredentialBindingMode | Literal["none"],
        Field(
            description=(
                "credential: a shared Workspace credential (give credential_id); "
                "deployment_default; none: unbind"
            )
        ),
    ],
    credential_id: UUID | None = None,
) -> dict[str, Any]:
    """Choose a Workspace credential or deployment default for a node, or unbind it."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        detail = await client.projects.set_secret_shared_binding(
            workspace_id,
            project_id,
            graph_id=graph_id,
            node_id=node_id,
            secret_name=secret_name,
            mode=mode,
            head=head,
            credential_id=credential_id,
        )
    return dump(detail)


async def verify_node_secret(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    secret_name: str,
) -> dict[str, Any]:
    """Ask the provider whether the secret the node would run with is accepted."""
    async with grafy() as (client, workspace_id):
        verification = await client.projects.verify_secret(
            workspace_id,
            project_id,
            graph_id=graph_id,
            node_id=node_id,
            secret_name=secret_name,
        )
    return dump(verification)


TOOLS: Final = (
    tool(get_node_secrets, READ, tags={"secrets"}),
    tool(bind_node_secret, IDEMPOTENT_EDIT, tags={"secrets"}),
    tool(verify_node_secret, READ, tags={"secrets"}),
)
