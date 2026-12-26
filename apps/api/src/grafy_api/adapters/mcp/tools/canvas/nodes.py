"""Add, duplicate, configure, and type canvas nodes."""

from typing import Annotated, Any
from uuid import UUID

from grafy_client import GraphBuilder, graph_interface, place_new_items
from grafy_core.domain.graph_documents import (
    CanvasNode,
    GraphArtifactTypeBinding,
    GraphPoint,
)
from grafy_core.kernel.interface import InterfacePort
from grafy_core.kernel.project import (
    CALL_NODE_KIND,
    CALL_NODE_OPERATOR_VERSION,
    CanvasDocument,
)
from pydantic import Field

from grafy_api.adapters.mcp.context import grafy, graph_of, type_key, type_label
from grafy_api.adapters.mcp.tools.authoring import NodeSpec, point

from grafy_api.adapters.mcp.tools.canvas.editing import (
    commit,
    edit,
    node_or_raise,
    validate_config,
    validated,
)


async def add_nodes(
    project_id: UUID,
    nodes: Annotated[
        list[NodeSpec],
        Field(
            min_length=1,
            description=(
                "Nodes to drop on the canvas. Omit x/y to place them on free "
                "canvas; nothing that stands there moves"
            ),
        ),
    ],
    graph_id: Annotated[
        str | None,
        Field(description="Drop them into this Graph's frame; default loose"),
    ] = None,
) -> dict[str, Any]:
    """Drop catalog nodes onto the canvas, unwired, the way dragging from the node
    list does. Operator, version, config schema and type bindings are checked
    against the catalog; wire them afterwards with `connect`."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
        if graph_id is not None:
            _ = graph_of(head.document, graph_id)
        builder = GraphBuilder.from_document(catalog, head.document)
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
                graph_id=graph_id,
            )
            added.append(handle.node_id)
            if position is None:
                unplaced.append(handle.node_id)
        after = place_new_items(
            builder.build(require_complete=False), unplaced, catalog
        )
        result = await commit(client, workspace_id, project_id, head, after)
    return {**result, "node_ids": added}


async def duplicate_nodes(
    project_id: UUID,
    node_ids: Annotated[list[str], Field(min_length=1)],
    dx: float = 40.0,
    dy: float = 40.0,
) -> dict[str, Any]:
    """Copy nodes (config, size, type bindings; not their wiring), offset by
    dx/dy, the Workbench's duplicate. A copy stays in its node's Graph. Returns the new ids in the same order."""
    created: list[str] = []

    def transform(canvas: CanvasDocument) -> CanvasDocument:
        taken = {node.id for node in canvas.nodes}
        copies: list[CanvasNode] = []
        for node_id in node_ids:
            source = node_or_raise(canvas, node_id)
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
        return canvas.with_changes(nodes=(*canvas.nodes, *copies))

    result = await edit(project_id, transform)
    return {**result, "node_ids": created}


async def add_call_node(
    project_id: UUID,
    callee_graph_id: Annotated[
        str, Field(description="The Graph this node runs, like a function")
    ],
    node_id: str,
    graph_id: Annotated[
        str | None,
        Field(description="Put the node into this Graph's frame; default loose"),
    ] = None,
) -> dict[str, Any]:
    """Place a Graph of this canvas once more as one node, like calling a function.

    The ports that Graph leaves open become this node's ports: every input nothing
    in it feeds and every output nothing in it reads. `ports` in the result lists
    what wiring needs: names, titles, types, whether each is required, and shapes. A
    port with `instance_plugs` takes one plug per connection. Of the inputs that
    share an `exclusive_group`, wire at most one. Wire them by those names with
    `apply_project_commands` (an `add_edge`). Refused, with the reason, when the
    Graph cannot run as one step or would run itself."""
    call = CanvasNode(
        kind=CALL_NODE_KIND,
        id=node_id,
        operator_id=callee_graph_id,
        operator_version=CALL_NODE_OPERATOR_VERSION,
        graph_id=graph_id,
        position=GraphPoint(x=0, y=0),
    )

    def transform(canvas: CanvasDocument) -> CanvasDocument:
        _ = graph_of(canvas, callee_graph_id)
        if graph_id is not None:
            _ = graph_of(canvas, graph_id)
        return canvas.with_changes(nodes=(*canvas.nodes, call))

    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
        after = place_new_items(validated(transform, head.document), [node_id], catalog)
        result = await commit(client, workspace_id, project_id, head, after)
    # Derived after the write, so that the route has already refused a callee
    # that cannot run as one step.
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
        node = node_or_raise(head.document, node_id)
        merged = {**node.config_dict(), **config}
        for field in unset or []:
            merged.pop(field, None)
        validate_config(catalog, node, merged)
        after = head.document.replace_node(node.model_copy(update={"config": merged}))
        return await commit(client, workspace_id, project_id, head, after)


async def set_type_binding(
    project_id: UUID,
    node_id: str,
    variable: Annotated[str, Field(description="The node's type variable, e.g. T")],
    artifact_type: Annotated[
        str | None,
        Field(description="'type.id@1' to bind, or null to clear the binding"),
    ],
) -> dict[str, Any]:
    """Bind (or clear) a generic node's artifact type variable, the type picker
    on nodes such as Collect or Pick."""

    def transform(canvas: CanvasDocument) -> CanvasDocument:
        node = node_or_raise(canvas, node_id)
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
        return canvas.replace_node(
            node.model_copy(update={"artifact_type_bindings": tuple(bindings)})
        )

    return await edit(project_id, transform)
