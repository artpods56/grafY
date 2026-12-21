"""Canvas rendering, focus and pixel limits."""

from pathlib import Path
from typing import cast

import pytest
from grafy_api.features.renders.models import (
    MAX_RENDER_PIXELS,
    CanvasRenderMeta,
    RenderError,
)
from grafy_core.domain.graph_documents import GraphDocument

from apps.api.tests.features.renders.integration.render_support import (
    decode,
    make_service,
    non_uniform,
)
from apps.api.tests.features.renders.render_documents import (
    GRAPH_ID,
    OWNER_ACCESS,
    PROJECT_ID,
)


async def test_canvas_render_draws_everything(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    render = await harness.service.render_canvas(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        width=640,
        height=480,
    )
    meta = render.meta
    assert isinstance(meta, CanvasRenderMeta)
    assert meta.kind == "canvas"
    assert meta.project_id == PROJECT_ID
    assert meta.node_count == 2
    assert meta.card_count == 4
    assert meta.edge_count == 1
    assert meta.annotation_count == 2
    assert meta.visible_node_ids == ("a", "b")
    assert set(meta.visible_card_ids) == {
        "artifact-viewer-card1",
        "artifact-viewer-card2",
        "artifact-viewer-card3",
        "artifact-viewer-plain",
    }
    image = decode(render.png)
    assert image.size == (640, 480)
    assert non_uniform(image)


async def test_canvas_render_focus_subset_and_unknown_node(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    render = await harness.service.render_canvas(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        width=320,
        height=256,
        node_ids=["b"],
    )
    meta = cast(CanvasRenderMeta, render.meta)
    assert meta.visible_node_ids == ("b",)
    assert meta.node_count == 1
    assert meta.edge_count == 0  # the only edge leaves the focus set
    assert meta.card_count == 0  # no links from b
    assert non_uniform(decode(render.png))
    with pytest.raises(RenderError) as error:
        await harness.service.render_canvas(
            access=OWNER_ACCESS,
            project_id=PROJECT_ID,
            graph_id=GRAPH_ID,
            document=harness.document,
            width=320,
            height=256,
            node_ids=["nope"],
        )
    assert error.value.status_code == 404


async def test_canvas_render_empty_graph(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    render = await harness.service.render_canvas(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=GraphDocument(),
        width=320,
        height=256,
    )
    meta = cast(CanvasRenderMeta, render.meta)
    assert meta.node_count == 0
    assert (meta.world_bounds.min_x, meta.world_bounds.max_x) == (-48.0, 848.0)
    assert non_uniform(decode(render.png))


async def test_render_pixel_budget_exceeded(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    with pytest.raises(RenderError) as error:
        await harness.service.render_canvas(
            access=OWNER_ACCESS,
            project_id=PROJECT_ID,
            graph_id=GRAPH_ID,
            document=harness.document,
            width=1600,
            height=1300,
        )
    assert error.value.status_code == 413
    assert MAX_RENDER_PIXELS == 1_600 * 1_200
    assert 1600 * 1300 > MAX_RENDER_PIXELS
