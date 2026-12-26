"""Apply region operations to a TIFF text payload.

Every index in an operation addresses the base payload, so operations never see each
other's results and their order only matters for ``add``. All of them are checked
before any is applied.

Survivors keep the base order. A merged region takes the place of its lowest member,
the two pieces of a split stay side by side, and added regions go to the end.
"""

from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Final, Literal, Protocol, override

from grafy_core.raster.polygons import valid_centerline
from shapely import Polygon
from grafy_core.contracts.ocr import (
    PixelPolygon,
    TextReading,
    TextRegion,
    TiffRecognizedRegion,
    TiffRecognizedText,
    TiffTextRegions,
)

from grafy_api.features.artifacts.errors import InvalidRegionRequestError
from grafy_api.features.artifacts.regions.contracts import (
    AddRegionOp,
    AdjustRegionBoxOp,
    DeleteRegionOp,
    MergeRegionsOp,
    RegionPatchOp,
    SetRegionPolygonOp,
    SetRegionTextOp,
    SplitRegionOp,
)
from grafy_api.features.artifacts.regions.geometry import (
    RegionGeometryError,
    adjust_centerline,
    adjust_polygon,
    box_to_polygon,
    clamp_polygon,
    merge_polygons,
    split_polygon,
)

type _Aspect = Literal["whole", "shape", "text"]

# What an operation takes over on a base region. Two operations on one region are
# allowed only when one takes its shape and the other its text.
_ASPECTS: Final[dict[str, _Aspect]] = {
    "delete": "whole",
    "merge": "whole",
    "split": "whole",
    "adjust": "shape",
    "set_polygon": "shape",
    "set_text": "text",
}


@dataclass(frozen=True, slots=True)
class PatchSummary:
    """What a patch did. ``index_map[i]`` is where base region ``i`` went."""

    index_map: list[int | None]
    added_indices: list[int]
    modified_indices: list[int]
    deleted_base_indices: list[int]
    op_counts: dict[str, int]
    total_regions: int
    delete_reasons: dict[str, str]
    """Why regions were deleted, by base index. Only given reasons are listed."""


@dataclass(frozen=True, slots=True)
class _Page:
    width: int
    height: int


class _RegionText[R: TextRegion](Protocol):
    """Where a payload keeps edited text."""

    def with_text(self, region: R, text: str | None) -> R: ...

    def merged(
        self, members: Sequence[R], polygon: PixelPolygon, text: str | None
    ) -> R:
        """One region from ``members``, which come in reading order."""
        ...

    def drawn(self, polygon: PixelPolygon, text: str | None) -> R:
        """A region no detector saw as such: an added one or a piece of a split."""
        ...


class _DetectedText(_RegionText[TextRegion]):
    @override
    def with_text(self, region: TextRegion, text: str | None) -> TextRegion:
        score = None if text is None else region.score
        return region.model_copy(update={"text": text, "score": score})

    @override
    def merged(
        self, members: Sequence[TextRegion], polygon: PixelPolygon, text: str | None
    ) -> TextRegion:
        if text is None:
            text = _joined_text(member.text for member in members)
        return TextRegion(polygon=polygon, text=text, score=_best_score(members))

    @override
    def drawn(self, polygon: PixelPolygon, text: str | None) -> TextRegion:
        return TextRegion(polygon=polygon, text=text, score=None)


class _RecognizedText(_RegionText[TiffRecognizedRegion]):
    """Text edits write only ``reading``; ``text`` and ``score`` stay the detector's.

    A merged region has no detector ``text`` of its own, so it drops the members'
    and keeps their highest ``score``. Added regions and split pieces have neither.
    """

    def __init__(self, model: str) -> None:
        self._model = model

    def _reading(self, text: str | None) -> TextReading | None:
        if text is None:
            return None
        return TextReading(text=text, confidence=None, model=self._model)

    @override
    def with_text(
        self, region: TiffRecognizedRegion, text: str | None
    ) -> TiffRecognizedRegion:
        return region.model_copy(update={"reading": self._reading(text)})

    @override
    def merged(
        self,
        members: Sequence[TiffRecognizedRegion],
        polygon: PixelPolygon,
        text: str | None,
    ) -> TiffRecognizedRegion:
        if text is None:
            text = _joined_text(
                member.reading.text if member.reading else member.text
                for member in members
            )
        return TiffRecognizedRegion(
            polygon=polygon,
            text=None,
            score=_best_score(members),
            reading=self._reading(text or None),
        )

    @override
    def drawn(self, polygon: PixelPolygon, text: str | None) -> TiffRecognizedRegion:
        return TiffRecognizedRegion(
            polygon=polygon, text=None, score=None, reading=self._reading(text)
        )


def _joined_text(texts: Iterable[str | None]) -> str | None:
    """Join texts with spaces, skipping blanks and a text that repeats the last one."""
    joined: list[str] = []
    for text in texts:
        stripped = (text or "").strip()
        if stripped and (not joined or joined[-1] != stripped):
            joined.append(stripped)
    return " ".join(joined) or None


def _best_score(members: Sequence[TextRegion]) -> float | None:
    return max(
        (member.score for member in members if member.score is not None), default=None
    )


def ops_require_page_bounds(ops: Sequence[RegionPatchOp]) -> bool:
    """Whether any operation moves or draws a shape, which must stay on the page."""
    return any(
        isinstance(
            op,
            AdjustRegionBoxOp
            | SetRegionPolygonOp
            | MergeRegionsOp
            | SplitRegionOp
            | AddRegionOp,
        )
        for op in ops
    )


def apply_region_patch(
    payload: TiffTextRegions | TiffRecognizedText,
    ops: Sequence[RegionPatchOp],
    *,
    page_width: int | None,
    page_height: int | None,
    reading_model: str,
) -> tuple[TiffTextRegions | TiffRecognizedText, PatchSummary]:
    """Return a patched copy of ``payload`` and where its regions went.

    The page size may be missing only when ``ops_require_page_bounds`` is false.
    ``reading_model`` signs text written into a recognized payload.
    """
    page = (
        _Page(page_width, page_height)
        if page_width is not None and page_height is not None
        else None
    )
    if page is None and ops_require_page_bounds(ops):
        raise ValueError("These operations need the page size")
    _check_ops(ops, len(payload.regions))

    if isinstance(payload, TiffRecognizedText):
        recognized, summary = _apply(
            payload.regions, ops, _RecognizedText(reading_model), page
        )
        return payload.model_copy(update={"regions": recognized}), summary
    detected, summary = _apply(payload.regions, ops, _DetectedText(), page)
    return payload.model_copy(update={"regions": detected}), summary


def _base_indices(op: RegionPatchOp) -> list[int]:
    if isinstance(op, AddRegionOp):
        return []
    if isinstance(op, MergeRegionsOp):
        return op.indices
    return [op.index]


def _check_ops(ops: Sequence[RegionPatchOp], region_count: int) -> None:
    claims: dict[int, dict[_Aspect, int]] = {}
    for position, op in enumerate(ops):
        for index in _base_indices(op):
            if index >= region_count:
                raise InvalidRegionRequestError(
                    f"ops[{position}] ({op.op}): there is no region {index}; "
                    f"the artifact has {region_count} regions"
                )
            aspect = _ASPECTS[op.op]
            claimed = claims.setdefault(index, {})
            for other, first in claimed.items():
                if aspect == other or "whole" in (aspect, other):
                    raise InvalidRegionRequestError(
                        f"ops[{position}] ({op.op}) conflicts with ops[{first}] "
                        f"({ops[first].op}) on region {index}"
                    )
            claimed[aspect] = position


def _apply[R: TextRegion](
    base: Sequence[R],
    ops: Sequence[RegionPatchOp],
    text_rules: _RegionText[R],
    page: _Page | None,
) -> tuple[list[R], PatchSummary]:
    edited = list(base)
    modified_base: set[int] = set()
    deleted: set[int] = set()
    delete_reasons: dict[str, str] = {}
    merged: dict[int, R] = {}
    lowest_member: dict[int, int] = {}
    pieces: dict[int, tuple[R, R]] = {}
    added: list[R] = []

    for position, op in enumerate(ops):
        try:
            match op:
                case DeleteRegionOp():
                    deleted.add(op.index)
                    if op.reason:
                        delete_reasons[str(op.index)] = op.reason
                case SetRegionTextOp():
                    edited[op.index] = text_rules.with_text(edited[op.index], op.text)
                    modified_base.add(op.index)
                case AdjustRegionBoxOp() | SetRegionPolygonOp():
                    polygon, centerline = _reshaped(base[op.index], op, _known(page))
                    edited[op.index] = edited[op.index].model_copy(
                        update={"polygon": polygon, "centerline": centerline}
                    )
                    modified_base.add(op.index)
                case MergeRegionsOp():
                    members = sorted(op.indices)
                    merged[members[0]] = _merge(
                        [base[index] for index in members],
                        op.text,
                        text_rules,
                        _known(page),
                    )
                    lowest_member.update(dict.fromkeys(members, members[0]))
                case SplitRegionOp():
                    pieces[op.index] = _split(
                        base[op.index], op, text_rules, _known(page)
                    )
                case AddRegionOp():
                    added.append(
                        text_rules.drawn(_added_polygon(op, _known(page)), op.text)
                    )
        except RegionGeometryError as exc:
            raise InvalidRegionRequestError(
                f"ops[{position}] ({op.op}): {exc}"
            ) from exc

    regions: list[R] = []
    index_map: list[int | None] = []
    added_indices: list[int] = []
    modified_indices: list[int] = []
    for index, region in enumerate(edited):
        if index in deleted:
            index_map.append(None)
            continue
        if lowest_member.get(index, index) != index:
            index_map.append(index_map[lowest_member[index]])
            continue
        new_index = len(regions)
        index_map.append(new_index)
        if index in pieces:
            regions.extend(pieces[index])
            modified_indices.append(new_index)
            added_indices.append(new_index + 1)
            continue
        regions.append(merged.get(index, region))
        if index in merged or index in modified_base:
            modified_indices.append(new_index)
    added_indices.extend(range(len(regions), len(regions) + len(added)))
    regions.extend(added)

    return regions, PatchSummary(
        index_map=index_map,
        added_indices=added_indices,
        modified_indices=modified_indices,
        deleted_base_indices=sorted(deleted),
        op_counts=dict(Counter(op.op for op in ops)),
        total_regions=len(regions),
        delete_reasons=delete_reasons,
    )


def _known(page: _Page | None) -> _Page:
    if page is None:
        raise AssertionError("page size is checked before operations are applied")
    return page


def _reshaped(
    region: TextRegion, op: AdjustRegionBoxOp | SetRegionPolygonOp, page: _Page
) -> tuple[PixelPolygon, list[tuple[float, float]] | None]:
    if isinstance(op, SetRegionPolygonOp):
        return (
            clamp_polygon(op.polygon, page_width=page.width, page_height=page.height),
            None,
        )
    polygon = adjust_polygon(
        region.polygon,
        dx=op.dx,
        dy=op.dy,
        expand_left=op.expand_left,
        expand_right=op.expand_right,
        expand_top=op.expand_top,
        expand_bottom=op.expand_bottom,
        rotate_deg=op.rotate_deg,
        page_width=page.width,
        page_height=page.height,
    )
    centerline = (
        adjust_centerline(
            region.polygon,
            region.centerline,
            dx=op.dx,
            dy=op.dy,
            expand_left=op.expand_left,
            expand_right=op.expand_right,
            expand_top=op.expand_top,
            expand_bottom=op.expand_bottom,
            rotate_deg=op.rotate_deg,
            page_width=page.width,
            page_height=page.height,
        )
        if region.centerline is not None
        else None
    )
    if centerline is not None and not valid_centerline(Polygon(polygon), centerline):
        centerline = None
    return polygon, centerline


def _merge[R: TextRegion](
    members: Sequence[R], text: str | None, text_rules: _RegionText[R], page: _Page
) -> R:
    polygon, reading_order = merge_polygons(
        [member.polygon for member in members],
        page_width=page.width,
        page_height=page.height,
    )
    return text_rules.merged([members[i] for i in reading_order], polygon, text)


def _split[R: TextRegion](
    region: R, op: SplitRegionOp, text_rules: _RegionText[R], page: _Page
) -> tuple[R, R]:
    first, second = split_polygon(
        region.polygon,
        axis=op.axis,
        ratio=op.ratio,
        centerline=region.centerline,
        page_width=page.width,
        page_height=page.height,
    )
    first_text, second_text = op.texts or (None, None)
    return text_rules.drawn(first, first_text), text_rules.drawn(second, second_text)


def _added_polygon(op: AddRegionOp, page: _Page) -> PixelPolygon:
    if op.polygon is not None:
        return clamp_polygon(op.polygon, page_width=page.width, page_height=page.height)
    if op.box is None:
        raise AssertionError("AddRegionOp carries a polygon or a box")
    return box_to_polygon(
        op.box,
        angle_deg=op.angle_deg,
        page_width=page.width,
        page_height=page.height,
    )


__all__ = ["PatchSummary", "apply_region_patch", "ops_require_page_bounds"]
