"""Canvas rendering, focus and pixel limits."""

from pathlib import Path
from typing import cast
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from PIL import ImageColor
from grafy_api.features.renders import layout
from grafy_api.features.renders.draw.primitives import ACCENT
from grafy_api.features.renders.resolution.canvas import CanvasResolution
from grafy_api.features.renders.resolution.content import ContentResolution
from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence
from grafy_core.domain.graph_documents import CanvasOrigin, GraphPoint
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
    seed_tiff,
)
from apps.api.tests.features.renders.render_documents import (
    GRAPH_ID,
    OWNER_ACCESS,
    PROJECT_ID,
    TABLE_REF,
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


@pytest.mark.parametrize("owners", [("card-1",), None])
async def test_origin_wire_crosses_the_gap_from_a_saved_card(
    tmp_path: Path, owners: tuple[str, ...] | None
) -> None:
    harness = make_service(tmp_path)
    card = harness.document.cards[0].model_copy(
        update={"position": GraphPoint(x=0, y=100)}
    )
    node = harness.document.nodes[1]
    origin = CanvasOrigin(
        id="sheet",
        to_node=node.id,
        to_port="in",
        to_plug="b-plug-in",
        source_card_ids=owners,
        value=TABLE_REF,
    )
    document = CanvasDocument(nodes=(node,), cards=(card,), origins=(origin,))

    render = await harness.service.render_canvas(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        document=document,
        width=960,
        height=540,
    )

    # The middle column is in the empty space between this card and this step.
    image = decode(render.png)
    middle = [image.getpixel((image.width // 2, y)) for y in range(image.height)]
    assert ImageColor.getrgb(ACCENT) in middle
    assert isinstance(render.meta, CanvasRenderMeta)
    assert render.meta.edge_count == 0
    assert render.meta.card_count == 1


async def test_canvas_names_a_direct_sequence_even_without_instance_plugs(
    tmp_path: Path,
) -> None:
    harness = make_service(tmp_path)
    artifact = await seed_tiff(harness.uow, artifact_id=uuid4(), key="north.tif")
    ref = ArtifactRef(
        artifact_id=artifact.id, artifact_type="file.tiff", schema_version=1
    )
    origin = CanvasOrigin(
        id="sheets",
        to_node="area",
        to_port="tiff",
        value=ArtifactRefSequence(
            artifact_type="file.tiff", schema_version=1, item_refs=[ref, ref]
        ),
    )
    node = harness.document.nodes[1].model_copy(
        update={
            "id": "area",
            "operator_id": "image.select_tiff_window",
            "input_plugs": (),
        }
    )
    document = CanvasDocument(nodes=(node,), origins=(origin,))
    part = layout.whole_canvas(document)
    content = AsyncMock(spec=ContentResolution)
    content.get_many.return_value = {artifact.id: artifact}
    resolver = CanvasResolution(content=content)

    spec = await resolver.canvas_spec(
        OWNER_ACCESS, document, part=part, world_bounds=layout.canvas_world_bounds(part)
    )

    (port,) = spec.nodes[0].input_ports
    assert port.name == "tiff"
    assert port.direct_label == "2 × north.tif"
    assert port.source_card_ids == ()
    assert spec.cards == ()
    content.get_many.assert_awaited_once_with(OWNER_ACCESS.workspace_id, [artifact.id])
    content.thumbnail.assert_not_awaited()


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
