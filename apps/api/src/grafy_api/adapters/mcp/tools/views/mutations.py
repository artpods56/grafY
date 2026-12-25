"""Save and delete Named views with optimistic version checks."""

from collections.abc import Callable
from typing import Annotated, Any
from uuid import UUID, uuid4

from fastmcp.exceptions import ToolError
from grafy_client import NodeCatalog
from grafy_core.domain.collaboration import (
    ProjectCommand,
    RemoveViewCommand,
    UpsertViewCommand,
)
from grafy_core.domain.graph_documents import ProjectView
from grafy_core.kernel.project import CanvasDocument
from pydantic import Field

from grafy_api.adapters.mcp.context import grafy

from grafy_api.adapters.mcp.tools.views.inspection import (
    view_or_raise,
    view_problems,
)
from grafy_api.adapters.mcp.tools.views.layout import (
    make_view,
    render_view,
    view_version,
)
from grafy_api.adapters.mcp.tools.views.models import ViewSpec

type Change = Callable[
    [CanvasDocument, NodeCatalog],
    tuple[ProjectCommand | None, ProjectView | None],
]
"""The command that makes the change, None when it changes nothing, and the view
as it is afterwards, None when it is gone."""


async def write_view(project_id: UUID, change: Change) -> dict[str, Any]:
    """Read the canvas, work out one view command against it and submit it.

    The command names the view it was worked out from, so the route refuses it when
    someone changed that view in between.
    """
    async with grafy() as (client, workspace_id):
        # The route decides what a write may do. Asking first only keeps a token
        # that cannot edit from hearing "unchanged" about an edit it was never
        # allowed to make.
        workspace = await client.workspaces.current()
        if "edit_project" not in workspace.capabilities:
            raise ToolError(
                "Editing a view failed with HTTP 403: this token lacks edit_project"
            )
        catalog = await client.catalog.get(workspace_id)
        head = await client.projects.head(workspace_id, project_id)
        command, written = change(head.document, catalog)
        sequence = head.collaboration_sequence
        if command is not None:
            submitted = await client.projects.submit_commands(
                workspace_id, project_id, head=head, commands=[command]
            )
            sequence = submitted.head.collaboration_sequence
    return {
        "changed": command is not None,
        "collaboration_sequence": sequence,
        "view": None if written is None else render_view(written),
    }


def upsert(view: ProjectView, seen: ProjectView | None) -> UpsertViewCommand | None:
    if view == seen:
        return None
    return UpsertViewCommand(view=view, expected_view=seen)


def stale(view: ProjectView, expected: str) -> ToolError:
    return ToolError(
        f"View {view.id!r} is at version {view_version(view)}, not {expected}: "
        "someone changed it since you read it. Call describe_view and apply "
        "your change to what is there"
    )


def _check_version(view: ProjectView, expected: str | None) -> None:
    if expected is None:
        raise ToolError(
            f"View {view.id!r} exists; pass expected_version={view_version(view)} "
            "to change it (describe_view shows what you would replace)"
        )
    if expected != view_version(view):
        raise stale(view, expected)


async def save_view(
    project_id: UUID,
    view: ViewSpec,
    expected_version: Annotated[
        str | None,
        Field(
            description="Required to replace an existing view: the `version` you "
            "read. Omit it to create"
        ),
    ] = None,
) -> dict[str, Any]:
    """Create a Named view, or replace one whole. Shared with everyone in the Project.

    Panes (up to 8) show a node output, card, node, decision queue, review slot,
    `live-tool` or `flow`. `layout` nests `{axis, first, second, ratio}` splits
    around pane ids; omit it for equal columns. A `live-tool` pane binds a node
    (`node_id`) or a whole Graph run as one step (`graph_id`), then call_view_tool
    computes it. Only the view changes: nodes, cards and notes stay as they are.
    Use revise_view for a small change to an existing view."""
    view_id = view.id

    def change(
        canvas: CanvasDocument, catalog: NodeCatalog
    ) -> tuple[ProjectCommand | None, ProjectView | None]:
        existing = next((item for item in canvas.views if item.id == view_id), None)
        if view_id is None:
            if expected_version is not None:
                raise ToolError("expected_version only applies to an existing view")
            created = make_view(f"view-{uuid4().hex[:8]}", view)
        elif existing is None:
            if expected_version is not None:
                raise ToolError(
                    f"The canvas has no view {view_id!r} to replace; "
                    "leave expected_version out to create it"
                )
            created = make_view(view_id, view)
        else:
            _check_version(existing, expected_version)
            created = make_view(existing.id, view)
        problems = view_problems(canvas, created, catalog)
        if problems:
            raise ToolError(
                "That view does not fit the Project: " + "; ".join(problems)
            )
        return upsert(created, existing), created

    return await write_view(project_id, change)


async def delete_view(
    project_id: UUID,
    view_id: str,
    expected_version: Annotated[
        str, Field(description="The `version` of the view you mean to remove")
    ],
) -> dict[str, Any]:
    """Remove a Named view for everyone. Nodes, cards and results are untouched;
    restore_checkpoint brings the view back from an earlier checkpoint."""

    def change(
        canvas: CanvasDocument, catalog: NodeCatalog
    ) -> tuple[ProjectCommand | None, ProjectView | None]:
        del catalog
        current = view_or_raise(canvas, view_id)
        if expected_version != view_version(current):
            raise stale(current, expected_version)
        return RemoveViewCommand(view_id=view_id), None

    result = await write_view(project_id, change)
    return {**result, "deleted": view_id}
