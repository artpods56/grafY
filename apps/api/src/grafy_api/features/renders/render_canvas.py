"""Canvas render workflow."""

from collections.abc import Sequence
from uuid import UUID

from grafy_core.domain.identity import WorkspaceAccess
from grafy_core.kernel.project import CanvasDocument, UnknownGraphError

from grafy_api.features.renders import layout
from grafy_api.features.renders.budget import RenderBudget, RenderSlot
from grafy_api.features.renders.draw.canvas import CanvasSpec, draw_canvas
from grafy_api.features.renders.draw.primitives import encode_png
from grafy_api.features.renders.models import (
    MAX_FOCUS_NODE_IDS,
    CanvasRenderMeta,
    HeadlessRender,
    RenderError,
)
from grafy_api.features.renders.resolution.service import RenderResolution


class RenderCanvas:
    """Resolve the document and draw a PNG under the shared render budget."""

    def __init__(
        self,
        *,
        resolution: RenderResolution,
        budget: RenderBudget,
    ) -> None:
        self._resolution = resolution
        self._budget = budget

    async def render(
        self,
        *,
        access: WorkspaceAccess,
        project_id: UUID,
        document: CanvasDocument,
        width: int,
        height: int,
        graph_id: str | None = None,
        node_ids: Sequence[str] | None = None,
    ) -> HeadlessRender:
        self._budget.check_pixels(width, height)
        if node_ids is not None and len(node_ids) > MAX_FOCUS_NODE_IDS:
            raise RenderError(
                422, f"At most {MAX_FOCUS_NODE_IDS} node ids may be focused"
            )
        if node_ids is not None and graph_id is not None:
            raise RenderError(422, "Name a graph or nodes to show, not both")
        if graph_id is not None:
            try:
                document.get_graph(graph_id)
            except UnknownGraphError as exc:
                raise RenderError(404, str(exc)) from exc
        known = {node.id for node in document.nodes}
        for node_id in node_ids or ():
            if node_id not in known:
                raise RenderError(404, f"No node {node_id!r} on this canvas")

        async def work(slot: RenderSlot) -> HeadlessRender:
            if node_ids is not None:
                part = layout.around_nodes(document, node_ids)
            elif graph_id is not None:
                part = layout.one_graph(document, graph_id)
            else:
                part = layout.whole_canvas(document)
            world_bounds = layout.canvas_world_bounds(part)
            spec = await self._resolution.canvas_spec(
                access, document, part=part, world_bounds=world_bounds
            )
            png = await slot.draw(_draw_canvas_png, spec, width, height)
            meta = CanvasRenderMeta(
                project_id=project_id,
                graph_id=graph_id,
                width=width,
                height=height,
                world_bounds=world_bounds,
                node_count=len(spec.nodes),
                card_count=len(spec.cards),
                edge_count=len(spec.edges),
                graph_count=len(spec.frames),
                note_count=len(spec.notes),
                visible_node_ids=tuple(node.id for node in spec.nodes),
                visible_card_ids=tuple(card.id for card in spec.cards),
            )
            return HeadlessRender(png=png, meta=meta)

        return await self._budget.guarded(work)


def _draw_canvas_png(spec: CanvasSpec, width: int, height: int) -> bytes:
    return encode_png(draw_canvas(spec, width, height))


__all__ = ["RenderCanvas"]
