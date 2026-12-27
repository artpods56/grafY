"""One catalog entry can expose different ports on every step of the canvas."""

from uuid import UUID

import httpx
import pytest
from grafy_client import (
    CatalogNode,
    CatalogPort,
    CatalogPortResolver,
    GrafyClient,
    GraphBuilder,
    GraphBuilderError,
    NodeCatalog,
    arrange_document,
    estimate_canvas_sizes,
    wire,
)
from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_client.models import CatalogConversion, CatalogConversionKey
from grafy_core.domain.graph_documents import (
    CanvasEdge,
    CanvasNode,
    GraphConversion,
    GraphPoint,
    GraphProjection,
)
from grafy_core.layout import CELL_SIZE
from grafy_core.nodes import PortShape
from grafy_testkit.http.transport import FakeTransport

TEXT = ArtifactTypeKey("scalar.text", 1)
TEXT_REF = ArtifactRef.from_key(artifact_id=UUID(int=1), key=TEXT)
TEXT_KEY = {"id": "scalar.text", "schema_version": 1}
QUERY = {"name": "query", "artifact_type": TEXT_KEY}
RESULT = {"name": "result", "artifact_type": TEXT_KEY}
OPERATOR = CatalogNode(
    operator_id="demo.dynamic",
    operator_version=1,
    plugin_slug="demo",
    pack_slugs=(),
    task_slugs=(),
    title="Dynamic",
    description="",
    config_schema={
        "type": "object",
        "properties": {
            "shape": {"type": "string", "default": "many"},
            "manifest": {"x-grafy-hidden": True},
        },
    },
    input_schema={},
    output_schema={},
    dynamic_ports_config_field="manifest",
    inputs=(
        CatalogPort(
            name="seed",
            direction="input",
            artifact_type=TEXT,
            shape=PortShape.ONE,
            accepted_shapes=(PortShape.ONE,),
            shape_field="shape",
            required=False,
        ),
    ),
    outputs=(
        CatalogPort(
            name="echo",
            direction="output",
            artifact_type=TEXT,
            shape=PortShape.ONE,
            accepted_shapes=(PortShape.ONE,),
            shape_field="shape",
        ),
    ),
)
CATALOG = NodeCatalog(
    packs=(),
    areas=(),
    tasks=(),
    plugins=(),
    artifact_types=(),
    artifact_conversions=(),
    nodes=(OPERATOR,),
)


async def test_catalog_reads_the_wire_manifest_field(
    client: GrafyClient, transport: FakeTransport
) -> None:
    node = wire.NodeSpecResponse(
        operator_id="demo.dynamic",
        operator_version=1,
        plugin_slug="demo",
        pack_slugs=[],
        task_slugs=[],
        title="Dynamic",
        description="",
        config_schema={"type": "object"},
        input_schema={},
        output_schema={},
        inputs=[],
        outputs=[],
        dynamic_ports_config_field="manifest",
    )
    payload = wire.NodeRegistryResponse(
        areas=[],
        artifact_conversions=[],
        artifact_types=[],
        nodes=[node],
        packs=[],
        plugins=[],
        tasks=[],
    )
    transport.replies.append(
        httpx.Response(200, json=payload.model_dump(mode="json", exclude_unset=True))
    )

    catalog = await client.catalog.get(UUID(int=1))

    assert catalog.nodes[0].dynamic_ports_config_field == "manifest"


@pytest.mark.parametrize(
    "config",
    [{}, {"manifest": None}, {"manifest": "broken"}, {"manifest": {"inputs": {}}}],
)
def test_missing_or_unreadable_manifest_leaves_static_ports(
    config: dict[str, object],
) -> None:
    node = CanvasNode(
        kind="builtin",
        id="step",
        operator_id=OPERATOR.operator_id,
        operator_version=1,
        position=GraphPoint(x=0, y=0),
        config=config,
    )

    ports = CatalogPortResolver(CATALOG).ports_of(node)

    assert ports is not None
    assert [(p.name, p.shape) for p in ports.inputs] == [("seed", PortShape.MANY)]
    assert [(p.name, p.shape) for p in ports.outputs] == [("echo", PortShape.MANY)]


def test_resolver_keeps_the_first_valid_declaration_in_each_direction() -> None:
    node = CanvasNode(
        kind="builtin",
        id="step",
        operator_id=OPERATOR.operator_id,
        operator_version=1,
        position=GraphPoint(x=0, y=0),
        config={
            "shape": "one",
            "manifest": {
                "inputs": [
                    {
                        "name": "bad",
                        "artifact_type": {"id": "scalar.text", "schema_version": True},
                    },
                    {**QUERY, "name": "seed"},
                    {**QUERY, "required": False},
                    {**QUERY, "shape": "many"},
                ],
                "outputs": [QUERY, {**RESULT, "shape": "many"}],
            },
        },
    )

    ports = CatalogPortResolver(CATALOG).ports_of(node)

    assert ports is not None
    assert [(p.name, p.required, p.accepted_shapes) for p in ports.inputs] == [
        ("seed", False, (PortShape.ONE,)),
        ("query", False, (PortShape.ONE,)),
    ]
    assert [(p.name, p.shape) for p in ports.outputs] == [
        ("echo", PortShape.ONE),
        ("query", PortShape.ONE),
        ("result", PortShape.MANY),
    ]


def test_schema_fields_reserve_names_only_in_their_own_direction() -> None:
    operator = OPERATOR.model_copy(
        update={
            "input_schema": {"properties": {"prompt": {}}},
            "output_schema": {"properties": {"metadata": {}}},
        }
    )
    catalog = CATALOG.model_copy(update={"nodes": (operator,)})
    ports = [{**QUERY, "name": name} for name in ("prompt", "metadata")]
    builder = GraphBuilder(catalog)
    step = builder.add_catalog_node(
        "demo.dynamic", {"manifest": {"inputs": ports, "outputs": ports}}
    )
    canvas = builder.build(open_inputs=True)

    resolved = CatalogPortResolver(catalog).ports_of(canvas.nodes[0])

    assert resolved is not None
    assert [port.name for port in resolved.inputs] == ["seed", "metadata"]
    assert [port.name for port in resolved.outputs] == ["echo", "prompt"]
    with pytest.raises(GraphBuilderError, match="no input port 'prompt'"):
        step.input("prompt")
    with pytest.raises(GraphBuilderError, match="no output port 'metadata'"):
        step.output("metadata")


@pytest.mark.parametrize("feed", ["edge", "origin"])
def test_map_rejects_non_port_output_schema_fields(feed: str) -> None:
    operator = OPERATOR.model_copy(
        update={"output_schema": {"properties": {"echo": {}, "metadata": {}}}}
    )
    builder = GraphBuilder(CATALOG.model_copy(update={"nodes": (operator,)}))
    source = builder.add_catalog_node("demo.dynamic", {})
    step = builder.add_catalog_node("demo.dynamic", {"shape": "one"})
    sequence = ArtifactRefSequence.from_key(key=TEXT, item_refs=[TEXT_REF])
    before = builder.build()

    with pytest.raises(GraphBuilderError, match="non-port fields: metadata"):
        if feed == "edge":
            builder.connect(
                source.output("echo"), step.input("seed"), collection_mode="map"
            )
        else:
            builder.place(step.input("seed"), sequence, collection_mode="map")

    after = builder.build()
    assert after == before


def test_dynamic_inputs_are_required_unless_declared_optional() -> None:
    builder = GraphBuilder(CATALOG)
    step = builder.add_catalog_node(
        "demo.dynamic",
        {"manifest": {"inputs": [QUERY, {**QUERY, "name": "hint", "required": False}]}},
    )

    with pytest.raises(GraphBuilderError, match="required input 'query'"):
        builder.build()

    builder.place(step.input("query"), TEXT_REF)
    canvas = builder.build()

    assert [(o.to_port, o.value) for o in canvas.origins] == [("query", TEXT_REF)]


def test_mapped_dynamic_ports_still_wire_as_lists_after_reloading() -> None:
    builder = GraphBuilder(CATALOG)
    source = builder.add_catalog_node(
        "demo.dynamic",
        {"shape": "one", "manifest": {"inputs": [QUERY], "outputs": [RESULT]}},
        node_id="source",
    )
    sequence = ArtifactRefSequence.from_key(key=TEXT, item_refs=[TEXT_REF])
    builder.place(source.input("query"), sequence, collection_mode="map")
    before = builder.build()

    loaded = GraphBuilder.from_document(CATALOG, before)
    restored = loaded.build()

    assert restored == before
    step = loaded.add_catalog_node(
        "demo.dynamic",
        {"shape": "one", "manifest": {"inputs": [QUERY], "outputs": [RESULT]}},
        node_id="step",
    )
    sink = loaded.add_catalog_node("demo.dynamic", {}, node_id="sink")

    loaded.connect(
        loaded.node("source").output("result"),
        step.input("query"),
        collection_mode="map",
    )
    loaded.connect(step.output("result"), sink.input("seed"))
    canvas = loaded.build()

    assert [(e.from_port, e.to_port, e.collection_mode) for e in canvas.edges] == [
        ("result", "query", "map"),
        ("result", "seed", "direct"),
    ]
    assert canvas.origins == before.origins


def test_configured_static_shape_controls_connections_to_dynamic_inputs() -> None:
    builder = GraphBuilder(CATALOG)
    source = builder.add_catalog_node("demo.dynamic", {})
    target = builder.add_catalog_node("demo.dynamic", {"manifest": {"inputs": [QUERY]}})

    with pytest.raises(GraphBuilderError, match="shape 'many'"):
        builder.connect(source.output("echo"), target.input("query"))

    builder.configure_node(source, {"shape": "one"})
    builder.connect(source.output("echo"), target.input("query"))
    canvas = builder.build()

    assert canvas.edges[0].to_port == "query"


def test_reconfiguration_refreshes_handles_and_rejects_stale_ports() -> None:
    builder = GraphBuilder(CATALOG)
    step = builder.add_catalog_node(
        "demo.dynamic", {"manifest": {"inputs": [QUERY], "outputs": [RESULT]}}
    )
    stale_input = step.input("query")
    stale_output = step.output("result")
    replacement = {"manifest": {"inputs": [{**QUERY, "name": "new"}]}}

    builder.configure_node(step, replacement)

    with pytest.raises(GraphBuilderError, match="no input port 'query'"):
        builder.place(stale_input, TEXT_REF)
    with pytest.raises(GraphBuilderError, match="no output port 'result'"):
        builder.add_output_card(stale_output)
    with pytest.raises(GraphBuilderError, match="no output port 'result'"):
        step.output("result")

    builder.place(step.input("new"), TEXT_REF)
    canvas = builder.build()

    assert canvas.nodes[0].config_dict() == replacement
    assert canvas.origins[0].to_port == "new"


def test_builder_ignores_invalid_ports_without_hiding_valid_siblings() -> None:
    builder = GraphBuilder(CATALOG)
    step = builder.add_catalog_node(
        "demo.dynamic", {"manifest": {"inputs": [{"name": "broken"}, QUERY]}}
    )

    with pytest.raises(GraphBuilderError, match="no input port 'broken'"):
        step.input("broken")
    builder.place(step.input("query"), TEXT_REF)
    canvas = builder.build()

    assert canvas.origins[0].to_port == "query"


def test_dynamic_inputs_check_value_shape_and_type() -> None:
    builder = GraphBuilder(CATALOG)
    step = builder.add_catalog_node(
        "demo.dynamic", {"manifest": {"inputs": [{**QUERY, "shape": "many"}]}}
    )
    tables = ArtifactRefSequence.from_key(
        key=ArtifactTypeKey("table.data", 1), item_refs=[]
    )

    with pytest.raises(GraphBuilderError, match="does not accept a 'one'"):
        builder.place(step.input("query"), TEXT_REF)
    with pytest.raises(GraphBuilderError, match="does not accept table.data@1"):
        builder.place(step.input("query"), tables)

    canvas = builder.build(open_inputs=True)
    assert canvas.origins == ()


def test_layout_counts_instance_rows_and_sizes_cards_by_dynamic_output_type() -> None:
    builder = GraphBuilder(CATALOG)
    builder.add_catalog_node("demo.dynamic", {}, node_id="empty")
    step = builder.add_catalog_node(
        "demo.dynamic",
        {
            "manifest": {
                "inputs": [{**QUERY, "name": f"query{i}"} for i in range(5)],
                "outputs": [
                    {
                        "name": "rows",
                        "artifact_type": {"id": "table.data", "schema_version": 1},
                    }
                ],
            }
        },
        node_id="step",
    )
    card = builder.add_output_card(step.output("rows"))
    canvas = builder.build(open_inputs=True)

    sizes = estimate_canvas_sizes(canvas, CATALOG)
    arranged = arrange_document(canvas, CATALOG)

    # Five extra input rows and two extra rows in the result drawer.
    assert sizes["step"][1] == sizes["empty"][1] + 7
    assert sizes[card.card_id] == (20, 12)
    layout = arranged.cards[0].layout
    assert layout is not None
    assert (layout.width, layout.body_height) == (20 * CELL_SIZE, 12 * CELL_SIZE)


def test_invalid_reconfiguration_preserves_an_existing_connection() -> None:
    builder = GraphBuilder(CATALOG)
    source = builder.add_catalog_node(
        "demo.dynamic", {"manifest": {"outputs": [RESULT]}}
    )
    target = builder.add_catalog_node("demo.dynamic", {"manifest": {"inputs": [QUERY]}})
    builder.connect(source.output("result"), target.input("query"))
    before = builder.build()

    with pytest.raises(GraphBuilderError, match="shape 'many'"):
        builder.configure_node(
            source, {"manifest": {"outputs": [{**RESULT, "shape": "many"}]}}
        )

    after = builder.build()
    assert after == before


def test_removing_an_input_would_orphan_a_placed_artifact() -> None:
    builder = GraphBuilder(CATALOG)
    step = builder.add_catalog_node("demo.dynamic", {"manifest": {"inputs": [QUERY]}})
    builder.place(step.input("query"), TEXT_REF)
    before = builder.build()

    with pytest.raises(GraphBuilderError, match="no input port 'query'"):
        builder.configure_node(step, {})

    after = builder.build()
    assert after == before


def test_reconfiguring_a_loaded_node_preserves_its_output_card() -> None:
    builder = GraphBuilder(CATALOG)
    step = builder.add_catalog_node(
        "demo.dynamic", {"manifest": {"outputs": [RESULT]}}, node_id="step"
    )
    builder.add_output_card(step.output("result"))
    before = builder.build()
    loaded = GraphBuilder.from_document(CATALOG, before)

    with pytest.raises(GraphBuilderError, match="no output port 'result'"):
        loaded.configure_node(loaded.node("step"), {})

    after = loaded.build()
    assert after == before


@pytest.mark.parametrize("feed", ["edge", "origin"])
def test_mapping_a_sequence_to_a_many_input_delivers_a_list_per_item(feed: str) -> None:
    builder = GraphBuilder(CATALOG)
    source = builder.add_catalog_node("demo.dynamic", {})
    step = builder.add_catalog_node(
        "demo.dynamic",
        {"shape": "one", "manifest": {"inputs": [{**QUERY, "shape": "many"}]}},
    )
    sink = builder.add_catalog_node("demo.dynamic", {})
    sequence = ArtifactRefSequence.from_key(key=TEXT, item_refs=[TEXT_REF])

    if feed == "edge":
        builder.connect(
            source.output("echo"), step.input("query"), collection_mode="map"
        )
    else:
        builder.place(step.input("query"), sequence, collection_mode="map")
    builder.connect(step.output("echo"), sink.input("seed"))
    canvas = builder.build()

    driver = canvas.edges[0] if feed == "edge" else canvas.origins[0]
    assert driver.collection_mode == "map"
    assert canvas.edges[-1].collection_mode == "direct"


@pytest.mark.parametrize("feed", ["edge", "origin"])
@pytest.mark.parametrize("output_shape", [None, "many"])
def test_mapping_requires_at_least_one_output_and_all_outputs_scalar(
    feed: str,
    output_shape: str | None,
) -> None:
    dynamic = OPERATOR.model_copy(update={"outputs": ()})
    builder = GraphBuilder(CATALOG.model_copy(update={"nodes": (dynamic,)}))
    source = builder.add_catalog_node(
        "demo.dynamic", {"manifest": {"outputs": [{**RESULT, "shape": "many"}]}}
    )
    outputs = (
        []
        if output_shape is None
        else [RESULT, {**RESULT, "name": "other", "shape": output_shape}]
    )
    step = builder.add_catalog_node(
        "demo.dynamic", {"shape": "one", "manifest": {"outputs": outputs}}
    )
    sequence = ArtifactRefSequence.from_key(key=TEXT, item_refs=[TEXT_REF])
    before = builder.build()

    with pytest.raises(GraphBuilderError, match="MAP (invocation|output)"):
        if feed == "edge":
            builder.connect(
                source.output("result"), step.input("seed"), collection_mode="map"
            )
        else:
            builder.place(step.input("seed"), sequence, collection_mode="map")

    after = builder.build()
    assert after == before


@pytest.mark.parametrize("outputs", [[], [{**RESULT, "shape": "many"}]])
def test_reconfiguring_mapped_outputs_is_checked_before_applying_the_edit(
    outputs: list[dict[str, object]],
) -> None:
    dynamic = OPERATOR.model_copy(update={"outputs": ()})
    builder = GraphBuilder(CATALOG.model_copy(update={"nodes": (dynamic,)}))
    step = builder.add_catalog_node(
        "demo.dynamic", {"shape": "one", "manifest": {"outputs": [RESULT]}}
    )
    sequence = ArtifactRefSequence.from_key(key=TEXT, item_refs=[TEXT_REF])
    builder.place(step.input("seed"), sequence, collection_mode="map")
    before = builder.build()

    with pytest.raises(GraphBuilderError, match="MAP (invocation|output)"):
        builder.configure_node(step, {"shape": "one", "manifest": {"outputs": outputs}})

    after = builder.build()
    assert after == before


@pytest.mark.parametrize("feed", ["edge", "origin"])
@pytest.mark.parametrize("map_first", [True, False])
def test_mapping_and_a_scalar_consumer_conflict_in_either_order(
    feed: str, map_first: bool
) -> None:
    builder = GraphBuilder(CATALOG)
    source = builder.add_catalog_node("demo.dynamic", {})
    step = builder.add_catalog_node("demo.dynamic", {"shape": "one"})
    sink = builder.add_catalog_node("demo.dynamic", {"shape": "one"})
    sequence = ArtifactRefSequence.from_key(key=TEXT, item_refs=[TEXT_REF])

    def map_step() -> None:
        if feed == "edge":
            builder.connect(
                source.output("echo"), step.input("seed"), collection_mode="map"
            )
        else:
            builder.place(step.input("seed"), sequence, collection_mode="map")

    if map_first:
        map_step()
    else:
        builder.connect(step.output("echo"), sink.input("seed"))
    before = builder.build()

    with pytest.raises(GraphBuilderError, match="shape 'many'"):
        if map_first:
            builder.connect(step.output("echo"), sink.input("seed"))
        else:
            map_step()

    after = builder.build()
    assert after == before


def _called_graph(
    *, nested: bool = False, catalog: NodeCatalog = CATALOG
) -> GraphBuilder:
    builder = GraphBuilder(catalog)
    builder.add_graph("callee", name="Callee")
    builder.add_catalog_node(
        "demo.dynamic",
        {"shape": "one", "manifest": {"inputs": [QUERY], "outputs": [RESULT]}},
        graph_id="callee",
        node_id="owner",
    )
    builder.add_catalog_node(
        "demo.dynamic", {"shape": "one"}, graph_id="callee", node_id="consumer"
    )
    call = CanvasNode(
        kind="call",
        id="call",
        operator_id="callee",
        operator_version=1,
        position=GraphPoint(x=0, y=0),
    )
    calls = [call]
    if nested:
        builder.add_graph("wrapper", name="Wrapper")
        calls = [
            call.model_copy(update={"id": "inner", "graph_id": "wrapper"}),
            call.model_copy(update={"operator_id": "wrapper"}),
        ]
    canvas = builder.build(open_inputs=True)
    return GraphBuilder.from_document(
        catalog, canvas.with_changes(nodes=(*canvas.nodes, *calls))
    )


@pytest.mark.parametrize("feed", ["edge", "origin"])
@pytest.mark.parametrize("map_first", [True, False])
def test_mapping_a_call_conflicts_with_an_inner_scalar_consumer_in_either_order(
    feed: str, map_first: bool
) -> None:
    builder = _called_graph()
    source = builder.add_catalog_node("demo.dynamic", {})
    query = builder.node("call").input("query")
    result = builder.node("owner").output("result")
    consumer = builder.node("consumer").input("seed")
    sequence = ArtifactRefSequence.from_key(key=TEXT, item_refs=[TEXT_REF])

    def map_call() -> None:
        if feed == "edge":
            builder.connect(source.output("echo"), query, collection_mode="map")
        else:
            builder.place(query, sequence, collection_mode="map")

    if map_first:
        map_call()
    else:
        builder.connect(result, consumer)
    before = builder.build(open_inputs=True)

    with pytest.raises(GraphBuilderError, match="shape 'many'"):
        if map_first:
            builder.connect(result, consumer)
        else:
            map_call()

    after = builder.build(open_inputs=True)
    assert after == before


def test_a_constant_inside_a_callee_cannot_hide_a_mapped_call_input() -> None:
    builder = _called_graph()
    sequence = ArtifactRefSequence.from_key(key=TEXT, item_refs=[TEXT_REF])
    builder.place(builder.node("call").input("query"), sequence, collection_mode="map")
    before = builder.build(open_inputs=True)

    with pytest.raises(GraphBuilderError, match="no input port 'query'"):
        builder.place(builder.node("owner").input("query"), TEXT_REF)

    after = builder.build(open_inputs=True)
    assert after == before


@pytest.mark.parametrize("feed", ["edge", "origin"])
def test_direct_wiring_inside_a_callee_includes_the_new_plug(feed: str) -> None:
    seed = OPERATOR.inputs[0].model_copy(
        update={"variadic": True, "instance_plugs": True}
    )
    operator = OPERATOR.model_copy(update={"inputs": (seed,)})
    builder = _called_graph(catalog=CATALOG.model_copy(update={"nodes": (operator,)}))
    target = builder.node("consumer").input("seed")

    if feed == "edge":
        builder.connect(builder.node("owner").output("result"), target)
    else:
        builder.place(target, TEXT_REF)
    canvas = builder.build(open_inputs=True)

    (plug,) = canvas.get_node("consumer").input_plugs
    wire = canvas.edges[0] if feed == "edge" else canvas.origins[0]
    assert wire.to_plug == plug.id
    assert plug.port == "seed"


@pytest.mark.parametrize("nested", [False, True])
def test_reconfiguration_cannot_orphan_a_call_output_card(nested: bool) -> None:
    builder = _called_graph(nested=nested)
    builder.add_output_card(builder.node("call").output("result"))
    before = builder.build(open_inputs=True)

    with pytest.raises(GraphBuilderError, match="call has no output port 'result'"):
        builder.configure_node(builder.node("owner"), {"manifest": {"inputs": [QUERY]}})

    after = builder.build(open_inputs=True)
    assert after == before


def test_reconfiguration_cannot_rename_a_sibling_output_with_a_call_card() -> None:
    builder = _called_graph()
    builder.add_output_card(builder.node("call").output("result"))
    before = builder.build(open_inputs=True)

    with pytest.raises(GraphBuilderError, match="call has no output port 'result'"):
        builder.configure_node(
            builder.node("consumer"),
            {"shape": "one", "manifest": {"outputs": [RESULT]}},
        )

    after = builder.build(open_inputs=True)
    assert after == before


def test_a_call_maps_only_the_step_owning_the_input() -> None:
    builder = GraphBuilder(CATALOG)
    builder.add_graph("callee", name="Callee")
    builder.add_catalog_node(
        "demo.dynamic",
        {"shape": "one", "manifest": {"inputs": [QUERY], "outputs": [RESULT]}},
        graph_id="callee",
        node_id="owner",
    )
    builder.add_catalog_node(
        "demo.dynamic",
        {"manifest": {"outputs": [{**RESULT, "name": "unmapped"}]}},
        graph_id="callee",
        node_id="other",
    )
    canvas = builder.build(open_inputs=True)
    call = CanvasNode(
        kind="call",
        id="call",
        operator_id="callee",
        operator_version=1,
        position=GraphPoint(x=0, y=0),
    )
    loaded = GraphBuilder.from_document(
        CATALOG, canvas.with_changes(nodes=(*canvas.nodes, call))
    )
    handle = loaded.node("call")
    sink = loaded.add_catalog_node("demo.dynamic", {})
    scalar_sink = loaded.add_catalog_node("demo.dynamic", {"shape": "one"})
    sequence = ArtifactRefSequence.from_key(key=TEXT, item_refs=[TEXT_REF])

    loaded.place(handle.input("query"), sequence, collection_mode="map")
    loaded.connect(handle.output("result"), sink.input("seed"))
    loaded.connect(handle.output("unmapped"), scalar_sink.input("seed"))
    before = loaded.build(open_inputs=True)

    assert before.origins[0].to_node == "call"
    with pytest.raises(GraphBuilderError, match="MAP output 'echo'"):
        loaded.configure_node(
            loaded.node("owner"), {"manifest": {"inputs": [QUERY], "outputs": [RESULT]}}
        )

    after = loaded.build(open_inputs=True)
    assert after == before


@pytest.mark.parametrize(
    ("shape", "error"),
    [("many", "MAP output 'echo'"), ("one", "shape 'many'")],
)
def test_mapping_a_call_checks_hidden_outputs_and_their_consumers(
    shape: str, error: str
) -> None:
    builder = GraphBuilder(CATALOG)
    builder.add_graph("callee", name="Callee")
    owner = builder.add_catalog_node(
        "demo.dynamic",
        {"shape": shape, "manifest": {"inputs": [QUERY], "outputs": [RESULT]}},
        graph_id="callee",
    )
    consumer = builder.add_catalog_node(
        "demo.dynamic", {"shape": shape}, graph_id="callee"
    )
    builder.connect(owner.output("echo"), consumer.input("seed"))
    source = builder.add_catalog_node("demo.dynamic", {}, node_id="source")
    canvas = builder.build(open_inputs=True)
    call = CanvasNode(
        kind="call",
        id="call",
        operator_id="callee",
        operator_version=1,
        position=GraphPoint(x=0, y=0),
    )
    loaded = GraphBuilder.from_document(
        CATALOG, canvas.with_changes(nodes=(*canvas.nodes, call))
    )

    with pytest.raises(GraphBuilderError, match=error):
        loaded.connect(
            loaded.node(source.node_id).output("echo"),
            loaded.node("call").input("query"),
            collection_mode="map",
        )

    after = loaded.build(open_inputs=True)
    assert after.edges == canvas.edges


def test_a_disabled_map_edge_leaves_a_required_input_open_for_direct_wiring() -> None:
    builder = GraphBuilder(CATALOG)
    source = builder.add_catalog_node("demo.dynamic", {}, node_id="source")
    target = builder.add_catalog_node(
        "demo.dynamic",
        {"shape": "one", "manifest": {"inputs": [QUERY]}},
        node_id="target",
    )
    builder.connect(source.output("echo"), target.input("query"), collection_mode="map")
    canvas = builder.build()
    disabled = canvas.edges[0].model_copy(update={"enabled": False})
    loaded = GraphBuilder.from_document(CATALOG, canvas.with_changes(edges=(disabled,)))

    with pytest.raises(GraphBuilderError, match="required input 'query'"):
        loaded.build()

    scalar = loaded.add_catalog_node("demo.dynamic", {"shape": "one"})
    loaded.connect(scalar.output("echo"), loaded.node("target").input("query"))
    after = loaded.build()

    assert after.edges[0] == disabled
    assert after.edges[1].collection_mode == "direct"


def test_a_disabled_return_edge_allows_configuration_and_another_input_wire() -> None:
    builder = GraphBuilder(CATALOG)
    first = builder.add_catalog_node("demo.dynamic", {"shape": "one"}, node_id="first")
    second = builder.add_catalog_node(
        "demo.dynamic", {"shape": "one"}, node_id="second"
    )
    builder.add_catalog_node("demo.dynamic", {}, node_id="third")
    builder.connect(first.output("echo"), second.input("seed"))
    canvas = builder.build()
    disabled = CanvasEdge(
        id="return",
        from_node="second",
        from_port="echo",
        to_node="first",
        to_port="seed",
        enabled=False,
    )
    loaded = GraphBuilder.from_document(
        CATALOG, canvas.with_changes(edges=(*canvas.edges, disabled))
    )

    loaded.configure_node(loaded.node("third"), {"shape": "one"})
    loaded.connect(
        loaded.node("third").output("echo"), loaded.node("first").input("seed")
    )
    after = loaded.build()

    assert after.nodes[2].config_dict() == {"shape": "one"}
    assert after.edges[:2] == (*canvas.edges, disabled)
    assert after.edges[-1].from_node == "third"


LANGUAGE = CatalogPort(
    name="config.language",
    config_field="language",
    direction="input",
    artifact_type=TEXT,
    shape=PortShape.ONE,
    accepted_shapes=(PortShape.ONE,),
    required=False,
)
SETTINGS = OPERATOR.model_copy(update={"config_input_ports": (LANGUAGE,)})
INTEGER_KEY = {"id": "scalar.integer", "schema_version": 1}


@pytest.mark.parametrize("change", [{"shape": "many"}, {"artifact_type": INTEGER_KEY}])
def test_config_wires_keep_their_scalar_shape_and_type(
    change: dict[str, object],
) -> None:
    catalog = CATALOG.model_copy(update={"nodes": (SETTINGS,)})
    builder = GraphBuilder(catalog)
    source = builder.add_catalog_node(
        "demo.dynamic", {"manifest": {"outputs": [RESULT]}}, node_id="source"
    )
    sink = builder.add_catalog_node("demo.dynamic", {})
    builder.connect(source.output("result"), sink.input("config.language"))
    before = builder.build()
    loaded = GraphBuilder.from_document(catalog, before)

    with pytest.raises(
        GraphBuilderError, match="shape 'many'|artifact type scalar.integer"
    ):
        loaded.configure_node(
            loaded.node("source"), {"manifest": {"outputs": [{**RESULT, **change}]}}
        )

    after = loaded.build()
    assert after == before


def test_a_setting_cannot_receive_a_mapped_input() -> None:
    builder = GraphBuilder(CATALOG.model_copy(update={"nodes": (SETTINGS,)}))
    source = builder.add_catalog_node("demo.dynamic", {})
    sink = builder.add_catalog_node("demo.dynamic", {})

    with pytest.raises(GraphBuilderError, match="Cannot map setting"):
        builder.connect(
            source.output("echo"), sink.input("config.language"), collection_mode="map"
        )

    after = builder.build()
    assert after.edges == ()


@pytest.mark.parametrize("target", ["config.language", "query"])
def test_wiring_projects_before_converting_and_rejects_an_undeclared_path(
    target: str,
) -> None:
    record = {"id": "demo.record", "schema_version": 1}
    projection = {"path": ["language"], "target_artifact_type": INTEGER_KEY}
    conversion = CatalogConversion(
        key=CatalogConversionKey(id="integer.text", version=1),
        source_artifact_type=ArtifactTypeKey("scalar.integer", 1),
        target_artifact_type=TEXT,
        title="Integer to text",
    )
    catalog = CATALOG.model_copy(
        update={
            "nodes": (SETTINGS,),
            "artifact_types": ({"key": record, "field_projections": [projection]},),
            "artifact_conversions": (conversion,),
        }
    )
    builder = GraphBuilder(catalog)
    result = {**RESULT, "artifact_type": record}
    builder.add_catalog_node(
        "demo.dynamic", {"manifest": {"outputs": [result]}}, node_id="source"
    )
    builder.add_catalog_node(
        "demo.dynamic",
        {"manifest": {"inputs": [{**QUERY, "required": False}]}},
        node_id="sink",
    )
    edge = CanvasEdge(
        id="project",
        from_node="source",
        from_port="result",
        to_node="sink",
        to_port=target,
        projection=GraphProjection(path=("language",)),
        conversion_path=(GraphConversion(id="integer.text", version=1),),
    )
    loaded = GraphBuilder.from_document(
        catalog, builder.build().with_changes(edges=(edge,))
    )
    source = loaded.node("source")

    loaded.configure_node(source, {"shape": "one", "manifest": {"outputs": [result]}})
    before = loaded.build()

    assert before.edges == (edge,)
    with pytest.raises(GraphBuilderError, match="no declared projection 'language'"):
        loaded.configure_node(
            source, {"shape": "one", "manifest": {"outputs": [RESULT]}}
        )

    after = loaded.build()
    assert after == before
