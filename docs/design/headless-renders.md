# Headless renders of canvas, panes and Views

An MCP agent works in Workspaces nobody is looking at (issue #503, stage 5).
`render_canvas`, `render_view` and `render_pane` answer it with the same picture a
person would see: the server draws a Graph's canvas, a saved View's split layout
or one pane as a PNG, with no browser and no connected human. Like every MCP tool
they are calls over REST (ADR 0023): `grafy_client` reaches
`/v1/workspaces/{ws}/projects/{p}/graphs/{g}/render`,
`.../views/{v}/render` and `.../views/{v}/panes/{pane}/render`, so the
`view_project` capability, the PAT scope intersection and the Workspace scoping
live in the routes and the render service, once.

## Parity with the Workbench, not with a screenshot

The picture must mean what the Workbench's picture means, so the server draws from
the same durable state a browser reads:

- **Canvas.** Nodes, cards, edges and annotations are placed by the graph
  document's layout; the description carries the `world_bounds` rectangle the
  pixels cover, so a coordinate read off the picture maps back to canvas
  coordinates. `node_ids` restricts a draw to named nodes and their wires and
  cards; counts and `visible_node_ids` say exactly what made the cut.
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
- A WMS layer is drawn from at most 64 map tiles, fetched through the same
  egress-checked route the browser uses. The zoom drops until the layer's bounds
  fit that budget; a layer that cannot fit at its lowest zoom is left out. A tile
  that fails is skipped, so a broken remote server never fails the render.
- Draws run behind a two-slot concurrency semaphore: at capacity a caller gets a
  busy answer with `Retry-After: 2`, never a queue behind unbounded work, and
  each draw has a 15-second wall-clock timeout rather than pinning a worker.
  A canvas draw focuses on at most 64 named nodes.
- Nothing is cached across callers or draws; responses carry a private
  `Cache-Control` only.

The MCP tools return the PNG as image content and the parsed description as text
and structured content together, so an agent never holds a picture it cannot
address.
