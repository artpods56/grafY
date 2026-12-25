"""Named views: author a saved split layout, bind live tools, and call them.

A Named view is shared presentation in ``CanvasDocument.views`` (ADR 0030, 0032, 0041). It adds no edge, caller or fingerprint input, so these tools never
touch nodes or wires, and a live call (``call_view_tool``) records no Run and
moves no instance pointer.

A write sends one view with the view it replaces, so it cannot overwrite an edit it
did not see, and an edit elsewhere on the canvas does not conflict. Replacing or
removing a view also needs the ``version`` the caller last read; a different version
is a conflict to re-read, not something to overwrite.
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
