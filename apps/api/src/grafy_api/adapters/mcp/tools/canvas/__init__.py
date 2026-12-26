"""The canvas: the edits a person makes by hand in the Workbench.

Most edits read the live head, edit a copy of the canvas, and submit
the difference as the fine-grained commands the Workbench itself sends
(``grafy_client.canvas_commands``): ``move_nodes`` for a drag, ``add_edge`` for a
wire, ``update_node_configuration`` for a field. Peers in the room see the same
events a collaborator's gestures produce, a concurrent edit elsewhere on the canvas
does not conflict, and every command carries the value it expects to replace, so a
stale edit is refused instead of overwriting someone else's change.

Python edits use the dedicated REST routes, which derive the ports and commit
the source and all reference rewrites against one exact head.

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
    cards,
    connections,
    editing,
    graphs,
    layout,
    nodes,
    python_nodes,
    read,
)

TOOLS: Final = (
    tool(read.get_canvas, READ, tags={"canvas"}),
    tool(graphs.create_graph, EDIT, tags={"canvas", "graphs"}),
    tool(graphs.rename_graph, IDEMPOTENT_EDIT, tags={"canvas", "graphs"}),
    tool(graphs.assign_to_graph, IDEMPOTENT_EDIT, tags={"canvas", "graphs"}),
    tool(graphs.dissolve_graph, DESTRUCTIVE, tags={"canvas", "graphs"}),
    tool(graphs.remove_graph, DESTRUCTIVE, tags={"canvas", "graphs"}),
    tool(nodes.add_nodes, EDIT, tags={"canvas"}),
    tool(nodes.duplicate_nodes, EDIT, tags={"canvas"}),
    tool(nodes.add_call_node, EDIT, tags={"canvas"}),
    tool(layout.move_items, IDEMPOTENT_EDIT, tags={"canvas"}),
    tool(layout.resize_item, IDEMPOTENT_EDIT, tags={"canvas"}),
    tool(nodes.configure_node, IDEMPOTENT_EDIT, tags={"canvas"}),
    tool(python_nodes.preview_python_node, READ, tags={"canvas", "python"}),
    tool(python_nodes.update_python_node, EDIT, tags={"canvas", "python"}),
    tool(python_nodes.add_python_input, EDIT, tags={"canvas", "python"}),
    tool(python_nodes.rename_python_port, EDIT, tags={"canvas", "python"}),
    tool(nodes.set_type_binding, IDEMPOTENT_EDIT, tags={"canvas"}),
    tool(connections.connect, EDIT, tags={"canvas"}),
    tool(connections.update_connection, IDEMPOTENT_EDIT, tags={"canvas"}),
    tool(connections.place_artifacts, EDIT, tags={"canvas"}),
    tool(cards.add_card, EDIT, tags={"canvas"}),
    tool(cards.bind_cards, EDIT, tags={"canvas"}),
    tool(cards.add_note, EDIT, tags={"canvas"}),
    tool(cards.edit_note, IDEMPOTENT_EDIT, tags={"canvas"}),
    tool(editing.remove_items, DESTRUCTIVE, tags={"canvas"}),
    tool(layout.arrange_canvas, IDEMPOTENT_EDIT, tags={"canvas"}),
)
