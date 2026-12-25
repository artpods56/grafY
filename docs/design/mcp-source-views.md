# Source views for MCP clients

An external agent has no canvas to look at. `get_source_info`, `view_source_image`
and `view_source_region` give it the same stored scan, image or PDF page a person
sees, as real MCP image content plus a description of which pixels it shows. They
are tools over REST like every other MCP tool (ADR 0023): the MCP layer calls
`/v1/workspaces/{ws}/artifacts/{id}/source/{info,view,region}` through
`grafy_client`, so the `VIEW_ARTIFACTS` capability, the PAT scope intersection and
the Workspace scoping of the artifact lookup live in the route and its service
(`grafy_api.artifacts.source_views`), once.

## TIFF text regions: inspect and patch

`inspect_tiff_regions` (READ) and `patch_tiff_regions` (EDIT) let an agent see and
fix the text regions of an `ocr.tiff_text_regions` or `ocr.tiff_recognized_text`
artifact. They are thin MCP wrappers over
`/v1/workspaces/{ws}/artifacts/{id}/regions/{inspect,patch}`, so capability checks
and Workspace scoping live in the route, once.

**Inspection** returns a PNG of a native page-pixel rectangle with the regions
drawn on a coordinate grid, plus JSON metadata: `visible_regions` (each region's
base `index`, `bbox`, `polygon`, detector `text`/`score`, and
`reading_text`/`reading_confidence`/`reading_model`), `suggested_tiles`
(1000x1000-ish windows covering the regions of the artifact's window, at most 64,
with `tiles_truncated` set when more exist), and `crop` (with `scale` mapping
picture pixels back to page pixels: `x = crop.x + u / scale`). The picture is at
most 1024 on its longer side.

**Native or overview.** `detail: "native"` means the picture was read from the
page's own pixels, possibly shrunk to `max_edge`. A native read holds at most
1,000,000 source pixels. An explicit rectangle over that is refused; the whole
window or a focus on distant regions is cut from the page overview instead, usually
enlarged, and says `detail: "overview"`. It shows where regions are but is too soft
to read text from.

**Base-index semantics.** Region indices are immutable `0..N-1` against the
artifact that was inspected. A patch never mutates its base; it stores a new
artifact whose indices may shift (deletions, merges, splits, adds). The receipt's
`index_map[i]` says where base region `i` went (null when deleted). Chained
patches must continue from the returned `artifact_id`, not the old one.

**Patch ops.** Each op carries an `op` discriminator: `delete`, `set_text`
(`text: null` clears `text` and `score` on `TiffTextRegions`; on
`TiffRecognizedText` it clears `reading` and keeps the detector `text` and `score`),
`adjust` (relative to the region's OBB reading axis; for vertical text taller
than wide the major axis points downward), `set_polygon`, `merge`, `split` (both
pieces lose the region's text unless `texts` is supplied), and `add` (with
`polygon` XOR `box`+`angle_deg`). A polygon holds at most 512 vertices.
`expected_content_hash` guards against patching a stale base (409 on mismatch).

**Closed visual loop.** Passing `preview_crop` (same shape as the inspect
arguments) renders the committed artifact and returns the picture alongside the
receipt. Region indices in `preview_crop` address the patched artifact. The patch
is committed before the preview is attempted, so a rendering failure, or a preview
that takes more than 10 seconds, returns `receipt` plus `preview_error` without
duplicating the artifact.

**Transport.** The PNG travels as MCP image content; its description travels as
JSON in a text block and in `structured_content`. Base64 never appears in either
— the `grafy_client` decodes the wire `png_base64` into bytes before the MCP
layer sees it.

## TIFF text regions: diff

`diff_tiff_regions` (READ) compares a region artifact against a baseline over
`/v1/workspaces/{ws}/artifacts/{id}/regions/diff`. The baseline is chosen by the
`baseline` query parameter: `"parent"` (the default) is the artifact this one was
patched from via `patch_tiff_regions`; `"origin"` walks the lineage to its root.
An explicit `against` artifact overrides `baseline="parent"` and is mutually
exclusive with `baseline="origin"` (422). The two artifacts must share source and
page. An `origin` walk goes back at most 256 patches and refuses a longer lineage
(422) rather than stop part way.

**Method.** `method: "patch_metadata"` means every patch from the baseline to the
target recorded its index map, so base-to-target region pairing is exact. The
maps of a chain are composed, keeping the reason of the patch that deleted each
region. `method: "matched"` means regions were paired by geometry overlap, as for
an unrelated `against` artifact or a chain with a manual save in it. The matcher
is bounded and answers 413 past its work limits.

**Summary invariants.** `summary` counts are always complete:
`base_total == unchanged + modified + deleted` and
`target_total == unchanged + modified + added`. The `added`, `deleted` and
`modified` lists are truncated to the tool's `limit` (default 100, max 500);
`truncated: true` says a list was cut while the summary counts stayed whole.

**index_map persistence.** A `patch_tiff_regions` receipt carries `index_map`,
and the same map is stored in the patched artifact's `region_patch` metadata.
The diff route reads it back for the `patch_metadata` fast path.

## Geo feature collections: patch

`patch_geo_features` (EDIT) applies a batch of edits to a `geo.feature_collection`
artifact over `/v1/workspaces/{ws}/artifacts/{id}/geo/patch` and stores the result
as a new immutable artifact. It is the geo counterpart of `patch_tiff_regions`.
A base over 16 MiB is refused before it is loaded, and a patched collection over
4 MiB of canonical JSON is not stored (both 413). Geometries sent in `ops` keep
only their GeoJSON members; a line needs two positions and a polygon ring four,
ending where it starts.

**Base-index semantics.** Indices in `ops` are immutable `0..N-1` against the
artifact that was patched; operations never see each other's results. Survivors
keep their base order: a surviving feature's new index is
`new = base - count(deleted < base)`, and added features take the indices at the
end. The receipt carries `added_indices`, `modified_indices`,
`deleted_base_indices`, `op_counts` and the recomputed WGS84 `bounds`.

**Patch ops.** Each op carries an `op` discriminator: `delete`, `move_point`
(WGS84 lon/lat, keeps any Z), `set_properties` (merges `properties`; a JSON
`null` value **sets** a key to null while `remove` **deletes** a key — a key
cannot be both), `set_geometry` (`geometry: null` clears it), and `add` (appends
at the end). `expected_content_hash` guards against patching a stale base (409
on mismatch).

**Visual loop.** `render_pane(label_features="index")` on a map pane draws the
`#0, #1, ...` labels that match these indices, so an agent can see a feature on
the map and patch it by index.

## One pixel space per page

Coordinates are zero-based from the top-left, x right, y down, and a rectangle is
half-open: `[x, x + width) x [y, y + height)`. What a pixel is depends on the kind,
and `get_source_info` reports the page's size in it:

- **TIFF/COG**: native pixels of the requested page.
- **PNG, JPEG, WebP, GIF, BMP**: the upright image (EXIF orientation applied, as in
  a browser). Page 0 only; an animated file is its first frame.
- **PDF**: the page preview raster (`pdfs.RENDER_SCALE`, long edge capped at
  `pdfs.MAX_RENDER_EDGE`), so coordinates match the page images the Workbench shows.

A picture never goes past the page: a rectangle outside it is refused (422), not
clipped or padded, so a coordinate read off a picture always names a real pixel.

## Bounds

- A region holds at most 1,000,000 source pixels, for every kind. That is the
  tiler's native window limit (`apps/tiler/.../window.py`, deliberately not
  configurable); applying it to every kind keeps the contract one number. A larger
  area is looked at through `view_source_image`, then in several regions.
- A picture is at most 1024 pixels on its longer side (`max_edge`, 64 to 1024),
  shrunk to fit and never enlarged. The description's `scale` is output pixels per
  source pixel, so a client can map a coordinate in the picture back to the source.
- The PNG is the only output; its size is bounded by the two limits above.
- A TIFF is never decoded whole by the API. The overview is the tiler's thumbnail,
  a region is a tiler native window (uint8 gray or RGB only; anything else is the
  tiler's 422). Rasters and PDFs are decoded in the API under the thumbnail limits
  (64 MiB source, 89 million pixels, 1024 PDF pages) and at most two at once.
- Nothing is cached across callers; the route sets a private `Cache-Control` only.

## Why REST grew routes instead of the MCP layer calling services

The TIFF window read (`ArtifactImageService.read_window`) existed only for nodes.
The MCP server may reach nothing the REST surface does not expose, so the crop is a
route first and a tool second. The picture travels as `image/png` and its
description as JSON in the `X-Grafy-Source-View` header (the tiler's own window
contract uses the same shape), parsed by `grafy_client` into `SourceViewMeta`.
The header is not an OpenAPI component; `grafy_api.artifacts.models.SourceViewResponse`
and `grafy_client.models.SourceViewMeta` are kept equal by hand.
