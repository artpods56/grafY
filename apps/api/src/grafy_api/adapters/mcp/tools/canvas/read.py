"""Read the canvas as the Workbench canvas presents it."""

from typing import Annotated, Any
from uuid import UUID

from grafy_client import CatalogPortResolver, NodeCatalog, ProjectHead
from grafy_client.graph_ports import resolve_catalog_ports
from grafy_core.domain.graph_documents import CanvasGraph, CanvasNode
from grafy_core.kernel.interface import CanvasInterfaces, InterfacePort, PortContract

from pydantic import Field

from grafy_api.adapters.mcp.context import grafy, graph_of, type_label


def placed_port(
    port: InterfacePort | PortContract, *, mapped: bool = False
) -> dict[str, Any]:
    """A port on the canvas. A generic port's type is the variable to bind."""
    contract = port.contract if isinstance(port, InterfacePort) else port
    if contract.kind == "service":
        type_name = " | ".join(
            f"{key.id}@{key.version}" for key in contract.service_contracts
        )
    elif contract.artifact_type is None:
        type_name = contract.artifact_type_variable
    else:
        type_name = type_label(contract.artifact_type)
    listed = mapped and contract.kind == "artifact"
    return {
        "name": port.name,
        "title": port.title,
        "kind": contract.kind,
        "type": type_name,
        "required": contract.required,
        "shape": "many" if listed else contract.shape.value,
        "accepted_shapes": ["many"]
        if listed
        else [shape.value for shape in contract.accepted_shapes],
        "instance_plugs": contract.instance_plugs,
        "exclusive_group": contract.exclusive_group,
    }


def _instance_ports(
    node: CanvasNode, resolver: CatalogPortResolver, mapped: bool
) -> dict[str, Any]:
    listed = resolver.listed_node(node)
    if (
        node.kind != "builtin"
        or listed is None
        or listed.dynamic_ports_config_field is None
    ):
        return {}
    ports = resolve_catalog_ports(node, listed)
    return {
        "ports": {
            "inputs": [placed_port(port) for port in ports.inputs],
            "outputs": [placed_port(port, mapped=mapped) for port in ports.outputs],
        }
    }


def _port_label(node: str, port: str, plug: str | None = None) -> str:
    return f"{node}.{port}" if plug is None else f"{node}.{port}[{plug}]"


def _graph_view(graph: CanvasGraph, interfaces: CanvasInterfaces) -> dict[str, Any]:
    issues = [
        {"node": issue.node_id, "port": issue.port, "reason": issue.reason}
        for issue in interfaces.issues(graph.id)
    ]
    return {
        "id": graph.id,
        "name": graph.name,
        "color": graph.color,
        **({"cannot_run_as_step": issues} if issues else {}),
    }


def canvas_view(
    head: ProjectHead, catalog: NodeCatalog, graph_id: str | None = None
) -> dict[str, Any]:
    """The canvas, or one Graph of it with the wires that cross its frame."""
    canvas = head.document
    resolver = CatalogPortResolver(catalog)
    interfaces = CanvasInterfaces(canvas, resolver)
    mapped = {
        edge.to_node
        for edge in canvas.edges
        if edge.enabled and edge.collection_mode == "map"
    }
    mapped.update(
        origin.to_node for origin in canvas.origins if origin.collection_mode == "map"
    )
    graphs = canvas.graphs if graph_id is None else (graph_of(canvas, graph_id),)
    nodes, cards, notes = canvas.nodes, canvas.cards, canvas.notes
    if graph_id is not None:
        members = canvas.members_of(graph_id)
        nodes, cards, notes = members.nodes, members.cards, members.notes
    shown = {node.id for node in nodes}
    shown_cards = {card.id for card in cards}
    return {
        "collaboration_sequence": head.collaboration_sequence,
        "graphs": [_graph_view(graph, interfaces) for graph in graphs],
        "nodes": [
            {
                "id": node.id,
                "graph_id": node.graph_id,
                "kind": node.kind,
                "operator": f"{node.operator_id}@{node.operator_version}",
                "x": node.position.x,
                "y": node.position.y,
                **({} if node.layout is None else {"layout": node.layout.model_dump()}),
                "config": node.config_dict(),
                **_instance_ports(node, resolver, node.id in mapped),
                **(
                    {}
                    if not node.artifact_type_bindings
                    else {
                        "bindings": {
                            binding.variable: type_label(binding.artifact_type)
                            for binding in node.artifact_type_bindings
                        }
                    }
                ),
                **(
                    {}
                    if not node.input_plugs
                    else {
                        "input_plugs": [
                            {"id": plug.id, "port": plug.port}
                            for plug in node.input_plugs
                        ]
                    }
                ),
            }
            for node in nodes
        ],
        "connections": [
            {
                "id": edge.id,
                "from": _port_label(edge.from_node, edge.from_port),
                "to": _port_label(edge.to_node, edge.to_port, edge.to_plug),
                **({} if edge.enabled else {"enabled": False}),
                **(
                    {}
                    if edge.collection_mode == "direct"
                    else {"collection_mode": edge.collection_mode}
                ),
                **(
                    {}
                    if not edge.conversion_path
                    else {
                        "conversion_path": [
                            f"{step.id}@{step.version}" for step in edge.conversion_path
                        ]
                    }
                ),
            }
            for edge in canvas.edges
            if edge.from_node in shown or edge.to_node in shown
        ],
        "placed_artifacts": [
            {
                "id": origin.id,
                "to": _port_label(origin.to_node, origin.to_port, origin.to_plug),
                "value": origin.value.model_dump(mode="json"),
                **(
                    {}
                    if origin.collection_mode == "direct"
                    else {"collection_mode": origin.collection_mode}
                ),
                **(
                    {}
                    if origin.source_card_ids is None
                    else {"from_cards": list(origin.source_card_ids)}
                ),
            }
            for origin in canvas.origins
            if origin.to_node in shown
        ],
        "cards": [
            {
                "id": card.id,
                "graph_id": card.graph_id,
                "x": card.position.x,
                "y": card.position.y,
                **(
                    {}
                    if card.source is None
                    else {"follows": _port_label(card.source.node_id, card.source.port)}
                    if card.source.kind == "output"
                    else {"artifact": card.source.artifact_ref.model_dump(mode="json")}
                ),
            }
            for card in cards
        ],
        "card_bindings": [
            {
                "id": binding.id,
                "source_card": binding.source_card_id,
                "target_card": binding.target_card_id,
                "fields": {
                    mapping.source_field: mapping.target_field
                    for mapping in binding.mappings
                },
                "effects": list(binding.effects),
            }
            for binding in canvas.bindings
            if {binding.source_card_id, binding.target_card_id} & shown_cards
        ],
        "notes": [
            {
                "id": note.id,
                "graph_id": note.graph_id,
                "x": note.position.x,
                "y": note.position.y,
                "width": note.layout.width,
                "height": note.layout.height,
                "text": note.text,
                "color": note.color,
            }
            for note in notes
        ],
    }


async def get_canvas(
    project_id: UUID,
    graph_id: Annotated[
        str | None,
        Field(
            description="Only this Graph, with the wires that cross its frame; "
            "default the whole canvas"
        ),
    ] = None,
) -> dict[str, Any]:
    """Read the Project's Graphs, nodes, wires, placed artifacts, cards and notes.
    Nodes show their position and config. Operators with instance-defined ports
    also show their resolved `ports`. Wires use `node.port` at each end.
    An item's `graph_id` is null when it stands loose. `cannot_run_as_step` says
    why no call node may run a Graph. Use these ids with other canvas tools."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
    return canvas_view(head, catalog, graph_id)
