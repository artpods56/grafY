"""``canvas_commands`` sends what a gesture would send, and the replay lands.

The point of the diff is not that it is small, it is that feeding its commands
through the server's own ``apply_project_commands`` produces exactly the document the
client edited. Every test here therefore replays, and only then checks that the
edit was expressed as the fine-grained command the Workbench uses rather than a
wholesale document swap.
"""

from uuid import UUID

from grafy_client import canvas_commands
from grafy_core.artifacts import ArtifactRef, ArtifactTypeKey
from grafy_core.domain.collaboration import (
    UpdateNodeConfigurationCommand,
    apply_project_commands,
)
from grafy_core.domain.graph_documents import (
    CanvasCard,
    CanvasEdge,
    CanvasGraph,
    CanvasNode,
    CanvasNote,
    CanvasOrigin,
    CardSourceOutput,
    GraphAnnotationLayout,
    GraphArtifactTypeBinding,
    GraphInputPlug,
    GraphNodeLayout,
    GraphPoint,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSourceFlow,
    GraphPresentationViewSplitLeaf,
    ProjectView,
)
from grafy_core.kernel.project import CanvasDocument

ARTIFACT_ID = UUID("11111111-1111-1111-1111-111111111111")
CSV = ArtifactTypeKey(id="file.csv", schema_version=1)


NODE_A = CanvasNode(
    kind="builtin",
    id="node-a",
    operator_id="value.integer",
    operator_version=1,
    position=GraphPoint(x=0, y=0),
)
NODE_B = CanvasNode(
    kind="builtin",
    id="node-b",
    operator_id="value.integer",
    operator_version=1,
    position=GraphPoint(x=0, y=0),
)


EDGE_A_TO_B = CanvasEdge(
    id="edge-1", from_node="node-a", from_port="out", to_node="node-b", to_port="value"
)


def _replay(before: CanvasDocument, after: CanvasDocument) -> list[str]:
    commands = canvas_commands(before, after)
    document = before
    if commands:
        _, document = apply_project_commands(
            name="Project", document=before, commands=commands
        )
    assert document == after
    return [command.kind.value for command in commands]


def test_equal_documents_produce_no_commands() -> None:
    document = CanvasDocument(
        nodes=(
            CanvasNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=10, y=20),
                config={"value": 1},
            ),
        ),
        edges=(
            CanvasEdge(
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
    before = CanvasDocument(
        nodes=(
            NODE_A,
            CanvasNode(
                kind="builtin",
                id="node-b",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=400, y=40),
            ),
        )
    )
    after = CanvasDocument(
        nodes=(
            CanvasNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=100, y=100),
            ),
            CanvasNode(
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
    before = CanvasDocument(
        nodes=(
            CanvasNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                config={"value": 3, "label": "a"},
            ),
        )
    )
    after = CanvasDocument(
        nodes=(
            CanvasNode(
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

    command = canvas_commands(before, after)[0]
    assert isinstance(command, UpdateNodeConfigurationCommand)
    assert command.field == "value"
    assert command.value == 4
    assert command.expected_value == 3


def test_removing_a_config_key_is_one_compound_command() -> None:
    before = CanvasDocument(
        nodes=(
            CanvasNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                config={"value": 3, "label": "a"},
            ),
        )
    )
    after = CanvasDocument(
        nodes=(
            CanvasNode(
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
    before = CanvasDocument(nodes=(NODE_A,))
    # Remove then add leaves the rebuilt node at the end of the tuple.
    after = CanvasDocument(
        nodes=(
            NODE_A,
            CanvasNode(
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
    before = CanvasDocument(
        nodes=(
            NODE_A,
            CanvasNode(
                kind="builtin",
                id="node-b",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                input_plugs=(GraphInputPlug(id="plug-0001", port="items"),),
            ),
        ),
        edges=(
            CanvasEdge(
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
            CanvasOrigin(
                id="origin-1",
                to_node="node-b",
                to_port="spare",
                value=ArtifactRef.from_key(artifact_id=ARTIFACT_ID, key=CSV),
            ),
        ),
    )
    after = CanvasDocument(nodes=(NODE_A,))

    kinds = _replay(before, after)

    assert kinds == ["remove_nodes"]


def test_removing_only_an_edge_is_a_removal_not_a_document_swap() -> None:
    before = CanvasDocument(nodes=(NODE_A, NODE_B), edges=(EDGE_A_TO_B,))
    after = CanvasDocument(nodes=(NODE_A, NODE_B))

    kinds = _replay(before, after)

    assert kinds == ["remove_edges"]


def test_disabling_an_edge_updates_it_in_place() -> None:
    before = CanvasDocument(nodes=(NODE_A, NODE_B), edges=(EDGE_A_TO_B,))
    after = CanvasDocument(
        nodes=(NODE_A, NODE_B),
        edges=(
            CanvasEdge(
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
    before = CanvasDocument(
        nodes=(
            NODE_A,
            CanvasNode(
                kind="builtin",
                id="node-b",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
            ),
        ),
        edges=(EDGE_A_TO_B,),
    )
    after = CanvasDocument(
        nodes=(
            NODE_A,
            CanvasNode(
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
    before = CanvasDocument(
        nodes=(
            CanvasNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                layout=GraphNodeLayout(width=300),
            ),
        )
    )
    after = CanvasDocument(
        nodes=(
            CanvasNode(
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
    before = CanvasDocument(nodes=(NODE_A,))
    after = CanvasDocument(
        nodes=(
            CanvasNode(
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
    before = CanvasDocument(
        nodes=(
            CanvasNode(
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
    after = CanvasDocument(nodes=(NODE_A,))

    kinds = _replay(before, after)

    assert kinds == ["clear_node_artifact_type_binding"]


def test_changing_only_input_plugs_is_one_set_command() -> None:
    before = CanvasDocument(
        nodes=(
            CanvasNode(
                kind="builtin",
                id="node-a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                input_plugs=(GraphInputPlug(id="plug-0001", port="items"),),
            ),
        )
    )
    after = CanvasDocument(
        nodes=(
            CanvasNode(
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


def test_moving_only_a_card_is_a_card_move() -> None:
    before = CanvasDocument(
        nodes=(NODE_A,),
        cards=(
            CanvasCard(
                id="card-0001",
                position=GraphPoint(x=0.0, y=0.0),
                mode="artifact",
            ),
        ),
    )
    after = CanvasDocument(
        nodes=(NODE_A,),
        cards=(
            CanvasCard(
                id="card-0001",
                position=GraphPoint(x=640, y=120),
                mode="artifact",
            ),
        ),
    )

    kinds = _replay(before, after)

    assert kinds == ["move_cards"]


def test_moving_only_a_note_is_a_note_move() -> None:
    before = CanvasDocument(
        nodes=(NODE_A,),
        notes=(
            CanvasNote(
                id="note-1",
                position=GraphPoint(x=0.0, y=0.0),
                layout=GraphAnnotationLayout(width=200, height=80),
                text="notes",
            ),
        ),
    )
    after = CanvasDocument(
        nodes=(NODE_A,),
        notes=(
            CanvasNote(
                id="note-1",
                position=GraphPoint(x=90, y=30),
                layout=GraphAnnotationLayout(width=200, height=80),
                text="notes",
            ),
        ),
    )

    kinds = _replay(before, after)

    assert kinds == ["move_notes"]


def test_editing_a_note_updates_it() -> None:
    before = CanvasDocument(
        nodes=(NODE_A,),
        notes=(
            CanvasNote(
                id="note-1",
                position=GraphPoint(x=0.0, y=0.0),
                layout=GraphAnnotationLayout(width=200, height=80),
                text="notes",
            ),
        ),
    )
    after = CanvasDocument(
        nodes=(NODE_A,),
        notes=(
            CanvasNote(
                id="note-1",
                position=GraphPoint(x=0.0, y=0.0),
                layout=GraphAnnotationLayout(width=200, height=80),
                text="done",
            ),
        ),
    )

    kinds = _replay(before, after)

    assert kinds == ["update_note"]


def test_a_changed_view_is_replaced_and_a_missing_one_removed() -> None:
    kept = ProjectView(
        id="view-1",
        title="Places",
        root=GraphPresentationViewSplitLeaf(pane_id="p"),
        panes=(
            GraphPresentationViewPane(
                id="p", source=GraphPresentationViewPaneSourceFlow()
            ),
        ),
    )
    before = CanvasDocument(
        views=(kept, kept.model_copy(update={"id": "view-2", "title": "Names"}))
    )
    after = CanvasDocument(views=(kept.model_copy(update={"title": "Towns"}),))

    kinds = _replay(before, after)

    assert sorted(kinds) == ["remove_view", "upsert_view"]


def test_removing_the_node_a_card_shows_leaves_the_card_empty() -> None:
    card = CanvasCard(
        id="card-0001",
        position=GraphPoint(x=0.0, y=0.0),
        source=CardSourceOutput(node_id="node-b", port="out"),
    )
    before = CanvasDocument(nodes=(NODE_A, NODE_B), cards=(card,))
    after = CanvasDocument(
        nodes=(NODE_A,), cards=(card.model_copy(update={"source": None}),)
    )

    kinds = _replay(before, after)

    assert kinds == ["remove_nodes"]


READ = CanvasGraph(id="graph-1", name="Read")


def test_naming_steps_that_stand_loose_creates_the_graph_around_them() -> None:
    before = CanvasDocument(nodes=(NODE_A, NODE_B), edges=(EDGE_A_TO_B,))
    # An empty Graph is created where the frame of its members will stand.
    framed = READ.model_copy(update={"empty_position": GraphPoint(x=-50, y=-75)})
    after = CanvasDocument(
        graphs=(framed,),
        nodes=(NODE_A.model_copy(update={"graph_id": "graph-1"}), NODE_B),
        edges=(EDGE_A_TO_B,),
    )

    kinds = _replay(before, after)

    assert kinds == ["create_graph", "assign_to_graph"]


def test_moving_a_step_out_of_its_graph_is_an_assignment() -> None:
    inside = NODE_A.model_copy(update={"graph_id": "graph-1"})
    other = NODE_B.model_copy(update={"graph_id": "graph-1"})
    before = CanvasDocument(graphs=(READ,), nodes=(inside, other))
    after = CanvasDocument(graphs=(READ,), nodes=(NODE_A, other))

    kinds = _replay(before, after)

    assert kinds == ["assign_to_graph"]


def test_renaming_and_colouring_a_graph_are_two_commands() -> None:
    inside = NODE_A.model_copy(update={"graph_id": "graph-1"})
    before = CanvasDocument(graphs=(READ,), nodes=(inside,))
    after = CanvasDocument(
        graphs=(READ.model_copy(update={"name": "Load", "color": "#0EA5E9"}),),
        nodes=(inside,),
    )

    kinds = _replay(before, after)

    assert sorted(kinds) == ["rename_graph", "update_graph_style"]


def test_a_graph_that_lost_its_name_leaves_its_steps_on_the_canvas() -> None:
    inside = NODE_A.model_copy(update={"graph_id": "graph-1"})
    before = CanvasDocument(graphs=(READ,), nodes=(inside,))
    after = CanvasDocument(nodes=(NODE_A,))

    kinds = _replay(before, after)

    assert kinds == ["dissolve_graph"]
