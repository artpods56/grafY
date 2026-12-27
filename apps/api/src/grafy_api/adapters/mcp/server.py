"""The Grafy MCP server: a FastMCP server whose tools act as the caller through REST.

Every tool is a thin call through ``grafy_client`` into this API's own routes, in
process over ASGI, with the caller's bearer token (``grafy_api.adapters.mcp.context``). That
is the whole security model: the route that serves a call computes role ∩ PAT
scope ∩ capability, reads the Project under the token's Workspace, applies a
command batch against the live head and publishes it to the room, exactly as it
does for any other client. A tool cannot reach a service the REST surface does not
expose, and a missing capability is the route's 403, relayed.

The tool set follows what a person can do in the Workbench: find and file
Projects, edit a canvas gesture by gesture, run, read results, keep them in the
Library, and manage node secrets. Tools take the Workspace from the token, never
from an argument: a PAT is bound to one Workspace (ADR 0003).
"""

import json
from typing import Final
from uuid import UUID

from fastmcp import FastMCP
from fastmcp.prompts import Message

from grafy_api.adapters.mcp.context import grafy
from grafy_api.adapters.mcp.tools.canvas.read import canvas_view
from grafy_api.adapters.mcp.tools import (
    artifacts,
    authoring,
    canvas,
    discovery,
    library,
    projects,
    regions,
    renders,
    reviews,
    runs,
    secrets,
    view_sessions,
    views,
)

INSTRUCTIONS: Final = """\
Grafy is a typed artifact-graph workbench. A Workspace holds Projects; a Project is
one canvas of nodes wired output -> input, plus cards and notes, and the results its
nodes produced. A Graph is a named frame around some of them. Nodes may also stand
loose, and wires may run between Graphs. Every id is unique on the canvas. Your token is bound to one Workspace;
every tool acts there, with that token's permissions.

Find things: get_workspace, list_projects, list_nodes, describe_node.
Build a whole Graph at once: author_graph (it lands on free canvas). Edit an existing canvas the way a person
does: get_canvas (ids and positions), then add_nodes, connect, configure_node,
place_artifacts, add_card, move_items, resize_item, remove_items, arrange_canvas,
add_note. Frame and name a part with create_graph, assign_to_graph, rename_graph;
dissolve_graph keeps the contents, remove_graph drops them. Any Graph can run again as
one step, like a function: add_call_node. Every edit is validated and applied as the Workbench's own
commands, live for anyone watching the canvas. Leave out x and y unless the place
matters: new items then land on free canvas, clear of everything else.
For python.execute, use preview_python_node then update_python_node to change code
and ports together. Use add_python_input to extend the signature and rename_python_port
to keep existing connections, cards and views when a name changes.
Run and read: start_run -> wait_for_run -> get_instance_result -> read_table_page /
get_geo_render / read_artifact_text. Files: list_library, upload_file (API targets up
to 2 MiB), or reserve_upload -> PUT -> complete_upload. Never send Authorization
to a signed storage URL.
Saved split layouts (Named views): list_views, describe_view, then save_view or
revise_view to build one, delete_view to remove it; call_view_tool computes a view's
bound live tool (a node or a whole Graph) on temporary arguments, with no Run.
Inspect a saved View with open_view_session, get_view_session, update_view_session
and close_view_session. Collaborators can follow your inspection. Include session_id
and expected_revision in call_view_tool to share temporary candidates in that pane.
See an image, scan or PDF page: get_source_info, view_source_image (whole page), then
view_source_region (an exact pixel rectangle) for detail.
Fix TIFF text regions: inspect_tiff_regions shows numbered regions on a native-pixel
grid and suggests tiles; patch_tiff_regions applies a batch of edits addressed by the
inspected artifact's indices and stores a new artifact; diff_tiff_regions compares a
patched artifact against its parent, its origin or an explicit artifact. Continue from
the returned artifact_id; indices change after each patch.
Edit geo features: patch_geo_features applies a batch of edits (delete, move_point,
set_properties, set_geometry, add) to a geo.feature_collection addressed by immutable
base indices and stores a new artifact; render_pane(label_features="index") draws the
#0, #1, ... labels that match those indices on a map pane.
Edit tables: patch_table applies one atomic batch using zero-based base row indices
and exact column ids (never titles), then stores a new artifact; diff_table compares
it with its parent, origin or an explicit table. Continue from the returned artifact_id.
Look without a connected person: render_canvas (the whole canvas or one Graph), render_view (a saved
layout, panes described per rectangle) and render_pane (one pane full-size) each return
a PNG plus its description; pass session_id to render what a view session shows now.
Undo: checkpoint_project records a restore point; restore_checkpoint goes back.
Work a review node's decision queue: inspect_review_items pages pending records and
reads their item/candidate cells and evidence hashes, list_review_decisions reads recorded
rows only, propose_review_decisions files evidence-backed proposals (never gold decisions),
and handback_review_decision returns a record to the human with the reason.
Artifacts are referenced by id plus type `id@version` (for example `file.csv@1`).
Canvas coordinates grow right and down; a node is about 300 x 200.
"""

TOOL_MODULES: Final = (
    discovery,
    projects,
    authoring,
    canvas,
    runs,
    library,
    artifacts,
    secrets,
    views,
    view_sessions,
    renders,
    reviews,
    regions,
)


async def node_catalog() -> str:
    """Every node the Workspace can use, with its ports."""
    return json.dumps(await discovery.list_nodes())


async def project_canvas(project_id: str) -> str:
    """A Project's canvas, as get_canvas returns it."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, UUID(project_id))
        catalog = await client.catalog.get(workspace_id)
    return json.dumps(canvas_view(head, catalog))


def build_graph_prompt(goal: str) -> list[Message]:
    """Plan and build a Graph for a goal, then run it and check it."""
    return [
        Message(
            f"Build a Grafy Graph for this goal: {goal}\n\n"
            "1. list_nodes (filter by keywords) and describe_node for the ones you "
            "need; check that port types line up.\n"
            "2. create_project, then author_graph with a graph_name, every node, "
            "connection and an output card on each result you want to see.\n"
            "3. start_run and wait_for_run; on failure read the instance error with "
            "list_instances, fix it with configure_node or connect, and run again.\n"
            "4. Read the results (get_instance_result, read_table_page, ...), "
            "arrange_canvas for a tidy canvas, and checkpoint_project."
        )
    ]


def build_mcp_server() -> FastMCP:
    server = FastMCP(
        name="grafy",
        instructions=INSTRUCTIONS,
        # An unexpected failure reports no internals; tool errors keep their text.
        mask_error_details=True,
        # Arguments are checked against each tool's schema, not coerced into it.
        strict_input_validation=True,
    )
    for module in TOOL_MODULES:
        for tool in module.TOOLS:
            _ = server.add_tool(tool)
    _ = server.resource(
        "grafy://catalog", name="node-catalog", mime_type="application/json"
    )(node_catalog)
    _ = server.resource(
        "grafy://projects/{project_id}/canvas",
        name="project-canvas",
        mime_type="application/json",
    )(project_canvas)
    _ = server.prompt(name="build-graph")(build_graph_prompt)
    return server


__all__ = ["INSTRUCTIONS", "build_mcp_server"]
