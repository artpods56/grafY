"""TIFF text regions: inspect them on the page, and patch them into a new artifact.

These tools are thin calls through ``grafy_client`` into the region routes
(``/v1/workspaces/{ws}/artifacts/{id}/regions/{inspect,patch}``), so the
``VIEW_ARTIFACTS`` / ``EDIT_PROJECT`` capability checks, the PAT scope intersection
and the Workspace scoping all live in the route (ADR 0023). The picture travels as
MCP image content; its description travels as JSON text and structured content.
Base64 never appears in either.

Coordinates are native page pixels: zero-based from the top-left, x right, y down.
A region crop holds at most 1,000,000 source pixels (``MAX_REGION_PIXELS``, for
example 1000 x 1000); the returned picture is at most 1024 pixels on its longer
side (``max_edge``). Grid ticks are drawn inside the image at
``x = crop.x + u / scale`` for picture pixel ``u``.

Region indices are immutable base indices ``0..N-1`` against the ``artifact_id``
passed to the call. A patch stores a new artifact whose indices may differ (the
receipt's ``index_map`` says where each base region went), so chain subsequent
patches on the returned ``artifact_id``, not the old one.
"""

import json
from typing import Annotated, Any, Final, Literal
from uuid import UUID

from fastmcp.tools import ToolResult
from fastmcp.utilities.types import Image
from grafy_client import wire
from mcp.types import TextContent
from pydantic import Field

from grafy_api.adapters.mcp.context import EDIT, READ, dump, grafy, tool

_MAX_EDGE_DESCRIPTION: Final = (
    "Longest side of the returned picture in pixels; it is shrunk to fit and "
    "never enlarged"
)

type MaxEdge = Annotated[int, Field(ge=256, le=1024, description=_MAX_EDGE_DESCRIPTION)]
# The wire models type the arguments, so the published schema lists every op, and a
# malformed one is refused with its location instead of failing inside the tool.
type RegionPatchOp = Annotated[
    wire.DeleteRegionOp
    | wire.SetRegionTextOp
    | wire.AdjustRegionBoxOp
    | wire.SetRegionPolygonOp
    | wire.MergeRegionsOp
    | wire.SplitRegionOp
    | wire.AddRegionOp,
    Field(discriminator="op"),
]
type ShowLabels = Annotated[
    Literal["index", "index_and_text", "none"],
    Field(
        description="What to draw on each region: its index, index and text, or nothing"
    ),
]


def _inspection_result(png: bytes, inspection: wire.TiffRegionInspection) -> ToolResult:
    """Picture plus description; base64 stays out of text and structured content."""
    meta = inspection.model_dump(mode="json")
    return ToolResult(
        content=[
            Image(data=png, format="png").to_image_content(),
            TextContent(type="text", text=json.dumps(meta)),
        ],
        structured_content=meta,
    )


async def inspect_tiff_regions(
    artifact_id: UUID,
    x: Annotated[
        int | None, Field(ge=0, description="Left edge, native page pixels")
    ] = None,
    y: Annotated[
        int | None, Field(ge=0, description="Top edge, native page pixels")
    ] = None,
    width: Annotated[
        int | None, Field(ge=1, description="Width, native page pixels")
    ] = None,
    height: Annotated[
        int | None, Field(ge=1, description="Height, native page pixels")
    ] = None,
    focus_region_indices: Annotated[
        list[Annotated[int, Field(ge=0)]] | None,
        Field(
            min_length=1,
            max_length=20,
            description="Zoom to these region indices plus focus_padding_px; "
            "mutually exclusive with x/y/width/height",
        ),
    ] = None,
    focus_padding_px: Annotated[
        int,
        Field(ge=16, le=512, description="Padding around focused regions, page pixels"),
    ] = 120,
    max_edge: MaxEdge = 1024,
    show_grid: Annotated[
        bool, Field(description="Draw a pixel grid with native-coordinate ticks")
    ] = True,
    grid_step_px: Annotated[
        int | None,
        Field(ge=25, le=500, description="Grid spacing in native page pixels"),
    ] = None,
    show_labels: ShowLabels = "index",
    use_preprocessed_raster: Annotated[
        bool,
        Field(
            description="Draw on the artifact's preprocessed raster instead of the source"
        ),
    ] = False,
    highlight_indices: Annotated[
        list[Annotated[int, Field(ge=0)]],
        Field(max_length=50, description="Region indices to highlight in the picture"),
    ] = [],
) -> ToolResult:
    """See a TIFF page's text regions drawn on a native-pixel grid, with suggested tiles.

    The artifact must be an ``ocr.tiff_text_regions`` or ``ocr.tiff_recognized_text``
    result. Coordinates are native page pixels (origin top-left, x right, y down).
    Pass ``x``, ``y``, ``width``, ``height`` together for an exact rectangle (at
    most 1,000,000 pixels, for example 1000 x 1000), or ``focus_region_indices``
    to zoom to specific regions, or neither for the artifact's whole window.

    Returns the PNG and its description. ``visible_regions`` lists each region's
    base ``index``, ``bbox``, ``polygon``, detector ``text``/``score`` and
    ``reading_text``/``reading_confidence``/``reading_model``. ``suggested_tiles``
    are 1000x1000-ish windows over the artifact's window that hold regions, for
    systematic inspection; at most 64, with ``tiles_truncated`` set when more exist.
    ``crop.scale`` maps picture pixels back to page pixels: page x = crop.x + u /
    scale. Use the indices with ``patch_tiff_regions``.

    ``detail`` is ``"native"`` when the picture was read from the page's own pixels
    (possibly shrunk to ``max_edge``). It is ``"overview"`` when the rectangle is
    over 1,000,000 pixels and was cut from the page overview, usually enlarged: do
    not read text from it, ask for a smaller rectangle. An explicit rectangle that
    large is refused, so this happens with ``focus_region_indices`` or the whole
    window.
    """
    request = wire.InspectTiffRegionsRequest(
        x=x,
        y=y,
        width=width,
        height=height,
        focus_region_indices=focus_region_indices,
        focus_padding_px=focus_padding_px,
        max_edge=max_edge,
        show_grid=show_grid,
        grid_step_px=grid_step_px,
        show_labels=show_labels,
        use_preprocessed_raster=use_preprocessed_raster,
        highlight_indices=highlight_indices,
    )
    async with grafy() as (client, workspace_id):
        result = await client.artifacts.inspect_tiff_regions(
            workspace_id, artifact_id, request
        )
    return _inspection_result(result.png, result.inspection)


async def patch_tiff_regions(
    artifact_id: UUID,
    ops: Annotated[
        list[RegionPatchOp],
        Field(
            min_length=1,
            max_length=100,
            description="Region edits, each with an 'op' discriminator; see the "
            "tool description for every op shape",
        ),
    ],
    expected_content_hash: Annotated[
        str | None,
        Field(description="Fail with 409 unless the artifact's content hash matches"),
    ] = None,
    note: Annotated[
        str | None,
        Field(max_length=1000, description="Provenance note stored with the patch"),
    ] = None,
    title: Annotated[
        str | None, Field(max_length=255, description="Title for the new artifact")
    ] = None,
    preview_crop: Annotated[
        wire.InspectTiffRegionsRequest | None,
        Field(
            description="The arguments of inspect_tiff_regions without artifact_id; "
            "when set, the patched artifact is rendered and returned as a picture. "
            "Region indices in it address the patched artifact"
        ),
    ] = None,
) -> ToolResult:
    """Apply a batch of region edits and store the result as a new immutable artifact.

    The base artifact is never modified. Indices in ``ops`` are base indices
    ``0..N-1`` against ``artifact_id`` as ``inspect_tiff_regions`` returned them.
    The receipt's ``index_map[i]`` says where base region ``i`` went in the new
    artifact (null when deleted); chain further patches on the receipt's
    ``artifact_id``, since indices shift. Call ``save_artifact_to_library`` on
    the returned ``artifact_id`` to promote a curated result into the Workspace
    Library.

    Each op is an object with an ``op`` discriminator:

    - ``{"op": "delete", "index": int, "reason": str | None}`` removes a region.
    - ``{"op": "set_text", "index": int, "text": str | null}`` replaces the
      reading text; ``text: null`` clears ``text``/``score`` on a
      ``TiffTextRegions`` region, or sets ``reading`` to null on a
      ``TiffRecognizedText`` region while keeping the detector ``text``.
    - ``{"op": "adjust", "index": int, "dx": float, "dy": float,
      "expand_left": float, "expand_right": float, "expand_top": float,
      "expand_bottom": float, "rotate_deg": float}`` moves, resizes and rotates
      relative to the region's own reading (OBB) axis. Left/right follow the
      reading direction; for vertical text taller than wide, the major axis
      points downward.
    - ``{"op": "set_polygon", "index": int, "polygon": [[x, y], ...]}`` replaces
      the outline with a pixel polygon (at least 3 points).
    - ``{"op": "merge", "indices": [int, ...], "text": str | null}`` combines 2-8
      regions into one.
    - ``{"op": "split", "index": int, "axis": "major" | "minor", "ratio": float,
      "texts": [str | null, str | null] | null}`` cuts a region in two. The
      region's text is dropped: both pieces are empty unless ``texts`` is given.
    - ``{"op": "add", "polygon": [[x, y], ...] | null, "box": [x1, y1, x2, y2] |
      null, "angle_deg": float, "text": str | null}`` adds a region from exactly
      one of ``polygon`` or ``box``; ``angle_deg`` rotates a box clockwise about
      its center.

    Pass ``expected_content_hash`` (from a prior inspection) to avoid patching a
    stale base. Pass ``preview_crop`` (same shape as ``inspect_tiff_regions``
    arguments) to close the visual loop: the committed artifact is rendered and
    returned as a picture. Indices in ``preview_crop`` (``focus_region_indices``,
    ``highlight_indices``) address the **patched** artifact, not the base, so
    account for deletions, merges, splits and adds. ``preview.detail`` is
    ``"native"`` or ``"overview"``, as in ``inspect_tiff_regions``. If rendering
    fails or takes too long after the commit, the result carries ``receipt`` plus
    ``preview_error`` and no picture; the artifact is not duplicated.
    """
    request = wire.PatchTiffRegionsRequest(
        ops=ops,
        expected_content_hash=expected_content_hash,
        note=note,
        title=title,
        preview_crop=preview_crop,
    )
    async with grafy() as (client, workspace_id):
        result = await client.artifacts.patch_tiff_regions(
            workspace_id, artifact_id, request
        )
    meta: dict[str, Any] = {
        "receipt": result.receipt.model_dump(mode="json"),
        "preview": (
            result.preview.inspection.model_dump(mode="json")
            if result.preview is not None
            else None
        ),
        "preview_error": result.preview_error,
    }
    if result.preview is not None:
        return ToolResult(
            content=[
                Image(data=result.preview.png, format="png").to_image_content(),
                TextContent(type="text", text=json.dumps(meta)),
            ],
            structured_content=meta,
        )
    return ToolResult(
        content=[TextContent(type="text", text=json.dumps(meta))],
        structured_content=meta,
    )


async def diff_tiff_regions(
    artifact_id: UUID,
    against: Annotated[
        UUID | None,
        Field(
            description="Compare against this artifact instead of a lineage baseline"
        ),
    ] = None,
    baseline: Annotated[
        Literal["parent", "origin"],
        Field(
            description="'parent' is the artifact this one was patched from; "
            "'origin' is the root of its lineage"
        ),
    ] = "parent",
    limit: Annotated[
        int,
        Field(
            ge=1,
            le=500,
            description="Maximum entries returned per change list; summary counts "
            "stay complete",
        ),
    ] = 100,
) -> dict[str, Any]:
    """How a TIFF region artifact's regions differ from a baseline.

    The artifact must be an ``ocr.tiff_text_regions`` or
    ``ocr.tiff_recognized_text`` result. The comparison target is chosen by
    ``baseline``: ``"parent"`` (the default) is the artifact this one was
    patched from via ``patch_tiff_regions``; ``"origin"`` is the root of its
    lineage, at most 256 patches back. An explicit ``against`` artifact
    overrides ``"parent"`` and cannot be combined with ``"origin"`` (422). The
    two artifacts must share source and page.

    ``method`` says how regions were paired: ``"patch_metadata"`` when every
    patch from the baseline to this artifact recorded its index map (exact
    base-to-target indices, with delete reasons), ``"matched"`` when regions
    were paired by geometry overlap.

    Returns ``summary`` counts (``added``, ``deleted``, ``modified``,
    ``unchanged``, ``base_total``, ``target_total``) that are always complete,
    plus ``added``, ``deleted`` and ``modified`` lists truncated to ``limit``
    entries each; ``truncated`` is true when any list was cut. Invariants:
    ``base_total == unchanged + modified + deleted`` and
    ``target_total == unchanged + modified + added``.
    """
    async with grafy() as (client, workspace_id):
        diff = await client.artifacts.diff_tiff_regions(
            workspace_id, artifact_id, against=against, baseline=baseline
        )
    added = diff.added[:limit]
    deleted = diff.deleted[:limit]
    modified = diff.modified[:limit]
    truncated = (
        len(diff.added) > limit
        or len(diff.deleted) > limit
        or len(diff.modified) > limit
    )
    return {
        "base_artifact_id": str(diff.base_artifact_id),
        "target_artifact_id": str(diff.target_artifact_id),
        "base_artifact_type": diff.base_artifact_type,
        "target_artifact_type": diff.target_artifact_type,
        "method": diff.method,
        "summary": dump(diff.summary),
        "added": [dump(region) for region in added],
        "deleted": [dump(region) for region in deleted],
        "modified": [dump(region) for region in modified],
        "truncated": truncated,
    }


TOOLS: Final = (
    tool(inspect_tiff_regions, READ, tags={"artifacts", "images", "regions"}),
    tool(patch_tiff_regions, EDIT, tags={"artifacts", "images", "regions"}),
    tool(diff_tiff_regions, READ, tags={"artifacts", "images", "regions"}),
)
