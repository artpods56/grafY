"""Project command batches and the collaborative head that carries them (ADR 0041).

One flat vocabulary edits the whole canvas: its Graphs, steps, wires, cards, notes and
views. No I/O, no clocks, no sleeps: a batch is a fold over document values.
"""

from datetime import datetime
from typing import cast
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError

from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.domain.collaboration import (
    PROJECT_COMMAND_ADAPTER,
    AddCardCommand,
    AddEdgeCommand,
    AddNodeCommand,
    AddNoteCommand,
    AddOriginCommand,
    AssignToGraphCommand,
    CanvasCardPatch,
    CanvasNotePatch,
    ClearNodeArtifactTypeBindingCommand,
    CreateGraphCommand,
    DissolveGraphCommand,
    DuplicateNodesCommand,
    GraphMemberAssignment,
    MoveCardPosition,
    MoveCardsCommand,
    MoveEmptyGraphCommand,
    MoveNodePosition,
    MoveNodesCommand,
    MoveNotePosition,
    MoveNotesCommand,
    NodeDuplicate,
    ProjectCommand,
    ProjectCommandKind,
    ProjectExportDocument,
    ProjectHead,
    RefreshNodeCommand,
    RemoveBindingsCommand,
    RemoveCardsCommand,
    RemoveEdgesCommand,
    RemoveGraphCommand,
    RemoveNodesCommand,
    RemoveNotesCommand,
    RemoveOriginsCommand,
    RenameGraphCommand,
    RenameProjectCommand,
    ReplaceCanvasCommand,
    SetNodeArtifactTypeBindingCommand,
    SetNodeInputPlugsCommand,
    UpdateCardCommand,
    UpdateEdgeCommand,
    UpdateGraphStyleCommand,
    UpdateNodeConfigurationAndInputPlugsCommand,
    UpdateNodeConfigurationCommand,
    UpdateNodeLayoutCommand,
    UpdateNoteCommand,
    UpdateOriginCommand,
    UpsertBindingCommand,
    apply_project_commands,
    canonical_batch_payload,
    command_hmac_digest,
    command_requires_exact_sequence,
    commands_as_applied,
    empty_canvas_document,
    sanitize_project_for_cross_workspace_copy,
    sanitize_project_for_portable_transfer,
)
from grafy_core.domain.errors import CollaborationCommandRejectedError
from grafy_core.domain.graph_documents import (
    CanvasCard,
    CanvasCardDraft,
    CanvasEdge,
    CanvasGraph,
    CanvasNode,
    CanvasNodeDraft,
    CanvasNote,
    CanvasOrigin,
    CardSourceArtifact,
    CardSourceOutput,
    GraphAnnotationLayout,
    GraphArtifactTypeBinding,
    GraphInputPlug,
    GraphNodeLayout,
    GraphPoint,
    GraphPresentationBinding,
    GraphPresentationBindingMapping,
)
from grafy_core.kernel.project import (
    CALL_NODE_KIND,
    CALL_NODE_OPERATOR_VERSION,
    CanvasDocument,
)


def _node(
    node_id: str = "n1",
    *,
    x: float = 0,
    y: float = 0,
    config: dict[str, object] | None = None,
    graph_id: str | None = None,
) -> CanvasNode:
    return CanvasNode(
        kind="builtin",
        id=node_id,
        graph_id=graph_id,
        operator_id="example.operator",
        operator_version=1,
        position=GraphPoint(x=x, y=y),
        config=config or {},
    )


def _apply(document: CanvasDocument, *commands: ProjectCommand) -> CanvasDocument:
    _, applied = apply_project_commands(
        name="Nightly", document=document, commands=commands
    )
    return applied


def _reject(
    document: CanvasDocument, *commands: ProjectCommand
) -> CollaborationCommandRejectedError:
    with pytest.raises(CollaborationCommandRejectedError) as exc:
        apply_project_commands(name="Nightly", document=document, commands=commands)
    return exc.value


def test_apply_add_node_to_an_empty_document() -> None:
    document = _apply(
        CanvasDocument(),
        AddNodeCommand(node=_node()),
    )

    assert document.nodes[0].id == "n1"


def test_apply_rejects_duplicate_node() -> None:
    node = _node()
    document = CanvasDocument(nodes=(node,))
    with pytest.raises(CollaborationCommandRejectedError) as exc:
        _apply(
            document,
            AddNodeCommand(node=node),
        )
    assert exc.value.error_code == "duplicate_node"


def test_move_remove_update_edge_and_plugs() -> None:
    source = _node("source", x=1, y=2)
    target = CanvasNode(
        kind="builtin",
        id="target",
        operator_id="example.operator",
        operator_version=1,
        position=GraphPoint(x=10, y=20),
        input_plugs=(GraphInputPlug(id="plug-a", port="value"),),
        artifact_type_bindings=(
            GraphArtifactTypeBinding(
                variable="T",
                artifact_type=ArtifactTypeKey(id="image.raster", schema_version=1),
            ),
        ),
    )
    edge = CanvasEdge(
        id="e1",
        from_node="source",
        from_port="result",
        to_node="target",
        to_port="value",
        to_plug="plug-a",
        enabled=True,
    )
    document = CanvasDocument(nodes=(source, target), edges=(edge,))

    document = _apply(
        document,
        MoveNodesCommand(positions=(MoveNodePosition(node_id="source", x=5, y=6),)),
    )
    assert document.nodes[0].position == GraphPoint(x=5, y=6)

    document = _apply(
        document,
        UpdateNodeConfigurationCommand(
            node_id="source",
            field="text",
            value="hello",
            expected_value=None,
        ),
    )
    assert document.nodes[0].config_dict()["text"] == "hello"

    layout = GraphNodeLayout(width=400, body_height=200)
    document = _apply(
        document,
        UpdateNodeLayoutCommand(
            node_id="source",
            layout=layout,
            expected_layout=None,
        ),
    )
    assert document.nodes[0].layout == layout

    document = _apply(
        document,
        SetNodeInputPlugsCommand(
            node_id="target",
            input_plugs=(
                GraphInputPlug(id="plug-a", port="value"),
                GraphInputPlug(id="plug-b", port="value"),
            ),
            expected_plug_ids=("plug-a",),
        ),
    )
    assert [plug.id for plug in document.nodes[1].input_plugs] == ["plug-a", "plug-b"]

    binding = GraphArtifactTypeBinding(
        variable="T",
        artifact_type=ArtifactTypeKey(id="text.value", schema_version=1),
    )
    document = _apply(
        document,
        SetNodeArtifactTypeBindingCommand(
            node_id="target",
            binding=binding,
            expected_binding=GraphArtifactTypeBinding(
                variable="T",
                artifact_type=ArtifactTypeKey(id="image.raster", schema_version=1),
            ),
        ),
    )
    assert document.nodes[1].artifact_type_bindings[0] == binding

    document = _apply(
        document,
        ClearNodeArtifactTypeBindingCommand(
            node_id="target",
            variable="T",
            expected_binding=binding,
        ),
    )
    assert document.nodes[1].artifact_type_bindings == ()

    updated_edge = edge.model_copy(update={"enabled": False})
    document = _apply(
        document,
        UpdateEdgeCommand(edge=updated_edge, expected_edge=edge),
    )
    assert document.edges[0].enabled is False

    document = _apply(
        document,
        DuplicateNodesCommand(
            duplicates=(
                NodeDuplicate(
                    source_node_id="source", node=_node("source-copy", x=40, y=40)
                ),
            )
        ),
    )
    assert any(node.id == "source-copy" for node in document.nodes)

    document = _apply(
        document,
        RemoveEdgesCommand(edge_ids=("e1", "missing")),
    )
    assert document.edges == ()

    document = _apply(
        document,
        RemoveNodesCommand(node_ids=("source", "missing")),
    )
    assert [node.id for node in document.nodes] == ["target", "source-copy"]


def test_replacing_input_plugs_drops_wiring_to_removed_plugs() -> None:
    source = _node("source")
    collect = CanvasNode(
        kind="builtin",
        id="collect",
        operator_id="test.sequence.collect",
        operator_version=1,
        position=GraphPoint(x=10, y=20),
        input_plugs=(
            GraphInputPlug(id="plug-a", port="items"),
            GraphInputPlug(id="plug-b", port="items"),
            GraphInputPlug(id="plug-c", port="items"),
        ),
    )
    edge = CanvasEdge(
        id="e1",
        from_node="source",
        from_port="result",
        to_node="collect",
        to_port="items",
        to_plug="plug-b",
        enabled=True,
    )
    kept_origin = _origin("o-kept", to_node="collect").model_copy(
        update={"to_port": "items", "to_plug": "plug-a"}
    )
    dropped_origin = _origin("o-dropped", to_node="collect").model_copy(
        update={"to_port": "items", "to_plug": "plug-c"}
    )
    document = CanvasDocument(
        nodes=(source, collect),
        edges=(edge,),
        origins=(kept_origin, dropped_origin),
    )

    updated = _apply(
        document,
        SetNodeInputPlugsCommand(
            node_id="collect",
            input_plugs=(GraphInputPlug(id="plug-a", port="items"),),
            expected_plug_ids=("plug-a", "plug-b", "plug-c"),
        ),
    )

    assert [plug.id for plug in updated.nodes[1].input_plugs] == ["plug-a"]
    assert updated.edges == ()
    assert updated.origins == (kept_origin,)


def _origin(origin_id: str = "o1", *, to_node: str = "n1") -> CanvasOrigin:
    return CanvasOrigin(
        id=origin_id,
        to_node=to_node,
        to_port="value",
        value=ArtifactRef(
            artifact_id=UUID("00000000-0000-0000-0000-000000000501"),
            artifact_type="image.raster",
            schema_version=1,
        ),
    )


def test_add_update_and_remove_origins() -> None:
    document = CanvasDocument(nodes=(_node("n1"),))
    origin = _origin()

    with_origin = _apply(
        document,
        AddOriginCommand(origin=origin),
    )
    assert with_origin.origins == (origin,)

    with pytest.raises(CollaborationCommandRejectedError) as duplicate:
        _apply(
            with_origin,
            AddOriginCommand(origin=origin),
        )
    assert duplicate.value.error_code == "duplicate_origin"

    with pytest.raises(CollaborationCommandRejectedError) as conflict:
        _apply(
            with_origin,
            UpdateOriginCommand(
                origin=origin.model_copy(update={"to_node": "n1"}),
                expected_origin=origin.model_copy(update={"to_port": "absent"}),
            ),
        )
    assert conflict.value.error_code == "field_conflict"

    repointed = origin.model_copy(
        update={"value": origin.value.model_copy(update={"content_hash": "b" * 64})}
    )
    updated = _apply(
        with_origin,
        UpdateOriginCommand(origin=repointed, expected_origin=origin),
    )
    assert updated.origins == (repointed,)

    removed = _apply(
        updated,
        RemoveOriginsCommand(origin_ids=("o1", "missing")),
    )
    assert removed.origins == ()


def test_remove_nodes_prunes_origins_targeting_removed_nodes() -> None:
    document = CanvasDocument(
        nodes=(_node("n1"), _node("n2")),
        origins=(_origin(), _origin("o2", to_node="n2")),
    )

    remaining = _apply(
        document,
        RemoveNodesCommand(node_ids=("n1",)),
    )

    assert [origin.id for origin in remaining.origins] == ["o2"]


def test_plug_edit_prunes_origins_on_removed_plugs() -> None:
    target = CanvasNode(
        kind="builtin",
        id="target",
        operator_id="example.operator",
        operator_version=1,
        position=GraphPoint(x=0, y=0),
        input_plugs=(GraphInputPlug(id="plug-a", port="value"),),
    )
    origin = _origin(to_node="target").model_copy(update={"to_plug": "plug-a"})
    document = CanvasDocument(nodes=(target,), origins=(origin,))

    remaining = _apply(
        document,
        UpdateNodeConfigurationAndInputPlugsCommand(
            node_id="target",
            config={},
            input_plugs=(),
            expected_config={},
            expected_plug_ids=("plug-a",),
        ),
    )

    assert remaining.origins == ()


def test_add_edge_and_sanitize_copy_document() -> None:
    node = _node(
        config={
            "uploads": [{"upload_key": "abc", "filename": "a.png", "byte_size": 1}],
            "nested": {"artifact_id": str(uuid4()), "keep": True},
        }
    )
    document = CanvasDocument(nodes=(node,))
    edge = CanvasEdge(
        id="e1",
        from_node="n1",
        from_port="result",
        to_node="n1",
        to_port="value",
    )
    with_edge = _apply(
        document,
        AddEdgeCommand(edge=edge),
    )
    assert with_edge.edges[0].id == "e1"

    sanitized = sanitize_project_for_cross_workspace_copy(document)
    assert "uploads" not in sanitized.nodes[0].config_dict()
    assert sanitized.nodes[0].config_dict()["nested"] == {"keep": True}


def test_cross_workspace_copy_keeps_an_unsatisfied_artifact_card_reference() -> None:
    reference = ArtifactRef.from_key(
        artifact_id=uuid4(),
        key=ArtifactTypeKey("table.data", 1),
    )
    source = CardSourceArtifact(artifact_ref=reference)
    document = CanvasDocument(
        cards=(
            CanvasCard(id="card-result", position=GraphPoint(x=1, y=2), source=source),
        ),
    )

    copied = sanitize_project_for_cross_workspace_copy(document)

    assert copied.cards[0].source == source


def test_command_hmac_digest_covers_the_batch_and_its_order() -> None:
    workspace_id = UUID("00000000-0000-0000-0000-000000000001")
    project_id = UUID("00000000-0000-0000-0000-000000000002")
    actor_id = UUID("00000000-0000-0000-0000-000000000003")
    room_epoch = uuid4()
    add_graph = CreateGraphCommand(graph_id="second", name="Second")
    rename = RenameProjectCommand(name="Weekly", expected_name="Nightly")

    def sign(
        key: bytes,
        commands: list[ProjectCommand],
    ) -> bytes:
        return command_hmac_digest(
            key,
            key_version=1,
            workspace_id=workspace_id,
            project_id=project_id,
            actor_user_id=actor_id,
            room_epoch=room_epoch,
            observed_sequence=0,
            commands=commands,
        )

    assert sign(b"key-a", [rename, add_graph]) == sign(b"key-a", [rename, add_graph])
    assert sign(b"key-a", [rename, add_graph]) != sign(b"key-b", [rename, add_graph])
    # The same commands in the other order are a different batch, so they sign
    # differently: a replay cannot reorder what the client meant.
    assert sign(b"key-a", [rename, add_graph]) != sign(b"key-a", [add_graph, rename])
    assert canonical_batch_payload([rename, add_graph]) != canonical_batch_payload(
        [add_graph, rename]
    )


def test_head_advances_one_sequence_per_accepted_batch() -> None:
    head = ProjectHead.for_existing_project(
        workspace_id=uuid4(),
        project_id=uuid4(),
        name="Legacy",
        document=empty_canvas_document(),
        checkpoint_revision=4,
    )
    assert head.collaboration_sequence == 0
    assert head.checkpoint_sequence == 0
    assert head.checkpoint_revision == 4
    assert head.is_fully_checkpointed

    name, document = apply_project_commands(
        name=head.name,
        document=head.document,
        commands=[
            RenameProjectCommand(name="Weekly", expected_name="Legacy"),
            CreateGraphCommand(graph_id="second", name="Second"),
        ],
    )
    head.apply_accepted_batch(name=name, document=document)

    # Two commands, one batch: the sequence moves exactly one step.
    assert head.collaboration_sequence == 1
    assert head.name == "Weekly"
    assert [graph.id for graph in head.document.graphs] == ["second"]
    assert not head.is_fully_checkpointed

    head.record_checkpoint(sequence=1, revision=5)
    assert head.checkpoint_sequence == 1
    assert head.checkpoint_revision == 5
    assert head.is_fully_checkpointed


def test_head_invariants_hold_for_a_project() -> None:
    def head(**overrides: object) -> ProjectHead:
        values: dict[str, object] = {
            "workspace_id": uuid4(),
            "project_id": uuid4(),
            "room_epoch": uuid4(),
            "collaboration_sequence": 3,
            "checkpoint_sequence": 2,
            "checkpoint_revision": 1,
            "name": "Nightly",
            "document": empty_canvas_document(),
        }
        values.update(overrides)
        return ProjectHead(**values)  # type: ignore[arg-type]

    with pytest.raises(ValueError, match="Checkpoint sequence cannot exceed"):
        head(checkpoint_sequence=4)

    with pytest.raises(ValueError, match="Checkpoint revision must be at least 1"):
        head(checkpoint_revision=0)

    with pytest.raises(ValueError, match="Project name must not be blank"):
        head(name="   ")

    with pytest.raises(ValueError, match="timestamp must be timezone-aware"):
        head(updated_at=datetime(2026, 7, 14, 8, 30))

    with pytest.raises(ValueError, match="must equal the current collaboration"):
        head().record_checkpoint(sequence=4, revision=2)

    with pytest.raises(ValueError, match="timestamp must be timezone-aware"):
        head().apply_accepted_batch(
            name="Weekly",
            document=empty_canvas_document(),
            updated_at=datetime(2026, 7, 14, 8, 30),
        )


def test_schema_builder_compound_updates_config_plugs_and_drops_orphan_edges() -> None:
    builder = CanvasNode(
        kind="builtin",
        id="builder",
        operator_id="schema.builder",
        operator_version=1,
        position=GraphPoint(x=0, y=0),
        config={
            "fields": [
                {"id": "title", "name": "title", "kind": "string"},
                {"id": "body", "name": "body", "kind": "object"},
            ]
        },
        input_plugs=(
            GraphInputPlug(id="title", port="schemas"),
            GraphInputPlug(id="body", port="schemas"),
        ),
    )
    source = _node("source")
    keep_edge = CanvasEdge(
        id="e-keep",
        from_node="source",
        from_port="result",
        to_node="builder",
        to_port="schemas",
        to_plug="title",
    )
    drop_edge = CanvasEdge(
        id="e-drop",
        from_node="source",
        from_port="result",
        to_node="builder",
        to_port="schemas",
        to_plug="body",
    )
    document = CanvasDocument(
        nodes=(source, builder),
        edges=(keep_edge, drop_edge),
    )
    next_config: dict[str, object] = {
        "fields": [
            {"id": "title", "name": "title", "kind": "string"},
            {"id": "extra", "name": "extra", "kind": "object"},
        ]
    }
    next_plugs = (
        GraphInputPlug(id="title", port="schemas"),
        GraphInputPlug(id="extra", port="schemas"),
    )

    updated = _apply(
        document,
        UpdateNodeConfigurationAndInputPlugsCommand(
            node_id="builder",
            config=next_config,
            input_plugs=next_plugs,
            expected_config=builder.config_dict(),
            expected_plug_ids=("title", "body"),
        ),
    )

    assert updated.nodes[1].config_dict() == next_config
    assert [plug.id for plug in updated.nodes[1].input_plugs] == ["title", "extra"]
    assert [edge.id for edge in updated.edges] == ["e-keep"]


def test_schema_builder_compound_rejects_partial_field_conflict() -> None:
    builder = CanvasNode(
        kind="builtin",
        id="builder",
        operator_id="schema.builder",
        operator_version=1,
        position=GraphPoint(x=0, y=0),
        config={"fields": [{"id": "a", "name": "a", "kind": "string"}]},
        input_plugs=(GraphInputPlug(id="a", port="schemas"),),
    )
    document = CanvasDocument(nodes=(builder,))
    with pytest.raises(CollaborationCommandRejectedError) as exc:
        _apply(
            document,
            UpdateNodeConfigurationAndInputPlugsCommand(
                node_id="builder",
                config={"fields": []},
                input_plugs=(),
                expected_config={
                    "fields": [{"id": "stale", "name": "stale", "kind": "string"}]
                },
                expected_plug_ids=("a",),
            ),
        )
    assert exc.value.error_code == "field_conflict"
    fields = cast(list[dict[str, str]], document.nodes[0].config_dict()["fields"])
    assert fields[0]["id"] == "a"
    assert document.nodes[0].input_plugs[0].id == "a"


def test_only_replacing_the_canvas_needs_the_exact_sequence() -> None:
    replace = ReplaceCanvasCommand(document=CanvasDocument())
    add = AddNodeCommand(node=_node())

    assert command_requires_exact_sequence([add, replace])
    assert not command_requires_exact_sequence([add])


def test_replacing_the_canvas_carries_the_whole_document() -> None:
    replacement = CanvasDocument(nodes=(_node("only"),))

    replaced = _apply(
        CanvasDocument(nodes=(_node("stale"),)),
        ReplaceCanvasCommand(document=replacement),
    )

    assert replaced == replacement


def test_remove_nodes_empties_the_cards_that_showed_them() -> None:
    document = CanvasDocument(
        nodes=(_node("n1"), _node("n2")),
        cards=(_card("card-1", source=CardSourceOutput(node_id="n1", port="out")),),
    )

    pruned = _apply(document, RemoveNodesCommand(node_ids=("n1",)))

    assert [(card.id, card.source) for card in pruned.cards] == [("card-1", None)]


def test_duplicate_node_rejects_existing_target_id() -> None:
    document = CanvasDocument(nodes=(_node("source"), _node("copy")))
    with pytest.raises(
        CollaborationCommandRejectedError,
        match="Command adds duplicate node copy",
    ) as exc:
        _apply(
            document,
            DuplicateNodesCommand(
                duplicates=(
                    NodeDuplicate(
                        source_node_id="source", node=_node("copy", x=40, y=40)
                    ),
                )
            ),
        )
    assert exc.value.error_code == "duplicate_node"


def test_update_node_configuration_rejects_stale_field_value() -> None:
    document = CanvasDocument(nodes=(_node("n1", config={"text": "actual"}),))
    with pytest.raises(
        CollaborationCommandRejectedError,
        match=r"Configuration field 'text' on node n1 changed",
    ) as exc:
        _apply(
            document,
            UpdateNodeConfigurationCommand(
                node_id="n1",
                field="text",
                value="next",
                expected_value="stale",
            ),
        )
    assert exc.value.error_code == "field_conflict"


def test_update_node_layout_rejects_stale_layout() -> None:
    current = GraphNodeLayout(width=400, body_height=200)
    stale = GraphNodeLayout(width=300, body_height=200)
    document = CanvasDocument(
        nodes=(_node("n1").model_copy(update={"layout": current}),)
    )
    with pytest.raises(
        CollaborationCommandRejectedError,
        match="Layout on node n1 changed",
    ) as exc:
        _apply(
            document,
            UpdateNodeLayoutCommand(
                node_id="n1",
                layout=GraphNodeLayout(width=500, body_height=200),
                expected_layout=stale,
            ),
        )
    assert exc.value.error_code == "field_conflict"


def test_set_node_input_plugs_rejects_stale_plug_ids() -> None:
    node = _node("n1").model_copy(
        update={"input_plugs": (GraphInputPlug(id="plug-a", port="value"),)}
    )
    document = CanvasDocument(nodes=(node,))
    with pytest.raises(
        CollaborationCommandRejectedError,
        match="Input plugs on node n1 changed",
    ) as exc:
        _apply(
            document,
            SetNodeInputPlugsCommand(
                node_id="n1",
                input_plugs=(GraphInputPlug(id="plug-a", port="value"),),
                expected_plug_ids=("plug-stale",),
            ),
        )
    assert exc.value.error_code == "field_conflict"


def test_update_node_configuration_and_input_plugs_rejects_stale_plug_ids() -> None:
    node = _node("n1", config={"text": "keep"}).model_copy(
        update={"input_plugs": (GraphInputPlug(id="plug-a", port="value"),)}
    )
    document = CanvasDocument(nodes=(node,))
    with pytest.raises(
        CollaborationCommandRejectedError,
        match="Input plugs on node n1 changed",
    ) as exc:
        _apply(
            document,
            UpdateNodeConfigurationAndInputPlugsCommand(
                node_id="n1",
                config={"text": "next"},
                input_plugs=(GraphInputPlug(id="plug-a", port="value"),),
                expected_config={"text": "keep"},
                expected_plug_ids=("plug-stale",),
            ),
        )
    assert exc.value.error_code == "field_conflict"
    assert document.nodes[0].config_dict()["text"] == "keep"


def test_set_node_artifact_type_binding_rejects_stale_binding() -> None:
    bound = GraphArtifactTypeBinding(
        variable="T",
        artifact_type=ArtifactTypeKey(id="image.raster", schema_version=1),
    )
    node = _node("n1").model_copy(update={"artifact_type_bindings": (bound,)})
    document = CanvasDocument(nodes=(node,))
    with pytest.raises(
        CollaborationCommandRejectedError,
        match=r"Artifact type binding 'T' on node n1 changed",
    ) as exc:
        _apply(
            document,
            SetNodeArtifactTypeBindingCommand(
                node_id="n1",
                binding=GraphArtifactTypeBinding(
                    variable="T",
                    artifact_type=ArtifactTypeKey(id="text.value", schema_version=1),
                ),
                expected_binding=GraphArtifactTypeBinding(
                    variable="T",
                    artifact_type=ArtifactTypeKey(id="text.value", schema_version=1),
                ),
            ),
        )
    assert exc.value.error_code == "field_conflict"
    assert document.nodes[0].artifact_type_bindings == (bound,)


def test_clear_node_artifact_type_binding_rejects_stale_binding() -> None:
    document = CanvasDocument(nodes=(_node("n1"),))
    with pytest.raises(
        CollaborationCommandRejectedError,
        match=r"Artifact type binding 'T' on node n1 changed",
    ) as exc:
        _apply(
            document,
            ClearNodeArtifactTypeBindingCommand(
                node_id="n1",
                variable="T",
                expected_binding=GraphArtifactTypeBinding(
                    variable="T",
                    artifact_type=ArtifactTypeKey(id="image.raster", schema_version=1),
                ),
            ),
        )
    assert exc.value.error_code == "field_conflict"


def test_add_edge_rejects_duplicate_edge_id() -> None:
    edge = CanvasEdge(
        id="e1",
        from_node="source",
        from_port="result",
        to_node="target",
        to_port="value",
        to_plug="plug-a",
        enabled=True,
    )
    document = CanvasDocument(
        nodes=(
            _node("source"),
            _node("target").model_copy(
                update={"input_plugs": (GraphInputPlug(id="plug-a", port="value"),)}
            ),
        ),
        edges=(edge,),
    )
    with pytest.raises(
        CollaborationCommandRejectedError,
        match="Command adds duplicate edge e1",
    ) as exc:
        _apply(
            document,
            AddEdgeCommand(edge=edge),
        )
    assert exc.value.error_code == "duplicate_edge"
    assert document.edges == (edge,)


def test_update_edge_rejects_stale_edge() -> None:
    edge = CanvasEdge(
        id="e1",
        from_node="source",
        from_port="result",
        to_node="target",
        to_port="value",
        to_plug="plug-a",
        enabled=True,
    )
    document = CanvasDocument(
        nodes=(
            _node("source"),
            _node("target").model_copy(
                update={"input_plugs": (GraphInputPlug(id="plug-a", port="value"),)}
            ),
        ),
        edges=(edge,),
    )
    with pytest.raises(
        CollaborationCommandRejectedError,
        match="Edge e1 changed",
    ) as exc:
        _apply(
            document,
            UpdateEdgeCommand(
                edge=edge,
                expected_edge=edge.model_copy(update={"enabled": False}),
            ),
        )
    assert exc.value.error_code == "field_conflict"
    assert document.edges == (edge,)


# Graphs


def _card(
    card_id: str,
    *,
    graph_id: str | None = None,
    source: CardSourceOutput | CardSourceArtifact | None = None,
) -> CanvasCard:
    return CanvasCard(
        id=card_id, graph_id=graph_id, position=GraphPoint(x=0, y=0), source=source
    )


def _note(note_id: str, *, graph_id: str | None = None) -> CanvasNote:
    return CanvasNote(
        id=note_id,
        graph_id=graph_id,
        position=GraphPoint(x=1, y=2),
        layout=GraphAnnotationLayout(width=200, height=100),
        text="hello",
        color="#B45309",
    )


def _graph(graph_id: str) -> CanvasGraph:
    return CanvasGraph(id=graph_id, name=graph_id)


def _call(node_id: str, callee: str, *, graph_id: str | None = None) -> CanvasNode:
    return CanvasNode(
        kind=CALL_NODE_KIND,
        id=node_id,
        graph_id=graph_id,
        operator_id=callee,
        operator_version=CALL_NODE_OPERATOR_VERSION,
        position=GraphPoint(x=0, y=0),
    )


def _called_canvas() -> CanvasDocument:
    """``main`` holds a call of ``prepare``, which holds one step."""
    return CanvasDocument(
        graphs=(_graph("main"), _graph("prepare")),
        nodes=(
            _call("call-prepare", "prepare", graph_id="main"),
            _node("step", graph_id="prepare"),
        ),
    )


def test_a_new_project_opens_on_an_empty_canvas() -> None:
    assert empty_canvas_document() == CanvasDocument()


def test_rename_project_command_is_compare_and_set() -> None:
    command = RenameProjectCommand(name="  Weekly  ", expected_name="Nightly")

    name, document = apply_project_commands(
        name="Nightly", document=CanvasDocument(), commands=[command]
    )
    rejection = _reject(
        CanvasDocument(), RenameProjectCommand(name="Weekly", expected_name="Stale")
    )

    assert name == "Weekly"
    assert document == CanvasDocument()
    assert rejection.error_code == "field_conflict"
    assert "index 0" in str(rejection)


def test_creating_a_graph_draws_a_frame_around_existing_items() -> None:
    document = CanvasDocument(
        nodes=(_node("n1"),), cards=(_card("card-1"),), notes=(_note("note-1"),)
    )

    drawn = _apply(
        document,
        CreateGraphCommand(
            graph_id="g",
            name="Prepare",
            color="#b45309",
            member_assignments=(
                GraphMemberAssignment(kind="node", id="n1", expected_graph_id=None),
                GraphMemberAssignment(kind="card", id="card-1", expected_graph_id=None),
                GraphMemberAssignment(kind="note", id="note-1", expected_graph_id=None),
            ),
        ),
    )

    assert drawn.members_of("g").ids == ("n1", "card-1", "note-1")
    assert drawn.get_graph("g").color == "#B45309"
    assert drawn.get_graph("g").empty_position is None


def test_creating_a_graph_refuses_an_item_that_moved_meanwhile() -> None:
    document = CanvasDocument(
        graphs=(_graph("other"),), nodes=(_node("n1", graph_id="other"),)
    )

    rejection = _reject(
        document,
        CreateGraphCommand(
            graph_id="g",
            name="Prepare",
            member_assignments=(
                GraphMemberAssignment(kind="node", id="n1", expected_graph_id=None),
            ),
        ),
    )

    assert rejection.error_code == "field_conflict"


def test_an_empty_graph_gets_a_place_nothing_stands_on() -> None:
    document = CanvasDocument(nodes=(_node("n1"),))

    drawn = _apply(document, CreateGraphCommand(graph_id="g", name="Prepare"))

    assert drawn.get_graph("g").empty_position not in (None, GraphPoint(x=0, y=0))


@pytest.mark.parametrize(
    "command",
    [
        CreateGraphCommand(graph_id="main", name="Another"),
        CreateGraphCommand(graph_id="another", name="MAIN"),
    ],
)
def test_creating_a_graph_refuses_a_taken_id_or_name(
    command: CreateGraphCommand,
) -> None:
    rejection = _reject(CanvasDocument(graphs=(_graph("main"),)), command)

    assert rejection.error_code == "duplicate_graph"


def test_rename_graph_command_moves_one_graph_name() -> None:
    document = _called_canvas()

    renamed = _apply(
        document,
        RenameGraphCommand(graph_id="prepare", name=" Prep ", expected_name="prepare"),
    )

    assert [graph.name for graph in renamed.graphs] == ["main", "Prep"]


@pytest.mark.parametrize(
    ("command", "code"),
    [
        (
            RenameGraphCommand(graph_id="prepare", name="Prep", expected_name="Old"),
            "field_conflict",
        ),
        (
            RenameGraphCommand(
                graph_id="prepare", name="main", expected_name="prepare"
            ),
            "duplicate_graph",
        ),
        (
            RenameGraphCommand(graph_id="gone", name="Prep", expected_name="gone"),
            "unknown_graph",
        ),
    ],
)
def test_rename_graph_command_reports_why_it_was_refused(
    command: RenameGraphCommand, code: str
) -> None:
    assert _reject(_called_canvas(), command).error_code == code


def test_a_graph_color_is_compare_and_set() -> None:
    document = CanvasDocument(graphs=(_graph("g"),))
    color = document.get_graph("g").color

    styled = _apply(
        document,
        UpdateGraphStyleCommand(graph_id="g", color="#0369A1", expected_color=color),
    )
    rejection = _reject(
        styled,
        UpdateGraphStyleCommand(graph_id="g", color="#475569", expected_color=color),
    )

    assert styled.get_graph("g").color == "#0369A1"
    assert rejection.error_code == "field_conflict"


def test_only_an_empty_graph_is_moved_by_its_frame() -> None:
    document = CanvasDocument(
        graphs=(_graph("empty"), _graph("full")), nodes=(_node(graph_id="full"),)
    )
    corner = GraphPoint(x=100, y=200)

    moved = _apply(document, MoveEmptyGraphCommand(graph_id="empty", position=corner))
    rejection = _reject(
        document, MoveEmptyGraphCommand(graph_id="full", position=corner)
    )

    assert moved.get_graph("empty").empty_position == corner
    assert rejection.error_code == "field_conflict"


def test_moving_the_last_member_out_leaves_the_frame_where_it_stood() -> None:
    document = CanvasDocument(
        graphs=(_graph("g"),), nodes=(_node("n1", x=500, y=300, graph_id="g"),)
    )

    moved = _apply(
        document,
        AssignToGraphCommand(
            graph_id=None,
            assignments=(
                GraphMemberAssignment(kind="node", id="n1", expected_graph_id="g"),
            ),
        ),
    )

    assert moved.get_node("n1").graph_id is None
    assert moved.get_graph("g").empty_position == GraphPoint(x=450, y=225)


@pytest.mark.parametrize(
    ("graph_id", "assignment", "code"),
    [
        ("gone", ("node", "step", "prepare"), "unknown_graph"),
        ("main", ("node", "gone", None), "missing_node"),
        ("main", ("card", "gone", None), "missing_card"),
        ("main", ("node", "step", "main"), "field_conflict"),
        ("prepare", ("node", "call-prepare", "main"), "graph_call_cycle"),
    ],
)
def test_assigning_to_a_graph_reports_why_it_was_refused(
    graph_id: str, assignment: tuple[str, str, str | None], code: str
) -> None:
    kind, item_id, expected = assignment

    rejection = _reject(
        _called_canvas(),
        AssignToGraphCommand(
            graph_id=graph_id,
            assignments=(
                GraphMemberAssignment.model_validate(
                    {"kind": kind, "id": item_id, "expected_graph_id": expected}
                ),
            ),
        ),
    )

    assert rejection.error_code == code


def test_dissolving_a_graph_keeps_what_was_in_it() -> None:
    dissolved = _apply(
        _called_canvas(),
        DissolveGraphCommand(graph_id="main", expected_member_ids=("call-prepare",)),
    )

    assert [graph.id for graph in dissolved.graphs] == ["prepare"]
    assert dissolved.get_node("call-prepare").graph_id is None


def test_removing_a_graph_takes_what_was_in_it() -> None:
    removed = _apply(
        _called_canvas(),
        RemoveGraphCommand(graph_id="main", expected_member_ids=("call-prepare",)),
    )

    assert [graph.id for graph in removed.graphs] == ["prepare"]
    assert [node.id for node in removed.nodes] == ["step"]


@pytest.mark.parametrize("command", [DissolveGraphCommand, RemoveGraphCommand])
def test_a_graph_is_not_taken_apart_behind_its_callers_back(
    command: type[DissolveGraphCommand] | type[RemoveGraphCommand],
) -> None:
    rejection = _reject(
        _called_canvas(),
        command(graph_id="prepare", expected_member_ids=("step",)),
    )

    assert rejection.error_code == "graph_has_callers"
    assert "call-prepare" in str(rejection)


@pytest.mark.parametrize("command", [DissolveGraphCommand, RemoveGraphCommand])
def test_a_graph_that_gained_a_member_is_not_taken_apart(
    command: type[DissolveGraphCommand] | type[RemoveGraphCommand],
) -> None:
    rejection = _reject(
        _called_canvas(), command(graph_id="main", expected_member_ids=())
    )

    assert rejection.error_code == "field_conflict"


def test_a_called_graph_can_go_once_its_call_is_gone() -> None:
    removed = _apply(
        _called_canvas(),
        RemoveNodesCommand(node_ids=("call-prepare",)),
        RemoveGraphCommand(graph_id="prepare", expected_member_ids=("step",)),
    )

    assert [graph.id for graph in removed.graphs] == ["main"]


# Steps and calls


def test_a_call_is_added_like_any_other_node() -> None:
    added = _apply(
        CanvasDocument(graphs=(_graph("main"), _graph("prepare"))),
        AddNodeCommand(node=_call("call", "prepare", graph_id="main")),
    )

    assert added.callees_of("main") == ("prepare",)


@pytest.mark.parametrize(
    ("node", "code"),
    [
        (_call("call", "gone"), "missing_callee"),
        (_call("call", "main", graph_id="prepare"), "graph_call_cycle"),
        (_node("call", graph_id="gone"), "unknown_graph"),
        (_node("step"), "duplicate_node"),
    ],
)
def test_adding_a_node_reports_why_it_was_refused(node: CanvasNode, code: str) -> None:
    assert _reject(_called_canvas(), AddNodeCommand(node=node)).error_code == code


@pytest.mark.parametrize("operator_id", ["graph.input", "graph.output"])
def test_a_removed_port_operator_is_an_invalid_document(operator_id: str) -> None:
    node = _node("port").model_copy(update={"operator_id": operator_id})

    rejection = _reject(CanvasDocument(), AddNodeCommand(node=node))

    assert rejection.error_code == "invalid_document"
    assert f"uses {operator_id}, which no longer exists" in str(rejection)


def test_a_node_without_a_position_gets_a_free_place() -> None:
    draft = CanvasNodeDraft(
        kind="builtin", id="n2", operator_id="example.operator", operator_version=1
    )

    added = _apply(CanvasDocument(nodes=(_node("n1"),)), AddNodeCommand(node=draft))

    first, second = added.nodes
    assert first.position == GraphPoint(x=0, y=0)
    assert second.position != first.position


def test_refresh_node_command_advances_the_generation_once() -> None:
    command = RefreshNodeCommand(node_id="noisy", expected_generation=0)

    refreshed = _apply(CanvasDocument(nodes=(_node("noisy"),)), command)
    rejection = _reject(refreshed, command)

    assert refreshed.get_node("noisy").refresh_generation == 1
    assert rejection.error_code == "field_conflict"


@pytest.mark.parametrize(
    ("node_id", "code"), [("gone", "missing_node"), ("call-prepare", "not_refreshable")]
)
def test_refresh_node_command_reports_why_it_was_refused(
    node_id: str, code: str
) -> None:
    rejection = _reject(
        _called_canvas(), RefreshNodeCommand(node_id=node_id, expected_generation=0)
    )

    assert rejection.error_code == code


# Origins


def test_an_origin_changes_between_a_constant_and_an_example() -> None:
    origin = _origin()
    example = origin.model_copy(update={"role": "example"})
    document = CanvasDocument(nodes=(_node("n1"),), origins=(origin,))

    updated = _apply(
        document, UpdateOriginCommand(origin=example, expected_origin=origin)
    )

    assert updated.origins == (example,)


def test_origin_card_ownership_round_trip_and_alignment() -> None:
    payload = _origin().model_dump(mode="json")
    payload["source_card_ids"] = ["copy-b"]

    origin = CanvasOrigin.model_validate(payload)

    assert CanvasOrigin.model_validate_json(
        origin.model_dump_json()
    ).source_card_ids == ("copy-b",)
    payload["source_card_ids"] = ["copy-a", "copy-b"]
    with pytest.raises(ValueError, match="one owner per artifact reference"):
        CanvasOrigin.model_validate(payload)


# Cards, notes and selection links


def _selection(binding_id: str = "card-binding-1") -> GraphPresentationBinding:
    return GraphPresentationBinding(
        id=binding_id,
        source_card_id="card-1",
        target_card_id="card-2",
        mappings=(
            GraphPresentationBindingMapping(source_field="id", target_field="id"),
        ),
        effects=("highlight",),
    )


def test_a_card_is_added_moved_and_removed_on_its_own() -> None:
    document = CanvasDocument(nodes=(_node("n1"),), notes=(_note("note-1"),))
    draft = CanvasCardDraft(
        id="card-1", source=CardSourceOutput(node_id="n1", port="out")
    )

    added = _apply(document, AddCardCommand(card=draft))
    moved = _apply(
        added,
        MoveCardsCommand(positions=(MoveCardPosition(card_id="card-1", x=99, y=11),)),
    )
    removed = _apply(moved, RemoveCardsCommand(card_ids=("card-1", "missing")))

    assert added.cards[0].source == draft.source
    assert moved.cards[0].position == GraphPoint(x=99, y=11)
    assert removed == document


def test_a_card_patch_leaves_the_fields_it_does_not_name() -> None:
    document = CanvasDocument(
        nodes=(_node("n1"),),
        cards=(_card("card-1", source=CardSourceOutput(node_id="n1", port="out")),),
    )

    patched = _apply(
        document,
        UpdateCardCommand(
            card_id="card-1",
            patch=CanvasCardPatch(title="  Result "),
            expected=CanvasCardPatch(title=None),
        ),
    )

    assert patched.cards[0].title == "Result"
    assert patched.cards[0].source == document.cards[0].source


def test_a_card_patch_can_clear_a_field() -> None:
    source = CardSourceOutput(node_id="n1", port="out")
    document = CanvasDocument(
        nodes=(_node("n1"),), cards=(_card("card-1", source=source),)
    )
    command = UpdateCardCommand(
        card_id="card-1",
        patch=CanvasCardPatch(source=None),
        expected=CanvasCardPatch(source=source),
    )

    sent = PROJECT_COMMAND_ADAPTER.validate_json(command.model_dump_json())
    cleared = _apply(document, sent)

    assert sent == command
    assert cleared.cards[0].source is None


@pytest.mark.parametrize(
    ("card_id", "expected_title", "code"),
    [("card-1", "Old", "field_conflict"), ("gone", None, "missing_card")],
)
def test_a_card_patch_reports_why_it_was_refused(
    card_id: str, expected_title: str | None, code: str
) -> None:
    rejection = _reject(
        CanvasDocument(cards=(_card("card-1"),)),
        UpdateCardCommand(
            card_id=card_id,
            patch=CanvasCardPatch(title="New"),
            expected=CanvasCardPatch(title=expected_title),
        ),
    )

    assert rejection.error_code == code


def test_a_patch_names_the_fields_it_expects() -> None:
    with pytest.raises(ValidationError, match="must name the same fields"):
        UpdateCardCommand(
            card_id="card-1",
            patch=CanvasCardPatch(title="New"),
            expected=CanvasCardPatch(mode=None),
        )
    with pytest.raises(ValidationError, match="must change at least one field"):
        UpdateCardCommand(
            card_id="card-1", patch=CanvasCardPatch(), expected=CanvasCardPatch()
        )


def test_a_card_cannot_show_a_step_that_is_not_there() -> None:
    draft = CanvasCardDraft(
        id="card-1", source=CardSourceOutput(node_id="gone", port="out")
    )

    rejection = _reject(CanvasDocument(), AddCardCommand(card=draft))

    assert rejection.error_code == "invalid_document"


def test_a_note_is_added_changed_moved_and_removed_on_its_own() -> None:
    document = CanvasDocument(cards=(_card("card-1"),))

    added = _apply(document, AddNoteCommand(note=_note("note-1")))
    changed = _apply(
        added,
        UpdateNoteCommand(
            note_id="note-1",
            patch=CanvasNotePatch(text="bye"),
            expected=CanvasNotePatch(text="hello"),
        ),
    )
    moved = _apply(
        changed,
        MoveNotesCommand(positions=(MoveNotePosition(note_id="note-1", x=7, y=8),)),
    )
    removed = _apply(moved, RemoveNotesCommand(note_ids=("note-1",)))

    assert added.notes == (_note("note-1"),)
    assert (changed.notes[0].text, changed.notes[0].color) == ("bye", "#B45309")
    assert moved.notes[0].position == GraphPoint(x=7, y=8)
    assert removed == document


def test_a_selection_link_is_added_changed_and_removed_on_its_own() -> None:
    document = CanvasDocument(cards=(_card("card-1"), _card("card-2")))
    link = _selection()
    filtering = link.model_copy(update={"effects": ("filter",)})

    added = _apply(document, UpsertBindingCommand(binding=link))
    changed = _apply(
        added, UpsertBindingCommand(binding=filtering, expected_binding=link)
    )
    removed = _apply(changed, RemoveBindingsCommand(binding_ids=(link.id,)))

    assert added.bindings == (link,)
    assert changed.bindings == (filtering,)
    assert removed == document


def test_a_selection_link_that_already_exists_is_not_overwritten_blindly() -> None:
    document = CanvasDocument(
        cards=(_card("card-1"), _card("card-2")), bindings=(_selection(),)
    )

    rejection = _reject(document, UpsertBindingCommand(binding=_selection()))

    assert rejection.error_code == "field_conflict"


# Batches


def test_a_batch_that_fails_halfway_names_the_command_that_broke() -> None:
    document = _called_canvas()

    rejection = _reject(
        document,
        RenameProjectCommand(name="Weekly", expected_name="Nightly"),
        CreateGraphCommand(graph_id="build", name="Build"),
        RemoveGraphCommand(graph_id="gone", expected_member_ids=()),
    )

    assert rejection.error_code == "unknown_graph"
    assert "index 2" in str(rejection)
    # The caller's own values are untouched, so it can resend from the index.
    assert document == _called_canvas()


def test_an_empty_batch_is_a_caller_bug_not_a_rejection() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        apply_project_commands(name="Nightly", document=CanvasDocument(), commands=[])


def test_every_command_kind_is_part_of_the_wire_vocabulary() -> None:
    schema = PROJECT_COMMAND_ADAPTER.json_schema()

    assert set(schema["discriminator"]["mapping"]) == {
        kind.value for kind in ProjectCommandKind
    }


def test_project_commands_round_trip_through_their_discriminated_adapter() -> None:
    commands: list[ProjectCommand] = [
        CreateGraphCommand(graph_id="prepare", name="Prepare"),
        AddNodeCommand(
            node=CanvasNodeDraft(
                kind=CALL_NODE_KIND,
                id="call",
                operator_id="prepare",
                operator_version=CALL_NODE_OPERATOR_VERSION,
            )
        ),
        RefreshNodeCommand(node_id="noisy", expected_generation=2),
        AssignToGraphCommand(
            graph_id=None,
            assignments=(
                GraphMemberAssignment(kind="card", id="card-1", expected_graph_id="g"),
            ),
        ),
        UpdateNoteCommand(
            note_id="note-1",
            patch=CanvasNotePatch(text="bye"),
            expected=CanvasNotePatch(text="hello"),
        ),
        ReplaceCanvasCommand(document=_called_canvas()),
    ]

    payload = [command.model_dump(mode="json") for command in commands]

    for entry, command in zip(payload, commands, strict=True):
        assert PROJECT_COMMAND_ADAPTER.validate_python(entry) == command
    assert payload[4]["patch"] == {"text": "bye"}


# Copies and files


def test_a_cross_workspace_copy_strips_every_graph() -> None:
    document = CanvasDocument(
        graphs=(_graph("main"),),
        nodes=(
            _node("a", config={"upload_key": "k", "keep": 1}, graph_id="main"),
            _node("b", config={"upload_key": "other", "keep": 2}),
        ),
    )

    copied = sanitize_project_for_cross_workspace_copy(document)

    assert [node.config_dict() for node in copied.nodes] == [{"keep": 1}, {"keep": 2}]
    assert copied.graphs == document.graphs


def test_a_portable_transfer_strips_workspace_state_and_resets_generations() -> None:
    artifact_ref = ArtifactRef.from_key(
        artifact_id=uuid4(), key=ArtifactTypeKey("table.data", 1)
    )
    config: dict[str, object] = {
        "upload_key": "objects/abc",
        "artifact_id": str(uuid4()),
        "uploads": [{"key": "x"}],
        "keep": {"nested": True},
    }
    document = CanvasDocument(
        graphs=(_graph("helper"),),
        nodes=(
            _node("reader", config=config).model_copy(update={"refresh_generation": 4}),
            _call("call-helper", "helper"),
            _node("h1", graph_id="helper").model_copy(update={"refresh_generation": 2}),
        ),
        origins=(_origin(to_node="reader"),),
        cards=(
            _card("card-1", source=CardSourceOutput(node_id="reader", port="text")),
            _card("card-2", graph_id="helper"),
            _card("card-result", source=CardSourceArtifact(artifact_ref=artifact_ref)),
        ),
        bindings=(
            _selection("card-binding-keep"),
            _selection("card-binding-drop").model_copy(
                update={"target_card_id": "card-result"}
            ),
        ),
        notes=(_note("note-1", graph_id="helper"),),
    )

    sanitized, summary = sanitize_project_for_portable_transfer(document)

    assert summary.stripped_origins == 1
    assert summary.stripped_artifact_cards == 1
    assert summary.stripped_legacy_config_keys == 3
    assert summary.reset_refresh_generations == 2
    assert [node.refresh_generation for node in sanitized.nodes] == [0, 0, 0]
    assert sanitized.origins == ()
    assert sanitized.nodes[0].config_dict() == {"keep": {"nested": True}}
    assert [card.id for card in sanitized.cards] == ["card-1", "card-2"]
    assert [binding.id for binding in sanitized.bindings] == ["card-binding-keep"]
    assert sanitized.members_of("helper").ids == ("h1", "card-2", "note-1")


def test_project_export_document_validates_envelope() -> None:
    envelope = ProjectExportDocument(name="  Demo  ", document=CanvasDocument())

    assert envelope.format == "grafy.project"
    assert envelope.format_version == 4
    assert envelope.name == "Demo"


@pytest.mark.parametrize(
    "header",
    [
        {"format": "other.project", "format_version": 4},
        {"format": "grafy.project", "format_version": 3},
    ],
)
def test_a_file_of_another_format_is_refused(header: dict[str, object]) -> None:
    payload = {
        **header,
        "name": "Demo",
        "document": CanvasDocument().model_dump(mode="json"),
    }

    with pytest.raises(ValidationError):
        ProjectExportDocument.model_validate(payload)


def _corrections_canvas() -> CanvasDocument:
    """A list step with two corrections and a single step with one (ADR 0028)."""

    text = ArtifactTypeKey("scalar.text", 1)
    corrected = [ArtifactRef.from_key(artifact_id=uuid4(), key=text) for _ in range(2)]
    entries = [
        {"source_id": f"scan-{index}", "based_on": str(uuid4())} for index in range(2)
    ]
    return CanvasDocument(
        nodes=(
            CanvasNode(
                kind="builtin",
                id="corrections",
                operator_id="sequence.apply_corrections",
                operator_version=1,
                position=GraphPoint(x=0, y=0),
                config={"entries": entries},
            ),
            CanvasNode(
                kind="builtin",
                id="summary-corrections",
                operator_id="value.apply_correction",
                operator_version=1,
                position=GraphPoint(x=0, y=0),
                config={"entries": [{"source_id": None, "based_on": str(uuid4())}]},
            ),
            # Another operator's "entries" are its own setting, not corrections.
            _node("other", config={"entries": ["keep"]}),
        ),
        origins=(
            CanvasOrigin(
                id="corrections-corrected",
                to_node="corrections",
                to_port="corrected",
                value=ArtifactRefSequence.from_key(key=text, item_refs=corrected),
            ),
            CanvasOrigin(
                id="summary-corrected",
                to_node="summary-corrections",
                to_port="corrected",
                value=corrected[0],
            ),
        ),
    )


def _entries(document: CanvasDocument) -> dict[str, object]:
    return {node.id: node.config_dict().get("entries") for node in document.nodes}


def test_portable_export_clears_corrections_and_counts_them() -> None:
    sanitized, summary = sanitize_project_for_portable_transfer(_corrections_canvas())

    assert summary.stripped_corrections == 3
    assert summary.stripped_origins == 2
    assert _entries(sanitized) == {
        "corrections": [],
        "summary-corrections": [],
        "other": ["keep"],
    }
    assert sanitized.origins == ()


def test_cross_workspace_copy_clears_corrections_without_a_count() -> None:
    copied = sanitize_project_for_cross_workspace_copy(_corrections_canvas())

    assert _entries(copied) == {
        "corrections": [],
        "summary-corrections": [],
        "other": ["keep"],
    }
    assert copied.origins == ()


def test_peers_get_the_places_the_server_chose() -> None:
    before = CanvasDocument(
        graphs=(CanvasGraph(id="read", name="Read"),),
        nodes=(_node("step", graph_id="read"),),
    )
    batch: tuple[ProjectCommand, ...] = (
        CreateGraphCommand(graph_id="empty", name="Empty"),
        AddNodeCommand(
            node=CanvasNodeDraft(
                kind="builtin", id="new", operator_id="demo.step", operator_version=1
            )
        ),
        AddCardCommand(card=CanvasCardDraft(id="card-new")),
    )
    after = _apply(before, *batch)

    applied = commands_as_applied(batch, after)

    create, add_node, add_card = applied
    assert isinstance(create, CreateGraphCommand)
    assert isinstance(add_node, AddNodeCommand)
    assert isinstance(add_card, AddCardCommand)
    assert create.empty_position == after.get_graph("empty").empty_position
    assert add_node.node.position == after.get_node("new").position
    assert add_card.card.position == after.cards[-1].position
    # A peer that replays the batch on its own copy ends on the same canvas.
    assert _apply(before, *applied) == after
