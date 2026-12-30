"""Saved named views of a Project (issue #405, ADR 0041).

A view is a saved split layout of panes over the steps and cards of the canvas. These
tests hold the model to its strict validation, and every mutation path (removing nodes
and cards, moving things, sanitizing a transfer) to the rule that views never silently
vanish or dangle.
"""

from typing import Literal
from uuid import uuid4

import pytest
from pydantic import ValidationError

from grafy_core.kernel.project import CanvasDocument
from grafy_core.artifacts import ArtifactRef, ArtifactTypeKey
from grafy_core.domain.collaboration import (
    AddNodeCommand,
    CanvasCardPatch,
    MoveCardPosition,
    MoveCardsCommand,
    MoveNotePosition,
    MoveNotesCommand,
    ProjectCommand,
    RemoveNodesCommand,
    RemoveViewCommand,
    UpdateCardCommand,
    UpsertViewCommand,
    apply_project_commands,
    sanitize_project_for_cross_workspace_copy,
    sanitize_project_for_portable_transfer,
)
from grafy_core.domain.errors import CollaborationCommandRejectedError
from grafy_core.domain.graph_documents import (
    GRAPH_PRESENTATION_VIEW_COLUMN_ID_MAX_LENGTH,
    GRAPH_PRESENTATION_VIEW_MAX_PANES,
    GRAPH_PRESENTATION_VIEW_VISIBLE_COLUMNS_MAX_COUNT,
    PROJECT_VIEWS_MAX_COUNT,
    CanvasCard,
    CanvasGraph,
    CanvasNode,
    CanvasNote,
    CardSourceArtifact,
    CardSourceOutput,
    GraphAnnotationLayout,
    GraphPoint,
    GraphPresentationViewCoordinatorKind,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSource,
    GraphPresentationViewPaneSourceCard,
    GraphPresentationViewPaneSourceDecisionQueue,
    GraphPresentationViewPaneSourceFlow,
    GraphPresentationViewPaneSourceLiveTool,
    GraphPresentationViewPaneSourceNode,
    GraphPresentationViewPaneSourceOutput,
    GraphPresentationViewPaneSourceReviewSlot,
    GraphPresentationViewSplitBranch,
    GraphPresentationViewSplitLeaf,
    GraphPresentationViewSplitNode,
    GraphProjection,
    ProjectView,
)


def _node(node_id: str) -> CanvasNode:
    return CanvasNode(
        kind="builtin",
        id=node_id,
        operator_id="example.operator",
        operator_version=1,
        position=GraphPoint(x=0, y=0),
        config={},
    )


def _card(
    card_id: str,
    *,
    artifact_ref: ArtifactRef | None = None,
) -> CanvasCard:
    return CanvasCard(
        id=card_id,
        position=GraphPoint(x=0, y=0),
        source=(
            None
            if artifact_ref is None
            else CardSourceArtifact(artifact_ref=artifact_ref)
        ),
    )


def _canvas(
    *views: ProjectView,
    node_ids: tuple[str, ...] = (),
    cards: tuple[CanvasCard, ...] = (),
) -> CanvasDocument:
    return CanvasDocument(
        nodes=tuple(_node(node_id) for node_id in node_ids), cards=cards, views=views
    )


def _apply(document: CanvasDocument, command: ProjectCommand) -> CanvasDocument:
    _, applied = apply_project_commands(
        name="Project", document=document, commands=[command]
    )
    return applied


def _artifact_ref() -> ArtifactRef:
    return ArtifactRef.from_key(
        artifact_id=uuid4(),
        key=ArtifactTypeKey("table.data", 1),
    )


def _leaf(pane_id: str) -> GraphPresentationViewSplitLeaf:
    return GraphPresentationViewSplitLeaf(pane_id=f"pane-{pane_id}")


def _split(
    split_id: str,
    first: GraphPresentationViewSplitNode,
    second: GraphPresentationViewSplitNode,
    *,
    axis: Literal["row", "col"] = "row",
    ratio: float = 0.5,
) -> GraphPresentationViewSplitBranch:
    return GraphPresentationViewSplitBranch(
        id=f"split-{split_id}",
        axis=axis,
        ratio=ratio,
        first=first,
        second=second,
    )


def _pane(
    pane_id: str,
    source: GraphPresentationViewPaneSource,
) -> GraphPresentationViewPane:
    return GraphPresentationViewPane(id=f"pane-{pane_id}", source=source)


def _output_pane(
    pane_id: str, node_id: str, port: str = "out"
) -> GraphPresentationViewPane:
    return _pane(
        pane_id, GraphPresentationViewPaneSourceOutput(node_id=node_id, port=port)
    )


def _card_pane(pane_id: str, card_id: str) -> GraphPresentationViewPane:
    return _pane(pane_id, GraphPresentationViewPaneSourceCard(card_id=card_id))


def _node_pane(pane_id: str, node_id: str) -> GraphPresentationViewPane:
    return _pane(pane_id, GraphPresentationViewPaneSourceNode(node_id=node_id))


def _queue_pane(pane_id: str, node_id: str) -> GraphPresentationViewPane:
    return _pane(pane_id, GraphPresentationViewPaneSourceDecisionQueue(node_id=node_id))


def _live_tool_pane(pane_id: str, node_id: str) -> GraphPresentationViewPane:
    return _pane(pane_id, GraphPresentationViewPaneSourceLiveTool(node_id=node_id))


def _review_pane(
    pane_id: str, role: Literal["source", "output"] = "output"
) -> GraphPresentationViewPane:
    return _pane(pane_id, GraphPresentationViewPaneSourceReviewSlot(role=role))


def _view(
    view_id: str,
    title: str,
    *,
    root: GraphPresentationViewSplitNode,
    panes: tuple[GraphPresentationViewPane, ...],
    coordinator_kind: GraphPresentationViewCoordinatorKind = "none",
    coordinator_node_id: str | None = None,
    coordinator_port: str | None = None,
) -> ProjectView:
    return ProjectView(
        id=f"view-{view_id}",
        title=title,
        root=root,
        panes=panes,
        coordinator_kind=coordinator_kind,
        coordinator_node_id=coordinator_node_id,
        coordinator_port=coordinator_port,
    )


def test_a_single_pane_view_round_trips() -> None:
    view = _view(
        "single",
        "Just the reader",
        root=_leaf("a"),
        panes=(_output_pane("a", "reader"),),
    )
    document = _canvas(view, node_ids=("reader",))

    round_tripped = CanvasDocument.model_validate(document.model_dump(mode="json"))

    assert round_tripped == document
    assert round_tripped.views[0].panes[0].source.kind == "output"


def test_a_nested_split_view_round_trips_with_every_source_kind() -> None:
    # row( leaf-a, col( leaf-b, row( leaf-c, leaf-d ) ) )
    root = _split(
        "1",
        _leaf("a"),
        _split(
            "2",
            _leaf("b"),
            _split("3", _leaf("c"), _leaf("d"), axis="row"),
            axis="col",
            ratio=0.7,
        ),
        axis="row",
        ratio=0.3,
    )
    panes = (
        _output_pane("a", "reader", port="table"),
        _card_pane("b", "card-result"),
        _node_pane("c", "writer"),
        _queue_pane("d", "decider"),
    )
    view = _view("grid", "Four ways to look", root=root, panes=panes)
    document = _canvas(
        view,
        node_ids=("reader", "writer", "decider"),
        cards=(_card("card-result"),),
    )

    round_tripped = CanvasDocument.model_validate_json(document.model_dump_json())

    assert round_tripped == document
    assert round_tripped.views[0].root.kind == "split"


def test_flow_pane_round_trips_and_survives_pruning() -> None:
    root = _split(
        "root",
        _split("top", _leaf("left"), _leaf("right"), axis="row"),
        _leaf("flow"),
        axis="col",
        ratio=0.65,
    )
    view = _view(
        "with-flow",
        "Two on top + wide flow",
        root=root,
        panes=(
            _output_pane("left", "node-a", "out"),
            _card_pane("right", "card-result"),
            _pane("flow", GraphPresentationViewPaneSourceFlow()),
        ),
    )
    document = _canvas(view, node_ids=("node-a",), cards=(_card("card-result"),))
    round_tripped = CanvasDocument.model_validate_json(document.model_dump_json())
    assert round_tripped == document
    assert round_tripped.views[0].panes[2].source.kind == "flow"

    # Removing both referenced node and card still leaves the flow tile intact.
    after_node = round_tripped.remove_items(node_ids={"node-a"})
    after_both = after_node.remove_items(card_ids={"card-result"})
    assert len(after_both.views) == 1
    assert after_both.views[0].root == _leaf("flow")
    assert [p.id for p in after_both.views[0].panes] == ["pane-flow"]
    assert GRAPH_PRESENTATION_VIEW_MAX_PANES == 8


def test_pane_mode_normalizes_and_sync_mode_accepts_every_value() -> None:
    blank = GraphPresentationViewPane(
        id="pane-a",
        source=GraphPresentationViewPaneSourceReviewSlot(role="source"),
        mode="   ",
    )
    assert blank.mode is None
    for sync_mode in ("follow", "filter", "off"):
        pane = GraphPresentationViewPane(
            id="pane-a",
            source=GraphPresentationViewPaneSourceReviewSlot(role="source"),
            mode="compact",
            sync_mode=sync_mode,
        )
        assert pane.sync_mode == sync_mode
    with pytest.raises(ValidationError, match="sync_mode"):
        GraphPresentationViewPane.model_validate(
            {
                "id": "pane-a",
                "source": {"kind": "review-slot", "role": "source"},
                "sync_mode": "bogus",
            }
        )


def test_coordinator_kinds_round_trip() -> None:
    queue_view = _view(
        "queue",
        "Decision queue",
        root=_leaf("a"),
        panes=(_queue_pane("a", "decider"),),
        coordinator_kind="decision-queue",
        coordinator_node_id="decider",
    )
    review_view = _view(
        "review",
        "Sequence review",
        root=_leaf("a"),
        panes=(_review_pane("a", "output"),),
        coordinator_kind="sequence-review",
        coordinator_node_id="reviewer",
        coordinator_port="output",
    )
    document = _canvas(queue_view, review_view, node_ids=("decider", "reviewer"))

    round_tripped = CanvasDocument.model_validate(document.model_dump())

    assert round_tripped == document
    assert round_tripped.views[0].coordinator_kind == "decision-queue"
    assert round_tripped.views[1].coordinator_port == "output"


def test_a_view_id_must_start_with_the_view_prefix() -> None:
    with pytest.raises(ValidationError, match="must start with 'view-'"):
        ProjectView(
            id="oops",
            title="Bad id",
            root=_leaf("a"),
            panes=(_review_pane("a"),),
        )


def test_a_canvas_rejects_duplicate_view_ids() -> None:
    view = _view("same", "One", root=_leaf("a"), panes=(_review_pane("a"),))
    other = _view("same", "Two", root=_leaf("a"), panes=(_review_pane("a"),))

    with pytest.raises(ValidationError, match="view ids must be unique"):
        _canvas(view, other)


def test_a_project_holds_a_hundred_views_and_no_more() -> None:
    views = tuple(
        _view(
            f"extra-{index}",
            f"View {index}",
            root=_leaf("a"),
            panes=(_review_pane("a"),),
        )
        for index in range(PROJECT_VIEWS_MAX_COUNT + 1)
    )

    full = _canvas(*views[:-1])

    assert len(full.views) == 100
    with pytest.raises(ValidationError, match="views"):
        _canvas(*views)


def test_a_view_rejects_more_panes_than_the_ceiling() -> None:
    count = GRAPH_PRESENTATION_VIEW_MAX_PANES + 1
    panes = tuple(_review_pane(chr(ord("a") + index)) for index in range(count))

    with pytest.raises(ValidationError, match="panes"):
        _view("crowd", "Too many", root=_leaf("a"), panes=panes)


def test_an_orphan_pane_is_rejected() -> None:
    with pytest.raises(ValidationError, match="not placed in the view's split tree"):
        _view(
            "orphan",
            "Orphan",
            root=_leaf("a"),
            panes=(_review_pane("a"), _review_pane("b")),
        )


def test_a_dangling_split_leaf_is_rejected() -> None:
    root = _split("1", _leaf("a"), _leaf("b"))

    with pytest.raises(ValidationError, match="split tree references missing pane"):
        _view("dangling", "Dangling", root=root, panes=(_review_pane("a"),))


def test_duplicate_split_ids_are_rejected() -> None:
    root = _split("same", _leaf("a"), _split("same", _leaf("b"), _leaf("c")))

    with pytest.raises(ValidationError, match="duplicate split id"):
        _view(
            "split-twice",
            "Split twice",
            root=root,
            panes=(_review_pane("a"), _review_pane("b"), _review_pane("c")),
        )


def test_split_ids_may_not_collide_with_pane_ids() -> None:
    root = GraphPresentationViewSplitBranch(
        id="pane-a",
        axis="row",
        first=_leaf("a"),
        second=_leaf("b"),
    )

    with pytest.raises(ValidationError, match="must not collide with pane ids"):
        _view(
            "collide",
            "Colliding",
            root=root,
            panes=(_review_pane("a"), _review_pane("b")),
        )


def test_duplicate_pane_ids_are_rejected() -> None:
    with pytest.raises(ValidationError, match="pane ids must be unique"):
        _view(
            "twice",
            "Twice",
            root=_leaf("a"),
            panes=(_review_pane("a"), _review_pane("a")),
        )


def test_a_card_pane_must_reference_a_known_card() -> None:
    view = _view(
        "carded",
        "Cards",
        root=_leaf("a"),
        panes=(_card_pane("a", "card-missing"),),
    )

    with pytest.raises(ValidationError, match="references missing card"):
        _canvas(view)


def test_a_ratio_outside_its_bounds_is_rejected() -> None:
    with pytest.raises(ValidationError, match="ratio"):
        _split("thin", _leaf("a"), _leaf("b"), ratio=0.1)


def test_coordinator_field_combinations_are_policed() -> None:
    def build(
        kind: GraphPresentationViewCoordinatorKind,
        node_id: str | None,
        port: str | None,
    ) -> ProjectView:
        return _view(
            "coordinated",
            "Coordinated",
            root=_leaf("a"),
            panes=(_review_pane("a"),),
            coordinator_kind=kind,
            coordinator_node_id=node_id,
            coordinator_port=port,
        )

    with pytest.raises(ValidationError, match="must not"):
        build("none", "reviewer", None)
    with pytest.raises(ValidationError, match="must not"):
        build("none", None, "output")
    with pytest.raises(ValidationError, match="needs a node and no port"):
        build("decision-queue", None, None)
    with pytest.raises(ValidationError, match="needs a node and no port"):
        build("decision-queue", "reviewer", "output")
    with pytest.raises(ValidationError, match="needs a node and a port"):
        build("sequence-review", "reviewer", None)
    with pytest.raises(ValidationError, match="needs a node and a port"):
        build("sequence-review", None, "output")


def test_a_canvas_rejects_views_pointing_at_missing_nodes() -> None:
    view = _view("ghost", "Ghost", root=_leaf("a"), panes=(_node_pane("a", "ghost"),))

    with pytest.raises(ValidationError, match="references missing node"):
        _canvas(view, node_ids=("reader",))


def test_a_canvas_rejects_a_view_with_a_missing_coordinator_node() -> None:
    view = _view(
        "queued",
        "Queued",
        root=_leaf("a"),
        panes=(_review_pane("a"),),
        coordinator_kind="decision-queue",
        coordinator_node_id="ghost",
    )

    with pytest.raises(ValidationError, match="missing coordinator"):
        _canvas(view, node_ids=("reader",))


def test_removing_nodes_prunes_panes_and_collapses_parent_splits() -> None:
    # row( leaf-a, col( leaf-b, leaf-c ) )
    root = _split("1", _leaf("a"), _split("2", _leaf("b"), _leaf("c"), axis="col"))
    document = _canvas(
        _view(
            "pruned",
            "Pruned",
            root=root,
            panes=(
                _output_pane("a", "n1"),
                _node_pane("b", "n2"),
                _queue_pane("c", "n3"),
            ),
        ),
        node_ids=("n1", "n2", "n3"),
    )

    without_two = _apply(
        document,
        RemoveNodesCommand(node_ids=("n2",)),
    )

    view = without_two.views[0]
    assert tuple(pane.id for pane in view.panes) == ("pane-a", "pane-c")
    root = view.root
    assert isinstance(root, GraphPresentationViewSplitBranch)
    assert root.id == "split-1"
    assert root.first.kind == "leaf"
    assert root.second.kind == "leaf"


def test_an_output_pane_follows_a_named_card_across_producer_replacement() -> None:
    source = CardSourceOutput(node_id="matcher", port="places")
    card = CanvasCard(
        id="card-places",
        title="Verified places",
        position=GraphPoint(x=8, y=12),
        source=source,
    )
    pane = GraphPresentationViewPane(
        id="pane-table",
        source=GraphPresentationViewPaneSourceOutput(node_id="matcher", port="places"),
        mode="table",
        sync_mode="filter",
        visible_columns=("label", "county"),
    )
    view = _view(
        "places",
        "Place verification",
        root=_split("results", _leaf("table"), _leaf("map"), ratio=0.36),
        panes=(pane, _output_pane("map", "map")),
    )
    original = _canvas(view, node_ids=("matcher", "map"), cards=(card,))
    card_pane = pane.model_copy(
        update={"source": GraphPresentationViewPaneSourceCard(card_id=card.id)}
    )
    expected = view.model_copy(update={"panes": (card_pane, view.panes[1])})

    disconnected = _apply(original, RemoveNodesCommand(node_ids=("matcher",)))

    assert disconnected.cards == (card.model_copy(update={"source": None}),)
    assert disconnected.views == (expected,)

    replacement = source.model_copy(update={"node_id": "new-matcher"})
    reconnected = _apply(
        _apply(disconnected, AddNodeCommand(node=_node("new-matcher"))),
        UpdateCardCommand(
            card_id=card.id,
            patch=CanvasCardPatch(source=replacement),
            expected=CanvasCardPatch(source=None),
        ),
    )

    assert reconnected.cards[0].source == replacement
    assert reconnected.views == (expected,)

    without_card = reconnected.remove_items(card_ids={card.id})

    assert without_card.views[0].panes == (view.panes[1],)


@pytest.mark.parametrize("reason", ["ambiguous", "projected", "other-port", "unnamed"])
def test_a_removed_output_is_never_rebound_by_guesswork(reason: str) -> None:
    cards = tuple(
        CanvasCard(
            id=f"card-{index}",
            position=GraphPoint(x=0, y=0),
            title=" " if reason == "unnamed" else f"Result {index}",
            source=CardSourceOutput(
                node_id="producer",
                port="other" if reason == "other-port" else "out",
                projection=(
                    GraphProjection(path=("name",)) if reason == "projected" else None
                ),
            ),
        )
        for index in range(2 if reason == "ambiguous" else 1)
    )
    view = _view(
        "results",
        "Results",
        root=_leaf("a"),
        panes=(_output_pane("a", "producer"),),
    )
    document = _canvas(view, node_ids=("producer",), cards=cards)

    pruned = document.remove_items(node_ids={"producer"})

    assert pruned.views == ()


@pytest.mark.parametrize("kind", ["sequence-review", "decision-queue"])
def test_removing_a_coordinator_preserves_the_independent_layout(
    kind: Literal["sequence-review", "decision-queue"],
) -> None:
    kept = _split("kept", _leaf("a"), _leaf("b"), axis="col", ratio=0.29)
    view = _view(
        "places",
        "Places",
        root=_split("review", _leaf("review"), kept),
        panes=(
            _review_pane("review")
            if kind == "sequence-review"
            else _queue_pane("review", "review"),
            _output_pane("a", "source"),
            _node_pane("b", "map"),
        ),
        coordinator_kind=kind,
        coordinator_node_id="review",
        coordinator_port="items" if kind == "sequence-review" else None,
    )
    document = _canvas(view, node_ids=("review", "source", "map"))

    updated = document.remove_items(node_ids={"review"})

    assert updated.views == (
        _view("places", "Places", root=kept, panes=view.panes[1:]),
    )


def test_removing_the_last_pane_or_the_only_review_coordinator_drops_the_view() -> None:
    nodes_only = _view(
        "nodes-only",
        "Nodes only",
        root=_split("1", _leaf("a"), _leaf("b")),
        panes=(_output_pane("a", "n1"), _node_pane("b", "n2")),
    )
    coordinated = _view(
        "coordinated",
        "Coordinated",
        root=_leaf("a"),
        panes=(_review_pane("a"),),
        coordinator_kind="sequence-review",
        coordinator_node_id="n3",
        coordinator_port="output",
    )
    survivor = _view(
        "survivor",
        "Survivor",
        root=_leaf("a"),
        panes=(_node_pane("a", "n3"),),
    )
    document = _canvas(nodes_only, coordinated, survivor, node_ids=("n1", "n2", "n3"))

    emptied = _apply(
        document,
        RemoveNodesCommand(node_ids=("n1", "n2")),
    )
    assert tuple(view.id for view in emptied.views) == (
        "view-coordinated",
        "view-survivor",
    )

    without_coordinator = _apply(
        emptied,
        RemoveNodesCommand(node_ids=("n3",)),
    )
    assert without_coordinator.views == ()


def test_a_view_is_added_changed_and_removed_on_its_own() -> None:
    view = _view("kept", "Kept", root=_leaf("a"), panes=(_review_pane("a"),))
    other = _view("other", "Other", root=_leaf("a"), panes=(_review_pane("a"),))
    renamed = view.model_copy(update={"title": "Renamed"})
    document = _canvas(other)

    added = _apply(document, UpsertViewCommand(view=view))
    changed = _apply(added, UpsertViewCommand(view=renamed, expected_view=view))
    removed = _apply(changed, RemoveViewCommand(view_id=view.id))

    assert added.views == (other, view)
    assert changed.views == (other, renamed)
    assert removed.views == (other,)


def test_a_view_changed_by_somebody_else_is_not_overwritten() -> None:
    view = _view("kept", "Kept", root=_leaf("a"), panes=(_review_pane("a"),))
    seen = view.model_copy(update={"title": "What I saw"})
    mine = view.model_copy(update={"title": "Mine"})

    with pytest.raises(CollaborationCommandRejectedError) as rejected:
        _apply(_canvas(view), UpsertViewCommand(view=mine, expected_view=seen))

    assert rejected.value.error_code == "field_conflict"


def test_moving_cards_and_notes_keeps_views() -> None:
    view = _view(
        "dragged",
        "Dragged",
        root=_leaf("a"),
        panes=(_card_pane("a", "card-result"),),
    )
    note = CanvasNote(
        id="annotation-1",
        position=GraphPoint(x=0, y=0),
        layout=GraphAnnotationLayout(width=100, height=50),
        text="note",
    )
    document = _canvas(view, cards=(_card("card-result"),)).with_changes(notes=(note,))

    moved_cards = _apply(
        document,
        MoveCardsCommand(
            positions=(MoveCardPosition(card_id="card-result", x=10, y=20),),
        ),
    )
    moved_notes = _apply(
        moved_cards,
        MoveNotesCommand(
            positions=(MoveNotePosition(note_id="annotation-1", x=1, y=2),),
        ),
    )

    assert moved_cards.views == (view,)
    assert moved_notes.views == (view,)


def test_portable_transfer_keeps_step_panes_and_strips_card_panes() -> None:
    artifact_ref = _artifact_ref()
    card = _card("card-result", artifact_ref=artifact_ref)
    mixed = _view(
        "mixed",
        "Mixed",
        root=_split("1", _leaf("a"), _split("2", _leaf("b"), _leaf("c"), axis="col")),
        panes=(
            _output_pane("a", "reader"),
            _card_pane("b", "card-result"),
            _queue_pane("c", "decider"),
        ),
    )
    only_card = _view(
        "only-card",
        "Only a card",
        root=_leaf("a"),
        panes=(_card_pane("a", "card-result"),),
    )
    document = _canvas(
        mixed,
        only_card,
        node_ids=("reader", "decider"),
        cards=(card, _card("card-output")),
    )

    sanitized, summary = sanitize_project_for_portable_transfer(document)

    assert summary.stripped_artifact_cards == 1
    views = sanitized.views
    assert tuple(view.id for view in views) == ("view-mixed",)
    assert tuple(pane.id for pane in views[0].panes) == ("pane-a", "pane-c")
    root = views[0].root
    assert isinstance(root, GraphPresentationViewSplitBranch)
    assert root.id == "split-1"
    assert root.first.kind == "leaf"
    assert root.second.kind == "leaf"
    assert [card.id for card in sanitized.cards] == ["card-output"]


def test_cross_workspace_copy_keeps_views() -> None:
    view = _view(
        "copied",
        "Copied",
        root=_split("1", _leaf("a"), _leaf("b")),
        panes=(_output_pane("a", "reader"), _card_pane("b", "card-result")),
    )
    document = _canvas(
        view,
        node_ids=("reader",),
        cards=(_card("card-result", artifact_ref=_artifact_ref()),),
    )

    copied = sanitize_project_for_cross_workspace_copy(document)

    assert copied.views == (view,)


def test_a_live_tool_pane_validates_and_round_trips() -> None:
    source = GraphPresentationViewPaneSourceLiveTool(node_id="geonames")
    assert source.kind == "live-tool"
    assert source.node_id == "geonames"

    # The union is an Annotated alias, so it validates through a pane's source.
    pane = GraphPresentationViewPane.model_validate(
        {"id": "pane-a", "source": {"kind": "live-tool", "node_id": "geonames"}}
    )
    assert isinstance(pane.source, GraphPresentationViewPaneSourceLiveTool)

    view = _view(
        "live",
        "Live tool",
        root=_split("1", _leaf("a"), _leaf("b")),
        panes=(_live_tool_pane("a", "geonames"), _node_pane("b", "reader")),
    )
    document = _canvas(view, node_ids=("geonames", "reader"))
    round_tripped = CanvasDocument.model_validate_json(document.model_dump_json())
    assert round_tripped == document
    live_source = round_tripped.views[0].panes[0].source
    assert isinstance(live_source, GraphPresentationViewPaneSourceLiveTool)
    assert live_source.kind == "live-tool"
    assert live_source.node_id == "geonames"
    assert '"kind":"live-tool"' in document.model_dump_json()


def test_a_live_tool_pane_rejects_a_blank_or_extra_field() -> None:
    with pytest.raises(ValidationError, match="node_id"):
        GraphPresentationViewPaneSourceLiveTool(node_id="   ")
    with pytest.raises(ValidationError):
        GraphPresentationViewPaneSourceLiveTool.model_validate(
            {"kind": "live-tool", "node_id": "geonames", "port": "out"}
        )
    with pytest.raises(ValidationError, match="node_id"):
        GraphPresentationViewPaneSourceLiveTool.model_validate({"kind": "live-tool"})


def test_a_canvas_rejects_a_live_tool_pane_pointing_at_a_missing_node() -> None:
    view = _view(
        "ghost-tool",
        "Ghost tool",
        root=_leaf("a"),
        panes=(_live_tool_pane("a", "ghost"),),
    )

    with pytest.raises(ValidationError, match="references missing node"):
        _canvas(view, node_ids=("reader",))


def test_removing_a_live_tool_node_prunes_its_pane_and_collapses_splits() -> None:
    # row( leaf-a, col( leaf-b, leaf-c ) )
    root = _split("1", _leaf("a"), _split("2", _leaf("b"), _leaf("c"), axis="col"))
    document = _canvas(
        _view(
            "with-tool",
            "With a live tool",
            root=root,
            panes=(
                _output_pane("a", "n1"),
                _live_tool_pane("b", "tool"),
                _node_pane("c", "n3"),
            ),
        ),
        node_ids=("n1", "tool", "n3"),
    )

    without_tool = _apply(
        document,
        RemoveNodesCommand(node_ids=("tool",)),
    )

    view = without_tool.views[0]
    assert tuple(pane.id for pane in view.panes) == ("pane-a", "pane-c")
    new_root = view.root
    assert isinstance(new_root, GraphPresentationViewSplitBranch)
    assert new_root.id == "split-1"
    assert new_root.first.kind == "leaf"
    assert new_root.second.kind == "leaf"

    emptied = _apply(
        without_tool,
        RemoveNodesCommand(node_ids=("n1", "n3")),
    )
    assert emptied.views == ()


def test_a_lone_live_tool_pane_drops_its_view_when_the_node_goes() -> None:
    document = _canvas(
        _view(
            "only-tool",
            "Only the live tool",
            root=_leaf("a"),
            panes=(_live_tool_pane("a", "tool"),),
        ),
        node_ids=("tool",),
    )

    after = _apply(
        document,
        RemoveNodesCommand(node_ids=("tool",)),
    )

    assert after.views == ()


def test_portable_transfer_keeps_live_tool_panes_and_strips_card_panes() -> None:
    card = _card("card-result", artifact_ref=_artifact_ref())
    mixed = _view(
        "mixed-tool",
        "Mixed with a live tool",
        root=_split("1", _leaf("a"), _split("2", _leaf("b"), _leaf("c"), axis="col")),
        panes=(
            _output_pane("a", "reader"),
            _card_pane("b", "card-result"),
            _live_tool_pane("c", "tool"),
        ),
    )
    only_card = _view(
        "only-card",
        "Only a card",
        root=_leaf("a"),
        panes=(_card_pane("a", "card-result"),),
    )
    document = _canvas(
        mixed,
        only_card,
        node_ids=("reader", "tool"),
        cards=(card, _card("card-output")),
    )

    sanitized, summary = sanitize_project_for_portable_transfer(document)

    assert summary.stripped_artifact_cards == 1
    views = sanitized.views
    assert tuple(view.id for view in views) == ("view-mixed-tool",)
    assert tuple(pane.id for pane in views[0].panes) == ("pane-a", "pane-c")
    assert isinstance(views[0].panes[1].source, GraphPresentationViewPaneSourceLiveTool)
    root = views[0].root
    assert isinstance(root, GraphPresentationViewSplitBranch)
    assert root.id == "split-1"
    assert root.first.kind == "leaf"
    assert root.second.kind == "leaf"


def test_cross_workspace_copy_keeps_live_tool_panes() -> None:
    view = _view(
        "copied-tool",
        "Copied live tool",
        root=_split("1", _leaf("a"), _leaf("b")),
        panes=(_live_tool_pane("a", "tool"), _output_pane("b", "reader")),
    )
    document = _canvas(view, node_ids=("tool", "reader"))

    copied = sanitize_project_for_cross_workspace_copy(document)

    assert copied.views == (view,)
    assert isinstance(
        copied.views[0].panes[0].source,
        GraphPresentationViewPaneSourceLiveTool,
    )


def _columns_pane(
    pane_id: str,
    visible_columns: tuple[str, ...] | None,
) -> GraphPresentationViewPane:
    return GraphPresentationViewPane(
        id=f"pane-{pane_id}",
        source=GraphPresentationViewPaneSourceReviewSlot(role="output"),
        visible_columns=visible_columns,
    )


def test_visible_columns_round_trip_in_order() -> None:
    columns = ("ocr_text", "score", "match_id", "status")
    pane = _columns_pane("a", columns)
    assert pane.visible_columns == columns
    view = _view("cols", "Columns", root=_leaf("a"), panes=(pane,))
    document = _canvas(view)

    round_tripped = CanvasDocument.model_validate_json(document.model_dump_json())

    assert round_tripped == document
    assert round_tripped.views[0].panes[0].visible_columns == columns
    # The stored JSON keeps the element order, not a set's.
    dumped = document.model_dump(mode="json")
    assert dumped["views"][0]["panes"][0]["visible_columns"] == list(columns)


def test_visible_columns_default_to_none_and_stay_there() -> None:
    pane = _pane("a", GraphPresentationViewPaneSourceReviewSlot(role="output"))
    assert pane.visible_columns is None

    # A saved view written before the field existed deserializes with None.
    legacy = GraphPresentationViewPane.model_validate(
        {"id": "pane-a", "source": {"kind": "review-slot", "role": "output"}}
    )
    assert legacy.visible_columns is None
    legacy_json = GraphPresentationViewPane.model_validate_json(
        '{"id": "pane-a", "source": {"kind": "review-slot", "role": "output"}}'
    )
    assert legacy_json.visible_columns is None


def test_visible_columns_empty_sequence_normalizes_to_none() -> None:
    assert _columns_pane("a", ()).visible_columns is None
    # An explicit empty sequence in stored JSON normalizes the same way.
    base_payload: dict[str, object] = {
        "id": "pane-a",
        "source": {"kind": "review-slot", "role": "output"},
    }
    empties: tuple[object, ...] = ([], ())
    for empty in empties:
        pane = GraphPresentationViewPane.model_validate(
            {**base_payload, "visible_columns": empty}
        )
        assert pane.visible_columns is None


def test_visible_columns_reject_duplicates() -> None:
    with pytest.raises(ValidationError, match="must not repeat a column id"):
        _columns_pane("a", ("score", "ocr_text", "score"))
    # Stripping happens per element, so a padded repeat is still a duplicate.
    with pytest.raises(ValidationError, match="must not repeat a column id"):
        _columns_pane("a", ("score", " score "))


def test_visible_columns_reject_blank_and_overlong_ids() -> None:
    with pytest.raises(ValidationError, match="visible_columns"):
        _columns_pane("a", ("ok", "   "))
    with pytest.raises(ValidationError, match="visible_columns"):
        _columns_pane("a", ("x" * (GRAPH_PRESENTATION_VIEW_COLUMN_ID_MAX_LENGTH + 1),))
    longest = "x" * GRAPH_PRESENTATION_VIEW_COLUMN_ID_MAX_LENGTH
    ok = _columns_pane("a", (longest,))
    assert ok.visible_columns == (longest,)


def test_visible_columns_enforce_the_count_ceiling() -> None:
    count = GRAPH_PRESENTATION_VIEW_VISIBLE_COLUMNS_MAX_COUNT
    at_ceiling = _columns_pane("a", tuple(f"col-{index}" for index in range(count)))
    assert at_ceiling.visible_columns is not None
    assert len(at_ceiling.visible_columns) == count

    with pytest.raises(ValidationError, match="visible_columns"):
        _columns_pane("a", tuple(f"col-{index}" for index in range(count + 1)))


def test_portable_transfer_and_cross_workspace_copy_keep_visible_columns() -> None:
    card = _card("card-result", artifact_ref=_artifact_ref())
    view = _view(
        "cols-mixed",
        "Columns everywhere",
        root=_split("1", _leaf("a"), _leaf("b")),
        panes=(
            _columns_pane("a", ("ocr_text", "score", "match_id")),
            _card_pane("b", "card-result"),
        ),
    )
    document = _canvas(view, cards=(card,))

    sanitized, _summary = sanitize_project_for_portable_transfer(document)
    kept_view = sanitized.views[0]
    assert tuple(pane.id for pane in kept_view.panes) == ("pane-a",)
    assert kept_view.panes[0].visible_columns == ("ocr_text", "score", "match_id")

    copied = sanitize_project_for_cross_workspace_copy(document)
    copied_view = copied.views[0]
    assert copied_view.panes[0].visible_columns == ("ocr_text", "score", "match_id")
    assert copied_view.panes[1].visible_columns is None


@pytest.mark.parametrize("node_id", [None, "lookup"])
def test_a_live_tool_goes_with_the_graph_it_runs(
    node_id: str | None,
) -> None:
    source = GraphPresentationViewPaneSourceLiveTool(
        graph_id="tools",
        node_id=node_id,
        output_port="matches",
        target_map_pane_ids=("pane-map",),
        paused=True,
        query_name_column=" place ",
        query_lon_column="x",
        query_lat_column="y",
    )
    assert source.query_name_column == "place"
    view = _view(
        "places",
        "Places",
        root=_split("s", _leaf("map"), _leaf("tool")),
        panes=(_output_pane("map", "render"), _pane("tool", source)),
    )
    lone = _view(
        "alone",
        "Lookup",
        root=_leaf("only"),
        panes=(
            _pane("only", GraphPresentationViewPaneSourceLiveTool(graph_id="tools")),
        ),
    )
    canvas = CanvasDocument(
        graphs=(CanvasGraph(id="tools", name="Tools"),),
        nodes=(
            _node("render"),
            _node("lookup").model_copy(update={"graph_id": "tools"}),
        ),
        views=(view, lone),
    )

    removed = canvas.remove_graph("tools")

    (surviving,) = removed.views
    assert surviving.root == _leaf("map")
    assert surviving.panes == (view.panes[0],)


@pytest.mark.parametrize(
    ("graph_id", "node_id", "missing"),
    [("ghost", None, "graph ghost"), ("tools", "ghost", "node ghost")],
)
def test_a_canvas_rejects_a_live_tool_that_runs_nothing(
    graph_id: str, node_id: str | None, missing: str
) -> None:
    source = GraphPresentationViewPaneSourceLiveTool(graph_id=graph_id, node_id=node_id)
    view = _view("tool", "Tool", root=_leaf("a"), panes=(_pane("a", source),))

    with pytest.raises(ValidationError, match=missing):
        CanvasDocument(graphs=(CanvasGraph(id="tools", name="Tools"),), views=(view,))


@pytest.mark.parametrize(
    "targets", [("pane-map", "pane-map"), ("pane-tool",), ("missing",)]
)
def test_live_tool_targets_must_be_distinct_other_panes(
    targets: tuple[str, ...],
) -> None:
    with pytest.raises(ValidationError, match="target"):
        _view(
            "places",
            "Places",
            root=_split("s", _leaf("map"), _leaf("tool")),
            panes=(
                _output_pane("map", "render"),
                _pane(
                    "tool",
                    GraphPresentationViewPaneSourceLiveTool(
                        graph_id="tools",
                        target_map_pane_ids=targets,
                    ),
                ),
            ),
        )


def test_dropping_maps_keeps_explicit_targets_distinct_from_automatic_targeting() -> (
    None
):
    source = GraphPresentationViewPaneSourceLiveTool(
        node_id="lookup",
        target_map_pane_ids=("pane-first", "pane-second"),
    )
    view = _view(
        "places",
        "Places",
        root=_split("a", _leaf("first"), _split("b", _leaf("second"), _leaf("tool"))),
        panes=(
            _output_pane("first", "render"),
            _card_pane("second", "card-result"),
            _pane("tool", source),
        ),
    )
    document = _canvas(
        view, node_ids=("render", "lookup"), cards=(_card("card-result"),)
    )
    first = document.remove_items(node_ids={"render"})
    remaining = first.views[0].panes[-1].source
    assert remaining.kind == "live-tool"
    assert remaining.target_map_pane_ids == ("pane-second",)
    second = first.remove_items(card_ids={"card-result"})
    last = second.views[0].panes[0].source
    assert last.kind == "live-tool"
    assert last.target_map_pane_ids == ()
    assert CanvasDocument.model_validate_json(second.model_dump_json()) == second
    assert (
        GraphPresentationViewPaneSourceLiveTool(node_id="lookup").target_map_pane_ids
        is None
    )


def test_live_tool_query_columns_and_target_counts_are_bounded() -> None:
    with pytest.raises(ValidationError):
        GraphPresentationViewPaneSourceLiveTool(node_id="lookup", query_lat_column=" ")
    with pytest.raises(ValidationError):
        GraphPresentationViewPaneSourceLiveTool(
            node_id="lookup",
            query_lon_column="x" * (GRAPH_PRESENTATION_VIEW_COLUMN_ID_MAX_LENGTH + 1),
        )
    with pytest.raises(ValidationError):
        GraphPresentationViewPaneSourceLiveTool(
            node_id="lookup",
            target_map_pane_ids=tuple(
                str(n) for n in range(GRAPH_PRESENTATION_VIEW_MAX_PANES + 1)
            ),
        )


def test_a_live_tool_query_sends_coordinates_unless_told_not_to() -> None:
    stored_before_the_field = {"kind": "live-tool", "node_id": "lookup"}

    source = GraphPresentationViewPaneSourceLiveTool.model_validate(
        stored_before_the_field
    )

    assert source.query_ignore_coordinates is False


def test_a_live_tool_that_ignores_coordinates_round_trips() -> None:
    source = GraphPresentationViewPaneSourceLiveTool(
        node_id="lookup", query_ignore_coordinates=True
    )
    view = _view("places", "Places", root=_leaf("a"), panes=(_pane("a", source),))
    document = _canvas(view, node_ids=("lookup",))

    round_tripped = CanvasDocument.model_validate_json(document.model_dump_json())

    assert round_tripped == document
    stored = round_tripped.views[0].panes[0].source
    assert isinstance(stored, GraphPresentationViewPaneSourceLiveTool)
    assert stored.query_ignore_coordinates is True


_OUTPUT_COLUMN_FIELDS = (
    "output_id_column",
    "output_label_column",
    "output_lon_column",
    "output_lat_column",
)


def test_live_tool_output_columns_round_trip_and_default_to_none() -> None:
    plain = GraphPresentationViewPaneSourceLiveTool(node_id="lookup")
    assert [getattr(plain, field) for field in _OUTPUT_COLUMN_FIELDS] == [None] * 4

    source = GraphPresentationViewPaneSourceLiveTool(
        node_id="lookup",
        output_id_column=" gazetteer id ",
        output_label_column="name",
        output_lon_column="x",
        output_lat_column="y",
    )
    view = _view("places", "Places", root=_leaf("a"), panes=(_pane("a", source),))
    document = _canvas(view, node_ids=("lookup",))
    round_tripped = CanvasDocument.model_validate_json(document.model_dump_json())

    assert round_tripped == document
    stored = round_tripped.views[0].panes[0].source
    assert isinstance(stored, GraphPresentationViewPaneSourceLiveTool)
    assert [getattr(stored, field) for field in _OUTPUT_COLUMN_FIELDS] == [
        "gazetteer id",
        "name",
        "x",
        "y",
    ]


@pytest.mark.parametrize("field", _OUTPUT_COLUMN_FIELDS)
@pytest.mark.parametrize(
    "column_id", [" ", "x" * (GRAPH_PRESENTATION_VIEW_COLUMN_ID_MAX_LENGTH + 1)]
)
def test_live_tool_output_columns_reject_blank_and_overlong_ids(
    field: str, column_id: str
) -> None:
    with pytest.raises(ValidationError, match=field):
        GraphPresentationViewPaneSourceLiveTool.model_validate(
            {"kind": "live-tool", "node_id": "lookup", field: column_id}
        )


def test_pane_filters_survive_the_document_and_clear_to_none() -> None:
    payload = _columns_pane("a", None).model_dump()
    payload["filters"] = [
        {"column": "status", "op": "in", "value": ["picked", "approved"]},
        {"column": "longitude", "op": "is_empty"},
    ]
    pane = GraphPresentationViewPane.model_validate(payload)
    document = _canvas(_view("filters", "Filters", root=_leaf("a"), panes=(pane,)))

    reopened = CanvasDocument.model_validate_json(document.model_dump_json())
    cleared = GraphPresentationViewPane.model_validate({**payload, "filters": []})

    assert reopened == document
    assert pane.filters and pane.filters[0].value == ("picked", "approved")
    assert pane.filters[1].value is None
    assert cleared.filters is None


def test_pane_rejects_more_than_eight_filters() -> None:
    payload = _columns_pane("a", None).model_dump()
    payload["filters"] = [{"column": "name", "op": "is_not_empty"}] * 9

    with pytest.raises(ValidationError, match="filters"):
        GraphPresentationViewPane.model_validate(payload)
