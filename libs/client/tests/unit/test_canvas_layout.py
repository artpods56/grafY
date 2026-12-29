"""How a canvas is measured, laid out and written back (ADR 0041)."""

from uuid import UUID

import pytest
import grafy_client.canvas_layout as canvas_layout
from grafy_client import (
    CatalogNode,
    CatalogPort,
    NodeCatalog,
    arrange_document,
    estimate_canvas_sizes,
    place_new_items,
)
from grafy_core.artifacts import ArtifactRef, ArtifactTypeKey
from grafy_core.domain.graph_documents import (
    CanvasCard,
    CanvasEdge,
    CanvasGraph,
    CanvasNode,
    CanvasOrigin,
    CardSourceArtifact,
    CardSourceOutput,
    GraphInputPlug,
    GraphNodeLayout,
    GraphPoint,
    GraphPresentationCardLayout,
)
from grafy_core.kernel.project import CanvasDocument
from grafy_core.nodes import PortShape

TABLE = ArtifactTypeKey("table.data", 1)
PNG = ArtifactTypeKey("file.png", 1)
CORNER = GraphPoint(x=0, y=0)


def port(name: str, direction: str, *, instance_plugs: bool = False) -> CatalogPort:
    return CatalogPort.model_validate(
        {
            "name": name,
            "direction": direction,
            "artifact_type": TABLE,
            "shape": PortShape.ONE,
            "accepted_shapes": [PortShape.ONE],
            "instance_plugs": instance_plugs,
        }
    )


def operator(
    operator_id: str,
    *,
    inputs: tuple[CatalogPort, ...] = (),
    outputs: tuple[CatalogPort, ...] = (),
    properties: dict[str, object] | None = None,
    settings: dict[str, str] | None = None,
) -> CatalogNode:
    return CatalogNode(
        operator_id=operator_id,
        operator_version=1,
        plugin_slug="demo",
        pack_slugs=(),
        task_slugs=(),
        title=operator_id,
        description="",
        config_schema={"type": "object", "properties": properties or {}},
        input_schema={},
        output_schema={},
        inputs=inputs,
        outputs=outputs,
        config_input_ports=tuple(
            port(name, "input").model_copy(update={"config_field": field})
            for name, field in (settings or {}).items()
        ),
    )


CATALOG = NodeCatalog(
    packs=(),
    areas=(),
    tasks=(),
    plugins=(),
    artifact_types=(
        {
            "key": {"id": TABLE.id, "schema_version": 1},
            "preview_kind": "table",
            "field_projections": [],
        },
        {
            "key": {"id": PNG.id, "schema_version": 1},
            "preview_kind": "image",
            "field_projections": [],
        },
    ),
    nodes=(
        operator("demo.sink", inputs=(port("table", "input"),)),
        operator(
            "demo.step",
            inputs=(port("table", "input"),),
            outputs=(port("table", "output"),),
        ),
        operator(
            "demo.join",
            inputs=(port("tables", "input", instance_plugs=True),),
        ),
        operator(
            "demo.settings",
            inputs=(port("table", "input"),),
            properties={
                "name": {"type": "string"},
                "limit": {"type": "integer"},
                "prompt": {"type": "string", "x-grafy-widget": "textarea"},
                "debug": {"type": "boolean", "x-grafy-advanced": True},
                "secret": {"type": "string", "x-grafy-hidden": True},
                "pages": {
                    "type": "string",
                    "x-grafy-visible-when": {"field": "limit", "truthy": True},
                },
            },
            settings={"config.prompt": "prompt"},
        ),
    ),
    artifact_conversions=(),
)


def node(node_id: str, operator_id: str, at: GraphPoint = CORNER) -> CanvasNode:
    return CanvasNode(
        kind="builtin",
        id=node_id,
        operator_id=operator_id,
        operator_version=1,
        position=at,
    )


def edge(source: str, target: str) -> CanvasEdge:
    return CanvasEdge(
        id=f"{source}-{target}",
        from_node=source,
        from_port="table",
        to_node=target,
        to_port="table",
    )


def artifact(number: int, key: ArtifactTypeKey) -> ArtifactRef:
    return ArtifactRef.from_key(artifact_id=UUID(int=number), key=key)


def test_node_grows_with_its_plugs() -> None:
    plugs = tuple(GraphInputPlug(id=f"plug-{n}", port="tables") for n in range(3))
    empty = node("empty", "demo.join")
    full = node("full", "demo.join").model_copy(update={"input_plugs": plugs})

    sizes = estimate_canvas_sizes(CanvasDocument(nodes=(empty, full)), CATALOG)

    assert sizes == {"empty": (12, 4), "full": (12, 6)}


def test_node_counts_the_settings_it_shows() -> None:
    plain = node("plain", "demo.settings")
    limited = plain.model_copy(update={"id": "limited", "config": {"limit": 5}})

    sizes = estimate_canvas_sizes(CanvasDocument(nodes=(plain, limited)), CATALOG)

    # Header and port take 3 rows, "name" and "limit" share 2, the prompt has 4,
    # the Advanced fold 1, and the plate ends on an empty one.
    assert sizes["plain"] == (12, 3 + 2 + 4 + 1 + 1)
    assert sizes["limited"] == (12, 3 + 2 + 4 + 2 + 1 + 1)


def test_wired_setting_is_a_port_and_not_a_control() -> None:
    wire = CanvasEdge(
        id="prompt",
        from_node="text",
        from_port="table",
        to_node="ask",
        to_port="config.prompt",
    )
    nodes = (node("text", "demo.step"), node("ask", "demo.settings"))

    sizes = estimate_canvas_sizes(CanvasDocument(nodes=nodes, edges=(wire,)), CATALOG)

    assert sizes["ask"] == (12, 4 + 2 + 1 + 1)


def test_node_reserves_the_results_of_a_run() -> None:
    document = CanvasDocument(nodes=(node("a", "demo.sink"), node("b", "demo.step")))

    sizes = estimate_canvas_sizes(document, CATALOG)

    assert sizes == {"a": (12, 4), "b": (12, 7)}


def test_saved_size_wins() -> None:
    wide = node("a", "demo.sink").model_copy(
        update={"layout": GraphNodeLayout(width=500, body_height=300)}
    )
    card = CanvasCard(
        id="card-1",
        position=CORNER,
        layout=GraphPresentationCardLayout(width=410, body_height=200),
        source=CardSourceArtifact(artifact_ref=artifact(1, TABLE)),
    )
    document = CanvasDocument(nodes=(wide,), cards=(card,))

    sizes = estimate_canvas_sizes(document, CATALOG)

    assert sizes == {"a": (20, 12), "card-1": (17, 8)}


def test_operator_missing_from_the_catalog_still_takes_space() -> None:
    document = CanvasDocument(nodes=(node("a", "demo.gone"),))

    sizes = estimate_canvas_sizes(document, CATALOG)

    assert sizes == {"a": (12, 8)}


def test_arranged_card_is_drawn_as_large_as_it_was_measured() -> None:
    cards = (
        CanvasCard(
            id="card-table",
            position=CORNER,
            source=CardSourceOutput(node_id="a", port="table"),
        ),
        CanvasCard(
            id="card-image",
            position=CORNER,
            source=CardSourceArtifact(artifact_ref=artifact(1, PNG)),
        ),
    )
    document = CanvasDocument(nodes=(node("a", "demo.step"),), cards=cards)

    arranged = arrange_document(document, CATALOG)

    table, image = arranged.cards
    assert table.position == GraphPoint(x=400, y=0)
    assert table.layout == GraphPresentationCardLayout(width=500, body_height=300)
    assert image.layout is None


@pytest.mark.parametrize("source_card_ids", [("card-1",), None])
def test_source_card_stands_before_the_node_it_feeds(
    source_card_ids: tuple[str, ...] | None,
) -> None:
    value = artifact(1, TABLE)
    origin = CanvasOrigin(
        id="origin-1",
        to_node="a",
        to_port="table",
        value=value,
        source_card_ids=source_card_ids,
    )
    card = CanvasCard(
        id="card-1", position=CORNER, source=CardSourceArtifact(artifact_ref=value)
    )
    document = CanvasDocument(
        nodes=(node("a", "demo.step"),), origins=(origin,), cards=(card,)
    )

    arranged = arrange_document(document, CATALOG)

    assert arranged.cards[0].position.x == 0
    assert arranged.nodes[0].position.x == 600


def test_source_card_uses_the_upper_output_row_regardless_of_its_height() -> None:
    value = artifact(1, TABLE)
    origin = CanvasOrigin(
        id="origin-1",
        to_node="a",
        to_port="table",
        value=value,
        source_card_ids=("card-1",),
    )
    card = CanvasCard(
        id="card-1",
        position=CORNER,
        layout=GraphPresentationCardLayout(width=500, body_height=700),
        source=CardSourceArtifact(artifact_ref=value),
    )
    document = CanvasDocument(
        nodes=(node("a", "demo.step"),), origins=(origin,), cards=(card,)
    )

    reader_type = getattr(canvas_layout, "_CanvasReader")
    [edge] = reader_type(document, CATALOG).edges()

    assert edge.source_port_row == 1


def test_a_graph_is_framed_clear_of_a_loose_node() -> None:
    members = tuple(
        node(node_id, operator_id).model_copy(update={"graph_id": "read"})
        for node_id, operator_id in (("a", "demo.step"), ("b", "demo.sink"))
    )
    document = CanvasDocument(
        graphs=(CanvasGraph(id="read", name="Read"),),
        nodes=(*members, node("loose", "demo.sink")),
        edges=(edge("a", "b"),),
    )

    arranged = arrange_document(document, CATALOG)

    first, second, loose = arranged.nodes
    corner = arranged.members_of("read").frame_corner()
    assert corner == GraphPoint(x=-50, y=-75)
    assert first.position == GraphPoint(x=0, y=0)
    assert second.position == GraphPoint(x=400, y=0)
    # The frame ends below the taller step: its 7 rows and 2 cells of padding.
    assert loose.position.y >= 7 * 25 + 2 * 25


def test_numbered_independent_graphs_follow_their_stage_names() -> None:
    second = node("second", "demo.sink").model_copy(update={"graph_id": "two"})
    first = node("first", "demo.sink", GraphPoint(x=0, y=1000)).model_copy(
        update={"graph_id": "one"}
    )
    document = CanvasDocument(
        graphs=(
            CanvasGraph(id="two", name="2. Transform"),
            CanvasGraph(id="one", name="1. Read"),
        ),
        nodes=(second, first),
    )

    arranged = arrange_document(document, CATALOG)

    by_id = {entry.id: entry for entry in arranged.nodes}
    assert by_id["first"].position.x < by_id["second"].position.x
    assert by_id["first"].position.y == by_id["second"].position.y

    settled = arrange_document(arranged, CATALOG)
    assert settled == arranged


def test_pinned_node_keeps_a_position_off_the_grid() -> None:
    held = node("a", "demo.step", GraphPoint(x=113, y=57))
    document = CanvasDocument(
        nodes=(held, node("b", "demo.step", GraphPoint(x=113, y=57))),
        edges=(edge("a", "b"),),
    )

    arranged = arrange_document(document, CATALOG, pinned_ids={"a"})

    assert arranged.nodes[0] == held
    assert arranged.nodes[1].position.x >= 113 + 300 + 4 * 25


def test_new_node_leaves_the_rest_of_the_document_alone() -> None:
    standing = (
        node("a", "demo.step", GraphPoint(x=13, y=7)),
        node("b", "demo.step", GraphPoint(x=413, y=7)),
    )
    new = node("new", "demo.sink")
    document = CanvasDocument(nodes=(*standing, new), edges=(edge("a", "new"),))

    placed = place_new_items(document, ["new"], CATALOG)

    assert placed.nodes[:2] == standing
    x, y = placed.nodes[2].position.x, placed.nodes[2].position.y
    assert x >= 13 + 300
    assert y + 100 <= 7 or y >= 7 + 7 * 25


def test_first_node_goes_clear_of_the_toolbars() -> None:
    document = CanvasDocument(nodes=(node("a", "demo.sink"),))

    placed = place_new_items(document, ["a"], CATALOG)

    assert placed.nodes[0].position == GraphPoint(x=100, y=125)
