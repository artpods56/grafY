"""Read one Graph as the Workbench canvas presents it."""

from typing import Any
from uuid import UUID

from grafy_client import ProjectHead

from grafy_api.adapters.mcp.context import grafy, graph_of, type_label


def _port_label(node: str, port: str, plug: str | None = None) -> str:
    return f"{node}.{port}" if plug is None else f"{node}.{port}[{plug}]"


def canvas_view(head: ProjectHead, graph_id: str) -> dict[str, Any]:
    graph = graph_of(head, graph_id)
    document = graph.document
    followed: dict[str, str] = {
        link.target_viewer_id: _port_label(link.source_node_id, link.source_port_name)
        for link in document.presentation.links
    }
    return {
        "graph_id": graph.id,
        "name": graph.name,
        "collaboration_sequence": head.collaboration_sequence,
        "nodes": [
            {
                "id": node.id,
                "kind": node.kind,
                "operator": f"{node.operator_id}@{node.operator_version}",
                "x": node.position.x,
                "y": node.position.y,
                **({} if node.layout is None else {"layout": node.layout.model_dump()}),
                "config": node.config_dict(),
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
            for node in document.nodes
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
            for edge in document.edges
        ],
        "placed_artifacts": [
            {
                "id": origin.id,
                "to": _port_label(origin.to_node, origin.to_port, origin.to_plug),
                "value": origin.value.model_dump(mode="json"),
                **(
                    {}
                    if origin.source_card_ids is None
                    else {"from_cards": list(origin.source_card_ids)}
                ),
            }
            for origin in document.origins
        ],
        "cards": [
            {
                "id": viewer.id,
                "x": viewer.position.x,
                "y": viewer.position.y,
                **({"follows": followed[viewer.id]} if viewer.id in followed else {}),
                **(
                    {}
                    if viewer.artifact_ref is None
                    else {"artifact": viewer.artifact_ref.model_dump(mode="json")}
                ),
            }
            for viewer in document.presentation.viewers
        ],
        "card_bindings": [
            {
                "id": binding.id,
                "source_card": binding.source_viewer_id,
                "target_card": binding.target_viewer_id,
                "fields": {
                    mapping.source_field: mapping.target_field
                    for mapping in binding.mappings
                },
                "effects": list(binding.effects),
            }
            for binding in document.presentation.bindings
        ],
        "annotations": [
            {
                "id": annotation.id,
                "kind": annotation.kind,
                "x": annotation.position.x,
                "y": annotation.position.y,
                "width": annotation.layout.width,
                "height": annotation.layout.height,
                "text": annotation.text,
                "title": annotation.title,
                "color": annotation.color,
            }
            for annotation in document.presentation.annotations
        ],
        "agents": [
            {
                "id": agent.id,
                "name": agent.name,
                "x": agent.position.x,
                "y": agent.position.y,
                "tools": [link.node_id for link in agent.tools],
            }
            for agent in document.agents
        ],
    }


async def get_canvas(project_id: UUID, graph_id: str) -> dict[str, Any]:
    """One Graph as the canvas shows it: nodes with positions and config, wires
    (`node.port` -> `node.port`), placed artifacts, cards, card bindings,
    annotations and Agents. Use the ids it lists with every other canvas tool."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
    return canvas_view(head, graph_id)
