"""Smart Layout against the shared fixture, and the promises it makes anywhere."""

import json
import random
from dataclasses import replace
from itertools import combinations
from pathlib import Path

import pytest
from pydantic import BaseModel, ConfigDict

from grafy_core.layout import (
    CellPoint,
    CellRect,
    LayoutEdge,
    LayoutGroup,
    LayoutItem,
    LayoutParams,
    LayoutResult,
    arrange_compound_canvas,
    place_in_free_space,
)

FIXTURE = Path(__file__).parents[1] / "fixtures" / "compound_layout.json"
PARAMS = LayoutParams()


class Expected(BaseModel):
    positions: dict[str, tuple[int, int]]
    frames: dict[str, tuple[int, int, int, int]]


class ArrangeCase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    says: str
    items: list[LayoutItem]
    edges: list[LayoutEdge]
    groups: list[LayoutGroup]
    scope_group_ids: list[str] | None = None
    expected: Expected


class PlaceCase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    says: str
    existing: list[LayoutItem]
    new_items: list[LayoutItem]
    edges: list[LayoutEdge]
    groups: list[LayoutGroup]
    expected: Expected


class Fixture(BaseModel):
    description: list[str]
    arrange: list[ArrangeCase]
    place: list[PlaceCase]


CASES = Fixture.model_validate(json.loads(FIXTURE.read_text()))


def as_expected(result: LayoutResult) -> Expected:
    return Expected(
        positions={
            item_id: (cell.col, cell.row) for item_id, cell in result.positions.items()
        },
        frames={
            group_id: (frame.col, frame.row, frame.width, frame.height)
            for group_id, frame in result.frames.items()
        },
    )


def overlapping(rects: dict[str, CellRect]) -> list[tuple[str, str]]:
    return [
        (one, other)
        for one, other in combinations(rects, 2)
        if rects[one].overlaps(rects[other])
    ]


def rects_of(items: list[LayoutItem], result: LayoutResult) -> dict[str, CellRect]:
    return {item.id: item.rect_at(result.positions[item.id]) for item in items}


def moved_to(items: list[LayoutItem], result: LayoutResult) -> list[LayoutItem]:
    return [
        replace(
            item,
            orig_col=result.positions[item.id].col,
            orig_row=result.positions[item.id].row,
        )
        for item in items
    ]


@pytest.mark.parametrize("case", CASES.arrange, ids=lambda case: case.name)
def test_arrange_matches_the_shared_fixture(case: ArrangeCase) -> None:
    result = arrange_compound_canvas(
        case.items, case.edges, case.groups, scope_group_ids=case.scope_group_ids
    )

    assert as_expected(result) == case.expected


@pytest.mark.parametrize("case", CASES.place, ids=lambda case: case.name)
def test_free_space_matches_the_shared_fixture(case: PlaceCase) -> None:
    result = place_in_free_space(case.existing, case.groups, case.new_items, case.edges)

    assert as_expected(result) == case.expected


@pytest.mark.parametrize("case", CASES.arrange, ids=lambda case: case.name)
def test_arranging_again_changes_nothing(case: ArrangeCase) -> None:
    first = arrange_compound_canvas(case.items, case.edges, case.groups)
    settled = [
        replace(
            group,
            empty_col=first.frames[group.id].col,
            empty_row=first.frames[group.id].row,
        )
        for group in case.groups
    ]

    second = arrange_compound_canvas(moved_to(case.items, first), case.edges, settled)

    assert second == first


def scattered_canvas(
    seed: int,
) -> tuple[list[LayoutItem], list[LayoutEdge], list[LayoutGroup]]:
    """Boxes thrown on top of each other, with wires and cycles at random."""
    chance = random.Random(seed)
    groups = [
        LayoutGroup(f"group-{n}", chance.randint(0, 90), chance.randint(0, 60))
        for n in range(chance.randint(0, 4))
    ]
    items = [
        LayoutItem(
            f"item-{n}",
            chance.choice(["node", "node", "card", "card", "note"]),
            chance.randint(4, 24),
            chance.randint(3, 16),
            group_id=chance.choice([None, *(group.id for group in groups)]),
            service_provider=chance.random() < 0.2,
            orig_col=chance.randint(0, 100),
            orig_row=chance.randint(0, 80),
        )
        for n in range(chance.randint(1, 22))
    ]
    ids = [item.id for item in items]
    edges = [
        LayoutEdge(
            chance.choice(ids),
            chance.choice(ids),
            chance.randint(0, 3),
            chance.randint(0, 3),
            chance.choice(["data", "origin", "output_card", "binding", "companion"]),
        )
        for _ in range(chance.randint(0, len(items) + 3))
    ]
    return items, edges, groups


@pytest.mark.parametrize("seed", range(60))
def test_nothing_overlaps_on_any_canvas(seed: int) -> None:
    items, edges, groups = scattered_canvas(seed)

    result = arrange_compound_canvas(items, edges, groups)

    rects = rects_of(items, result)
    assert overlapping(rects) == []
    for one, other in combinations(result.frames.values(), 2):
        assert one.separation(other) >= PARAMS.group_gap_cells
    for item in items:
        for group_id, frame in result.frames.items():
            if item.group_id != group_id:
                assert not frame.overlaps(rects[item.id])
                continue
            inner = CellRect(
                frame.col + PARAMS.frame_padding_cells,
                frame.row + PARAMS.frame_padding_cells + PARAMS.frame_header_cells,
                frame.width - 2 * PARAMS.frame_padding_cells,
                frame.height
                - 2 * PARAMS.frame_padding_cells
                - PARAMS.frame_header_cells,
            )
            rect = rects[item.id]
            assert inner.col <= rect.col
            assert inner.row <= rect.row
            assert rect.right <= inner.right
            assert rect.bottom <= inner.bottom


@pytest.mark.parametrize("seed", range(60))
def test_local_tidy_moves_other_frames_only_as_a_whole(seed: int) -> None:
    items, edges, groups = scattered_canvas(seed)
    if not groups:
        groups = [LayoutGroup("group-0", 0, 0)]
    settled = moved_to(items, arrange_compound_canvas(items, edges, groups))
    scope = groups[0].id
    swollen = [
        replace(item, height_cells=item.height_cells + 12)
        if item.group_id == scope
        else item
        for item in settled
    ]

    result = arrange_compound_canvas(swollen, edges, groups, scope_group_ids=[scope])

    assert overlapping(rects_of(swollen, result)) == []
    for group in groups[1:]:
        shifts = {
            (
                result.positions[item.id].col - item.orig_col,
                result.positions[item.id].row - item.orig_row,
            )
            for item in swollen
            if item.group_id == group.id
        }
        assert len(shifts) <= 1


@pytest.mark.parametrize("seed", range(60))
def test_free_space_never_covers_what_stands(seed: int) -> None:
    items, edges, groups = scattered_canvas(seed)
    arranged = arrange_compound_canvas(items, edges, groups)
    standing = moved_to(items, arranged)
    frames = [
        LayoutGroup(name, rect.col, rect.row, rect.width, rect.height)
        for name, rect in arranged.frames.items()
    ]
    chance = random.Random(seed)
    new_items = [
        LayoutItem(f"new-{n}", "card", chance.randint(6, 24), chance.randint(4, 14))
        for n in range(4)
    ]
    wires = [LayoutEdge(chance.choice(items).id, new.id) for new in new_items[:3]]

    result = place_in_free_space(standing, frames, new_items, wires)

    boxes = {item.id: item.orig_rect for item in standing}
    boxes |= {item.id: item.rect_at(result.positions[item.id]) for item in new_items}
    assert overlapping(boxes) == []
    assert result.positions.keys() == {item.id for item in new_items}
    for item in new_items:
        for frame in result.frames.values():
            assert boxes[item.id].separation(frame) >= PARAMS.group_gap_cells


def test_pinned_items_keep_their_cells() -> None:
    held = LayoutItem("held", "node", 12, 6, orig_col=31, orig_row=17, pinned=True)
    items = [held, LayoutItem("next", "node", 12, 6, orig_col=31, orig_row=17)]

    result = arrange_compound_canvas(items, [LayoutEdge("held", "next")])

    assert result.positions["held"] == CellPoint(31, 17)
    assert result.positions["next"] == CellPoint(47, 17)


def test_partial_scope_leaves_other_members_of_the_frame() -> None:
    items = [
        LayoutItem("a", "node", 12, 5, "g", orig_col=2, orig_row=3),
        LayoutItem("b", "node", 12, 5, "g", orig_col=2, orig_row=4),
        LayoutItem("kept", "card", 10, 5, "g", orig_col=2, orig_row=20),
    ]

    result = arrange_compound_canvas(
        items, [LayoutEdge("a", "b")], [LayoutGroup("g")], scope_item_ids=["a", "b"]
    )

    assert result.positions == {
        "a": CellPoint(2, 3),
        "b": CellPoint(18, 3),
        "kept": CellPoint(2, 20),
    }


def test_wire_to_a_missing_item_is_ignored() -> None:
    items = [LayoutItem("a", "node", 12, 5), LayoutItem("b", "node", 12, 5)]

    result = arrange_compound_canvas(
        items, [LayoutEdge("a", "b"), LayoutEdge("deleted-card", "a", kind="origin")]
    )

    assert result.positions == {"a": CellPoint(0, 0), "b": CellPoint(16, 0)}


def test_unknown_group_is_refused() -> None:
    items = [LayoutItem("a", "node", 12, 5, group_id="gone")]

    with pytest.raises(ValueError, match="unknown group 'gone'"):
        arrange_compound_canvas(items)


def test_empty_canvas_has_an_empty_layout() -> None:
    result = arrange_compound_canvas([])

    assert result == LayoutResult({}, {})
