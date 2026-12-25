"""Diff two TIFF text region payloads, by patch metadata or by geometry matching.

When the target artifact carries ``region_patch`` metadata naming the base, the
stored ``index_map`` gives the base-to-target correspondence directly. Anything
else — an older artifact without ``index_map``, malformed metadata, or two
artifacts with no patch relationship — falls back to a deterministic matcher
that pairs regions by exact polygon and text, then by convex-hull IoU.

Both paths produce the same correspondence shape and run the same classifier,
so the response does not depend on how the pairing was found.
"""

from dataclasses import dataclass
from typing import Final, Literal, cast
from uuid import UUID

from grafy_core.artifacts import JsonObject
from grafy_core.contracts.ocr import (
    PixelPolygon,
    TextRegion,
    TiffRecognizedRegion,
    TiffRecognizedText,
    TiffTextRegions,
)

from grafy_api.features.artifacts.errors import RegionLimitExceededError
from grafy_api.features.artifacts.regions.contracts import (
    DiffAddedRegion,
    DiffDeletedRegion,
    DiffModifiedRegion,
    TiffRegionDiffResponse,
    TiffRegionDiffSummary,
)
from grafy_api.features.artifacts.regions.geometry import (
    Point,
    convex_hull,
    polygon_area,
    polygon_bbox,
)

type RegionPayload = TiffTextRegions | TiffRecognizedText

# Above this many overlapping candidate pairs the matcher refuses, rather than
# spend unbounded time on IoU computations.
MAX_CANDIDATE_PAIRS: Final = 100_000
# The IoU at or above which two regions are considered the same region.
MIN_MATCH_IOU: Final = 0.3
# Coordinates closer than this are the same vertex.
_COORDINATE_TOLERANCE: Final = 1e-6


@dataclass(frozen=True, slots=True)
class _Correspondence:
    """A base-to-target pairing, however it was found."""

    pairs: list[tuple[int, int]]
    """`(base_index, target_index)` for regions present in both."""
    deleted: list[tuple[int, str | None, int | None]]
    """`(base_index, reason, merged_into)` for base regions with no target."""
    added: list[int]
    """Target indices no base region maps to."""


def _displayed_text(region: TextRegion) -> str | None:
    """The text a reader sees: the reading when there is one, else the detector's."""
    if isinstance(region, TiffRecognizedRegion) and region.reading is not None:
        return region.reading.text
    return region.text


def _reading_text(region: TextRegion) -> str | None:
    if isinstance(region, TiffRecognizedRegion) and region.reading is not None:
        return region.reading.text
    return None


def _geometry_changed(base: PixelPolygon, target: PixelPolygon) -> bool:
    if len(base) != len(target):
        return True
    for (bx, by), (tx, ty) in zip(base, target, strict=True):
        if abs(bx - tx) > _COORDINATE_TOLERANCE or abs(by - ty) > _COORDINATE_TOLERANCE:
            return True
    return False


def _classify(
    base_regions: list[TextRegion],
    target_regions: list[TextRegion],
    correspondence: _Correspondence,
    *,
    base_artifact_id: UUID,
    target_artifact_id: UUID,
    base_artifact_type: str,
    target_artifact_type: str,
    method: Literal["patch_metadata", "matched"],
) -> TiffRegionDiffResponse:
    """Turn a correspondence into the diff response, enforcing the invariants."""
    added: list[DiffAddedRegion] = []
    deleted: list[DiffDeletedRegion] = []
    modified: list[DiffModifiedRegion] = []
    unchanged = 0

    for base_index, target_index in correspondence.pairs:
        base_region = base_regions[base_index]
        target_region = target_regions[target_index]
        geometry_changed = _geometry_changed(base_region.polygon, target_region.polygon)
        text_changed = _displayed_text(base_region) != _displayed_text(target_region)
        if not geometry_changed and not text_changed:
            unchanged += 1
            continue
        modified.append(
            DiffModifiedRegion(
                base_index=base_index,
                target_index=target_index,
                geometry_changed=geometry_changed,
                text_changed=text_changed,
                base_polygon=base_region.polygon,
                target_polygon=target_region.polygon,
                base_text=base_region.text,
                target_text=target_region.text,
                base_reading_text=_reading_text(base_region),
                target_reading_text=_reading_text(target_region),
            )
        )

    for base_index, reason, merged_into in correspondence.deleted:
        base_region = base_regions[base_index]
        deleted.append(
            DiffDeletedRegion(
                index=base_index,
                polygon=base_region.polygon,
                text=base_region.text,
                reading_text=_reading_text(base_region),
                reason=reason,
                merged_into=merged_into,
            )
        )

    for target_index in correspondence.added:
        target_region = target_regions[target_index]
        added.append(
            DiffAddedRegion(
                index=target_index,
                polygon=target_region.polygon,
                text=target_region.text,
                reading_text=_reading_text(target_region),
            )
        )

    added.sort(key=lambda region: region.index)
    deleted.sort(key=lambda region: region.index)
    modified.sort(key=lambda region: region.target_index)

    base_total = len(base_regions)
    target_total = len(target_regions)
    summary = TiffRegionDiffSummary(
        added=len(added),
        deleted=len(deleted),
        modified=len(modified),
        unchanged=unchanged,
        base_total=base_total,
        target_total=target_total,
    )
    # The invariants must hold by construction; assert them so a bug here is
    # loud rather than silently shipping a wrong summary.
    assert base_total == unchanged + len(modified) + len(deleted)
    assert target_total == unchanged + len(modified) + len(added)

    return TiffRegionDiffResponse(
        base_artifact_id=base_artifact_id,
        target_artifact_id=target_artifact_id,
        base_artifact_type=base_artifact_type,
        target_artifact_type=target_artifact_type,
        method=method,
        summary=summary,
        added=added,
        deleted=deleted,
        modified=modified,
    )


def compute_region_diff(
    base_payload: RegionPayload,
    target_payload: RegionPayload,
    *,
    base_artifact_id: UUID,
    target_artifact_id: UUID,
    base_artifact_type: str,
    target_artifact_type: str,
    target_metadata: JsonObject,
) -> TiffRegionDiffResponse:
    """Diff two region payloads, preferring stored patch metadata when it fits."""
    base_regions = list(base_payload.regions)
    target_regions = list(target_payload.regions)

    correspondence = _patch_metadata_correspondence(
        base_regions, target_regions, target_metadata, base_artifact_id=base_artifact_id
    )
    if correspondence is not None:
        return _classify(
            base_regions,
            target_regions,
            correspondence,
            base_artifact_id=base_artifact_id,
            target_artifact_id=target_artifact_id,
            base_artifact_type=base_artifact_type,
            target_artifact_type=target_artifact_type,
            method="patch_metadata",
        )

    correspondence = _matched_correspondence(base_regions, target_regions)
    return _classify(
        base_regions,
        target_regions,
        correspondence,
        base_artifact_id=base_artifact_id,
        target_artifact_id=target_artifact_id,
        base_artifact_type=base_artifact_type,
        target_artifact_type=target_artifact_type,
        method="matched",
    )


def _patch_metadata_correspondence(
    base_regions: list[TextRegion],
    target_regions: list[TextRegion],
    target_metadata: JsonObject,
    *,
    base_artifact_id: UUID,
) -> _Correspondence | None:
    """The correspondence stored in ``region_patch`` metadata, or None to fall back.

    Returns None whenever the metadata is absent, names a different base, or is
    malformed in any way — the caller then runs the deterministic matcher.
    """
    patch_raw = target_metadata.get("region_patch")
    if not isinstance(patch_raw, dict):
        return None
    patch = cast(dict[str, object], patch_raw)
    if patch.get("base_artifact_id") != str(base_artifact_id):
        return None

    base_total = len(base_regions)
    target_total = len(target_regions)
    delete_reasons = _string_dict(patch.get("delete_reasons"))

    index_map = patch.get("index_map")
    if index_map is not None:
        return _correspondence_from_index_map(
            index_map,
            base_total=base_total,
            target_total=target_total,
            delete_reasons=delete_reasons,
        )

    # Older artifacts carry no index_map. Without merges the surviving base
    # regions and the non-added target regions pair up in ascending order.
    op_counts_raw = patch.get("op_counts")
    if not isinstance(op_counts_raw, dict):
        return None
    op_counts = cast(dict[str, object], op_counts_raw)
    merge_count = op_counts.get("merge", 0)
    if (
        not isinstance(merge_count, int)
        or isinstance(merge_count, bool)
        or merge_count != 0
    ):
        return None
    return _correspondence_from_index_lists(
        patch,
        base_total=base_total,
        target_total=target_total,
        delete_reasons=delete_reasons,
    )


def _string_dict(value: object) -> dict[str, str]:
    """Narrow an untyped JSON object to ``dict[str, str]``, dropping bad entries."""
    if not isinstance(value, dict):
        return {}
    result: dict[str, str] = {}
    for key, item in cast(dict[object, object], value).items():
        if isinstance(key, str) and isinstance(item, str):
            result[key] = item
    return result


def _int_list(value: object) -> list[int] | None:
    """Narrow an untyped JSON value to a list of ints, or None if malformed."""
    if not isinstance(value, list):
        return None
    result: list[int] = []
    for entry in cast(list[object], value):
        if isinstance(entry, bool) or not isinstance(entry, int):
            return None
        result.append(entry)
    return result


def _correspondence_from_index_map(
    index_map: object,
    *,
    base_total: int,
    target_total: int,
    delete_reasons: dict[str, str],
) -> _Correspondence | None:
    entries = _int_list_or_none(index_map)
    if entries is None or len(entries) != base_total:
        return None
    for entry in entries:
        if entry is not None and not 0 <= entry < target_total:
            return None

    # Group base indices by where they went. A target index claimed by several
    # base indices is a merge: the lowest base index pairs with it, the rest are
    # deleted into it.
    by_target: dict[int, list[int]] = {}
    deleted: list[tuple[int, str | None, int | None]] = []
    for base_index, entry in enumerate(entries):
        if entry is None:
            deleted.append((base_index, delete_reasons.get(str(base_index)), None))
            continue
        by_target.setdefault(entry, []).append(base_index)

    pairs: list[tuple[int, int]] = []
    for target_index, base_indices in by_target.items():
        base_indices.sort()
        pairs.append((base_indices[0], target_index))
        for merged_base_index in base_indices[1:]:
            deleted.append(
                (
                    merged_base_index,
                    delete_reasons.get(str(merged_base_index)),
                    target_index,
                )
            )

    claimed_targets = set(by_target.keys())
    added = [j for j in range(target_total) if j not in claimed_targets]
    return _Correspondence(pairs=pairs, deleted=deleted, added=added)


def _int_list_or_none(value: object) -> list[int | None] | None:
    """Narrow to a list of ``int | None``, rejecting bools and non-ints."""
    if not isinstance(value, list):
        return None
    result: list[int | None] = []
    for entry in cast(list[object], value):
        if entry is None:
            result.append(None)
        elif isinstance(entry, bool) or not isinstance(entry, int):
            return None
        else:
            result.append(entry)
    return result


def _correspondence_from_index_lists(
    patch: dict[str, object],
    *,
    base_total: int,
    target_total: int,
    delete_reasons: dict[str, str],
) -> _Correspondence | None:
    """Rebuild the correspondence from deleted/added index lists (no merges)."""
    deleted_entries = _int_list(patch.get("deleted_base_indices"))
    added_entries = _int_list(patch.get("added_indices"))
    if deleted_entries is None or added_entries is None:
        return None

    deleted_set: set[int] = set()
    for entry in deleted_entries:
        if not 0 <= entry < base_total:
            return None
        deleted_set.add(entry)

    added_set: set[int] = set()
    for entry in added_entries:
        if not 0 <= entry < target_total:
            return None
        added_set.add(entry)

    surviving_base = [i for i in range(base_total) if i not in deleted_set]
    surviving_target = [j for j in range(target_total) if j not in added_set]
    if len(surviving_base) != len(surviving_target):
        return None

    pairs = list(zip(surviving_base, surviving_target, strict=True))
    deleted: list[tuple[int, str | None, int | None]] = [
        (i, delete_reasons.get(str(i)), None) for i in sorted(deleted_set)
    ]
    added = sorted(added_set)
    return _Correspondence(pairs=pairs, deleted=deleted, added=added)


def _matched_correspondence(
    base_regions: list[TextRegion], target_regions: list[TextRegion]
) -> _Correspondence:
    """Pair regions by exact polygon+text, then exact polygon, then bbox IoU."""
    base_total = len(base_regions)
    target_total = len(target_regions)
    paired_base: set[int] = set()
    paired_target: set[int] = set()
    pairs: list[tuple[int, int]] = []

    # Step 1a: exact (polygon, displayed_text) matches, preserving order for
    # duplicates by consuming each key's index list in order.
    by_polygon_and_text: dict[tuple[tuple[Point, ...], str | None], list[int]] = {}
    for target_index, region in enumerate(target_regions):
        key = (_polygon_key(region.polygon), _displayed_text(region))
        by_polygon_and_text.setdefault(key, []).append(target_index)
    for base_index, region in enumerate(base_regions):
        key = (_polygon_key(region.polygon), _displayed_text(region))
        candidates = by_polygon_and_text.get(key)
        if not candidates:
            continue
        target_index = candidates.pop(0)
        paired_base.add(base_index)
        paired_target.add(target_index)
        pairs.append((base_index, target_index))

    # Step 1b: exact polygon matches among the rest (text may differ).
    by_polygon: dict[tuple[Point, ...], list[int]] = {}
    for target_index, region in enumerate(target_regions):
        if target_index in paired_target:
            continue
        by_polygon.setdefault(_polygon_key(region.polygon), []).append(target_index)
    for base_index, region in enumerate(base_regions):
        if base_index in paired_base:
            continue
        candidates = by_polygon.get(_polygon_key(region.polygon))
        if not candidates:
            continue
        target_index = candidates.pop(0)
        paired_base.add(base_index)
        paired_target.add(target_index)
        pairs.append((base_index, target_index))

    # Step 2: sweep-line over bboxes for the remaining unpaired regions.
    unpaired_base = [i for i in range(base_total) if i not in paired_base]
    unpaired_target = [j for j in range(target_total) if j not in paired_target]
    candidates = _overlapping_candidates(
        base_regions, target_regions, unpaired_base, unpaired_target
    )

    # Step 3+4: IoU per candidate pair, then greedy one-to-one matching.
    scored: list[tuple[float, bool, int, int]] = []
    for base_index, target_index in candidates:
        iou = _polygon_iou(
            base_regions[base_index].polygon, target_regions[target_index].polygon
        )
        if iou < MIN_MATCH_IOU:
            continue
        text_differs = _displayed_text(base_regions[base_index]) != _displayed_text(
            target_regions[target_index]
        )
        scored.append((iou, text_differs, base_index, target_index))
    scored.sort(key=lambda item: (-item[0], item[1], item[2], item[3]))

    for _, _, base_index, target_index in scored:
        if base_index in paired_base or target_index in paired_target:
            continue
        paired_base.add(base_index)
        paired_target.add(target_index)
        pairs.append((base_index, target_index))

    # Step 5: whatever is left is added or deleted.
    deleted: list[tuple[int, str | None, int | None]] = [
        (i, None, None) for i in range(base_total) if i not in paired_base
    ]
    added = [j for j in range(target_total) if j not in paired_target]
    return _Correspondence(pairs=pairs, deleted=deleted, added=added)


def _polygon_key(polygon: PixelPolygon) -> tuple[Point, ...]:
    """A hashable, order-sensitive key for exact polygon comparison."""
    return tuple((float(x), float(y)) for x, y in polygon)


def _overlapping_candidates(
    base_regions: list[TextRegion],
    target_regions: list[TextRegion],
    unpaired_base: list[int],
    unpaired_target: list[int],
) -> list[tuple[int, int]]:
    """All (base, target) index pairs whose bboxes overlap, via a sweep line."""
    base_boxes = sorted(
        (polygon_bbox(base_regions[i].polygon), i) for i in unpaired_base
    )
    target_boxes = sorted(
        (polygon_bbox(target_regions[j].polygon), j) for j in unpaired_target
    )
    candidates: list[tuple[int, int]] = []
    for (b_min_x, b_min_y, b_max_x, b_max_y), base_index in base_boxes:
        for (t_min_x, t_min_y, t_max_x, t_max_y), target_index in target_boxes:
            if t_min_x > b_max_x:
                break
            if t_max_x < b_min_x:
                continue
            if t_min_y > b_max_y or t_max_y < b_min_y:
                continue
            candidates.append((base_index, target_index))
            if len(candidates) > MAX_CANDIDATE_PAIRS:
                raise RegionLimitExceededError(
                    f"Region matching needs more than {MAX_CANDIDATE_PAIRS} "
                    "overlap checks; diff smaller region sets or patch from the "
                    "base so the stored index map can be used"
                )
    return candidates


def _polygon_iou(base: PixelPolygon, target: PixelPolygon) -> float:
    """Intersection over union of the convex hulls of two polygons."""
    hull_a = convex_hull([(float(x), float(y)) for x, y in base])
    hull_b = convex_hull([(float(x), float(y)) for x, y in target])
    if len(hull_a) < 3 or len(hull_b) < 3:
        return 0.0
    intersection = _convex_clip(hull_a, hull_b)
    if len(intersection) < 3:
        return 0.0
    inter_area = polygon_area(intersection)
    if inter_area <= 0.0:
        return 0.0
    union = polygon_area(hull_a) + polygon_area(hull_b) - inter_area
    if union <= 0.0:
        return 0.0
    return inter_area / union


def _convex_clip(subject: list[Point], clip: list[Point]) -> list[Point]:
    """Sutherland-Hodgman: clip ``subject`` against the CCW convex ``clip``."""
    output: list[Point] = list(subject)
    for i in range(len(clip)):
        edge_start = clip[i]
        edge_end = clip[(i + 1) % len(clip)]
        input_list = output
        output = []
        if not input_list:
            break
        for j in range(len(input_list)):
            current = input_list[j]
            previous = input_list[j - 1]
            current_inside = _cross(edge_start, edge_end, current) >= 0.0
            previous_inside = _cross(edge_start, edge_end, previous) >= 0.0
            if current_inside:
                if not previous_inside:
                    output.append(
                        _line_intersection(previous, current, edge_start, edge_end)
                    )
                output.append(current)
            elif previous_inside:
                output.append(
                    _line_intersection(previous, current, edge_start, edge_end)
                )
    return output


def _cross(origin: Point, a: Point, b: Point) -> float:
    return (a[0] - origin[0]) * (b[1] - origin[1]) - (a[1] - origin[1]) * (
        b[0] - origin[0]
    )


def _line_intersection(p1: Point, p2: Point, p3: Point, p4: Point) -> Point:
    """The point where line p1-p2 crosses line p3-p4."""
    x1, y1 = p1
    x2, y2 = p2
    x3, y3 = p3
    x4, y4 = p4
    denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4)
    if abs(denom) < 1e-12:
        return p2
    det1 = x1 * y2 - y1 * x2
    det2 = x3 * y4 - y3 * x4
    return (
        (det1 * (x3 - x4) - (x1 - x2) * det2) / denom,
        (det1 * (y3 - y4) - (y1 - y2) * det2) / denom,
    )


__all__ = ["MAX_CANDIDATE_PAIRS", "compute_region_diff"]
