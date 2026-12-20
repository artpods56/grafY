"""The canvas: the edits a person makes by hand in the Workbench.

Each tool reads the live head, edits a copy of one Graph's document, and submits
the difference as the fine-grained commands the Workbench itself sends
(``grafy_client.graph_commands``): ``move_nodes`` for a drag, ``add_edge`` for a
wire, ``update_node_configuration`` for a field. Peers in the room see the same
events a collaborator's gestures produce, a concurrent edit elsewhere in the Graph
does not conflict, and every command carries the value it expects to replace, so a
stale edit is refused instead of overwriting someone else's change.

Wiring goes through ``GraphBuilder.from_document``, so a connection or a placed
artifact is checked against the node catalog (port names, shapes, artifact types,
conversions, input plugs, cycles) before anything is sent.
"""

from typing import Final

from grafy_api.adapters.mcp.context import (
    DESTRUCTIVE,
    EDIT,
    IDEMPOTENT_EDIT,
    READ,
    tool,
)

from grafy_api.adapters.mcp.tools.canvas import (
    agents,
    cards,
    connections,
    editing,
    layout,
    nodes,
    read,
)

TOOLS: Final = (
    tool(read.get_canvas, READ, tags={"canvas"}),
    tool(nodes.add_nodes, EDIT, tags={"canvas"}),
    tool(nodes.duplicate_nodes, EDIT, tags={"canvas"}),
    tool(nodes.add_call_node, EDIT, tags={"canvas"}),
    tool(layout.move_items, IDEMPOTENT_EDIT, tags={"canvas"}),
    tool(layout.resize_item, IDEMPOTENT_EDIT, tags={"canvas"}),
    tool(nodes.configure_node, IDEMPOTENT_EDIT, tags={"canvas"}),
    tool(nodes.set_type_binding, IDEMPOTENT_EDIT, tags={"canvas"}),
    tool(connections.connect, EDIT, tags={"canvas"}),
    tool(connections.update_connection, IDEMPOTENT_EDIT, tags={"canvas"}),
    tool(connections.place_artifacts, EDIT, tags={"canvas"}),
    tool(cards.add_card, EDIT, tags={"canvas"}),
    tool(cards.bind_cards, EDIT, tags={"canvas"}),
    tool(cards.add_annotation, EDIT, tags={"canvas"}),
    tool(cards.edit_annotation, IDEMPOTENT_EDIT, tags={"canvas"}),
    tool(editing.remove_items, DESTRUCTIVE, tags={"canvas"}),
    tool(layout.arrange_graph, IDEMPOTENT_EDIT, tags={"canvas"}),
    tool(agents.add_agent, EDIT, tags={"canvas", "agents"}),
    tool(agents.configure_agent, IDEMPOTENT_EDIT, tags={"canvas", "agents"}),
)
