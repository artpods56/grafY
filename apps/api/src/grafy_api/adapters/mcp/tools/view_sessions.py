"""Interact with a saved View without changing its layout or anyone else's camera."""

from typing import Annotated, Any, Final
from uuid import UUID

from grafy_client import PanePatch
from pydantic import Field

from grafy_api.adapters.mcp.context import EDIT, READ, dump, grafy, tool


async def open_view_session(
    project_id: UUID,
    graph_id: str,
    view_id: str,
    active_pane_id: str | None = None,
) -> dict[str, Any]:
    """Start an independent, temporary inspection of a saved Named view. Use
    describe_view to find pane ids. Authorized collaborators may follow your
    session. Opening a session never calls a live tool or edits the Project."""
    async with grafy() as (client, workspace_id):
        return dump(
            await client.view_sessions.open(
                workspace_id,
                project_id,
                graph_id=graph_id,
                view_id=view_id,
                active_pane_id=active_pane_id,
            )
        )


async def get_view_session(project_id: UUID, session_id: UUID) -> dict[str, Any]:
    """Read your inspection state, pane ids, temporary results and current revision."""
    async with grafy() as (client, workspace_id):
        return dump(
            await client.view_sessions.get(workspace_id, project_id, session_id)
        )


async def update_view_session(
    project_id: UUID,
    session_id: UUID,
    expected_revision: Annotated[int, Field(ge=1)],
    active_pane_id: str | None = None,
    panes: list[PanePatch] | None = None,
) -> dict[str, Any]:
    """Focus a pane, select a row or feature, filter a table or move a viewport.
    Patch only fields you want to change. Use [] to clear filters and null to
    clear a selection or viewport. Rows and pages are zero-based. Map center is
    [longitude, latitude]. Image rectangles use fractions of the upright page.
    On a conflict, read the session again. To compute candidates explicitly,
    pass session_id and the returned revision as expected_revision to call_view_tool."""
    async with grafy() as (client, workspace_id):
        return dump(
            await client.view_sessions.update(
                workspace_id,
                project_id,
                session_id,
                expected_revision=expected_revision,
                active_pane_id=active_pane_id,
                panes=panes or (),
            )
        )


async def close_view_session(project_id: UUID, session_id: UUID) -> dict[str, Any]:
    """End your session and release its temporary state. The saved View stays."""
    async with grafy() as (client, workspace_id):
        await client.view_sessions.close(workspace_id, project_id, session_id)
    return {"closed": True, "session_id": str(session_id)}


TOOLS: Final = (
    tool(open_view_session, EDIT, tags={"views"}),
    tool(get_view_session, READ, tags={"views"}),
    tool(update_view_session, EDIT, tags={"views"}),
    tool(close_view_session, EDIT, tags={"views"}),
)
