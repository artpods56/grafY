"""Service connections, mapped lists and accepted types in ``GraphBuilder``.

The operators mirror the production chain an agent wires over MCP: an OCR engine
into a page reader, then pages read and extracted one by one and stacked again.
"""

from typing import Literal
from uuid import UUID

import pytest
from grafy_client import (
    CatalogNode,
    CatalogPort,
    GraphBuilder,
    GraphBuilderError,
    NodeCatalog,
)
from grafy_client.models import ServiceContractKey
from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.domain.graph_documents import (
    GraphConversion,
)
from grafy_core.kernel.project import CanvasDocument
from grafy_core.nodes import PortShape

IMAGE = ArtifactTypeKey("image.raster", 1)
MARKDOWN = ArtifactTypeKey("text.markdown", 1)
TABLE = ArtifactTypeKey("table.data", 1)
TIFF = ArtifactTypeKey("file.tiff", 1)
VIRTUAL_RASTER = ArtifactTypeKey("image.virtual_raster", 1)
OCR = ServiceContractKey(id="ocr.read_document", version=1)
OCR_NEXT = ServiceContractKey(id="ocr.read_document", version=2)
DETECT = ServiceContractKey(id="ocr.detect_text", version=1)
SCAN = ArtifactRef.from_key(
    artifact_id=UUID("00000000-0000-0000-0000-000000000001"),
    key=IMAGE,
    content_hash="a" * 64,
)


def _artifact_port(
    name: str,
    direction: Literal["input", "output"],
    artifact_type: ArtifactTypeKey,
    shape: PortShape = PortShape.ONE,
) -> CatalogPort:
    return CatalogPort(
        name=name,
        direction=direction,
        artifact_type=artifact_type,
        shape=shape,
        accepted_shapes=(shape,),
    )


def _service_port(
    name: str,
    direction: Literal["input", "output"],
    *contracts: ServiceContractKey,
) -> CatalogPort:
    return CatalogPort(
        name=name,
        direction=direction,
        kind="service",
        service_contracts=contracts,
        shape=PortShape.ONE,
        accepted_shapes=(PortShape.ONE,),
    )


def _node(
    operator_id: str,
    *,
    inputs: tuple[CatalogPort, ...] = (),
    outputs: tuple[CatalogPort, ...] = (),
) -> CatalogNode:
    return CatalogNode(
        pack_slugs=(),
        task_slugs=(),
        operator_id=operator_id,
        operator_version=1,
        plugin_slug="test",
        title=operator_id,
        description="",
        config_schema={"type": "object"},
        input_schema={},
        output_schema={},
        inputs=inputs,
        outputs=outputs,
        runnable=True,
    )


def _catalog() -> NodeCatalog:
    return NodeCatalog(
        packs=(),
        areas=(),
        tasks=(),
        plugins=(),
        artifact_types=(),
        artifact_conversions=(),
        nodes=(
            _node("ocr.engine", outputs=(_service_port("engine", "output", OCR),)),
            _node(
                "ocr.detector", outputs=(_service_port("detector", "output", DETECT),)
            ),
            _node(
                "ocr.read",
                inputs=(
                    _artifact_port("document", "input", IMAGE),
                    _service_port("engine", "input", OCR_NEXT, OCR),
                ),
                outputs=(_artifact_port("markdown", "output", MARKDOWN),),
            ),
            _node(
                "table.extract",
                inputs=(_artifact_port("markdown", "input", MARKDOWN),),
                outputs=(_artifact_port("table", "output", TABLE),),
            ),
            _node(
                "table.concat",
                inputs=(_artifact_port("tables", "input", TABLE, PortShape.MANY),),
                outputs=(_artifact_port("table", "output", TABLE),),
            ),
            _node(
                "image.select_tiff_window",
                inputs=(
                    CatalogPort(
                        name="tiff",
                        direction="input",
                        artifact_type=TIFF,
                        also_accepts=(VIRTUAL_RASTER,),
                        shape=PortShape.ONE,
                        accepted_shapes=(PortShape.ONE,),
                    ),
                ),
                outputs=(_artifact_port("window", "output", VIRTUAL_RASTER),),
            ),
            _node(
                "provider.with_input",
                inputs=(_artifact_port("table", "input", TABLE),),
                outputs=(_service_port("engine", "output", OCR),),
            ),
        ),
    )


def _wires(document: CanvasDocument) -> list[tuple[str, str, str]]:
    return [
        (
            f"{edge.from_node}.{edge.from_port}",
            f"{edge.to_node}.{edge.to_port}",
            edge.collection_mode,
        )
        for edge in document.edges
    ]


def test_a_provider_connects_to_an_input_that_accepts_one_of_its_contracts() -> None:
    builder = GraphBuilder(_catalog())
    engine = builder.add_catalog_node("ocr.engine", {}, node_id="engine")
    read = builder.add_catalog_node("ocr.read", {}, node_id="read")

    builder.connect(engine.output("engine"), read.input("engine"))

    document = builder.build(open_inputs=True)
    assert _wires(document) == [("engine.engine", "read.engine", "direct")]
    assert document.nodes[1].artifact_type_bindings == ()


def test_a_provider_of_another_contract_is_refused() -> None:
    builder = GraphBuilder(_catalog())
    detector = builder.add_catalog_node("ocr.detector", {}, node_id="detector")
    read = builder.add_catalog_node("ocr.read", {}, node_id="read")

    with pytest.raises(
        GraphBuilderError,
        match=(
            "provides ocr.detect_text@1, the input accepts "
            "ocr.read_document@2, ocr.read_document@1"
        ),
    ):
        builder.connect(detector.output("detector"), read.input("engine"))

    assert builder.build(open_inputs=True).edges == ()


def test_an_artifact_output_cannot_feed_a_service_input() -> None:
    builder = GraphBuilder(_catalog())
    extract = builder.add_catalog_node("table.extract", {}, node_id="extract")
    read = builder.add_catalog_node("ocr.read", {}, node_id="read")

    with pytest.raises(
        GraphBuilderError, match="the output is artifact and the input is service"
    ):
        builder.connect(extract.output("table"), read.input("engine"))


def test_a_service_output_cannot_feed_an_artifact_input() -> None:
    builder = GraphBuilder(_catalog())
    engine = builder.add_catalog_node("ocr.engine", {}, node_id="engine")
    read = builder.add_catalog_node("ocr.read", {}, node_id="read")

    with pytest.raises(
        GraphBuilderError, match="the output is service and the input is artifact"
    ):
        builder.connect(engine.output("engine"), read.input("document"))


def test_a_service_connection_cannot_be_mapped() -> None:
    builder = GraphBuilder(_catalog())
    engine = builder.add_catalog_node("ocr.engine", {}, node_id="engine")
    read = builder.add_catalog_node("ocr.read", {}, node_id="read")

    with pytest.raises(GraphBuilderError, match="Cannot map service connection"):
        builder.connect(
            engine.output("engine"), read.input("engine"), collection_mode="map"
        )


def test_a_service_connection_cannot_be_converted() -> None:
    builder = GraphBuilder(_catalog())
    engine = builder.add_catalog_node("ocr.engine", {}, node_id="engine")
    read = builder.add_catalog_node("ocr.read", {}, node_id="read")

    with pytest.raises(GraphBuilderError, match="Cannot convert service connection"):
        builder.connect(
            engine.output("engine"),
            read.input("engine"),
            conversion_path=(GraphConversion(id="text.to_markdown", version=1),),
        )


def test_a_service_input_takes_one_provider() -> None:
    builder = GraphBuilder(_catalog())
    first = builder.add_catalog_node("ocr.engine", {}, node_id="first")
    second = builder.add_catalog_node("ocr.engine", {}, node_id="second")
    read = builder.add_catalog_node("ocr.read", {}, node_id="read")
    builder.connect(first.output("engine"), read.input("engine"))

    with pytest.raises(GraphBuilderError, match="accepts at most one edge"):
        builder.connect(second.output("engine"), read.input("engine"))


def test_a_mapped_origin_makes_every_step_after_it_a_list() -> None:
    builder = GraphBuilder(_catalog())
    engine = builder.add_catalog_node("ocr.engine", {}, node_id="engine")
    read = builder.add_catalog_node("ocr.read", {}, node_id="read")
    extract = builder.add_catalog_node("table.extract", {}, node_id="extract")
    concat = builder.add_catalog_node("table.concat", {}, node_id="concat")
    scans = ArtifactRefSequence.from_key(key=IMAGE, item_refs=[SCAN])

    builder.place(read.input("document"), scans, collection_mode="map")
    builder.connect(engine.output("engine"), read.input("engine"))
    builder.connect(
        read.output("markdown"), extract.input("markdown"), collection_mode="map"
    )
    builder.connect(extract.output("table"), concat.input("tables"))

    document = builder.build()
    assert _wires(document) == [
        ("engine.engine", "read.engine", "direct"),
        ("read.markdown", "extract.markdown", "map"),
        ("extract.table", "concat.tables", "direct"),
    ]


def test_a_step_that_runs_once_still_delivers_one_value() -> None:
    builder = GraphBuilder(_catalog())
    read = builder.add_catalog_node("ocr.read", {}, node_id="read")
    extract = builder.add_catalog_node("table.extract", {}, node_id="extract")
    builder.place(read.input("document"), SCAN)

    with pytest.raises(GraphBuilderError, match="requires a many-shaped output"):
        builder.connect(
            read.output("markdown"), extract.input("markdown"), collection_mode="map"
        )


def test_a_mapped_step_no_longer_delivers_a_single_value() -> None:
    builder = GraphBuilder(_catalog())
    read = builder.add_catalog_node("ocr.read", {}, node_id="read")
    extract = builder.add_catalog_node("table.extract", {}, node_id="extract")
    scans = ArtifactRefSequence.from_key(key=IMAGE, item_refs=[SCAN])
    builder.place(read.input("document"), scans, collection_mode="map")

    with pytest.raises(GraphBuilderError, match="shape 'many' to extract.markdown"):
        builder.connect(read.output("markdown"), extract.input("markdown"))


def test_a_service_only_provider_cannot_be_mapped() -> None:
    builder = GraphBuilder(_catalog())
    provider = builder.add_catalog_node("provider.with_input", {}, node_id="provider")
    tables = ArtifactRefSequence.from_key(key=TABLE, item_refs=[])

    with pytest.raises(GraphBuilderError, match="at least one artifact output"):
        builder.place(provider.input("table"), tables, collection_mode="map")

    document = builder.build(open_inputs=True)
    assert document.origins == ()


def _mapped_document(*, enabled: bool = True) -> CanvasDocument:
    """``read`` maps over its origin and ``extract`` maps over ``read``."""
    builder = GraphBuilder(_catalog())
    read = builder.add_catalog_node("ocr.read", {}, node_id="read")
    extract = builder.add_catalog_node("table.extract", {}, node_id="extract")
    _ = builder.add_catalog_node("table.concat", {}, node_id="concat")
    scans = ArtifactRefSequence.from_key(key=IMAGE, item_refs=[SCAN])
    builder.place(read.input("document"), scans, collection_mode="map")
    builder.connect(
        read.output("markdown"), extract.input("markdown"), collection_mode="map"
    )
    document = builder.build(require_complete=False)
    edge = document.edges[0].model_copy(update={"enabled": enabled})
    return document.model_copy(update={"edges": (edge,)})


def test_a_loaded_graph_keeps_the_lists_its_mapped_steps_produce() -> None:
    builder = GraphBuilder.from_document(_catalog(), _mapped_document())

    builder.connect(
        builder.node("extract").output("table"),
        builder.node("concat").input("tables"),
    )

    document = builder.build(require_complete=False)
    assert _wires(document) == [
        ("read.markdown", "extract.markdown", "map"),
        ("extract.table", "concat.tables", "direct"),
    ]


def test_a_loaded_mapped_origin_feeds_a_new_mapped_connection() -> None:
    loaded = _mapped_document().model_copy(update={"edges": ()})
    builder = GraphBuilder.from_document(_catalog(), loaded)

    builder.connect(
        builder.node("read").output("markdown"),
        builder.node("extract").input("markdown"),
        collection_mode="map",
    )

    document = builder.build(require_complete=False)
    assert _wires(document) == [("read.markdown", "extract.markdown", "map")]


def test_a_disabled_mapped_connection_maps_nothing() -> None:
    builder = GraphBuilder.from_document(_catalog(), _mapped_document(enabled=False))

    with pytest.raises(GraphBuilderError, match="shape 'one' to concat.tables"):
        builder.connect(
            builder.node("extract").output("table"),
            builder.node("concat").input("tables"),
        )


def test_a_disabled_map_edge_still_reserves_the_map_slot() -> None:
    before = _mapped_document(enabled=False)
    builder = GraphBuilder.from_document(_catalog(), before)

    with pytest.raises(GraphBuilderError, match="at most one MAP edge"):
        builder.connect(
            builder.node("read").output("markdown"),
            builder.node("extract").input("markdown"),
            collection_mode="map",
        )

    after = builder.build(require_complete=False)
    assert after == before


def test_build_rejects_duplicate_map_edges_in_a_loaded_document() -> None:
    canvas = _mapped_document(enabled=False)
    duplicate = canvas.edges[0].model_copy(update={"id": "duplicate"})
    builder = GraphBuilder.from_document(
        _catalog(), canvas.with_changes(edges=(*canvas.edges, duplicate))
    )

    with pytest.raises(GraphBuilderError, match="at most one MAP edge"):
        builder.build(require_complete=False)


def test_an_input_connects_to_an_output_of_a_type_it_also_accepts() -> None:
    builder = GraphBuilder(_catalog())
    first = builder.add_catalog_node("image.select_tiff_window", {}, node_id="first")
    second = builder.add_catalog_node("image.select_tiff_window", {}, node_id="second")

    builder.connect(first.output("window"), second.input("tiff"))

    document = builder.build(open_inputs=True)
    assert _wires(document) == [("first.window", "second.tiff", "direct")]
    assert document.edges[0].conversion_path == ()


def test_an_input_refuses_a_type_it_does_not_list() -> None:
    builder = GraphBuilder(_catalog())
    read = builder.add_catalog_node("ocr.read", {}, node_id="read")
    select = builder.add_catalog_node("image.select_tiff_window", {}, node_id="select")

    with pytest.raises(
        GraphBuilderError,
        match="Cannot connect artifact type text.markdown@1 to file.tiff@1",
    ):
        builder.connect(read.output("markdown"), select.input("tiff"))


def test_an_origin_of_a_type_the_input_also_accepts_is_placed() -> None:
    builder = GraphBuilder(_catalog())
    select = builder.add_catalog_node("image.select_tiff_window", {}, node_id="select")
    raster = ArtifactRef.from_key(
        artifact_id=UUID("00000000-0000-0000-0000-000000000002"),
        key=VIRTUAL_RASTER,
        content_hash="b" * 64,
    )

    builder.place(select.input("tiff"), raster)

    document = builder.build()
    assert [origin.value for origin in document.origins] == [raster]
