"""Save and delete Named views with optimistic version checks."""

from collections.abc import Callable
from typing import Annotated, Any, Final
from uuid import UUID, uuid4

from fastmcp.exceptions import ToolError
from grafy_client import GrafyClientError, NodeCatalog, ProjectHead
from grafy_core.domain.collaboration import (
    InGraphCommand,
    PresentationReplacement,
    ReplacePresentationCommand,
)
from grafy_core.domain.graph_documents import (
    GraphPresentationDocument,
    GraphPresentationView,
)
from grafy_core.kernel.project import GraphDefinition
from pydantic import Field, ValidationError

from grafy_api.adapters.mcp.context import grafy, graph_of

from grafy_api.adapters.mcp.tools.views.inspection import (
    view_or_raise,
    view_problems,
)
from grafy_api.adapters.mcp.tools.views.layout import (
    make_view,
    validation_message,
    render_view,
    view_version,
)
from grafy_api.adapters.mcp.tools.views.models import ViewSpec

_WRITE_ATTEMPTS: Final = 4

_HEAD_MOVED_STATUS: Final = 409

type Change = Callable[
    [ProjectHead, GraphDefinition, NodeCatalog],
    tuple[tuple[GraphPresentationView, ...], GraphPresentationView | None],
]


def _is_head_moved(exc: GrafyClientError) -> bool:
    return exc.status_code == _HEAD_MOVED_STATUS


async def write_views(
    project_id: UUID, graph_id: str, change: Change
) -> dict[str, Any]:
    """Read the head, change only ``views`` and submit it at that exact sequence.

    ``change`` runs again on each fresh head, so a version it checks is checked
    against what is live, never against what an earlier attempt read.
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
        for attempt in range(_WRITE_ATTEMPTS):
            head = await client.projects.head(workspace_id, project_id)
            graph = graph_of(head, graph_id)
            views, written = change(head, graph, catalog)
            presentation = graph.document.presentation
            try:
                replaced = GraphPresentationDocument.model_validate(
                    {**presentation.model_dump(), "views": views}
                )
                _ = graph.document.with_topology(presentation=replaced)
            except ValidationError as exc:
                raise ToolError(
                    f"That edit would leave the Graph invalid: {validation_message(exc)}"
                ) from exc
            if replaced == presentation:
                return {
                    "changed": False,
                    "collaboration_sequence": head.collaboration_sequence,
                    "view": None if written is None else render_view(written),
                }
            try:
                submitted = await client.projects.submit_commands(
                    workspace_id,
                    project_id,
                    head=head,
                    commands=[
                        InGraphCommand(
                            graph_id=graph_id,
                            command=ReplacePresentationCommand(
                                presentation=PresentationReplacement.from_document(
                                    replaced
                                )
                            ),
                        )
                    ],
                )
            except GrafyClientError as exc:
                if _is_head_moved(exc) and attempt + 1 < _WRITE_ATTEMPTS:
                    continue
                if _is_head_moved(exc):
                    raise ToolError(
                        "The Project kept changing while this edit was submitted; "
                        "call describe_view and retry"
                    ) from exc
                raise
            return {
                "changed": True,
                "collaboration_sequence": submitted.head.collaboration_sequence,
                "view": None if written is None else render_view(written),
            }
    raise AssertionError("unreachable")


def stale(view: GraphPresentationView, expected: str) -> ToolError:
    return ToolError(
        f"View {view.id!r} is at version {view_version(view)}, not {expected}: "
        "someone changed it since you read it. Call describe_view and apply "
        "your change to what is there"
    )


def _check_version(view: GraphPresentationView, expected: str | None) -> None:
    if expected is None:
        raise ToolError(
            f"View {view.id!r} exists; pass expected_version={view_version(view)} "
            "to change it (describe_view shows what you would replace)"
        )
    if expected != view_version(view):
        raise stale(view, expected)


def replacing(
    views: tuple[GraphPresentationView, ...], view: GraphPresentationView
) -> tuple[GraphPresentationView, ...]:
    return tuple(view if item.id == view.id else item for item in views)


async def save_view(
    project_id: UUID,
    graph_id: str,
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
    around pane ids; omit it for equal columns. A `live-tool` pane binds a local
    node (`node_id`), a node of a sibling Graph (`graph_id` + `node_id`) or a sibling
    Graph's public interface (`graph_id` alone), then call_view_tool computes it.
    Only the views change: cards, links, bindings and annotations stay as they are.
    Use revise_view for a small change to an existing view."""
    graph_view_id = view.id

    def change(
        head: ProjectHead, graph: GraphDefinition, catalog: NodeCatalog
    ) -> tuple[tuple[GraphPresentationView, ...], GraphPresentationView | None]:
        views = graph.document.presentation.views
        existing = next((item for item in views if item.id == graph_view_id), None)
        if graph_view_id is None:
            if expected_version is not None:
                raise ToolError("expected_version only applies to an existing view")
            created = make_view(f"view-{uuid4().hex[:8]}", view)
        elif existing is None:
            if expected_version is not None:
                raise ToolError(
                    f"Graph {graph.id!r} has no view {graph_view_id!r} to replace; "
                    "leave expected_version out to create it"
                )
            created = make_view(graph_view_id, view)
        else:
            _check_version(existing, expected_version)
            created = make_view(existing.id, view)
        problems = view_problems(head, graph.id, created, catalog)
        if problems:
            raise ToolError(
                "That view does not fit the Project: " + "; ".join(problems)
            )
        if existing is None:
            return (*views, created), created
        return replacing(views, created), created

    return await write_views(project_id, graph_id, change)


async def delete_view(
    project_id: UUID,
    graph_id: str,
    view_id: str,
    expected_version: Annotated[
        str, Field(description="The `version` of the view you mean to remove")
    ],
) -> dict[str, Any]:
    """Remove a Named view for everyone. Nodes, cards and results are untouched;
    restore_checkpoint brings the view back from an earlier checkpoint."""

    def change(
        head: ProjectHead, graph: GraphDefinition, catalog: NodeCatalog
    ) -> tuple[tuple[GraphPresentationView, ...], GraphPresentationView | None]:
        del head, catalog
        current = view_or_raise(graph, view_id)
        if expected_version != view_version(current):
            raise stale(current, expected_version)
        return (
            tuple(
                item for item in graph.document.presentation.views if item.id != view_id
            ),
            None,
        )

    result = await write_views(project_id, graph_id, change)
    return {**result, "deleted": view_id}
