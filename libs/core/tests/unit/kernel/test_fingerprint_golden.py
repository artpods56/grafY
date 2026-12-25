"""Exact fingerprints every stored result is addressed by (ADR 0020, ADR 0041).

``test_fingerprints.py`` proves which inputs move a digest. This file pins the
digests themselves, so a schema migration or a refactor of the expansion that
would silently orphan stored results fails here. The hex values are answers, not
snapshots to refresh: a change to one means every matching result in every
Project recomputes, and needs a decision before it needs a new value.

Node ids, positions and graph ids are free to change; the values must survive it.
"""

from uuid import UUID

import pytest
from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.domain.graph_documents import CanvasOrigin
from grafy_core.kernel.expansion import expand_canvas
from grafy_core.kernel.fingerprints import (
    compute_fingerprints,
    map_item_base_fingerprint,
    map_item_fingerprint,
)
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import CanvasDocument
from grafy_core.nodes import InputPortSpec, OutputPortSpec
from grafy_core.plugins import NodeCachePolicy
from grafy_testkit.kernel.builders import (
    ARTIFACT_ID_ONE,
    ARTIFACT_ID_TWO,
    DEFAULT_PROJECT_ID,
    FakeFacts,
    FakeOperator,
    FakePorts,
    make_edge,
    make_node,
    make_origin,
)
from libs.core.tests.unit.kernel.canvas_builders import (
    expand_document,
    in_graph,
    make_call,
    make_graph,
)

SEQUENCE_ID = UUID("00000000-0000-0000-0000-000000000501")
NUMBER = ArtifactTypeKey(id="scalar.integer", schema_version=1)

ONE = ArtifactRef(
    artifact_id=ARTIFACT_ID_ONE,
    artifact_type="scalar.integer",
    schema_version=1,
    content_hash="a" * 64,
)
TWO = ArtifactRef(
    artifact_id=ARTIFACT_ID_TWO,
    artifact_type="scalar.integer",
    schema_version=1,
)

PORTS = FakePorts(
    {
        "value.integer": FakeOperator(
            "Number",
            inputs=(InputPortSpec(name="value", accepts=NUMBER, required=False),),
            outputs=(OutputPortSpec(name="result", produces=NUMBER),),
        ),
        "double": FakeOperator(
            "Double",
            inputs=(InputPortSpec(name="x", accepts=NUMBER, required=False),),
            outputs=(OutputPortSpec(name="r", produces=NUMBER),),
        ),
    }
)


def instance(node_id: str) -> InstanceKey:
    """The instance a node of ``expand_document`` runs as."""
    return InstanceKey(DEFAULT_PROJECT_ID, (), node_id)


# Plain graphs


def test_a_chain_with_config_projection_and_conversions() -> None:
    graph = expand_document(
        [
            make_node("source", config={"value": 1, "label": "żółć", "nested": [1.5]}),
            make_node("target", operator_id="add", operator_version=3),
            make_node(
                "sink", operator_id="collect", bindings=[("T", "scalar.integer", 1)]
            ),
        ],
        [
            make_edge(
                "e1",
                "source",
                "target",
                projection=("rows", "0"),
                conversion=(("number_to_text", 1), ("text_to_json", 2)),
            ),
            make_edge("e2", "target", "sink"),
        ],
    )
    facts = FakeFacts().with_implementation("add", "impl-add")

    fingerprints = compute_fingerprints(graph, facts)

    assert fingerprints == {
        instance(
            "source"
        ): "9f5539115022c7d9247fefd2c942b8ae53de8a54dde15bdadc3cb81405f860da",
        instance(
            "target"
        ): "62870eee23c7395b9040956c318603577eeb58ea24f003ff97b73f349270fd9a",
        instance(
            "sink"
        ): "090a2883015c1076837a1b4c97a037b31acacf869ec0de6d4eefee54d98ab934",
    }


def test_only_the_plugs_something_feeds_count() -> None:
    graph = expand_document(
        [
            make_node("source"),
            make_node(
                "spare",
                operator_id="collect",
                plugs=[("p1", "items"), ("p2", "items"), ("p3", "items")],
            ),
            make_node(
                "exact",
                operator_id="collect",
                plugs=[("p1", "items"), ("p2", "items")],
            ),
        ],
        [
            make_edge("e1", "source", "spare", to_port="items", to_plug="p1"),
            make_edge("e2", "source", "exact", to_port="items", to_plug="p1"),
        ],
        [
            make_origin("o1", "spare", to_port="items", to_plug="p2", value=ONE),
            make_origin("o2", "exact", to_port="items", to_plug="p2", value=ONE),
        ],
    )

    fingerprints = compute_fingerprints(graph, FakeFacts())

    collected = "5c2f7f84fa3924721497d62fdf480b8c9a1424f5e09f1f021ea15856a4592826"
    assert fingerprints[instance("spare")] == collected
    assert fingerprints[instance("exact")] == collected


def test_a_never_cached_node_carries_its_refresh_generation() -> None:
    graph = expand_document(
        [make_node("sampled"), make_node("exact")],
        refresh_generations={"sampled": 4, "exact": 4},
    )
    facts = FakeFacts().with_cache_policy("sampled", NodeCachePolicy.NEVER)

    fingerprints = compute_fingerprints(graph, facts)

    assert fingerprints == {
        instance(
            "sampled"
        ): "0468e83030e1561e882519682d43f26ea66523a4ec84eeaefabd67472c041e0f",
        instance(
            "exact"
        ): "d7bb6696526e8a60fea11819cee1fbdd420a9bce6890a040ce5068b927fa9095",
    }


def test_a_credentialed_node_carries_its_secret_revisions() -> None:
    graph = expand_document([make_node("ask", operator_id="llm.ask")])
    facts = FakeFacts().with_secrets("ask", {"api_key": "rev-7", "account": "rev-1"})

    fingerprints = compute_fingerprints(graph, facts)

    assert fingerprints == {
        instance(
            "ask"
        ): "3068f44a8418de3bc76d370ef9b7a1ad47120f3b9162f42ee0053f3540b5e8d1"
    }


# Origins


@pytest.mark.parametrize(
    ("origin", "expected"),
    [
        pytest.param(
            CanvasOrigin(id="o", to_node="node", to_port="value", value=ONE),
            "ed508c05ca4b8171f415f0866651ba94663e28b584b6c1af89dea14eadb697c3",
            id="ref",
        ),
        pytest.param(
            CanvasOrigin(
                id="o",
                to_node="node",
                to_port="value",
                value=ArtifactRefSequence(
                    sequence_id=SEQUENCE_ID,
                    artifact_type="scalar.integer",
                    schema_version=1,
                    item_refs=[ONE, TWO],
                    ordered=True,
                ),
            ),
            "6e98a28d9eb86c937bfa33f64b82f4b3dda33f5da34a964810285e0fd1930a83",
            id="ordered-sequence",
        ),
        pytest.param(
            CanvasOrigin(
                id="o",
                to_node="node",
                to_port="value",
                value=ArtifactRefSequence(
                    sequence_id=SEQUENCE_ID,
                    artifact_type="scalar.integer",
                    schema_version=1,
                    item_refs=[ONE, TWO],
                    ordered=False,
                ),
            ),
            "4fbefe710a66b5b4add8f06b72b6710fe9064eb616942ceaa768e7d1e64e5ecb",
            id="unordered-sequence",
        ),
        pytest.param(
            CanvasOrigin(
                id="o",
                to_node="node",
                to_port="value",
                value=ArtifactRefSequence(
                    sequence_id=SEQUENCE_ID,
                    artifact_type="scalar.integer",
                    schema_version=1,
                    item_refs=[ONE, TWO],
                    index_key="page",
                    metadata={"source": "atlas", "pages": [3, 4], "crop": None},
                ),
            ),
            "c203bd06e1c018ebd4e781d2c1b0eb5da9c17cab283db70311d48054eb739aab",
            id="sequence-with-index-key-and-metadata",
        ),
        pytest.param(
            CanvasOrigin(
                id="o",
                to_node="node",
                to_port="value",
                value=ArtifactRefSequence(
                    sequence_id=SEQUENCE_ID,
                    artifact_type="scalar.integer",
                    schema_version=1,
                    item_refs=[],
                ),
            ),
            "45a236fc7b4e8f1f53eb1d1ec2ab2dab49a087abea360986d68148a9e9fb1371",
            id="empty-sequence",
        ),
        pytest.param(
            CanvasOrigin(
                id="o",
                to_node="node",
                to_port="value",
                value=ArtifactRefSequence(
                    sequence_id=SEQUENCE_ID,
                    artifact_type="scalar.integer",
                    schema_version=1,
                    item_refs=[ONE, TWO],
                ),
                collection_mode="map",
            ),
            "66bc188d2be924f84be3944984f013a873d4a1e5147b73c9ebf533cddae418fd",
            id="mapped-sequence",
        ),
    ],
)
def test_an_origin_enters_by_its_exact_value(
    origin: CanvasOrigin, expected: str
) -> None:
    graph = expand_document([make_node("node")], origins=[origin])

    fingerprints = compute_fingerprints(graph, FakeFacts())

    assert fingerprints == {instance("node"): expected}


# Map items


def test_a_mapped_connection_and_its_items() -> None:
    graph = expand_document(
        [make_node("list"), make_node("each", operator_id="double")],
        [make_edge("e1", "list", "each", to_port="x", collection_mode="map")],
    )
    facts = FakeFacts()
    each = instance("each")

    fingerprints = compute_fingerprints(graph, facts)
    base = map_item_base_fingerprint(graph.instances[each], graph, fingerprints, facts)
    assert base is not None
    anywhere = map_item_fingerprint(base, [str(ARTIFACT_ID_ONE)])
    at_index = map_item_fingerprint(base, [str(ARTIFACT_ID_ONE)], index=2)

    assert (
        fingerprints[each]
        == "7fbe47f1834009e8fd7d3bb1bcc044e9bc356ef9d49cc197fb3710feafdfbf56"
    )
    assert base == "6e02fdb692e4176f08573b6cea3bb38c1e1a33c5b0b128d3eeb423a70e9a459b"
    assert (
        anywhere == "6ad855cdaba0b46680634b5e2bff3c780db2a840a4aaafa6d63fd797f8dcfc6c"
    )
    assert (
        at_index == "71bde578ef35d5f444fc55e11a1d4a66e56852410f44321b68cd980ddbe38550"
    )


def test_a_mapped_origin_masks_its_list_in_the_item_base() -> None:
    graph = expand_document(
        [make_node("each", operator_id="double")],
        origins=[
            CanvasOrigin(
                id="o",
                to_node="each",
                to_port="x",
                value=ArtifactRefSequence(
                    sequence_id=SEQUENCE_ID,
                    artifact_type="scalar.integer",
                    schema_version=1,
                    item_refs=[ONE, TWO],
                ),
                collection_mode="map",
            )
        ],
    )
    facts = FakeFacts()
    fingerprints = compute_fingerprints(graph, facts)

    base = map_item_base_fingerprint(
        graph.instances[instance("each")], graph, fingerprints, facts
    )

    assert base == "65fe6772d564f1c1c54e6c2f242812a28ecb1b22c456202cb8894561a7c6b539"


# Calls


#: A reusable Graph of one step with its input ``x`` and output ``r`` open.
DOUBLE = make_graph("double-graph")
DOUBLE_NODES = in_graph(
    "double-graph", make_node("f", operator_id="double", config={"by": 2})
)


def test_two_calls_with_the_same_input_share_one_fingerprint() -> None:
    canvas = CanvasDocument(
        graphs=(DOUBLE,),
        nodes=(
            make_node("source", config={"value": 1}),
            make_call("c1", "double-graph"),
            make_call("c2", "double-graph"),
            make_node("sink"),
            *DOUBLE_NODES,
        ),
        edges=(
            make_edge("e1", "source", "c1", to_port="x"),
            make_edge("e2", "source", "c2", to_port="x"),
            make_edge("e3", "c1", "sink", from_port="r"),
        ),
    )
    graph = expand_canvas(canvas, project_id="p", ports=PORTS)

    fingerprints = compute_fingerprints(graph, FakeFacts())

    doubled = "b26f9f516d45c6f3c79ba3414b8d4c08bbb00b6d4c321995bee059b8bae7a4cc"
    # The canvas runs the Graph's own step too, with its input left open.
    fingerprints.pop(InstanceKey("p", (), "f"))
    assert fingerprints == {
        InstanceKey(
            "p", (), "source"
        ): "1f64f3952ae202d12e926ab8b24bbd7a473ae505631098c2bc5b7f31fec29ebd",
        InstanceKey("p", ("c1",), "f"): doubled,
        InstanceKey("p", ("c2",), "f"): doubled,
        InstanceKey(
            "p", (), "sink"
        ): "b617fad8a1141a3c6a4d770bf7d56fce32d9bd31332795a909d4ad0004c1abef",
    }


def test_a_call_runs_under_the_same_address_as_its_step_written_inline() -> None:
    """What lets a call be unfolded onto one canvas without losing its results."""
    called = CanvasDocument(
        graphs=(DOUBLE,),
        nodes=(
            make_node("source", config={"value": 1}),
            make_call("c", "double-graph"),
            *DOUBLE_NODES,
        ),
        edges=(make_edge("e1", "source", "c", to_port="x"),),
    )
    inline = expand_document(
        [
            make_node("source", config={"value": 1}),
            make_node("copy-of-f", operator_id="double", config={"by": 2}),
        ],
        [make_edge("e1", "source", "copy-of-f", to_port="x")],
    )
    graph = expand_canvas(called, project_id="p", ports=PORTS)

    from_call = compute_fingerprints(graph, FakeFacts())
    from_inline = compute_fingerprints(inline, FakeFacts())

    doubled = "b26f9f516d45c6f3c79ba3414b8d4c08bbb00b6d4c321995bee059b8bae7a4cc"
    assert from_call[InstanceKey("p", ("c",), "f")] == doubled
    assert from_inline[instance("copy-of-f")] == doubled


def test_a_mapped_call_maps_its_inner_step() -> None:
    canvas = CanvasDocument(
        graphs=(DOUBLE,),
        nodes=(make_node("list"), make_call("c", "double-graph"), *DOUBLE_NODES),
        edges=(make_edge("e1", "list", "c", to_port="x", collection_mode="map"),),
    )
    graph = expand_canvas(canvas, project_id="p", ports=PORTS)
    facts = FakeFacts()
    inner = InstanceKey("p", ("c",), "f")

    fingerprints = compute_fingerprints(graph, facts)
    base = map_item_base_fingerprint(graph.instances[inner], graph, fingerprints, facts)

    assert (
        fingerprints[inner]
        == "63d695280204f2e1a5b916a730b51a88b9d3c7a8eb16725720eb92deb71220f9"
    )
    assert base == "e44c57a8e64e5a947ddf568110b7eff2a1e967483f14bc2d64d265b9834ef5f3"


def test_a_call_two_levels_deep() -> None:
    canvas = CanvasDocument(
        graphs=(make_graph("middle"), DOUBLE),
        nodes=(
            make_call("c", "middle"),
            *in_graph(
                "middle",
                make_call("inner", "double-graph"),
                make_node("after", operator_id="value.integer"),
            ),
            *DOUBLE_NODES,
        ),
        edges=(make_edge("m1", "inner", "after", from_port="r"),),
        origins=(make_origin("o1", "c", to_port="x", value=ONE),),
    )
    graph = expand_canvas(canvas, project_id="p", ports=PORTS)

    fingerprints = compute_fingerprints(graph, FakeFacts())

    assert (
        fingerprints[InstanceKey("p", ("c", "inner"), "f")]
        == "910686fc8c64c4614d0392413b392053c7420e0243f8f0c7d91ad036fcff28e7"
    )
    assert (
        fingerprints[InstanceKey("p", ("c",), "after")]
        == "be8021e9136c1f1736617c43468733484b1474b316a12a003e23ea5c3250da0e"
    )


def test_an_exposed_input_hashes_an_outside_wire_and_a_call_alike() -> None:
    """A Graph fed on the canvas and the same Graph called with that value."""
    canvas = CanvasDocument(
        graphs=(DOUBLE,),
        nodes=(
            make_node("source", config={"value": 1}),
            make_call("c", "double-graph"),
            *DOUBLE_NODES,
        ),
        edges=(
            make_edge("e1", "source", "f", to_port="x"),
            make_edge("e2", "source", "c", to_port="x"),
        ),
    )
    graph = expand_canvas(canvas, project_id="p", ports=PORTS)

    fingerprints = compute_fingerprints(graph, FakeFacts())

    doubled = "b26f9f516d45c6f3c79ba3414b8d4c08bbb00b6d4c321995bee059b8bae7a4cc"
    assert fingerprints[InstanceKey("p", (), "f")] == doubled
    assert fingerprints[InstanceKey("p", ("c",), "f")] == doubled
