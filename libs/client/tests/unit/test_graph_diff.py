"""``graph_commands`` sends what a gesture would send, and the replay lands.

The point of the diff is not that it is small, it is that feeding its commands
through the server's own ``apply_graph_command`` produces exactly the document the
client edited. Every test here therefore replays, and only then checks that the
edit was expressed as the fine-grained command the Workbench uses rather than a
wholesale document swap.
"""

from uuid import UUID

import pytest
from grafy_client import graph_commands
from grafy_core.artifacts import ArtifactRef, ArtifactTypeKey
from grafy_core.domain.collaboration import (
    UpdateNodeConfigurationCommand,
    apply_graph_command,
)
from grafy_core.domain.graph_documents import (
    GraphAnnotationLayout,
    GraphArtifactTypeBinding,
    GraphDocument,
    GraphEdge,
    GraphInputPlug,
    GraphNode,
    GraphNodeLayout,
    GraphOrigin,
    GraphPoint,
    GraphPresentationAnnotation,
    GraphPresentationDocument,
    GraphPresentationLink,
    GraphPresentationView,
    GraphPresentationViewer,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSourceFlow,
    GraphPresentationViewSplitLeaf,
)

ARTIFACT_ID = UUID("11111111-1111-1111-1111-111111111111")
CSV = ArtifactTypeKey(id="file.csv", schema_version=1)


NODE_A = GraphNode(
    kind="builtin",
    id="node-a",
    operator_id="value.integer",
    operator_version=1,
    position=GraphPoint(x=0, y=0),
)
NODE_B = GraphNode(
    kind="builtin",
    id="node-b",
    operator_id="value.integer",
    operator_version=1,
    position=GraphPoint(x=0, y=0),
)


EDGE_A_TO_B = GraphEdge(
    id="edge-1", from_node="node-a", from_port="out", to_node="node-b", to_port="value"
)


def _replay(before: GraphDocument, after: GraphDocument) -> list[str]:
    commands = graph_commands(before, after)
    document = before
    for command in commands:
        document = apply_graph_command(document=document, command=command)
    assert document == after
    return [command.kind.value for command in commands]


def test_equal_documents_produce_no_commands() -> None:
    document = GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=10, y=20),
                config={"value": 1},
            ),
        ),
        edges=(
            GraphEdge(
                id="edge-1",
                from_node="node-a",
                from_port="out",
                to_node="node-a",
                to_port="value",
                to_plug=None,
                enabled=True,
            ),
        ),
    )

    kinds = _replay(document, document)

    assert kinds == []


def test_moving_two_nodes_is_one_move_nodes_command() -> None:
    before = GraphDocument(
        nodes=(
            NODE_A,
            GraphNode(
                kind="builtin",
                id="node-b",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=400, y=40),
            ),
        )
    )
    after = GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=100, y=100),
            ),
            GraphNode(
                kind="builtin",
                id="node-b",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=420, y=60),
            ),
        )
    )

    kinds = _replay(before, after)

    assert kinds == ["move_nodes"]


def test_changing_one_config_field_carries_the_expected_value() -> None:
    before = GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                config={"value": 3, "label": "a"},
            ),
        )
    )
    after = GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                config={"value": 4, "label": "a"},
            ),
        )
    )

    kinds = _replay(before, after)

    assert kinds == ["update_node_configuration"]

    command = graph_commands(before, after)[0]
    assert isinstance(command, UpdateNodeConfigurationCommand)
    assert command.field == "value"
    assert command.value == 4
    assert command.expected_value == 3


def test_removing_a_config_key_is_one_compound_command() -> None:
    before = GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                config={"value": 3, "label": "a"},
            ),
        )
    )
    after = GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                config={"value": 3},
            ),
        )
    )

    kinds = _replay(before, after)

    assert kinds == ["update_node_configuration_and_input_plugs"]


def test_adding_a_node_and_its_edge_appends_add_then_wire() -> None:
    before = GraphDocument(nodes=(NODE_A,))
    # Remove then add leaves the rebuilt node at the end of the tuple.
    after = GraphDocument(
        nodes=(
            NODE_A,
            GraphNode(
                kind="builtin",
                id="node-b",
                operator_id="sequence.count",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
            ),
        ),
        edges=(EDGE_A_TO_B,),
    )

    kinds = _replay(before, after)

    assert kinds == ["add_node", "add_edge"]


def test_removing_a_node_takes_its_edge_and_origin_without_extra_commands() -> None:
    before = GraphDocument(
        nodes=(
            NODE_A,
            GraphNode(
                kind="builtin",
                id="node-b",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                input_plugs=(GraphInputPlug(id="plug-0001", port="items"),),
            ),
        ),
        edges=(
            GraphEdge(
                id="edge-1",
                from_node="node-a",
                from_port="out",
                to_node="node-b",
                to_port="items",
                to_plug=None,
                enabled=True,
            ),
        ),
        origins=(
            GraphOrigin(
                id="origin-1",
                to_node="node-b",
                to_port="spare",
                value=ArtifactRef.from_key(artifact_id=ARTIFACT_ID, key=CSV),
            ),
        ),
    )
    after = GraphDocument(nodes=(NODE_A,))

    kinds = _replay(before, after)

    assert kinds == ["remove_nodes"]


def test_removing_only_an_edge_is_a_removal_not_a_document_swap() -> None:
    before = GraphDocument(nodes=(NODE_A, NODE_B), edges=(EDGE_A_TO_B,))
    after = GraphDocument(nodes=(NODE_A, NODE_B))

    kinds = _replay(before, after)

    assert kinds == ["remove_edges"]


def test_disabling_an_edge_updates_it_in_place() -> None:
    before = GraphDocument(nodes=(NODE_A, NODE_B), edges=(EDGE_A_TO_B,))
    after = GraphDocument(
        nodes=(NODE_A, NODE_B),
        edges=(
            GraphEdge(
                id="edge-1",
                from_node="node-a",
                from_port="out",
                to_node="node-b",
                to_port="value",
                to_plug=None,
                enabled=False,
            ),
        ),
    )

    kinds = _replay(before, after)

    assert kinds == ["update_edge"]


def test_swapping_the_operator_under_a_kept_id_rebuilds_the_node() -> None:
    before = GraphDocument(
        nodes=(
            NODE_A,
            GraphNode(
                kind="builtin",
                id="node-b",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
            ),
        ),
        edges=(EDGE_A_TO_B,),
    )
    after = GraphDocument(
        nodes=(
            NODE_A,
            GraphNode(
                kind="builtin",
                id="node-b",
                operator_id="sequence.count",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
            ),
        ),
        edges=(EDGE_A_TO_B,),
    )

    kinds = _replay(before, after)

    assert kinds == ["remove_nodes", "add_node", "add_edge"]


def test_resizing_a_node_is_one_update_node_layout_command() -> None:
    before = GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                layout=GraphNodeLayout(width=300),
            ),
        )
    )
    after = GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                layout=GraphNodeLayout(width=420),
            ),
        )
    )

    kinds = _replay(before, after)

    assert kinds == ["update_node_layout"]


def test_adding_an_artifact_type_binding_is_its_own_command() -> None:
    before = GraphDocument(nodes=(NODE_A,))
    after = GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                artifact_type_bindings=(
                    GraphArtifactTypeBinding(variable="T", artifact_type=CSV),
                ),
            ),
        )
    )

    kinds = _replay(before, after)

    assert kinds == ["set_node_artifact_type_binding"]


def test_clearing_an_artifact_type_binding_is_its_own_command() -> None:
    before = GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                artifact_type_bindings=(
                    GraphArtifactTypeBinding(variable="T", artifact_type=CSV),
                ),
            ),
        )
    )
    after = GraphDocument(nodes=(NODE_A,))

    kinds = _replay(before, after)

    assert kinds == ["clear_node_artifact_type_binding"]


def test_changing_only_input_plugs_is_one_set_command() -> None:
    before = GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                input_plugs=(GraphInputPlug(id="plug-0001", port="items"),),
            ),
        )
    )
    after = GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                input_plugs=(
                    GraphInputPlug(id="plug-0001", port="items"),
                    GraphInputPlug(id="plug-0002", port="items"),
                ),
            ),
        )
    )

    kinds = _replay(before, after)

    assert kinds == ["set_node_input_plugs"]


def test_moving_only_a_card_is_a_viewer_move_not_a_presentation_swap() -> None:
    before = GraphDocument(
        nodes=(NODE_A,),
        presentation=GraphPresentationDocument(
            viewers=(
                GraphPresentationViewer(
                    id="artifact-viewer-0001",
                    position=GraphPoint(x=0.0, y=0.0),
                    mode="artifact",
                ),
            )
        ),
    )
    after = GraphDocument(
        nodes=(NODE_A,),
        presentation=GraphPresentationDocument(
            viewers=(
                GraphPresentationViewer(
                    id="artifact-viewer-0001",
                    position=GraphPoint(x=640, y=120),
                    mode="artifact",
                ),
            )
        ),
    )

    kinds = _replay(before, after)

    assert kinds == ["move_artifact_viewers"]


def test_moving_only_an_annotation_is_an_annotation_move() -> None:
    before = GraphDocument(
        nodes=(NODE_A,),
        presentation=GraphPresentationDocument(
            annotations=(
                GraphPresentationAnnotation(
                    id="annotation-1",
                    kind="text",
                    position=GraphPoint(x=0.0, y=0.0),
                    layout=GraphAnnotationLayout(width=200, height=80),
                    text="notes",
                ),
            )
        ),
    )
    after = GraphDocument(
        nodes=(NODE_A,),
        presentation=GraphPresentationDocument(
            annotations=(
                GraphPresentationAnnotation(
                    id="annotation-1",
                    kind="text",
                    position=GraphPoint(x=90, y=30),
                    layout=GraphAnnotationLayout(width=200, height=80),
                    text="notes",
                ),
            )
        ),
    )

    kinds = _replay(before, after)

    assert kinds == ["move_annotations"]


def test_editing_annotation_text_has_to_replace_the_presentation() -> None:
    before = GraphDocument(
        nodes=(NODE_A,),
        presentation=GraphPresentationDocument(
            annotations=(
                GraphPresentationAnnotation(
                    id="annotation-1",
                    kind="text",
                    position=GraphPoint(x=0.0, y=0.0),
                    layout=GraphAnnotationLayout(width=200, height=80),
                    text="notes",
                ),
            )
        ),
    )
    after = GraphDocument(
        nodes=(NODE_A,),
        presentation=GraphPresentationDocument(
            views=(),
            annotations=(
                GraphPresentationAnnotation(
                    id="annotation-1",
                    kind="text",
                    position=GraphPoint(x=0.0, y=0.0),
                    layout=GraphAnnotationLayout(width=200, height=80),
                    text="done",
                ),
            ),
        ),
    )

    kinds = _replay(before, after)

    assert kinds == ["replace_presentation"]


def test_a_replacement_that_leaves_views_unset_is_refused() -> None:
    before = GraphDocument(
        presentation=GraphPresentationDocument(
            views=(
                GraphPresentationView(
                    id="view-1",
                    title="Places",
                    root=GraphPresentationViewSplitLeaf(pane_id="p"),
                    panes=(
                        GraphPresentationViewPane(
                            id="p", source=GraphPresentationViewPaneSourceFlow()
                        ),
                    ),
                ),
            )
        )
    )
    after = GraphDocument(presentation=GraphPresentationDocument())

    with pytest.raises(ValueError, match="must include views"):
        graph_commands(before, after)


def test_removing_a_card_followed_node_prunes_the_link_on_the_server() -> None:
    before = GraphDocument(
        nodes=(NODE_A, NODE_B),
        presentation=GraphPresentationDocument(
            viewers=(
                GraphPresentationViewer(
                    id="artifact-viewer-0001",
                    position=GraphPoint(x=0.0, y=0.0),
                    mode="artifact",
                ),
            ),
            links=(
                GraphPresentationLink(
                    id="artifact-viewer-edge-0001",
                    source_node_id="node-b",
                    source_port_name="out",
                    target_viewer_id="artifact-viewer-0001",
                ),
            ),
        ),
    )
    after = GraphDocument(
        nodes=(NODE_A,),
        presentation=GraphPresentationDocument(
            viewers=(
                GraphPresentationViewer(
                    id="artifact-viewer-0001",
                    position=GraphPoint(x=0.0, y=0.0),
                    mode="artifact",
                ),
            )
        ),
    )

    kinds = _replay(before, after)

    assert kinds == ["remove_nodes"]
