"""Canvas rendering, focus and pixel limits."""

from pathlib import Path
from typing import cast

import pytest
from grafy_api.features.renders.models import (
    MAX_RENDER_PIXELS,
    CanvasRenderMeta,
    RenderError,
)
from grafy_core.kernel.project import CanvasDocument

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
    assert meta.graph_count == 1
    assert meta.note_count == 1
    assert meta.graph_id is None
    assert meta.visible_node_ids == ("a", "b")
    assert set(meta.visible_card_ids) == {
        "card-1",
        "card-2",
        "card-3",
        "card-plain",
    }
    image = decode(render.png)
    assert image.size == (640, 480)
    assert non_uniform(image)


async def test_canvas_render_focus_subset_and_unknown_node(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    render = await harness.service.render_canvas(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        width=320,
        height=256,
        node_ids=["b"],
    )
    meta = cast(CanvasRenderMeta, render.meta)
    assert meta.visible_node_ids == ("b",)
    assert meta.node_count == 1
    assert meta.edge_count == 0  # the only edge leaves the focus set
    assert meta.card_count == 0  # no card shows an output of b
    assert non_uniform(decode(render.png))
    with pytest.raises(RenderError) as error:
        await harness.service.render_canvas(
            access=OWNER_ACCESS,
            project_id=PROJECT_ID,
            document=harness.document,
            width=320,
            height=256,
            node_ids=["nope"],
        )
    assert error.value.status_code == 404


async def test_canvas_render_of_one_graph_leaves_the_rest_out(tmp_path: Path) -> None:
    harness = make_service(tmp_path)

    render = await harness.service.render_canvas(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=harness.document,
        width=320,
        height=256,
        graph_id=GRAPH_ID,
    )

    meta = cast(CanvasRenderMeta, render.meta)
    assert meta.graph_id == GRAPH_ID
    assert meta.graph_count == 1
    assert meta.visible_node_ids == ("a",)
    assert meta.visible_card_ids == ("card-plain",)
    assert meta.edge_count == 0  # the only edge leaves the frame
    assert meta.note_count == 0


@pytest.mark.parametrize(
    ("graph_id", "node_ids", "status_code"),
    [("nope", None, 404), (GRAPH_ID, ["a"], 422)],
)
async def test_canvas_render_refuses_an_unknown_graph_and_two_scopes(
    tmp_path: Path, graph_id: str, node_ids: list[str] | None, status_code: int
) -> None:
    harness = make_service(tmp_path)

    with pytest.raises(RenderError) as error:
        await harness.service.render_canvas(
            access=OWNER_ACCESS,
            project_id=PROJECT_ID,
            document=harness.document,
            width=320,
            height=256,
            graph_id=graph_id,
            node_ids=node_ids,
        )

    assert error.value.status_code == status_code


async def test_canvas_render_empty_canvas(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    render = await harness.service.render_canvas(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=CanvasDocument(),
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
            document=harness.document,
            width=1600,
            height=1300,
        )
    assert error.value.status_code == 413
    assert MAX_RENDER_PIXELS == 1_600 * 1_200
    assert 1600 * 1300 > MAX_RENDER_PIXELS
