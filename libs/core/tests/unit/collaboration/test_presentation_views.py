"""Saved named views: the presentation document's shared views (issue #405).

A view is a saved split layout of panes over one Graph's steps and cards. These
tests hold the model to its strict validation, and every mutation path
(removing nodes and cards, replacing or moving the presentation, sanitizing a
transfer) to the rule that views never silently vanish or dangle.
"""

from typing import Literal
from uuid import uuid4

import pytest
from pydantic import ValidationError

from grafy_core.kernel.project import GraphDefinition, ProjectDocument
from grafy_core.artifacts import ArtifactRef, ArtifactTypeKey
from grafy_core.domain.collaboration import (
    AddNodeCommand,
    MoveAnnotationPosition,
    MoveAnnotationsCommand,
    MoveArtifactViewerPosition,
    MoveArtifactViewersCommand,
    RemoveNodesCommand,
    ReplacePresentationCommand,
    apply_graph_command,
    sanitize_document_for_cross_workspace_copy,
    sanitize_document_for_portable_transfer,
)
from grafy_core.domain.graph_documents import (
    GRAPH_PRESENTATION_VIEW_COLUMN_ID_MAX_LENGTH,
    GRAPH_PRESENTATION_VIEW_MAX_PANES,
    GRAPH_PRESENTATION_VIEW_VISIBLE_COLUMNS_MAX_COUNT,
    GRAPH_PRESENTATION_VIEWS_MAX_COUNT,
    GraphAnnotationLayout,
    GraphDocument,
    GraphPoint,
    GraphPresentationAnnotation,
    GraphPresentationDocument,
    GraphPresentationLink,
    GraphPresentationView,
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
    GraphPresentationViewer,
    GraphProjection,
    GraphNode,
)


def _node(node_id: str) -> GraphNode:
    return GraphNode(
        kind="builtin",
        id=node_id,
        operator_id="example.operator",
        operator_version=1,
        position=GraphPoint(x=0, y=0),
        config={},
    )


def _viewer(
    viewer_id: str,
    *,
    artifact_ref: ArtifactRef | None = None,
) -> GraphPresentationViewer:
    return GraphPresentationViewer(
        id=viewer_id,
        position=GraphPoint(x=0, y=0),
        artifact_ref=artifact_ref,
    )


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
) -> GraphPresentationView:
    return GraphPresentationView(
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
    document = GraphPresentationDocument(views=(view,))

    round_tripped = GraphPresentationDocument.model_validate(
        document.model_dump(mode="json")
    )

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
        _card_pane("b", "artifact-viewer-card"),
        _node_pane("c", "writer"),
        _queue_pane("d", "decider"),
    )
    view = _view("grid", "Four ways to look", root=root, panes=panes)
    document = GraphPresentationDocument(
        viewers=(_viewer("artifact-viewer-card"),),
        views=(view,),
    )

    round_tripped = GraphPresentationDocument.model_validate_json(
        document.model_dump_json()
    )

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
            _card_pane("right", "artifact-viewer-card"),
            _pane("flow", GraphPresentationViewPaneSourceFlow()),
        ),
    )
    document = GraphPresentationDocument(
        viewers=(_viewer("artifact-viewer-card"),),
        views=(view,),
    )
    round_tripped = GraphPresentationDocument.model_validate_json(
        document.model_dump_json()
    )
    assert round_tripped == document
    assert round_tripped.views[0].panes[2].source.kind == "flow"

    # Removing both referenced node and viewer still leaves the flow tile intact.
    after_node = round_tripped.prune_for_removed_nodes({"node-a"})
    after_both = after_node.prune_for_removed_viewers({"artifact-viewer-card"})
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
    document = GraphPresentationDocument(views=(queue_view, review_view))

    round_tripped = GraphPresentationDocument.model_validate(document.model_dump())

    assert round_tripped == document
    assert round_tripped.views[0].coordinator_kind == "decision-queue"
    assert round_tripped.views[1].coordinator_port == "output"


def test_a_view_id_must_start_with_the_view_prefix() -> None:
    with pytest.raises(ValidationError, match="must start with 'view-'"):
        GraphPresentationView(
            id="oops",
            title="Bad id",
            root=_leaf("a"),
            panes=(_review_pane("a"),),
        )


def test_presentation_rejects_duplicate_view_ids() -> None:
    view = _view("same", "One", root=_leaf("a"), panes=(_review_pane("a"),))
    other = _view("same", "Two", root=_leaf("a"), panes=(_review_pane("a"),))

    with pytest.raises(ValidationError, match="view ids must be unique"):
        GraphPresentationDocument(views=(view, other))


def test_presentation_rejects_more_views_than_the_ceiling() -> None:
    views = tuple(
        _view(
            f"extra-{index}",
            f"View {index}",
            root=_leaf("a"),
            panes=(_review_pane("a"),),
        )
        for index in range(GRAPH_PRESENTATION_VIEWS_MAX_COUNT + 1)
    )

    with pytest.raises(ValidationError, match="views"):
        GraphPresentationDocument(views=views)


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
        panes=(_card_pane("a", "artifact-viewer-missing"),),
    )

    with pytest.raises(ValidationError, match="references missing card"):
        GraphPresentationDocument(views=(view,))


def test_a_ratio_outside_its_bounds_is_rejected() -> None:
    with pytest.raises(ValidationError, match="ratio"):
        _split("thin", _leaf("a"), _leaf("b"), ratio=0.1)


def test_coordinator_field_combinations_are_policed() -> None:
    def build(
        kind: GraphPresentationViewCoordinatorKind,
        node_id: str | None,
        port: str | None,
    ) -> GraphPresentationView:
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


def test_a_graph_rejects_views_pointing_at_missing_nodes() -> None:
    view = _view("ghost", "Ghost", root=_leaf("a"), panes=(_node_pane("a", "ghost"),))

    with pytest.raises(ValidationError, match="references missing node"):
        GraphDocument(
            nodes=(_node("reader"),),
            presentation=GraphPresentationDocument(views=(view,)),
        )


def test_a_graph_rejects_a_view_with_a_missing_coordinator_node() -> None:
    view = _view(
        "queued",
        "Queued",
        root=_leaf("a"),
        panes=(_review_pane("a"),),
        coordinator_kind="decision-queue",
        coordinator_node_id="ghost",
    )

    with pytest.raises(ValidationError, match="missing coordinator"):
        GraphDocument(
            nodes=(_node("reader"),),
            presentation=GraphPresentationDocument(views=(view,)),
        )


def test_removing_nodes_prunes_panes_and_collapses_parent_splits() -> None:
    # row( leaf-a, col( leaf-b, leaf-c ) )
    root = _split("1", _leaf("a"), _split("2", _leaf("b"), _leaf("c"), axis="col"))
    document = GraphDocument(
        nodes=(_node("n1"), _node("n2"), _node("n3")),
        presentation=GraphPresentationDocument(
            views=(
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
            ),
        ),
    )

    without_two = apply_graph_command(
        document=document,
        command=RemoveNodesCommand(node_ids=("n2",)),
    )

    view = without_two.presentation.views[0]
    assert tuple(pane.id for pane in view.panes) == ("pane-a", "pane-c")
    root = view.root
    assert isinstance(root, GraphPresentationViewSplitBranch)
    assert root.id == "split-1"
    assert root.first.kind == "leaf"
    assert root.second.kind == "leaf"


def test_legacy_output_follows_a_named_card_across_producer_replacement() -> None:
    card = GraphPresentationViewer(
        id="artifact-viewer-places",
        title="Verified places",
        position=GraphPoint(x=8, y=12),
    )
    link = GraphPresentationLink(
        id="artifact-viewer-edge-places",
        source_node_id="matcher",
        source_port_name="places",
        target_viewer_id=card.id,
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
    original = GraphDocument(
        nodes=(_node("matcher"), _node("map")),
        presentation=GraphPresentationDocument(
            viewers=(card,), links=(link,), views=(view,)
        ),
    )
    stored = original.model_dump_json()
    disconnected = apply_graph_command(
        document=GraphDocument.model_validate_json(stored),
        command=RemoveNodesCommand(node_ids=("matcher",)),
    )
    expected = view.model_copy(
        update={
            "panes": (
                pane.model_copy(
                    update={
                        "source": GraphPresentationViewPaneSourceCard(card_id=card.id)
                    }
                ),
                view.panes[1],
            )
        }
    )
    assert disconnected.presentation.links == ()
    assert disconnected.presentation.views == (expected,)
    rebuilt = apply_graph_command(
        document=GraphDocument.model_validate_json(disconnected.model_dump_json()),
        command=AddNodeCommand(node=_node("new-matcher")),
    )
    replacement = link.model_copy(update={"source_node_id": "new-matcher"})
    reconnected = apply_graph_command(
        document=rebuilt,
        command=ReplacePresentationCommand(
            presentation=GraphPresentationDocument(
                viewers=(card,), links=(replacement,)
            )
        ),
    )
    assert reconnected.presentation.links == (replacement,)
    assert reconnected.presentation.views == (expected,)
    assert original.model_dump_json() == stored
    assert reconnected.presentation.prune_for_removed_viewers({card.id}).views[
        0
    ].panes == (view.panes[1],)


@pytest.mark.parametrize("reason", ["ambiguous", "projected", "other-port", "unnamed"])
def test_a_removed_output_is_never_rebound_by_guesswork(reason: str) -> None:
    cards = tuple(
        GraphPresentationViewer(
            id=f"artifact-viewer-{index}",
            position=GraphPoint(x=0, y=0),
            title=" " if reason == "unnamed" else f"Result {index}",
        )
        for index in range(2 if reason == "ambiguous" else 1)
    )
    links = tuple(
        GraphPresentationLink(
            id=f"artifact-viewer-edge-{index}",
            source_node_id="producer",
            source_port_name="other" if reason == "other-port" else "out",
            target_viewer_id=card.id,
            projection=GraphProjection(path=("name",))
            if reason == "projected"
            else None,
        )
        for index, card in enumerate(cards)
    )
    presentation = GraphPresentationDocument(
        viewers=cards,
        links=links,
        views=(
            _view(
                "results",
                "Results",
                root=_leaf("a"),
                panes=(_output_pane("a", "producer"),),
            ),
        ),
    )
    assert presentation.prune_for_removed_nodes({"producer"}).views == ()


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
    presentation = GraphPresentationDocument(views=(view,))
    updated = presentation.prune_for_removed_nodes({"review"})
    assert GraphPresentationDocument.model_validate_json(
        updated.model_dump_json()
    ).views == (_view("places", "Places", root=kept, panes=view.panes[1:]),)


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
    document = GraphDocument(
        nodes=(_node("n1"), _node("n2"), _node("n3")),
        presentation=GraphPresentationDocument(
            views=(nodes_only, coordinated, survivor),
        ),
    )

    emptied = apply_graph_command(
        document=document,
        command=RemoveNodesCommand(node_ids=("n1", "n2")),
    )
    assert tuple(view.id for view in emptied.presentation.views) == (
        "view-coordinated",
        "view-survivor",
    )

    without_coordinator = apply_graph_command(
        document=emptied,
        command=RemoveNodesCommand(node_ids=("n3",)),
    )
    assert without_coordinator.presentation.views == ()


def test_replace_presentation_with_explicit_empty_views_clears_views() -> None:
    document = GraphDocument(
        presentation=GraphPresentationDocument(
            views=(_view("gone", "Gone", root=_leaf("a"), panes=(_review_pane("a"),)),),
        ),
    )

    replaced = apply_graph_command(
        document=document,
        command=ReplacePresentationCommand(
            presentation=GraphPresentationDocument(views=()),
        ),
    )

    assert replaced.presentation.views == ()


def test_replace_presentation_without_views_keeps_them_pruned_for_removed_cards() -> (
    None
):
    card = _viewer("artifact-viewer-card")
    surviving_card = _viewer("artifact-viewer-kept")
    view = _view(
        "mixed",
        "Mixed",
        root=_split("1", _leaf("a"), _split("2", _leaf("b"), _leaf("c"), axis="col")),
        panes=(
            _card_pane("a", "artifact-viewer-card"),
            _card_pane("b", "artifact-viewer-kept"),
            _review_pane("c"),
        ),
    )
    document = GraphDocument(
        presentation=GraphPresentationDocument(
            viewers=(card, surviving_card),
            views=(view,),
        ),
    )

    replaced = apply_graph_command(
        document=document,
        command=ReplacePresentationCommand(
            # No `views` field: an older client replacing the cards.
            presentation=GraphPresentationDocument(
                viewers=(surviving_card,),
            ),
        ),
    )

    kept = replaced.presentation.views
    assert len(kept) == 1
    assert tuple(pane.id for pane in kept[0].panes) == ("pane-b", "pane-c")
    kept_root = kept[0].root
    assert isinstance(kept_root, GraphPresentationViewSplitBranch)
    assert kept_root.id == "split-2"


def test_replace_presentation_without_views_keeps_them_when_no_card_went() -> None:
    view = _view(
        "stable",
        "Stable",
        root=_leaf("a"),
        panes=(_card_pane("a", "artifact-viewer-card"),),
    )
    document = GraphDocument(
        presentation=GraphPresentationDocument(
            viewers=(_viewer("artifact-viewer-card"),),
            views=(view,),
        ),
    )

    replaced = apply_graph_command(
        document=document,
        command=ReplacePresentationCommand(
            presentation=GraphPresentationDocument(
                viewers=(_viewer("artifact-viewer-card"),),
                annotations=(
                    GraphPresentationAnnotation(
                        id="annotation-1",
                        kind="text",
                        position=GraphPoint(x=0, y=0),
                        layout=GraphAnnotationLayout(width=100, height=50),
                        text="note",
                    ),
                ),
            ),
        ),
    )

    assert replaced.presentation.views == (view,)


def test_moving_cards_and_annotations_keeps_views() -> None:
    view = _view(
        "dragged",
        "Dragged",
        root=_leaf("a"),
        panes=(_card_pane("a", "artifact-viewer-card"),),
    )
    annotation = GraphPresentationAnnotation(
        id="annotation-1",
        kind="text",
        position=GraphPoint(x=0, y=0),
        layout=GraphAnnotationLayout(width=100, height=50),
        text="note",
    )
    document = GraphDocument(
        presentation=GraphPresentationDocument(
            viewers=(_viewer("artifact-viewer-card"),),
            annotations=(annotation,),
            views=(view,),
        ),
    )

    moved_cards = apply_graph_command(
        document=document,
        command=MoveArtifactViewersCommand(
            positions=(
                MoveArtifactViewerPosition(
                    viewer_id="artifact-viewer-card", x=10, y=20
                ),
            ),
        ),
    )
    moved_annotations = apply_graph_command(
        document=moved_cards,
        command=MoveAnnotationsCommand(
            positions=(MoveAnnotationPosition(annotation_id="annotation-1", x=1, y=2),),
        ),
    )

    assert moved_cards.presentation.views == (view,)
    assert moved_annotations.presentation.views == (view,)


def test_portable_transfer_keeps_step_panes_and_strips_card_panes() -> None:
    artifact_ref = _artifact_ref()
    card = _viewer("artifact-viewer-card", artifact_ref=artifact_ref)
    mixed = _view(
        "mixed",
        "Mixed",
        root=_split("1", _leaf("a"), _split("2", _leaf("b"), _leaf("c"), axis="col")),
        panes=(
            _output_pane("a", "reader"),
            _card_pane("b", "artifact-viewer-card"),
            _queue_pane("c", "decider"),
        ),
    )
    only_card = _view(
        "only-card",
        "Only a card",
        root=_leaf("a"),
        panes=(_card_pane("a", "artifact-viewer-card"),),
    )
    document = GraphDocument(
        nodes=(_node("reader"), _node("decider")),
        presentation=GraphPresentationDocument(
            viewers=(card, _viewer("artifact-viewer-output")),
            views=(mixed, only_card),
        ),
    )

    sanitized, summary = sanitize_document_for_portable_transfer(document)

    assert summary.stripped_artifact_cards == 1
    views = sanitized.presentation.views
    assert tuple(view.id for view in views) == ("view-mixed",)
    assert tuple(pane.id for pane in views[0].panes) == ("pane-a", "pane-c")
    root = views[0].root
    assert isinstance(root, GraphPresentationViewSplitBranch)
    assert root.id == "split-1"
    assert root.first.kind == "leaf"
    assert root.second.kind == "leaf"
    assert all(viewer.artifact_ref is None for viewer in sanitized.presentation.viewers)


def test_cross_workspace_copy_keeps_views() -> None:
    view = _view(
        "copied",
        "Copied",
        root=_split("1", _leaf("a"), _leaf("b")),
        panes=(_output_pane("a", "reader"), _card_pane("b", "artifact-viewer-card")),
    )
    document = GraphDocument(
        nodes=(_node("reader"),),
        presentation=GraphPresentationDocument(
            viewers=(_viewer("artifact-viewer-card", artifact_ref=_artifact_ref()),),
            views=(view,),
        ),
    )

    copied = sanitize_document_for_cross_workspace_copy(document)

    assert copied.presentation.views == (view,)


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
    document = GraphPresentationDocument(views=(view,))
    round_tripped = GraphPresentationDocument.model_validate_json(
        document.model_dump_json()
    )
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


def test_a_graph_rejects_a_live_tool_pane_pointing_at_a_missing_node() -> None:
    view = _view(
        "ghost-tool",
        "Ghost tool",
        root=_leaf("a"),
        panes=(_live_tool_pane("a", "ghost"),),
    )

    with pytest.raises(ValidationError, match="references missing node"):
        GraphDocument(
            nodes=(_node("reader"),),
            presentation=GraphPresentationDocument(views=(view,)),
        )


def test_removing_a_live_tool_node_prunes_its_pane_and_collapses_splits() -> None:
    # row( leaf-a, col( leaf-b, leaf-c ) )
    root = _split("1", _leaf("a"), _split("2", _leaf("b"), _leaf("c"), axis="col"))
    document = GraphDocument(
        nodes=(_node("n1"), _node("tool"), _node("n3")),
        presentation=GraphPresentationDocument(
            views=(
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
            ),
        ),
    )

    without_tool = apply_graph_command(
        document=document,
        command=RemoveNodesCommand(node_ids=("tool",)),
    )

    view = without_tool.presentation.views[0]
    assert tuple(pane.id for pane in view.panes) == ("pane-a", "pane-c")
    new_root = view.root
    assert isinstance(new_root, GraphPresentationViewSplitBranch)
    assert new_root.id == "split-1"
    assert new_root.first.kind == "leaf"
    assert new_root.second.kind == "leaf"

    emptied = apply_graph_command(
        document=without_tool,
        command=RemoveNodesCommand(node_ids=("n1", "n3")),
    )
    assert emptied.presentation.views == ()


def test_a_lone_live_tool_pane_drops_its_view_when_the_node_goes() -> None:
    document = GraphDocument(
        nodes=(_node("tool"),),
        presentation=GraphPresentationDocument(
            views=(
                _view(
                    "only-tool",
                    "Only the live tool",
                    root=_leaf("a"),
                    panes=(_live_tool_pane("a", "tool"),),
                ),
            ),
        ),
    )

    after = apply_graph_command(
        document=document,
        command=RemoveNodesCommand(node_ids=("tool",)),
    )

    assert after.presentation.views == ()


def test_portable_transfer_keeps_live_tool_panes_and_strips_card_panes() -> None:
    card = _viewer("artifact-viewer-card", artifact_ref=_artifact_ref())
    mixed = _view(
        "mixed-tool",
        "Mixed with a live tool",
        root=_split("1", _leaf("a"), _split("2", _leaf("b"), _leaf("c"), axis="col")),
        panes=(
            _output_pane("a", "reader"),
            _card_pane("b", "artifact-viewer-card"),
            _live_tool_pane("c", "tool"),
        ),
    )
    only_card = _view(
        "only-card",
        "Only a card",
        root=_leaf("a"),
        panes=(_card_pane("a", "artifact-viewer-card"),),
    )
    document = GraphDocument(
        nodes=(_node("reader"), _node("tool")),
        presentation=GraphPresentationDocument(
            viewers=(card, _viewer("artifact-viewer-output")),
            views=(mixed, only_card),
        ),
    )

    sanitized, summary = sanitize_document_for_portable_transfer(document)

    assert summary.stripped_artifact_cards == 1
    views = sanitized.presentation.views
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
    document = GraphDocument(
        nodes=(_node("tool"), _node("reader")),
        presentation=GraphPresentationDocument(views=(view,)),
    )

    copied = sanitize_document_for_cross_workspace_copy(document)

    assert copied.presentation.views == (view,)
    assert isinstance(
        copied.presentation.views[0].panes[0].source,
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
    document = GraphPresentationDocument(views=(view,))

    round_tripped = GraphPresentationDocument.model_validate_json(
        document.model_dump_json()
    )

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
    card = _viewer("artifact-viewer-card", artifact_ref=_artifact_ref())
    view = _view(
        "cols-mixed",
        "Columns everywhere",
        root=_split("1", _leaf("a"), _leaf("b")),
        panes=(
            _columns_pane("a", ("ocr_text", "score", "match_id")),
            _card_pane("b", "artifact-viewer-card"),
        ),
    )
    document = GraphDocument(
        nodes=(_node("reader"),),
        presentation=GraphPresentationDocument(
            viewers=(card,),
            views=(view,),
        ),
    )

    sanitized, _summary = sanitize_document_for_portable_transfer(document)
    kept_view = sanitized.presentation.views[0]
    assert tuple(pane.id for pane in kept_view.panes) == ("pane-a",)
    assert kept_view.panes[0].visible_columns == ("ocr_text", "score", "match_id")

    copied = sanitize_document_for_cross_workspace_copy(document)
    copied_view = copied.presentation.views[0]
    assert copied_view.panes[0].visible_columns == ("ocr_text", "score", "match_id")
    assert copied_view.panes[1].visible_columns is None


@pytest.mark.parametrize("node_id", [None, "lookup"])
def test_sibling_tool_is_presentation_only_and_pruned_with_its_graph(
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
    main = GraphDocument(
        nodes=(_node("render"),),
        presentation=GraphPresentationDocument(views=(view, lone)),
    )
    tools = GraphDocument(nodes=(_node("lookup"),))
    project = ProjectDocument(
        graphs=(
            GraphDefinition(id="main", name="Main", document=main),
            GraphDefinition(id="tools", name="Tools", document=tools),
        )
    )
    assert ProjectDocument.model_validate_json(project.model_dump_json()) == project
    assert project.callers_of("tools") == ()
    assert main.presentation.prune_for_removed_nodes({"lookup"}) == main.presentation
    after = project.remove_graph("tools")
    (surviving,) = after.get_graph("main").document.presentation.views
    assert surviving.root == _leaf("map")
    assert surviving.panes == (view.panes[0],)
    assert project.get_graph("main").document.presentation.views == (view, lone)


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
            _card_pane("second", "artifact-viewer-card"),
            _pane("tool", source),
        ),
    )
    presentation = GraphPresentationDocument(
        viewers=(_viewer("artifact-viewer-card"),), views=(view,)
    )
    first = presentation.prune_for_removed_nodes({"render"})
    remaining = first.views[0].panes[-1].source
    assert remaining.kind == "live-tool"
    assert remaining.target_map_pane_ids == ("pane-second",)
    second = first.prune_for_removed_viewers({"artifact-viewer-card"})
    last = second.views[0].panes[0].source
    assert last.kind == "live-tool"
    assert last.target_map_pane_ids == ()
    assert (
        GraphPresentationDocument.model_validate_json(second.model_dump_json())
        == second
    )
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
    document = GraphPresentationDocument(views=(view,))
    round_tripped = GraphPresentationDocument.model_validate_json(
        document.model_dump_json()
    )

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
