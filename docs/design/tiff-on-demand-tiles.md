# TIFF on-demand tiles

`image/tiff` artifacts cannot render in the workbench: browsers do not decode
TIFF, so an `<img>` on the raw bytes shows "Preview unavailable". Grafy renders
TIFFs on demand instead of converting them at import. A separate **tiler**
container produces deep-zoom tiles, thumbnails and native pixel windows. The
API stays the only public entry and decides who may see what.

This document records the decisions behind the tiler (`apps/tiler`) and the
constraints the API proxy and the web viewer must keep. The API exposes the
Workspace-scoped proxy; the canvas card that reads it is described under "The
card frames the page".

## Shape

```mermaid
flowchart LR
	Browser --> Gateway --> API
	API -- "X-Grafy-Grant (HMAC)" --> Tiler
	Tiler -- "GetObject, read-only" --> MinIO[(MinIO / S3)]
	Tiler --- Cache[("tile cache, 2 GiB")]
```

1. The browser calls `/workspaces/{ws}/artifacts/{id}/image/{info,tiles/{z}/{x}/{y}.{png|jpg},thumbnail}`
   on the API. These URLs are the contract; the backend behind them may change.
2. The API checks `VIEW_ARTIFACTS`, loads the artifact scoped to the Workspace,
   resolves `image.virtual_raster@1` to its root `file.tiff@1` plus transform
   steps, and refuses other artifact types.
3. A request whose `If-None-Match` equals the deterministic ETag is answered 304
   without calling the tiler. The ETag derives from sha256, page, z/x/y, format
   and the tiler's renderer version.
4. Otherwise the API signs a short-lived **grant** and proxies to the tiler over
   the internal network. It proxies and never redirects.
5. `GRAFY_TILER_RENDERER_VERSION` must match the tiler renderer version, and
   must change when rendering configuration changes the output. It participates
   in ETags. The proxy rejects a mismatched renderer header on image responses.
6. With `GRAFY_TILER_URL` unset the tile routes answer 501 and the web shows
   "Preview unavailable". The API does not `depends_on` the tiler.

## The tiler never takes a URL

Server-side request forgery is closed by construction. The tiler has no URL or
path parameter. Its only source selector is the `X-Grafy-Grant` header: base64url JSON
`{v, b: bucket, k: key, s: sha256, n: byte_size, p: page, exp}` plus an
HMAC-SHA256 signature.

- The key is `TILER_SIGNING_KEYS` (the API's `GRAFY_TILER_SHARED_KEY`): 32+
  characters, comma-separated so an operator can rotate without downtime.
- A grant expires after 60 s and is compared in constant time.
- The bucket must equal `TILER_BUCKET`; the key must be a relative object key
  with no `..`, no leading `/` and no NUL.
- The tiler builds `/vsis3/{bucket}/{key}` itself. The S3 endpoint is fixed by
  environment and uses path-style addressing, so GDAL cannot be pointed at
  another host.
- `n` is bounded by `TILER_MAX_SOURCE_BYTES`. In `local` mode the stored size
  must also equal `n` (409). In `s3` mode GDAL's `/vsis3/` offers no stat, so
  reads rely on the stored object key remaining bound to the artifact. The
  SHA-256 in the grant ties cached display output to that identity.
- Credentials are a dedicated MinIO account allowed `s3:GetObject` on the one
  bucket, nothing else.
- `TILER_STORAGE=local` reads `<TILER_LOCAL_ROOT>/<bucket>/<key>` for native
  development against the local file store, with the resolved path required to
  stay inside the root. Deployments use `s3`.

The API signer and tiler verifier share `grafy_crypto.grants` from `libs/crypto`.
This dependency-free package supports both Python 3.13 and 3.14 while the services
keep separate lock files. It owns the wire format, signing and verification;
the API owns authorization and each service supplies its keys and limits.
Golden vectors in `libs/crypto/tests/golden` pin compatibility across deployments.
The protocol tests run in both Python environments.

## Rendering

Tiles are deep-zoom **pixel-space**: level `max` is full resolution and level
`L` has scale `2^(L-max)`; tile `(x, y)` covers source window
`[x*T*2^(max-z), ...]`, edge tiles are cropped, out-of-range is 404. GeoTIFFs
render as pictures; georeferencing is reported in `info` and otherwise ignored.

`TODO(geo-open-on-map)`: opening a georeferenced TIFF on the map (Web Mercator
tiles) is a later feature. It will live next to `render.py`, behind a reserved
`/image/geo/...` path. The tiler already reports `georeferenced`, `crs` and
`bounds_wgs84` in `info` for it.

| Concern                        | Decision                                                                                                                                                                                                                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Output format                  | `.jpg` for opaque images, `.png` when there is alpha, a mask or nodata. `info.tile_format` says which; the URL extension must match.                                                                                                                                                |
| Resampling                     | `nearest` when the file has overviews (GDAL then reads the smallest sufficient overview), `average` when it has none.                                                                                                                                                               |
| 16-bit and float               | Rescaled with one fixed range per file and page: the 2nd to 98th percentile, computed lazily from a small overview read on first view and cached. Every tile uses the same range, so there are no seams.                                                                            |
| Striped TIFF without overviews | Every low-zoom tile would decode the whole image. If measured too slow, the first view builds a lazy overview of at most 2048 px into the cache. It is evictable and never an import-time conversion. pyvips is only a fallback if that is insufficient.                            |
| CMYK                           | Naive CMYK to RGB; no ICC in v1.                                                                                                                                                                                                                                                    |
| Multipage                      | Page `n` via `GTIFF_DIR`; `info` reports `page_count`.                                                                                                                                                                                                                              |
| Limits                         | Source at most 16 GiB (`TILER_MAX_SOURCE_BYTES`, classic TIFF and BigTIFF), at most 2e9 pixels for untiled or overview-less scans (`TILER_MAX_PIXELS`), at most 100e9 pixels for tiled rasters with prebuilt overviews such as COGs (`TILER_MAX_TILED_PIXELS`), at most 1024 pages. |
| Geo tile overviews             | When a georeferenced TIFF carries prebuilt overviews, Web Mercator geo tiles skip the explicit full-resolution VRT output grid so GDAL selects the matching overview instead of scanning full resolution at low zooms.                                                              |
| GDAL trap                      | `GDAL_DISABLE_READDIR_ON_OPEN` must stay unset: with it, opening a later page of a multipage TIFF over `/vsis3/` hangs inside GDAL.                                                                                                                                                 |
| Read-only account              | `s3:GetObject` alone is enough; GDAL's listing probes are denied and ignored.                                                                                                                                                                                                       |

Stock TiTiler does not work for non-georeferenced images (`ImageReader.info()`
fails without a CRS), so the tiler is a thin FastAPI app on rio-tiler.
`titiler.core` is kept only for its error handlers and middleware. The tiler has
its own project and lock file in `apps/tiler`, outside the root uv workspace,
because it targets Python 3.13 while the workspace targets Python 3.14.

### Raster mosaics

A `raster_mosaic` map layer stitches up to 64 georeferenced `file.tiff@1` or
`image.virtual_raster@1` sources, listed bottom to top, without writing a merged
raster. The API pre-filters sources by their WGS84 footprint, which a mask clips,
and answers 204 when none overlaps the tile. What happens next depends on the
sources that do overlap:

- **None has pixel filters or masks.** The tiler does the work: a lone source goes
  to the ordinary `/geo/tiles` route, and two or more go to the mosaic route below.
- **At least one does.** The tiler knows nothing of filters and masks, so the API
  renders every overlapping source separately, at most four at once, and
  alpha-composites the results bottom to top into one PNG. Masked-out pixels stay
  transparent, so a lower sheet shows through them; the mask's fill color is not
  drawn. The choice is made per tile, so tiles away from the filtered sheets still
  take the tiler's path.

The tiler's mosaic route:

- `POST /geo/mosaic/tiles/{z}/{x}/{y}.{ext}` takes a signed `MosaicGrant` in a
  JSON body `{"grant": ...}`. Sixty-four sources do not fit the 16 KiB header
  limit of uvicorn/h11, so this is the one route whose grant is not the
  `X-Grafy-Grant` header. The payload adds `"kind": "mosaic"` and a `src` list
  of `{k, s, n, p}`; each source passes the same checks as a single grant.
  Single-source verification rejects any payload carrying `kind`, so neither
  token is accepted on the other's routes.
- `GeoMosaicComposer` composites from the top sheet down with premultiplied
  Porter-Duff `dst-over`: each lower sheet only fills the coverage left by the
  sheets above it. Anti-aliased edges blend without halos, grayscale and RGB
  sheets mix, and once the tile is opaque the remaining lower sheets are never
  opened or decoded.
- Composite tiles are cached as `geomosaic:{renderer}:{mosaic_digest}:{format}:{z}/{x}/{y}`.
  `mosaic_digest` hashes the ordered `(sha256, page)` list, so reordering the
  stack is a different tile and an object-key rename is not. Each source reuses
  its own cached info and lazy geo overview.

## The card frames the page

An activated card frames the page. Growing the frame shows more of the scan. OpenSeadragon does the opposite on its own, because its
zoom is a magnification relative to the frame (`getBounds().width` is `1 / zoom`)
so holding it across a resize redraws the page proportionally wider. The surface
therefore watches its own size (`autoResize: false`) and divides the held zoom by
the width it gained, anchoring the view at its top-left — the corner opposite the
grip a card is dragged by. `minZoomImageRatio` (0.25) is the floor: OpenSeadragon
reads its minimum zoom as a fraction of home, so the page stops shrinking at a
quarter of the frame and grows with it past that.

The page aspect sets the initial box. Static cards fit the decoded thumbnail
in that box, including a virtual raster’s visible crop. Once a person resizes
a card, its chosen dimensions persist across new results.

## Native pixel windows

Server code calls `ArtifactImageService.read_window(access, artifact_id,
col=..., row=..., width=..., height=..., page=0)` with Workspace access
authorized for `VIEW_ARTIFACTS`, including the PAT scope check when applicable.
The service resolves the artifact's stored source in that Workspace. This
works for both ordinary TIFFs and parameterized GeoTIFF COG artifacts. A
window on a COG uses the pixel grid of the stored COG. A TIFF upload can be
read directly through its file artifact.

The internal tiler receives the signed source grant and integer
`col`, `row`, `width` and `height` query parameters on `GET /window`.
Offsets are zero-based from the top left of the granted page. The rectangle
is half-open and must fit entirely inside the raster. Crossing an edge gives 422. At most 1,000,000 pixels and 8 MiB of PNG may be returned per read.
The read uses the source grid at 1:1 and bypasses display rendering and caching.
It accepts 8-bit grayscale and RGB, including JPEG YCbCr decoded to RGB by GDAL.
PNG preserves those decoded sample values. An alpha
band retains its opacity where the source mask and nodata allow it. Palette,
CMYK, sub-byte, higher-depth, and layouts that require color-space conversion
return 415.
GDAL reads intersecting blocks or strips. A crop whose estimated block decode
exceeds `TILER_MAX_WINDOW_DECODE_BYTES` returns 413. The default is 64 MiB.

The response carries the PNG body and an `X-Grafy-Window` JSON header with
the actual `col`, `row`, `width`, `height`, `affine` and `crs`. With usable
georeferencing, `crs` carries WKT and the six affine coefficients
`[a, b, c, d, e, f]` map
crop-local pixel corners `(x, y)` to `(a*x + b*y + c, d*x + e*y + f)` in
the returned CRS. This includes rotation and shear. Without usable
georeferencing, both fields are null and the source offsets still locate the
crop on the TIFF.

### Selecting an area

**Select area** opens the input in Stage. Drag outside the rectangle to
draw a new one, inside to move it, or on an edge or corner to resize it.
When no edge is visible, dragging inside pans the scan. The hand tool and
Space also pan. Arrow keys move the rectangle and
Alt+Arrow resizes it. Escape cancels a drag first, then the edit. **Cancel**
leaves the Graph unchanged. **Use this area** or Enter on the drawing surface
saves the selection and returns to the canvas with **Select area** selected.
Nothing is written before confirmation. Once the server confirms the save and
the Graph still holds those settings, Grafy runs just this step if its scan is
current and the user may run it. Later steps stay out of date. A local draft
keeps the selection until the Project can be saved and run.

The input determines where the rectangle can go. **Whole page** uses the
current scan page. **Whole map** keeps the entire masked input on that page.
For a window, Stage locks the page and marks the input boundary with a dashed
frame. **Whole area** uses that window. The whole-input toggle restores the
previous rectangle when switched off. Confirming any whole input saves scope
`Whole TIFF page`. The selector ignores its page setting for a window and
rejects out-of-bounds coordinates supplied through configuration.

A Library card supplies an origin, a live output supplies an edge from its
producer, and a detached scan supplies its stored reference. Stage previews
the first item of a sequence. Use **Pick one** before selecting an area from
a live sequence, even when it contains only one window.

On a fresh **Select area** output or a card following it, Stage offers
**Edit area** to revise that step and **Select area** to add another.
Detached windows and historical results can start a new selection only.
A connection or origin supplying scope, page or any rectangle field hides
**Edit area**. When a live input goes stale, Stage discards the draft.
Editing resumes once the fresh scan’s dimensions are available. Drawing
never starts a detector.

The result is an `image.virtual_raster@1` descriptor with a `window` in
native page pixels ([ADR 0036](../adr/0036-tiff-windows-are-artifacts.md)).
Settled and selected cards show a thumbnail cropped to the raster’s visible
frame. A window has one logical thumbnail page (zero), even when its source
page is later in the TIFF. The step shows its input with the configured
rectangle. The output shows the crop with a small locator on the page
overview. A disjoint mask leaves nothing visible. The output opens in a
single Stage pane for inspection. Select area and Split TIFF into windows
v2 have no corrections to make in Review. **Fit area** frames the raster’s
visible area and **Fit page** shows the full source page in both **Original**
and **Layers**. Stale results keep their own coordinates until a new result
arrives.

Split TIFF into windows and Detect text v2 use the entire first page
(page zero) for a TIFF or an unbounded virtual raster. A window always
supplies its own page and rectangle, including after **Pick one**, **Preprocess image** or **Mask raster**.
Stage passes a stored window directly to detection and splitting v2. A
temporary selection travels as an inline virtual raster with the root TIFF,
filters, masks and selected window. Only the two legacy v1 steps receive geometry overrides.
A change of area, page, input or tool settings invalidates a live answer.

**Single crop** accepts up to 1,000,000 pixels. Preflight checks selected
dimensions, direct page-zero inputs, whole areas and known mapped items.
It names the first oversized item. If a materialized window or page cannot
be read, Run stays blocked until the dimension check succeeds. Retry it on
the detector step. A stored window supplies dimensions even when the page
input is wired. Without a window, an unresolved page or unfinished input
leaves the check to execution.
Automatic strategy pads reads around the scan area and splits large
areas into overlapping native windows within the read limit. It merges
detections in page pixels and includes polygons whose centers fall in the
scan area, keeping the full shape of labels that cross its border. Single crop
reads exactly the requested bounds and retains the native read limit.

The detector reports separate window counts for the first scan and any seam
repair pass. These are transient Project room events. The canvas can show
progress while a Run is active, and the result remains independently readable
after the progress history is gone.

Recognition consumes a saved set of detections. It reads each polygon from
either the original TIFF (`source`, default) or the preprocessed `raster`
(when detection ran on a virtual raster and `crop_source` selects
`Preprocessed raster`) at native resolution, masks its surroundings, and
straightens the crop before sending it to the connected recognizer. Both
`ocr.tiff_text_regions@1` and `ocr.tiff_recognized_text@1` keep `source`
pointing at the canonical `file.tiff@1` and propagate optional `raster` so
georeferencing stays anchored to the source TIFF.

### Comparing the scan and its layers

Live cards and Stage panes offer **Original | Layers** on standalone virtual
rasters with or without a window and detected or recognized regions. They read the descriptor through
artifact content, cached by Workspace and artifact. Visible Select area
steps and virtual raster cards can read the
descriptor and page info for their static pictures. Selecting a card alone
never mounts a viewer or starts a Run. A filter applies to every page,
a mask only to its own page.
Layers is the default where either applies. Plain TIFFs, empty pipelines and
pages with masks only elsewhere have no switch. Details list the affected pages.
An activated virtual raster card keeps its thumbnail until the descriptor
resolves. If details cannot be loaded, the card offers **Retry** without
opening a viewer on a guessed page.

The switch changes only the preview. The viewer keeps its camera and swaps
tiles once the target pyramid describes its encoding, including PNG to JPEG.
Browsing pages leaves the configured detection window alone. Live tools keep
the pane artifact or the detector input (`raster` when present, otherwise
`source`). Regions attach only to that input and the current result. Two
rasters over the same source cannot share detection outlines.

Recognition and background are independent. Details show the recorded
`crop_source` only with Run and artifact read access and one matching history
entry for the output and Run. Missing or ambiguous provenance is **Unknown**.
The step's current settings cannot establish how an earlier result was read.

## Virtual rasters

`image.virtual_raster@1` (owned by the builtin `image` family, `preview_kind:
"tiff"`) layers non-destructive, geometry-preserving processing on top of a
`file.tiff@1` without duplicating gigabyte scans or teaching the tiler about
plugins. Pixel filters and spatial masks are separate contracts:

- Tiler stays a dumb block reader. Neither `apps/tiler` nor `libs/crypto` knows
  about transforms, masks, or `image.virtual_raster@1`. `ArtifactImageService`
  in `apps/api` resolves the virtual raster to its root `file.tiff@1` grant,
  calls the tiler for raw blocks/tiles, and applies plugin-registered
  `RasterTransform` steps in process (loaded via
  `PluginRegistry.raster_transforms`).
- Seamless tile borders and padded native reads. Display tiles compute a
  scale-aware halo (`total_halo_px`), fetch up to 8 adjacent tiles at the same
  level to stitch a padded canvas (clamping border pixels at page edges), run
  the pixel pipeline, and crop back to the tile. Native window reads
  (`read_window` and `open_run_tiff_page`) pad around the requested rectangle,
  splitting into abutting sub-window reads whenever the padded area exceeds the
  tiler's 1,000,000-pixel per-read cap so standard 1,000 × 1,000 detection
  windows never lose their halo. They shift `WindowPlacement.affine` back to the
  requested `(col, row)`.
- Transform locality contract. Shift-invariant transforms with finite `halo_px`
  (`image.grayscale`, `image.normalize_background`, `image.contrast_stretch`,
  `image.median_denoise`, `image.unsharp_mask`) render seamlessly across tiles,
  zoom levels, and detection windows; built-in presets use only shift-invariant
  steps. Histogram-based `image.autocontrast@1` is global on eager
  `image.raster@1` images and tile/window-local on virtual rasters (opt-in under
  Custom). This architecture supersedes the earlier single-plugin
  `ocr.window_preprocessor` / `ocr.preview_tiff_window` /
  `ocr.window_preprocess_pipeline` prototype.
- Spatial masks are reference-backed layers, not pixel transforms. Each
  `RasterMask` points to a `geo.feature_collection@1`; it does not embed raw
  polygon coordinates in the virtual raster. `RasterMaskCompiler`, implemented
  by `plugins/gis` and registered on `PluginRegistry`, compiles and caches pixel
  and geographic masks by digest. Masked-out pixels are transparent with the
  configured fill RGB underneath (`(*fill, 0)`), while pixels inside the mask
  retain the transformed image.
- After mask compilation, disjoint tiles and native windows skip source reads and pixel
  filters. They return a transparent RGBA PNG instead of asking the tiler to
  render a region that the mask removes. `open_run_tiff_page` wires
  `window_is_empty`, allowing `ocr.split_tiff_windows` and `detect_area` to skip
  outside windows without reading pixels or calling detectors. Masked
  thumbnails use the same alpha mask; unmasked thumbnails retain the source
  overview behavior. Image info reports the visible page extent and its
  intersection with the window as the frame, both in native page pixels.
- GIS map layers and previews support the same masked virtual rasters through
  `ArtifactGeoService` and `ArtifactGeoTileService`. The saved window selects
  the TIFF page for bounds, masks and tiles. Without a window, GIS uses page
  zero. Render descriptors and TileJSON clip WGS84 bounds to the mask.
  Disjoint XYZ tiles return no tile without calling `tiler.geo_tile`, and
  boundary tiles receive the transparent alpha mask.
- Low-zoom filter guard. Spatial filters whose kernel collapses below pixel
  resolution at overview zoom levels (`normalize_background` when
  `round(radius_px * scale) < 2`, `median_denoise` when `scale < 0.5`,
  `unsharp_mask` when `radius * scale < 0.3`) pass through instead of washing
  out or distorting the overview.
- Rotated GeoTIFF alpha trap. Fully transparent tiles and native windows bypass
  RGB-over-white compositing and return untouched transparent pixels so rotated
  map margins stay transparent and `skip_empty` / `detect_area` still drop empty
  corners. Partially transparent display tiles preserve their alpha mask after
  transforming RGB.
- Digest isolation. `derived_raster_digest` hashes the root TIFF `sha256`
  together with the ordered `(transform_id, version, canonical_config)` tuples
  and the digest of the ordered spatial masks (returning raw `sha256` when both
  lists are empty). Both HTTP ETags and `TiffPage.source_sha256` (which keys
  detector `ProviderCache`) derive from it, so preprocessed or masked views never
  collide with raw TIFF responses or cached detections. Window coordinates
  enter the info and framed thumbnail operations separately, leaving the
  derived raster digest unchanged.

## Cache lives in the tiler

One volume (`grafy-tiler-cache`) holds rendered tiles, thumbnails, cached value
ranges and any lazy overviews. It is capped (`TILER_CACHE_MAX_BYTES`, default
2 GiB), evicted by least-recent access at insert time, and written with atomic
temp-and-rename. Nothing is ever invalidated: keys are digest-addressed, and
bumping the renderer version retires old tiles.

It is in the tiler, not the API or a reverse proxy, because the tiler owns the
render parameters and the version, the API stays stateless about rasters, disk is
bounded in one place, and `proxy_cache` or `X-Accel-Redirect` would not exist in
development and cannot see through a header grant. API responses use
`Cache-Control: private, max-age=300`: revocation may lag by up to five minutes
in a browser cache. Every network read rechecks Workspace access. Authorized matching
ETags return 304 without contacting the tiler. `X-Accel-Redirect` is out of scope for v1.

## Resource bounds

All environment-configurable; the defaults suit the ai-ihpan host (2 CPUs,
1.5 GiB RAM, about 600 MB image, 2 GiB cache volume). `TILER_WORKERS` defaults to
1: a multi-worker run under concurrent load lost a worker during measurement, so
concurrency is a bounded render thread pool inside one process. The plugins'
`_MAX_CONCURRENT_PROCESSES` is untouched.

| Variable                       | Default                      |
| ------------------------------ | ---------------------------- |
| `TILER_WORKERS`                | 1                            |
| `TILER_RENDER_CONCURRENCY`     | 2                            |
| `TILER_QUEUE_DEPTH`            | 32, then 503                 |
| `TILER_RENDER_TIMEOUT_SECONDS` | 30                           |
| `TILER_CACHE_MAX_BYTES`        | 2 GiB                        |
| `TILER_MAX_SOURCE_BYTES`       | 16 GiB                       |
| `TILER_MAX_PIXELS`             | 2e9 (untiled / no overviews) |
| `TILER_MAX_TILED_PIXELS`       | 100e9 (tiled with overviews) |
| `TILER_GDAL_CACHE_MB`          | 128                          |

Error mapping the API relays: unreadable TIFF 422 (memoized 60 s), out-of-range
tile 404, overload or timeout 503 with `Retry-After`, tiler down 503, bad grant
502 (the API signed it, so a refusal is a deployment fault).

## Deployment

- Own Dockerfile `infra/docker/tiler.Dockerfile`, Python 3.13, base image pinned
  by digest, non-root, `uv sync --locked`. The API image is unchanged.
- Compose service `tiler`: `cpus`/`mem_limit` from environment (defaults 2 and
  1536m), `pids_limit`, read-only root with a tmpfs `/tmp`, `cap_drop: [ALL]`,
  `no-new-privileges`, no host port, health check on `/health`.
- Published as `ghcr.io/artpods56/grafy-tiler:<sha>` by the same gated
  `publish-images` job as the other images.
- The operator creates the read-only MinIO account and the shared key; see
  `docs/how-to-deploy-production.md`. No secret is committed anywhere.

## Reverse states

Disabling is unsetting `GRAFY_TILER_URL` (routes answer 501). A rollback to a
SHA without a tiler is handled by `--remove-orphans`. The cache is derived data,
safe to delete at any time.
