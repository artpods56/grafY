from typing import Annotated, Any, ClassVar, override
from uuid import UUID

import pytest
from grafy_client import (
    CatalogConversion,
    CatalogConversionKey,
    CatalogNode,
    CatalogPort,
    GraphBuilder,
    GraphBuilderError,
    NodeCatalog,
)
from grafy_core.contracts.artifacts import MarkdownValue
from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    ArtifactTypeKey,
    NoConfig,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.domain.graph_documents import (
    CardSourceArtifact,
    CardSourceOutput,
    GraphConversion,
    GraphPoint,
)
from grafy_core.nodes import (
    ArtifactTypeVariable,
    Binds,
    Node,
    NodeExecutionContext,
    Plugs,
    PortShape,
    Ref,
    RefSequence,
)

TEXT = ArtifactTypeKey("scalar.text", 1)
MARKDOWN = ArtifactTypeKey("text.markdown", 1)
T = ArtifactTypeVariable("T")


class TextConfig(NodeConfig):
    text: str


class EmptyInput(NodeInput):
    pass


class TextOutput(NodeOutput):
    text: str


class TextNode(Node[TextConfig, EmptyInput, TextOutput]):
    operator_id: ClassVar[str] = "text.input"
    operator_version: ClassVar[int] = 1
    plugin_slug: ClassVar[str] = "text"
    title: ClassVar[str] = "Text"
    description: ClassVar[str] = "Produces text."

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: TextConfig,
        inputs: EmptyInput,
        /,
    ) -> TextOutput:
        del context, inputs
        return TextOutput(text=config.text)


class CollectInput(NodeInput):
    items: Annotated[
        list[Ref[Any] | RefSequence[Any]],
        Plugs(variadic=True, instance=True),
        Binds("T"),
    ]


class CollectOutput(NodeOutput):
    items: Annotated[RefSequence[Any], Binds("T")]


class CollectNode(Node[NoConfig, CollectInput, CollectOutput]):
    operator_id: ClassVar[str] = "test.sequence.collect"
    operator_version: ClassVar[int] = 1
    plugin_slug: ClassVar[str] = "sequence"
    title: ClassVar[str] = "Collect"
    description: ClassVar[str] = "Collects ordered artifacts."

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: NoConfig,
        inputs: CollectInput,
        /,
    ) -> CollectOutput:
        del context, config, inputs
        raise NotImplementedError


class MarkdownInput(NodeInput):
    markdown: MarkdownValue


class EmptyOutput(NodeOutput):
    pass


class MarkdownNode(Node[NoConfig, MarkdownInput, EmptyOutput]):
    operator_id: ClassVar[str] = "markdown.consume"
    operator_version: ClassVar[int] = 1
    plugin_slug: ClassVar[str] = "test.markdown"
    title: ClassVar[str] = "Markdown consumer"
    description: ClassVar[str] = "Consumes Markdown."

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: NoConfig,
        inputs: MarkdownInput,
        /,
    ) -> EmptyOutput:
        del context, config, inputs
        return EmptyOutput()


class TransformInput(NodeInput):
    text: str


class TransformOutput(NodeOutput):
    text: str


class TransformNode(Node[NoConfig, TransformInput, TransformOutput]):
    operator_id: ClassVar[str] = "text.transform"
    operator_version: ClassVar[int] = 1
    plugin_slug: ClassVar[str] = "text"
    title: ClassVar[str] = "Transform"
    description: ClassVar[str] = "Transforms text."

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: NoConfig,
        inputs: TransformInput,
        /,
    ) -> TransformOutput:
        del context, config
        return TransformOutput(text=inputs.text)


def _catalog() -> NodeCatalog:
    return NodeCatalog(
        packs=(),
        areas=(),
        tasks=(),
        plugins=(),
        artifact_types=(),
        nodes=(
            CatalogNode(
                pack_slugs=(),
                task_slugs=(),
                origin="builtin",
                operator_id="text.input",
                operator_version=1,
                plugin_slug="text",
                title="Text",
                description="Produces text.",
                config_schema=TextConfig.model_json_schema(),
                input_schema=EmptyInput.model_json_schema(),
                output_schema=TextOutput.model_json_schema(),
                inputs=(),
                outputs=(
                    CatalogPort(
                        name="text",
                        direction="output",
                        artifact_type=TEXT,
                        shape=PortShape.ONE,
                        accepted_shapes=(PortShape.ONE,),
                    ),
                ),
                runnable=True,
            ),
            CatalogNode(
                pack_slugs=(),
                task_slugs=(),
                origin="builtin",
                operator_id="test.sequence.collect",
                operator_version=1,
                plugin_slug="sequence",
                title="Collect",
                description="Collects ordered artifacts.",
                config_schema=NoConfig.model_json_schema(),
                input_schema=CollectInput.model_json_schema(),
                output_schema=CollectOutput.model_json_schema(),
                inputs=(
                    CatalogPort(
                        name="items",
                        direction="input",
                        artifact_type_variable="T",
                        shape=PortShape.ONE,
                        accepted_shapes=(PortShape.ONE, PortShape.MANY),
                        variadic=True,
                        instance_plugs=True,
                    ),
                ),
                outputs=(
                    CatalogPort(
                        name="items",
                        direction="output",
                        artifact_type_variable="T",
                        shape=PortShape.MANY,
                        accepted_shapes=(PortShape.MANY,),
                    ),
                ),
                runnable=True,
            ),
            CatalogNode(
                pack_slugs=(),
                task_slugs=(),
                origin="builtin",
                operator_id="markdown.consume",
                operator_version=1,
                plugin_slug="test.markdown",
                title="Markdown consumer",
                description="Consumes Markdown.",
                config_schema=NoConfig.model_json_schema(),
                input_schema=MarkdownInput.model_json_schema(),
                output_schema=EmptyOutput.model_json_schema(),
                inputs=(
                    CatalogPort(
                        name="markdown",
                        direction="input",
                        artifact_type=MARKDOWN,
                        shape=PortShape.ONE,
                        accepted_shapes=(PortShape.ONE,),
                    ),
                ),
                outputs=(),
                runnable=True,
            ),
            CatalogNode(
                pack_slugs=(),
                task_slugs=(),
                origin="builtin",
                operator_id="text.transform",
                operator_version=1,
                plugin_slug="text",
                title="Transform",
                description="Transforms text.",
                config_schema=NoConfig.model_json_schema(),
                input_schema=TransformInput.model_json_schema(),
                output_schema=TransformOutput.model_json_schema(),
                inputs=(
                    CatalogPort(
                        name="text",
                        direction="input",
                        artifact_type=TEXT,
                        shape=PortShape.ONE,
                        accepted_shapes=(PortShape.ONE,),
                    ),
                ),
                outputs=(
                    CatalogPort(
                        name="text",
                        direction="output",
                        artifact_type=TEXT,
                        shape=PortShape.ONE,
                        accepted_shapes=(PortShape.ONE,),
                    ),
                ),
                runnable=True,
            ),
        ),
        artifact_conversions=(
            CatalogConversion(
                key=CatalogConversionKey(id="text.to_markdown", version=1),
                source_artifact_type=TEXT,
                target_artifact_type=MARKDOWN,
                title="Text to Markdown",
            ),
        ),
    )


def test_builder_adds_typed_builtin_node_without_a_plugin_pin() -> None:
    graph = GraphBuilder(_catalog())

    text = graph.add(TextNode, TextConfig(text="hello"))

    document = graph.build()

    assert text.node_id == "node-0001-text-input"
    assert document.model_dump(mode="json") == {
        "schema_version": 8,
        "graphs": [],
        "nodes": [
            {
                "kind": "builtin",
                "id": "node-0001-text-input",
                "operator_id": "text.input",
                "operator_version": 1,
                "graph_id": None,
                "config": {"text": "hello"},
                "position": {"x": 0.0, "y": 0.0},
                "layout": None,
                "input_plugs": [],
                "artifact_type_bindings": [],
                "refresh_generation": 0,
            }
        ],
        "edges": [],
        "origins": [],
        "cards": [],
        "bindings": [],
        "notes": [],
        "views": [],
    }


def test_builder_adds_catalog_node_without_a_local_node_class() -> None:
    graph = GraphBuilder(_catalog())

    text = graph.add_catalog_node(
        "text.input",
        {"text": "catalog authored"},
        position=GraphPoint(x=480, y=160),
    )

    document = graph.build()

    assert text.node_id == "node-0001-text-input"
    assert document.nodes[0].config_dict() == {"text": "catalog authored"}
    assert document.nodes[0].position == GraphPoint(x=480, y=160)


def test_builder_validates_catalog_node_configuration() -> None:
    graph = GraphBuilder(_catalog())

    with pytest.raises(
        GraphBuilderError,
        match="Invalid configuration for text.input@1",
    ):
        graph.add_catalog_node("text.input", {"text": 42})


def test_builder_writes_a_family_node_as_builtin_without_a_pin() -> None:
    graph = GraphBuilder(_catalog())
    text = graph.add_catalog_node("text.input", {"text": "hello"})
    markdown = graph.add_catalog_node(
        "markdown.consume",
        {},
        plugin_slug="test.markdown",
    )

    graph.connect(
        text.output("text"),
        markdown.input("markdown"),
        conversion_path=(GraphConversion(id="text.to_markdown", version=1),),
    )

    document = graph.build()
    assert document.nodes[1].kind == "builtin"
    assert "plugin_release_pin" not in document.nodes[1].model_dump()


def test_builder_connects_ports_and_infers_variadic_artifact_binding() -> None:
    graph = GraphBuilder(_catalog())
    first = graph.add(TextNode, TextConfig(text="first"))
    second = graph.add(TextNode, TextConfig(text="second"))
    collect = graph.add(CollectNode, NoConfig())

    graph.connect(first.output("text"), collect.input("items"))
    graph.connect(second.output("text"), collect.input("items"))

    document = graph.build()
    collect_node = document.nodes[2]
    assert collect_node.artifact_type_binding_map() == {"T": TEXT}
    assert [(plug.id, plug.port) for plug in collect_node.input_plugs] == [
        ("plug-0001", "items"),
        ("plug-0002", "items"),
    ]
    assert [
        (
            edge.id,
            edge.from_node,
            edge.from_port,
            edge.to_node,
            edge.to_port,
            edge.to_plug,
        )
        for edge in document.edges
    ] == [
        (
            "edge-0001",
            first.node_id,
            "text",
            collect.node_id,
            "items",
            "plug-0001",
        ),
        (
            "edge-0002",
            second.node_id,
            "text",
            collect.node_id,
            "items",
            "plug-0002",
        ),
    ]


def test_builder_persists_only_an_explicit_catalog_conversion_path() -> None:
    graph = GraphBuilder(_catalog())
    text = graph.add(TextNode, TextConfig(text="hello"))
    markdown = graph.add(MarkdownNode, NoConfig())

    graph.connect(
        text.output("text"),
        markdown.input("markdown"),
        conversion_path=(GraphConversion(id="text.to_markdown", version=1),),
    )

    document = graph.build()
    assert document.edges[0].conversion_path == (
        GraphConversion(id="text.to_markdown", version=1),
    )


def test_builder_infers_variable_from_explicit_conversion_result() -> None:
    graph = GraphBuilder(_catalog())
    text = graph.add(TextNode, TextConfig(text="hello"))
    collect = graph.add(CollectNode, NoConfig())

    graph.connect(
        text.output("text"),
        collect.input("items"),
        conversion_path=(GraphConversion(id="text.to_markdown", version=1),),
    )

    document = graph.build()
    assert document.nodes[1].artifact_type_binding_map() == {"T": MARKDOWN}
    assert document.edges[0].conversion_path == (
        GraphConversion(id="text.to_markdown", version=1),
    )


def test_builder_rejected_connection_does_not_mutate_graph() -> None:
    graph = GraphBuilder(_catalog())
    text = graph.add(TextNode, TextConfig(text="hello"))
    collect = graph.add(CollectNode, NoConfig())

    with pytest.raises(GraphBuilderError, match="does.not.exist@1"):
        graph.connect(
            text.output("text"),
            collect.input("items"),
            conversion_path=(GraphConversion(id="does.not.exist", version=1),),
        )

    graph.connect(
        text.output("text"),
        collect.input("items"),
        conversion_path=(GraphConversion(id="text.to_markdown", version=1),),
    )
    document = graph.build()

    assert document.nodes[1].artifact_type_binding_map() == {"T": MARKDOWN}
    assert [plug.id for plug in document.nodes[1].input_plugs] == ["plug-0001"]
    assert [edge.id for edge in document.edges] == ["edge-0001"]


def test_builder_requires_an_explicit_binding_when_both_variables_are_unresolved() -> (
    None
):
    graph = GraphBuilder(_catalog())
    source = graph.add(CollectNode, NoConfig())
    target = graph.add(CollectNode, NoConfig())

    with pytest.raises(GraphBuilderError, match="bind the type variable"):
        graph.connect(
            source.output("items"),
            target.input("items"),
            conversion_path=(GraphConversion(id="text.to_markdown", version=1),),
        )


def test_builder_requires_every_artifact_type_variable_before_build() -> None:
    graph = GraphBuilder(_catalog())
    graph.add(CollectNode, NoConfig())

    with pytest.raises(
        GraphBuilderError,
        match="test.sequence.collect@1 is missing artifact type binding T",
    ):
        graph.build()


def test_builder_rejects_local_node_port_contract_drift() -> None:
    catalog = _catalog()
    text_spec = catalog.nodes[0]
    drifted_text_spec = text_spec.model_copy(
        update={
            "outputs": (
                text_spec.outputs[0].model_copy(
                    update={"artifact_type": MARKDOWN},
                ),
            )
        }
    )
    graph = GraphBuilder(
        catalog.model_copy(
            update={"nodes": (drifted_text_spec, *catalog.nodes[1:])},
        )
    )

    with pytest.raises(
        GraphBuilderError,
        match="text.input@1 does not match the catalog port contracts",
    ):
        graph.add(TextNode, TextConfig(text="hello"))


def test_builder_rejects_required_unconnected_inputs() -> None:
    graph = GraphBuilder(_catalog())
    graph.add(MarkdownNode, NoConfig())

    with pytest.raises(
        GraphBuilderError,
        match="markdown.consume@1 required input 'markdown' has no connection",
    ):
        graph.build()


def test_open_inputs_leaves_a_required_input_unconnected() -> None:
    graph = GraphBuilder(_catalog())
    graph.add(MarkdownNode, NoConfig())

    document = graph.build(open_inputs=True)

    assert [node.operator_id for node in document.nodes] == ["markdown.consume"]
    assert document.edges == ()


def test_open_inputs_still_requires_every_artifact_type_binding() -> None:
    graph = GraphBuilder(_catalog())
    graph.add(CollectNode, NoConfig())

    with pytest.raises(
        GraphBuilderError,
        match="test.sequence.collect@1 is missing artifact type binding T",
    ):
        graph.build(open_inputs=True)


def test_builder_rejects_cycles_before_serialization() -> None:
    graph = GraphBuilder(_catalog())
    first = graph.add(TransformNode, NoConfig())
    second = graph.add(TransformNode, NoConfig())
    graph.connect(first.output("text"), second.input("text"))
    graph.connect(second.output("text"), first.input("text"))

    with pytest.raises(GraphBuilderError, match="The canvas contains a cycle"):
        graph.build()


TEXT_REF = ArtifactRef(
    artifact_id=UUID("66666666-6666-4666-8666-666666666666"),
    artifact_type="scalar.text",
    schema_version=1,
    content_hash="a" * 64,
)


def test_builder_keeps_an_explicit_node_id_and_refuses_a_duplicate() -> None:
    graph = GraphBuilder(_catalog())
    text = graph.add(TextNode, TextConfig(text="x"), node_id="title")

    with pytest.raises(GraphBuilderError, match="already on this canvas"):
        _ = graph.add(TextNode, TextConfig(text="y"), node_id="title")

    assert text.node_id == "title"
    assert [node.id for node in graph.build().nodes] == ["title"]


def test_placing_the_same_artifact_twice_shares_one_real_card_in_its_graph() -> None:
    graph = GraphBuilder(_catalog())
    graph.add_graph("read", name="Read")
    first = graph.add(CollectNode, NoConfig(), node_id="first", graph_id="read")
    second = graph.add(CollectNode, NoConfig(), node_id="second", graph_id="read")

    graph.place(first.input("items"), TEXT_REF)
    graph.place(second.input("items"), TEXT_REF)
    document = graph.build()

    (card,) = document.cards
    assert card.graph_id == "read"
    assert card.source == CardSourceArtifact(artifact_ref=TEXT_REF)
    assert card.position not in [node.position for node in document.nodes]
    assert [origin.source_card_ids for origin in document.origins] == [
        (card.id,),
        (card.id,),
    ]
    assert [origin.value for origin in document.origins] == [TEXT_REF, TEXT_REF]


def test_a_list_literal_reuses_a_card_with_the_same_ordered_items() -> None:
    graph = GraphBuilder(_catalog())
    collect = graph.add(CollectNode, NoConfig(), node_id="collect")
    other = TEXT_REF.model_copy(update={"artifact_id": UUID(int=2)})
    card = graph.add_artifact_card(
        ArtifactRefSequence.from_key(key=TEXT, item_refs=[TEXT_REF, other])
    )
    ordered = ArtifactRefSequence.from_key(key=TEXT, item_refs=[TEXT_REF, other])
    reversed_items = ArtifactRefSequence.from_key(key=TEXT, item_refs=[other, TEXT_REF])

    graph.place(collect.input("items"), ordered)
    graph.place(collect.input("items"), reversed_items)
    document = graph.build()

    assert len(document.cards) == 2
    first, second = document.origins
    assert first.source_card_ids == (card.card_id,) * 2
    assert first.value == ordered
    assert second.source_card_ids == (document.cards[1].id,) * 2
    assert second.value == reversed_items


def test_a_library_card_placed_on_an_input_owns_the_origin() -> None:
    graph = GraphBuilder(_catalog())
    collect = graph.add(CollectNode, NoConfig(), node_id="collect")
    card = graph.add_artifact_card(TEXT_REF)

    graph.place(collect.input("items"), card)
    document = graph.build()

    origin = document.origins[0]
    assert origin.value == TEXT_REF
    assert origin.to_plug == "plug-0001"
    assert origin.source_card_ids == (card.card_id,)
    assert len(document.cards) == 1
    assert document.cards[0].source == CardSourceArtifact(artifact_ref=TEXT_REF)
    assert document.nodes[0].artifact_type_binding_map() == {"T": TEXT}


def test_an_origin_of_the_wrong_artifact_type_is_refused() -> None:
    graph = GraphBuilder(_catalog())
    markdown = graph.add(MarkdownNode, NoConfig())

    with pytest.raises(GraphBuilderError, match="does not accept scalar.text@1"):
        graph.place(markdown.input("markdown"), TEXT_REF)
    graph.place(
        markdown.input("markdown"),
        TEXT_REF,
        conversion_path=(GraphConversion(id="text.to_markdown", version=1),),
    )

    document = graph.build()
    (card,) = document.cards
    assert card.source == CardSourceArtifact(artifact_ref=TEXT_REF)
    assert document.origins[0].source_card_ids == (card.id,)
    assert document.origins[0].conversion_path[0].id == "text.to_markdown"


def test_an_input_satisfied_by_an_origin_takes_no_edge() -> None:
    graph = GraphBuilder(_catalog())
    text = graph.add(TextNode, TextConfig(text="x"))
    markdown = graph.add(MarkdownNode, NoConfig())
    graph.place(
        markdown.input("markdown"),
        TEXT_REF,
        conversion_path=(GraphConversion(id="text.to_markdown", version=1),),
    )

    with pytest.raises(GraphBuilderError, match="accepts at most one edge"):
        graph.connect(
            text.output("text"),
            markdown.input("markdown"),
            conversion_path=(GraphConversion(id="text.to_markdown", version=1),),
        )


def test_output_cards_follow_a_node_and_bind_to_each_other() -> None:
    graph = GraphBuilder(_catalog())
    text = graph.add(TextNode, TextConfig(text="x"), node_id="text")
    shown = graph.add_output_card(text.output("text"))
    library = graph.add_artifact_card(TEXT_REF, card_id="card-library")

    binding_id = graph.bind_cards(shown, library, {"site": "site_id"})
    document = graph.build()

    assert [card.id for card in document.cards] == [
        shown.card_id,
        "card-library",
    ]
    assert document.cards[0].mode == "artifact"
    assert document.cards[0].source == CardSourceOutput(node_id="text", port="text")
    binding = document.bindings[0]
    assert binding.id == binding_id
    assert binding.effects == ("highlight", "focus")
    assert [(item.source_field, item.target_field) for item in binding.mappings] == [
        ("site", "site_id")
    ]


def test_cards_refuse_unknown_outputs_and_self_bindings() -> None:
    graph = GraphBuilder(_catalog())
    text = graph.add(TextNode, TextConfig(text="x"))
    card = graph.add_artifact_card(TEXT_REF)

    with pytest.raises(GraphBuilderError, match="no output port 'missing'"):
        _ = graph.add_output_card(text.output("missing"))
    with pytest.raises(GraphBuilderError, match="cannot target its source"):
        _ = graph.bind_cards(card, card, {"a": "b"})
    with pytest.raises(GraphBuilderError, match="shows a node output"):
        graph.place(
            graph.add(CollectNode, NoConfig()).input("items"),
            graph.add_output_card(text.output("text")),
        )


def _application_catalog() -> NodeCatalog:
    from grafy_api.bootstrap.families import build_application_registry
    from grafy_api.features.catalog.packs import CatalogPolicy
    from grafy_api.features.catalog.schemas import NodeRegistryResponse
    from grafy_api.features.catalog.snapshot import CatalogSnapshot
    from grafy_shared.config.catalog import CatalogOverrides

    registry = build_application_registry()
    policy = CatalogPolicy(registry, CatalogOverrides())
    response = NodeRegistryResponse.from_snapshot(
        CatalogSnapshot.from_registry(registry),
        policy,
        frozenset(pack.definition.slug for pack in policy.packs),
    )
    return NodeCatalog.model_validate_json(response.model_dump_json())


def test_typed_python_builder_exposes_service_and_dynamic_ports() -> None:
    from grafy_workbench.code.python_execute import (
        PythonExecuteConfig,
        PythonExecuteNode,
    )

    graph = GraphBuilder(_application_catalog())

    script = graph.add(PythonExecuteNode, PythonExecuteConfig())

    assert script.input("environment").port == "environment"
    assert script.input("text").port == "text"
    assert script.output("result").port == "result"


def test_typed_review_builder_matches_the_served_catalog() -> None:
    from grafy_plugin_map_toponyms.places.match_places import (
        MatchPlacesConfig,
        MatchPlacesNode,
    )
    from grafy_workbench.table.decisions import (
        ApplyTableDecisionsConfig,
        ApplyTableDecisionsNode,
    )

    catalog = _application_catalog()
    match = next(
        node for node in catalog.nodes if node.operator_id == "table.match_places"
    )
    hints = next(port for port in match.outputs if port.name == "matched").review
    assert hints is not None and hints.candidate_port == "alternatives"
    graph = GraphBuilder(catalog)
    producer = graph.add(
        MatchPlacesNode,
        MatchPlacesConfig(reference_key_column="seat", candidate_key_column="place"),
    )
    review = graph.add(
        ApplyTableDecisionsNode,
        ApplyTableDecisionsConfig(
            key_column=hints.key_column,
            ignored_item_columns=list(hints.ignored_item_columns),
            ignored_candidate_columns=list(hints.ignored_candidate_columns),
        ),
    )
    graph.connect(producer.output("matched"), review.input("items"))
    graph.connect(producer.output(hints.candidate_port), review.input("candidates"))
    document = graph.build(require_complete=False)
    assert document.nodes[0].config_dict()["reference_key_column"] == "seat"
    assert document.nodes[1].config_dict()["ignored_candidate_columns"] == [
        "match_id",
        "shared_match_count",
    ]


@pytest.mark.parametrize("reverse", [True, False])
@pytest.mark.parametrize(("pin", "expected"), [(None, 2), (1, 1), (2, 2)])
def test_catalog_version_defaults_to_the_only_visible_node(
    reverse: bool, pin: int | None, expected: int
) -> None:
    catalog = _catalog()
    legacy = catalog.nodes[0].model_copy(update={"catalog_visible": False})
    current = legacy.model_copy(update={"operator_version": 2, "catalog_visible": True})
    nodes = (legacy, current) if reverse else (current, legacy)
    builder = GraphBuilder(catalog.model_copy(update={"nodes": nodes}))

    builder.add_catalog_node("text.input", {"text": "hello"}, operator_version=pin)
    document = builder.build()

    assert document.nodes[0].operator_version == expected


@pytest.mark.parametrize("visible", [True, False])
def test_unpinned_catalog_node_requires_an_unambiguous_version(visible: bool) -> None:
    catalog = _catalog()
    first = catalog.nodes[0].model_copy(update={"catalog_visible": visible})
    second = first.model_copy(update={"operator_version": 2})
    builder = GraphBuilder(catalog.model_copy(update={"nodes": (first, second)}))

    with pytest.raises(GraphBuilderError, match="exactly one"):
        builder.add_catalog_node("text.input", {"text": "hello"})


def test_steps_and_cards_go_into_the_graph_they_name() -> None:
    canvas = GraphBuilder(_catalog())
    canvas.add_graph("read", name="Read")
    text = canvas.add(TextNode, TextConfig(text="x"), node_id="text", graph_id="read")
    canvas.add(TextNode, TextConfig(text="y"), node_id="loose")
    canvas.add_output_card(text.output("text"))

    document = canvas.build()

    assert [(graph.id, graph.name) for graph in document.graphs] == [("read", "Read")]
    assert {node.id: node.graph_id for node in document.nodes} == {
        "text": "read",
        "loose": None,
    }
    assert document.cards[0].graph_id == "read"


def test_a_graph_id_is_used_once() -> None:
    canvas = GraphBuilder(_catalog())
    canvas.add_graph("read", name="Read")

    with pytest.raises(GraphBuilderError, match="'read' is already in use"):
        canvas.add_graph("read", name="Read again")
