"""Named graph membership in saved Projects."""

from pathlib import Path

import pytest
from pydantic import TypeAdapter, ValidationError

from grafy_core.domain.graph_documents import GraphDocument, GraphPresentationDocument
from grafy_core.domain.projects import ProjectCheckpoint

_HISTORY = Path(__file__).with_name("fixtures") / "legacy_canvas_checkpoint.json"
_CHECKPOINT = TypeAdapter(ProjectCheckpoint)


def _named_canvas() -> GraphDocument:
    checkpoint = _CHECKPOINT.validate_json(_HISTORY.read_bytes())
    canvas = checkpoint.document.get_graph("main").document
    old = canvas.presentation
    row, check, note = old.annotations
    check_ids = ("normalize", "artifact-viewer-name", "annotation-note")
    annotations = (
        row.model_copy(update={"member_ids": ("source", "agent-1")}),
        check.model_copy(update={"member_ids": check_ids}),
        note,
    )
    return canvas.with_topology(
        presentation=old.model_copy(update={"annotations": annotations})
    )


def test_checkpoint_serializes_empty_members_for_sections_and_notes() -> None:
    checkpoint = _CHECKPOINT.validate_json(_HISTORY.read_bytes())

    stored = _CHECKPOINT.dump_json(checkpoint)
    replay = _CHECKPOINT.validate_json(stored)

    assert replay == checkpoint
    project = replay.document
    assert project.callees_of("main") == ("spelling",)
    assert project.callers_of("spelling")[0].node_id == "normalize"
    assert project.get_graph("spelling").name == "Graph 2"
    canvas = project.get_graph("main").document
    assert canvas.schema_version == 7
    assert [a.member_ids for a in canvas.presentation.annotations] == [(), (), ()]
    assert stored.count(b'"member_ids":[]') == 3


def test_explicit_members_survive_a_round_trip_and_moving_outside_the_frame() -> None:
    canvas = _named_canvas()
    outside = canvas.nodes[0].position.model_copy(update={"x": 4000.0})
    moved = canvas.nodes[0].model_copy(update={"position": outside})
    replay = GraphDocument.model_validate_json(
        canvas.with_topology(nodes=(moved, canvas.nodes[1])).model_dump_json()
    )
    assert replay.presentation == canvas.presentation
    assert replay.presentation.annotations[0].member_ids == ("source", "agent-1")
    assert replay.presentation.annotations[1].member_ids == (
        "normalize",
        "artifact-viewer-name",
        "annotation-note",
    )
    assert replay.presentation.links[0].source_node_id == "normalize"


def test_removing_cards_prunes_references_and_preserves_explicit_empty_graphs() -> None:
    canvas = _named_canvas()
    pruned = canvas.presentation.prune_for_removed_nodes({"normalize"})
    assert pruned.annotations[1].member_ids == (
        "artifact-viewer-name",
        "annotation-note",
    )
    assert pruned.links == ()
    pruned = pruned.prune_for_removed_viewers({"artifact-viewer-name"})
    assert pruned.annotations[1].member_ids == ("annotation-note",)
    # A note can vanish in a presentation replacement, an agent in a topology edit.
    result = canvas.with_topology(
        presentation=pruned.model_copy(update={"annotations": pruned.annotations[:2]}),
        nodes=(),
        edges=(),
        agents=(),
    )
    assert [a.member_ids for a in result.presentation.annotations] == [(), ()]
    assert result.model_dump_json().count('"member_ids":[]') == 2
    assert len(canvas.presentation.annotations) == 3
    assert canvas.presentation.annotations[0].member_ids == ("source", "agent-1")


@pytest.mark.parametrize(
    ("index", "members", "message"),
    [
        (0, ("source", "source"), "already has a graph membership"),
        (1, ("source",), "already has a graph membership"),
        (1, ("annotation-row",), "cannot contain a graph frame"),
        (0, ("annotation-row",), "cannot contain a graph frame"),
        (2, ("source",), "Only a section may have graph members"),
    ],
)
def test_invalid_membership_is_rejected(
    index: int, members: tuple[str, ...], message: str
) -> None:
    annotations = list(_named_canvas().presentation.annotations)
    invalid = annotations[index].model_dump(mode="json")
    invalid["member_ids"] = members
    with pytest.raises(ValidationError, match=message):
        GraphPresentationDocument.model_validate(
            {"annotations": [*annotations[:index], invalid, *annotations[index + 1 :]]}
        )
