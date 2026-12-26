"""Who am I, and what can I build with: the Workspace and its node catalog."""

from typing import Annotated, Any, Final

from fastmcp.exceptions import ToolError
from grafy_client import CatalogPort
from grafy_client.graph_builder import catalog_candidates
from pydantic import Field

from grafy_api.adapters.mcp.context import READ, dump, grafy, tool, type_label


def _port_summary(port: CatalogPort) -> str:
    accepted = (
        type_label(port.artifact_type)
        if port.artifact_type is not None
        else f"<{port.artifact_type_variable}>"
    )
    shape = port.shape.value
    optional = "" if port.required else "?"
    return f"{port.name}{optional}: {accepted} ({shape})"


async def get_workspace() -> dict[str, Any]:
    """The Workspace this token is bound to and the capabilities it holds there."""
    async with grafy() as (client, _workspace_id):
        return dump(await client.workspaces.current())


async def list_nodes(
    query: Annotated[
        str | None,
        Field(description="Case-insensitive filter on id, title, or description"),
    ] = None,
    task: Annotated[
        str | None,
        Field(description="Only the nodes of this task slug (see list_tasks)"),
    ] = None,
) -> list[dict[str, Any]]:
    """Catalog operators and their static ports. When dynamic_ports_config_field
    is present, that config field declares additional inputs and outputs per node.
    See get_canvas for the ports of a configured instance."""
    async with grafy() as (client, workspace_id):
        catalog = await client.catalog.get(workspace_id)
    needle = None if query is None else query.lower()
    listed: list[dict[str, Any]] = []
    for node in catalog.nodes:
        if not node.catalog_visible:
            continue
        if task is not None and task not in node.task_slugs:
            continue
        text = f"{node.operator_id} {node.title} {node.description}".lower()
        if needle is not None and needle not in text:
            continue
        listed.append(
            {
                "operator_id": node.operator_id,
                "operator_version": node.operator_version,
                "plugin_slug": node.plugin_slug,
                "title": node.title,
                "tasks": list(node.task_slugs),
                "description": node.description[:300],
                "inputs": [_port_summary(port) for port in node.inputs],
                "outputs": [_port_summary(port) for port in node.outputs],
                **(
                    {"dynamic_ports_config_field": node.dynamic_ports_config_field}
                    if node.dynamic_ports_config_field is not None
                    else {}
                ),
            }
        )
    return listed


async def describe_node(
    operator_id: str,
    operator_version: int | None = None,
) -> dict[str, Any]:
    """One node's full contract: config JSON Schema, ports, and conversions."""
    async with grafy() as (client, workspace_id):
        catalog = await client.catalog.get(workspace_id)
    matching = catalog_candidates(catalog, operator_id, operator_version)
    if len(matching) != 1:
        raise ToolError(
            f"Catalog has {len(matching)} matches for {operator_id!r}; "
            "pass operator_version"
        )
    node = dump(matching[0])
    node["artifact_conversions"] = [
        dump(conversion) for conversion in catalog.artifact_conversions
    ]
    return node


async def list_packs() -> list[dict[str, Any]]:
    """Node packs in this deployment and whether the Workspace subscribes to each.

    A node of an unsubscribed pack is not in `list_nodes`; subscribing is an owner
    action in the Workbench.
    """
    async with grafy() as (client, workspace_id):
        catalog = await client.catalog.get(workspace_id)
    return [dump(pack) for pack in catalog.packs]


async def list_tasks() -> list[dict[str, Any]]:
    """What a user can set out to do here, grouped by area.

    Each task names its nodes in the order a graph usually uses them, and the
    service contracts whose providers are its engines. `assembly` and `wiring`
    show one way to put the task together, ready for `author_graph`. Pass a task slug to
    `list_nodes` to see only its nodes. Tasks of unsubscribed packs are left out.
    """
    async with grafy() as (client, workspace_id):
        catalog = await client.catalog.get(workspace_id)
    titles = {area.slug: area.title for area in catalog.areas}
    return [
        {
            "slug": task.slug,
            "title": task.title,
            "area": titles.get(task.area, task.area),
            "description": task.description,
            "operator_ids": list(task.operator_ids),
            "engines": [f"{key.id}@{key.version}" for key in task.engine_contracts],
            "assembly": list(task.assembly),
            "wiring": [
                f"{link.source}.{link.source_port} -> {link.target}.{link.target_port}"
                for link in task.links
            ],
        }
        for task in catalog.tasks
        if task.catalog_visible
    ]


TOOLS: Final = (
    tool(get_workspace, READ, tags={"discovery"}),
    tool(list_nodes, READ, tags={"discovery"}),
    tool(describe_node, READ, tags={"discovery"}),
    tool(list_packs, READ, tags={"discovery"}),
    tool(list_tasks, READ, tags={"discovery"}),
)
