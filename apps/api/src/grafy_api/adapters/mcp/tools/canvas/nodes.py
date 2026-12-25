"""Add, duplicate, configure, and type canvas nodes."""

from typing import Annotated, Any
from uuid import UUID

from grafy_client import GraphBuilder, graph_interface, place_new_items
from grafy_core.domain.collaboration import AddCallNodeCommand
from grafy_core.domain.graph_documents import (
    GraphArtifactTypeBinding,
    GraphDocument,
    GraphNode,
    GraphPoint,
)
from grafy_core.kernel.interface import InterfacePort
from grafy_core.kernel.project import CALL_NODE_KIND, CALL_NODE_OPERATOR_VERSION
from pydantic import Field

from grafy_api.adapters.mcp.context import grafy, graph_of, type_key, type_label
from grafy_api.adapters.mcp.tools.authoring import NodeSpec, point

from grafy_api.adapters.mcp.tools.canvas.editing import (
    commit,
    edit,
    node_or_raise,
    replace_node,
    validate_config,
    validated,
)


async def add_nodes(
    project_id: UUID,
    graph_id: str,
    nodes: Annotated[
        list[NodeSpec],
        Field(
            min_length=1,
            description=(
                "Nodes to drop on the canvas. Omit x/y to place them on free "
                "canvas beside the existing Graph, which does not move"
            ),
        ),
    ],
) -> dict[str, Any]:
    """Drop catalog nodes onto a Graph, unwired, the way dragging from the node
    list does. Operator, version, config schema and type bindings are checked
    against the catalog; wire them afterwards with `connect`."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
        before = graph_of(head, graph_id).document
        builder = GraphBuilder.from_document(catalog, before)
        added: list[str] = []
        unplaced: list[str] = []
        for spec in nodes:
            position = point(spec.x, spec.y)
            handle = builder.add_catalog_node(
                spec.operator_id,
                spec.config,
                operator_version=spec.operator_version,
                bindings={
                    name: type_key(value) for name, value in spec.bindings.items()
                },
                position=position,
                node_id=spec.id,
            )
            added.append(handle.node_id)
            if position is None:
                unplaced.append(handle.node_id)
        after = place_new_items(
            builder.build(require_complete=False),
            unplaced,
            catalog,
            project=head.document,
        )
        result = await commit(
            client,
            workspace_id,
            project_id,
            graph_id,
            head,
            after,
        )
    return {**result, "node_ids": added}


async def duplicate_nodes(
    project_id: UUID,
    graph_id: str,
    node_ids: Annotated[list[str], Field(min_length=1)],
    dx: float = 40.0,
    dy: float = 40.0,
) -> dict[str, Any]:
    """Copy nodes (config, size, type bindings; not their wiring), offset by
    dx/dy, the Workbench's duplicate. Returns the new ids in the same order."""
    created: list[str] = []

    def transform(document: GraphDocument) -> GraphDocument:
        taken = {node.id for node in document.nodes}
        copies: list[GraphNode] = []
        for node_id in node_ids:
            source = node_or_raise(document, node_id)
            number = 2
            while f"{source.id}-copy-{number}" in taken:
                number += 1
            copy_id = f"{source.id}-copy-{number}"
            taken.add(copy_id)
            created.append(copy_id)
            copies.append(
                source.model_copy(
                    update={
                        "id": copy_id,
                        "position": GraphPoint(
                            x=source.position.x + dx, y=source.position.y + dy
                        ),
                        "input_plugs": (),
                    }
                )
            )
        return document.with_topology(nodes=(*document.nodes, *copies))

    result = await edit(project_id, graph_id, transform)
    return {**result, "node_ids": created}


async def add_call_node(
    project_id: UUID,
    graph_id: str,
    callee_graph_id: Annotated[
        str, Field(description="The sibling Graph this node runs, like a function")
    ],
    node_id: str,
    x: float | None = None,
    y: float | None = None,
) -> dict[str, Any]:
    """Place another Graph of this Project as one node, like calling a function.

    The ports that Graph leaves open become this node's ports: every input nothing
    feeds and every output nothing reads. `ports` in the result lists what wiring
    needs: names, titles, types, whether each is required, and shapes. A port with
    `instance_plugs` takes one plug per connection. Of the inputs that share an
    `exclusive_group`, wire at most one. Wire them by those names with
    `apply_project_commands` (an `add_edge` inside `in_graph`)."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
        document = graph_of(head, graph_id).document
        position = point(x, y)
        if position is None:
            call = GraphNode(
                kind=CALL_NODE_KIND,
                id=node_id,
                operator_id=callee_graph_id,
                operator_version=CALL_NODE_OPERATOR_VERSION,
                position=GraphPoint(x=0, y=0),
            )
            placed = place_new_items(
                validated(
                    lambda graph: graph.with_topology(nodes=(*graph.nodes, call)),
                    document,
                ),
                [node_id],
                catalog,
                project=head.document,
            )
            position = node_or_raise(placed, node_id).position
        result = await commit(
            client,
            workspace_id,
            project_id,
            graph_id,
            head,
            document,
            extra=[
                AddCallNodeCommand(
                    graph_id=graph_id,
                    node_id=node_id,
                    callee_graph_id=callee_graph_id,
                    position=position,
                )
            ],
        )
    # Derived after the write, so that the route has already refused a callee
    # that is missing or would call itself.
    face = graph_interface(head.document, callee_graph_id, catalog)
    ports = {
        "inputs": [_placed_port(port) for port in face.inputs],
        "outputs": [_placed_port(port) for port in face.outputs],
    }
    return {**result, "ports": ports}


def _placed_port(port: InterfacePort) -> dict[str, Any]:
    """One port of a call node. A generic port's type is the variable to bind."""
    contract = port.contract
    if contract.kind == "service":
        type_name = " | ".join(
            f"{key.id}@{key.version}" for key in contract.service_contracts
        )
    elif contract.artifact_type is None:
        type_name = contract.artifact_type_variable
    else:
        type_name = type_label(contract.artifact_type)
    return {
        "name": port.name,
        "title": port.title,
        "kind": contract.kind,
        "type": type_name,
        "required": contract.required,
        "shape": contract.shape.value,
        "accepted_shapes": [shape.value for shape in contract.accepted_shapes],
        "instance_plugs": contract.instance_plugs,
        "exclusive_group": contract.exclusive_group,
    }


async def configure_node(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    config: Annotated[
        dict[str, Any],
        Field(description="Fields to set; other fields keep their values"),
    ],
    unset: Annotated[
        list[str] | None, Field(description="Fields to clear back to their default")
    ] = None,
) -> dict[str, Any]:
    """Change a node's configuration, the fields of its side panel. The result is
    checked against the node's config schema (see describe_node) before it is
    sent; each changed field becomes one edit that fails if someone else changed
    that field first."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
        document = graph_of(head, graph_id).document
        node = node_or_raise(document, node_id)
        merged = {**node.config_dict(), **config}
        for field in unset or []:
            merged.pop(field, None)
        validate_config(catalog, node, merged)
        after = replace_node(document, node.model_copy(update={"config": merged}))
        return await commit(client, workspace_id, project_id, graph_id, head, after)


async def set_type_binding(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    variable: Annotated[str, Field(description="The node's type variable, e.g. T")],
    artifact_type: Annotated[
        str | None,
        Field(description="'type.id@1' to bind, or null to clear the binding"),
    ],
) -> dict[str, Any]:
    """Bind (or clear) a generic node's artifact type variable, the type picker
    on nodes such as Collect or Pick."""

    def transform(document: GraphDocument) -> GraphDocument:
        node = node_or_raise(document, node_id)
        bindings = [
            binding
            for binding in node.artifact_type_bindings
            if binding.variable != variable
        ]
        if artifact_type is not None:
            bindings.append(
                GraphArtifactTypeBinding(
                    variable=variable, artifact_type=type_key(artifact_type)
                )
            )
        return replace_node(
            document,
            node.model_copy(update={"artifact_type_bindings": tuple(bindings)}),
        )

    return await edit(project_id, graph_id, transform)
