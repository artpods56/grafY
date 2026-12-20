"""Named views: author a saved split layout, bind live tools, and call them.

A Named view is shared presentation in ``GraphPresentationDocument.views`` (ADR
0030, 0032). It adds no edge, caller or fingerprint input, so these tools never
touch the Graph itself, and a live call (``call_view_tool``) records no Run and
moves no instance pointer.

Every write replaces the Graph's presentation at the head sequence it was read at
(``replace_presentation`` is accepted only at the exact sequence), so a write
cannot overwrite an edit it did not see. The new presentation is the head's own
presentation with only ``views`` changed, so cards, links, bindings and
annotations survive untouched. Replacing or removing a view also needs the
``version`` the caller last read; a different version is a conflict to re-read,
not something to overwrite. An edit elsewhere in the Graph that moves the head
under a write is retried against the new head, and the version is checked again.
"""

from typing import Final

from grafy_api.adapters.mcp.context import DESTRUCTIVE, EDIT, READ, tool

from grafy_api.adapters.mcp.tools.views import (
    inspection,
    mutations,
    revision,
    tool_calls,
)

TOOLS: Final = (
    tool(inspection.list_views, READ, tags={"views"}),
    tool(inspection.describe_view, READ, tags={"views"}),
    tool(mutations.save_view, EDIT, tags={"views"}),
    tool(revision.revise_view, EDIT, tags={"views"}),
    tool(mutations.delete_view, DESTRUCTIVE, tags={"views"}),
    tool(tool_calls.call_view_tool, tool_calls.CALL, tags={"views", "runs"}),
)
