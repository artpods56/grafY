# Headless renders of canvas, panes and Views

An MCP agent works in Workspaces nobody is looking at (issue #503, stage 5).
`render_canvas`, `render_view` and `render_pane` answer it with the same picture a
person would see: the server draws the Project's canvas, a saved View's split layout
or one pane as a PNG, with no browser and no connected human. Like every MCP tool
they are calls over REST (ADR 0023): `grafy_client` reaches
`/v1/workspaces/{ws}/projects/{p}/render`,
`.../views/{v}/render` and `.../views/{v}/panes/{pane}/render`, so the
`view_project` capability, the PAT scope intersection and the Workspace scoping
live in the routes and the render service, once.

## Parity with the Workbench, not with a screenshot

The picture must mean what the Workbench's picture means, so the server draws from
the same durable state a browser reads:

- **Canvas.** Graph frames, nodes, cards, edges and notes are placed by the canvas
  document's layout; the description carries the `world_bounds` rectangle the
  pixels cover, so a coordinate read off the picture maps back to canvas
  coordinates. `graph_id` restricts a draw to one frame and what is in it,
  `node_ids` to named nodes with their wires and cards, and asking for both is refused; counts and `visible_node_ids` say exactly what made the cut.
- **Views.** A view's recursive split tree is laid out into the requested
  rectangle by the same tree the Workbench lays out; each pane's `rect` in the
  description is its place in the picture, with its id, title, `source_kind`,
  `content_kind` and whether it is the active pane. A pane the server cannot
  draw is still placed, as a placeholder, and stays in `panes` — never silently
  dropped.
- **Sessions.** With a `session_id` the draw shows that open View session's
  selection, filters, viewport and temporary candidates (ADR 0032), and the
  description repeats `session_revision` so a caller can tell what state the
  pixels show. Without one, the saved layout's own state. A session of another
  caller renders the same pixels its owner would see, and the `session_revision`
  is a hint, never a lock.

## Maps

A map pane draws from the same descriptor as the browser map. Feature collections
are drawn from their stored features, and a plain TIFF from its overview. WMS
layers, raster mosaics and virtual rasters have no single stored picture that is
right for them: masks, transform steps and the page belong to the tile service.
They are drawn from its XYZ tiles, which also keeps remote fetches behind the
same egress check the browser's tiles pass.

- **Only what is visible is fetched.** The pane's camera is known before any tile
  is planned. It comes from the session viewport, or else from the bounds the map
  is framed on. Each layer is cropped to it before its zoom is chosen, so a
  national or world WMS is as sharp as the pane needs.
- **Framing ignores WMS extents.** Without a viewport the map frames the map
  document's `initial_bounds`, or else its visible features and stored rasters. A
  WMS extent counts only when there is nothing else, because a world service
  would shrink the content to a dot. This differs from the browser, which fits
  the union of all layers and lets a person zoom in.
- **A layer is one picture.** Its tiles are assembled first and its opacity is
  applied once, so tile edges do not show. Transparent pixels keep whatever is
  drawn underneath.
- **Feature labels.** `render_pane` accepts `label_features`: `"none"` (the
  default) draws no labels, `"index"` draws `#0, #1, ...` on each feature — the
  exact indices `patch_geo_features` addresses — and `"id"` draws the feature's
  own id. On a multi-layer map each label carries an `L{n}` prefix for its layer
  (for example `L1#3`), where `n` counts the rendered vector layers from 1:
  hidden, raster and unreadable layers are not counted. Labels avoid collisions
  by hiding the lower-priority one when two would overlap. At most
  `MAX_GEO_LABELS = 200` labels are drawn; a footer note says when more were
  omitted.

## TIFF text regions

A pane whose card holds an `ocr.tiff_text_regions` or `ocr.tiff_recognized_text`
artifact draws with content kind `tiff_text`. The server draws it with the region
inspection service that also answers `regions/inspect` for agents. The browser's
TIFF text renderer draws its own overlay and does not call that service, so the
two are not pixel-identical.

- **Raster-first default.** When the payload carries a preprocessed `raster` ref,
  regions are drawn on the raster; otherwise on the `source` TIFF. This
  preference is the part that matches the browser's `rasterRef ?? sourceRef`
  fallback.
- **Selection highlight.** Region items in the session selection (matching the
  pane's artifact, or with no artifact id) are passed as `highlight_indices` and
  drawn in the highlight color. Selections targeting a different artifact are
  ignored.
- **Viewport cropping.** An image viewport on the payload's page is converted
  from page fractions to a native pixel rectangle and passed as the inspection
  crop. A viewport targeting another page is ignored and the summary notes it;
  the artifact's own `window` is shown instead.
- **Overview allowed.** The inspection runs with `allow_overview=True`, so a
  zoomed-out viewport that exceeds the native decode cap still returns a picture
  (cut from the page overview) rather than failing.
- **Shared overlay rendering.** The returned PNG comes from
  `ArtifactRegionService.inspect`, the same code path as the region inspection
  REST endpoint. Failures — missing tiler, malformed payload, source errors —
  degrade to a `FallbackPaneSpec` like any other content kind.

## The X-Grafy-Render header

The media type is `image/png`; the description is JSON in `X-Grafy-Render`, as in
the source-view header, because it is not an OpenAPI component. `grafy_client`
rejects a non-PNG body or a missing/malformed header as a `GrafyClientError` — a
picture whose pixels nobody can name is never returned. Three shapes, told apart
by their literal `kind`: `CanvasRenderMeta` (world bounds, counts, visible ids),
`ViewRenderMeta` (panes, session, active pane) and `PaneRenderMeta` (content,
counts, one-line `summary`). `truncated: true` means the draw left something out
by a limit below; the limits never produce a partial claim of completeness.
`grafy_api.features.renders.models` and `grafy_client.renders` are kept equal by hand, the
way `SourceViewResponse` and `SourceViewMeta` are.

## Bounds

A render is a synchronous request an agent can spam, so every axis is capped:

- Both sides are 256 to 1600 pixels (defaults 1280×800 for canvas and view,
  1024×768 for a pane), and the picture never exceeds 1,920,000 pixels
  (1600×1200); the route refuses beyond that rather than rescaling.
- A geo pane draws at most 5,000 features and a table pane at most 40 rows;
  beyond that it draws a sample and sets `truncated`. The description reports
  counts, so unseen rows and features are named, not hidden.
- Tiled map layers share one allowance per pane: 64 map tiles, 8 at a time, and
  32 MiB of responses. When the layers together need more tiles, the hungriest
  one drops a zoom level first; a layer that cannot fit at its lowest zoom is
  left out. Each layer gets its own share of the 8 slots, so a slow server cannot
  hold back the others.
- Tiled map layers also share one 4.5-second deadline per pane, and 9 seconds
  across the panes of a View. The deadline is much shorter than the render
  timeout, so a hanging WMS costs its own tiles and not the picture: finished
  tiles are kept, the rest are cancelled and the features still draw.
- Every tile, layer or sheet that is missing for one of these reasons, or because
  its server failed or sent something that is not a usable picture, sets
  `truncated`. A tile where the source simply holds no pixels does not.
- Draws run behind a two-slot concurrency semaphore: at capacity a caller gets a
  busy answer with `Retry-After: 2`, never a queue behind unbounded work, and
  each draw has a 15-second wall-clock timeout rather than pinning a worker.
  A canvas draw focuses on at most 64 named nodes.
- Nothing is cached across callers or draws; responses carry a private
  `Cache-Control` only.

The MCP tools return the PNG as image content and the parsed description as text
and structured content together, so an agent never holds a picture it cannot
address.
