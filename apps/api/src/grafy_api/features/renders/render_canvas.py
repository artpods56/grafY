"""Canvas render workflow."""

from collections.abc import Sequence
from uuid import UUID

from grafy_core.domain.graph_documents import GraphDocument
from grafy_core.domain.identity import WorkspaceAccess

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
        graph_id: str,
        document: GraphDocument,
        width: int,
        height: int,
        node_ids: Sequence[str] | None = None,
    ) -> HeadlessRender:
        self._budget.check_pixels(width, height)
        if node_ids is not None and len(node_ids) > MAX_FOCUS_NODE_IDS:
            raise RenderError(
                422, f"At most {MAX_FOCUS_NODE_IDS} node ids may be focused"
            )

        async def work(slot: RenderSlot) -> HeadlessRender:
            focus = None if node_ids is None else list(dict.fromkeys(node_ids))
            if focus is not None:
                known = {node.id for node in document.nodes}
                unknown = [node_id for node_id in focus if node_id not in known]
                if unknown:
                    raise RenderError(
                        404, f"No node {unknown[0]!r} in graph {graph_id!r}"
                    )
            world_bounds = layout.canvas_world_bounds(document, focus)
            spec = await self._resolution.canvas_spec(
                access, document, focus=focus, world_bounds=world_bounds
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
                annotation_count=len(spec.annotations),
                visible_node_ids=tuple(node.id for node in spec.nodes),
                visible_card_ids=tuple(card.id for card in spec.cards),
            )
            return HeadlessRender(png=png, meta=meta)

        return await self._budget.guarded(work)


def _draw_canvas_png(spec: CanvasSpec, width: int, height: int) -> bytes:
    return encode_png(draw_canvas(spec, width, height))


__all__ = ["RenderCanvas"]
