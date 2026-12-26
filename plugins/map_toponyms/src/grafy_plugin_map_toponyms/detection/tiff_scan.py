"""Plan native TIFF reads and reconcile detections in source-page pixels."""

import asyncio
from collections.abc import Sequence
from dataclasses import dataclass
from io import BytesIO
from math import ceil, floor
from typing import cast

from grafy_core.contracts.ocr import (
    ServiceCacheIdentity,
    TextBoxDetector,
    TextRegion,
    TiffPage,
)
from grafy_core.nodes.context import NodeExecutionContext, UserFacingNodeError
from grafy_core.providers.cache import CacheSpec, ProviderCache
from grafy_core.raster.polygons import (
    polygon_exterior,
    polygon_overlap,
    sanitize_polygon,
    valid_centerline,
)
from PIL import Image
from pydantic import JsonValue, TypeAdapter
from shapely import Polygon, STRtree

from grafy_plugin_map_toponyms.detection.window_types import (
    MAX_READS,
    READ_EDGE,
    DetectorGrid,
    Window,
)
from grafy_plugin_map_toponyms.progress import cached_progress

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
_MAX_REPAIRS = 32
_PARALLEL_READS = 16
_EDGE_TOLERANCE = 4
_CACHE_TTL_SECONDS = 30 * 24 * 60 * 60
_PNG_VERSION = "window-png@1"
_REGION_CODEC: TypeAdapter[list[TextRegion]] = TypeAdapter(list[TextRegion])


def _plan(
    area: Window, page: TiffPage, single: bool, grid: DetectorGrid
) -> list[Window]:
    if area.right > page.width or area.bottom > page.height:
        raise UserFacingNodeError("The selection extends beyond the TIFF page")
    if single:
        if area.width * area.height > READ_EDGE**2:
            raise UserFacingNodeError(
                "Single crop supports at most 1,000,000 pixels. Choose Automatic to scan this area."
            )
        return [area]

    # Tiles start on the page grid. A selection that moves inside the same tiles
    # keeps the same windows, so the cache key does not move with the pointer.
    step = grid.step
    first_col = (area.col // step) * step
    first_row = (area.row // step) * step
    cols = ceil((area.right - first_col) / step)
    rows = ceil((area.bottom - first_row) / step)
    if cols * rows > MAX_READS:
        raise UserFacingNodeError(
            f"This scan requires more than {MAX_READS} reads. Select a smaller area, increase the window size or reduce the margin."
        )
    windows = [
        Window(
            col,
            row,
            min(step, page.width - col),
            min(step, page.height - row),
        ).with_context(page, grid.margin)
        for row in range(first_row, area.bottom, step)
        for col in range(first_col, area.right, step)
    ]
    # Near page edges multiple cores can expand to the same clipped window.
    return list(dict.fromkeys(windows))


def _detector_spec(
    ttl_seconds: int, deployment: str, revision: str
) -> CacheSpec[list[TextRegion]]:
    return CacheSpec(
        operation="ocr.box_detector.detect_window",
        deployment=deployment,
        revision=revision,
        schema_version=1,
        codec=_REGION_CODEC,
        ttl_seconds=ttl_seconds,
    )


def _detector_request(
    page: TiffPage, window: Window, identity: ServiceCacheIdentity, grid: DetectorGrid
) -> JsonValue:
    return cast(
        JsonValue,
        {
            "source_sha256": page.source_sha256,
            "page": page.page,
            "window": [window.col, window.row, window.width, window.height],
            "png": _PNG_VERSION,
            "detect": {"core_edge": grid.step, "context": grid.margin},
            "options": identity.options_payload(),
        },
    )


def _is_fully_transparent(png: bytes) -> bool:
    """True when a valid PNG carries an alpha channel whose pixels are all zero."""
    if not png.startswith(_PNG_SIGNATURE):
        return False
    try:
        with Image.open(BytesIO(png)) as image:
            if "A" not in image.getbands():
                return False
            extrema = image.getchannel("A").getextrema()
            _, maximum = cast(tuple[int, int], extrema)
            return maximum == 0
    except OSError:
        return False


async def _detect(
    context: NodeExecutionContext,
    page: TiffPage,
    detector: TextBoxDetector,
    window: Window,
    *,
    grid: DetectorGrid,
    cache: ProviderCache | None,
    cache_ttl_seconds: int,
    hits: list[bool],
) -> list[TextRegion]:
    if page.window_is_empty is not None and page.window_is_empty(
        col=window.col,
        row=window.row,
        width=window.width,
        height=window.height,
    ):
        return []

    async def compute() -> list[TextRegion]:
        png = await page.read(
            col=window.col, row=window.row, width=window.width, height=window.height
        )
        if _is_fully_transparent(png):
            return []
        try:
            return await detector.detect(png, width=window.width, height=window.height)
        except UserFacingNodeError as exc:
            raise UserFacingNodeError(
                f"TIFF window at ({window.col}, {window.row}): {exc}"
            ) from exc

    identity = detector.cache_identity()
    if cache is None or identity.revision is None:
        local_regions = await compute()
    else:
        local_regions, hit = await cache.get_or_compute(
            context.workspace_id,
            _detector_spec(cache_ttl_seconds, identity.deployment, identity.revision),
            _detector_request(page, window, identity, grid),
            compute,
        )
        hits.append(hit)

    regions: list[TextRegion] = []
    for region in local_regions:
        if any(x > window.width or y > window.height for x, y in region.polygon):
            raise UserFacingNodeError(
                "Text detector returned a polygon outside the window"
            )
        if region.centerline and any(
            x > window.width or y > window.height for x, y in region.centerline
        ):
            raise UserFacingNodeError(
                "Text detector returned a centerline outside the window"
            )
        shifted_centerline = (
            [(x + window.col, y + window.row) for x, y in region.centerline]
            if region.centerline is not None
            and valid_centerline(Polygon(region.polygon), region.centerline)
            else None
        )
        regions.append(
            TextRegion(
                polygon=[(x + window.col, y + window.row) for x, y in region.polygon],
                centerline=shifted_centerline,
                text=region.text,
                score=region.score,
            )
        )
    return regions


async def _detect_many(
    context: NodeExecutionContext,
    page: TiffPage,
    detector: TextBoxDetector,
    windows: Sequence[Window],
    message: str,
    *,
    grid: DetectorGrid,
    cache: ProviderCache | None,
    cache_ttl_seconds: int,
    hits: list[bool],
) -> dict[Window, list[TextRegion]]:
    if not windows:
        return {}
    remaining = iter(windows)
    results: dict[Window, list[TextRegion]] = {}
    await context.progress(message, current=0, total=len(windows))

    async def worker() -> None:
        for window in remaining:
            results[window] = await _detect(
                context,
                page,
                detector,
                window,
                grid=grid,
                cache=cache,
                cache_ttl_seconds=cache_ttl_seconds,
                hits=hits,
            )
            await context.progress(
                cached_progress(message, hits),
                current=len(results),
                total=len(windows),
            )

    # Larger detector windows fan out into several 1 MP tiler reads each.
    strips = ceil(max(w.width * w.height for w in windows) / READ_EDGE**2)
    workers = min(len(windows), max(1, _PARALLEL_READS // strips))
    tasks = [asyncio.create_task(worker()) for _ in range(workers)]
    try:
        await asyncio.gather(*tasks)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    # Completion order must not decide ties between two identical predictions.
    return {window: results[window] for window in windows}


@dataclass(frozen=True, slots=True)
class _Candidate:
    region: TextRegion
    window: Window
    polygon: Polygon
    center: tuple[float, float]
    clearance: float

    @property
    def clipped(self) -> bool:
        return self.clearance <= _EDGE_TOLERANCE


def _candidates(
    page: TiffPage, detections: dict[Window, list[TextRegion]]
) -> list[_Candidate]:
    candidates: list[_Candidate] = []
    for window, regions in detections.items():
        for region in regions:
            raw = Polygon(region.polygon)
            if raw.is_valid and raw.area > 0.0:
                shape = raw
                clean_region = region
            else:
                repaired = sanitize_polygon(region.polygon)
                if repaired is None:
                    continue
                shape = repaired
                clean_region = region.model_copy(
                    update={"polygon": polygon_exterior(repaired), "centerline": None}
                )
            left, top, right, bottom = shape.bounds
            # Actual page edges cannot be repaired by another read.
            clearance = min(
                left - window.col if window.col else float("inf"),
                top - window.row if window.row else float("inf"),
                window.right - right if window.right < page.width else float("inf"),
                window.bottom - bottom if window.bottom < page.height else float("inf"),
            )
            candidates.append(
                _Candidate(
                    clean_region,
                    window,
                    shape,
                    ((left + right) / 2, (top + bottom) / 2),
                    clearance,
                )
            )
    return candidates


def _deduplicate(candidates: list[_Candidate]) -> list[_Candidate]:
    ranked = sorted(
        candidates,
        key=lambda item: (
            item.clipped,
            -item.clearance,
            -(item.region.score if item.region.score is not None else -1),
            -item.polygon.area,
        ),
    )
    tree = STRtree([item.polygon for item in ranked])
    suppressed: set[int] = set()
    kept: list[_Candidate] = []
    for index, item in enumerate(ranked):
        if index in suppressed:
            continue
        kept.append(item)
        for hit in tree.query(item.polygon):
            other_index = int(hit)
            if other_index <= index or other_index in suppressed:
                continue
            other = ranked[other_index]
            if item.window == other.window:
                continue
            iou, _, other_cov = polygon_overlap(item.polygon, other.polygon)
            # A seam fragment can be mostly contained while having very low IoU.
            if iou >= 0.65 or (other.clipped and not item.clipped and other_cov >= 0.8):
                suppressed.add(other_index)
    return kept


def _repair_windows(
    page: TiffPage,
    area: Window,
    candidates: list[_Candidate],
    seen: set[Window],
    grid: DetectorGrid,
) -> list[Window]:
    repairs: list[Window] = []
    for candidate in candidates:
        x, y = candidate.center
        if not candidate.clipped or not area.contains(x, y):
            continue
        # Snap nearby fragments to the same repair read to avoid repeating work.
        step = max(1, grid.margin // 2)
        width = min(page.width, grid.size)
        height = min(page.height, grid.size)
        col = min(max(0, floor(x / step) * step - width // 2), page.width - width)
        row = min(max(0, floor(y / step) * step - height // 2), page.height - height)
        window = Window(col, row, width, height)
        if window in seen:
            continue
        seen.add(window)
        repairs.append(window)
        if len(repairs) == _MAX_REPAIRS:
            break
    return repairs


async def detect_area(
    context: NodeExecutionContext,
    page: TiffPage,
    detector: TextBoxDetector,
    area: Window,
    *,
    single: bool,
    grid: DetectorGrid = DetectorGrid(),
    cache: ProviderCache | None = None,
    cache_ttl_seconds: int = _CACHE_TTL_SECONDS,
) -> list[TextRegion]:
    hits: list[bool] = []
    if single:
        grid = DetectorGrid()
    windows = _plan(area, page, single, grid)
    detections = await _detect_many(
        context,
        page,
        detector,
        windows,
        "Detecting text in TIFF windows",
        grid=grid,
        cache=cache,
        cache_ttl_seconds=cache_ttl_seconds,
        hits=hits,
    )
    context.output_metadata["tiff_reads"] = len(windows)
    if single:
        context.output_metadata["tiff_cache_hits"] = sum(hits)
        return detections[area]

    candidates = _candidates(page, detections)
    merged = _deduplicate(candidates)
    repairs = _repair_windows(page, area, merged, set(windows), grid)
    if repairs:
        retry = await _detect_many(
            context,
            page,
            detector,
            repairs,
            "Checking labels at window edges",
            grid=grid,
            cache=cache,
            cache_ttl_seconds=cache_ttl_seconds,
            hits=hits,
        )
        merged = _deduplicate([*candidates, *_candidates(page, retry)])

    selected = [item for item in merged if area.contains(*item.center)]
    context.output_metadata["tiff_cache_hits"] = sum(hits)
    context.output_metadata["tiff_seam_reads"] = len(repairs)
    context.output_metadata["tiff_edge_candidates"] = sum(
        item.clipped for item in selected
    )
    return [
        item.region for item in sorted(selected, key=lambda item: item.center[::-1])
    ]
