# Connect an MCP client to Grafy

The API serves a Model Context Protocol server over stateless Streamable HTTP with
JSON responses. Every tool acts as your token through the same REST routes the
Workbench uses, so a tool can do exactly what the token could do over HTTP and
nothing more. A personal access token is bound to one Workspace, and every tool takes
that Workspace from the token, never from an argument. See ADR 0023.

## Get a token

Locally, once you have signed in to this database through dev login, run
`just dev-pat`. It mints a new PAT for the `dev` user's personal Workspace and prints
it with the workspace id. It
defaults to the `view_project` scope and a one-day lifetime; repeat `--scope` for more
capabilities and `--name` labels it in the UI. Run it from the same checkout and with
the same settings as the API.

```bash
just dev-pat --json --name 'Claude Code' \
  --scope view_project --scope view_artifacts --scope view_runs
```

The JSON contains `token` and `workspace_id`. The requested lifetime must fit
`GRAFY_PERSONAL_ACCESS_TOKEN_MAX_LIFETIME_SECONDS`.

In a deployment, sign in to the Workbench and create the token under **Settings →
Access tokens**. That screen is the only way in: the token routes accept a browser session, not a token, so a PAT
cannot mint another PAT.

Grant only the scopes a client needs. A token can hold any of:

| Purpose | Scopes |
| --- | --- |
| Read projects, canvases, results | `view_project`, `view_artifacts`, `view_runs` |
| Edit canvases, create projects | `edit_project`, `create_project` |
| Checkpoints and restore | `checkpoint_project` |
| Start and cancel runs | `start_run`, `cancel_run` |
| Node secrets | `manage_secrets` |

Effective permission is the token's scopes intersected with the holder's Workspace
role, so an editor token in a viewer's Workspace still cannot edit. Revoke a token on
the same **Access tokens** screen; anything using it stops at once. Tokens also expire
on their own.

## Connect a client

**Settings → MCP** shows the endpoint for the page you are on and a copyable snippet for
Claude Code, Codex and other clients; the steps below are the same thing.

The endpoint is `/mcp` on the API, and `/api/mcp` behind the gateway:

- Local: `http://localhost:8000/mcp`
- Deployment: `https://your-grafy-host/api/mcp`

Authenticate with `Authorization: Bearer <token>`. With Claude Code:

```bash
claude mcp add --transport http grafy http://localhost:8000/mcp \
  --header "Authorization: Bearer $GRAFY_PAT"
```

Any Streamable-HTTP client takes the same shape as a JSON config entry:

```json
{
  "mcpServers": {
    "grafy": {
      "type": "http",
      "url": "https://your-grafy-host/api/mcp",
      "headers": { "Authorization": "Bearer ${GRAFY_PAT}" }
    }
  }
}
```

Keep the token out of committed files and out of shell history you share. The endpoint
refuses a request that also carries the browser session cookie, so signing in to the
Workbench never authorizes MCP.

## What the tools cover

| Area | Examples |
| --- | --- |
| discovery | `get_workspace`, `list_nodes`, `describe_node`, `list_packs`, `list_tasks` |
| projects | `list_projects`, `create_project`, `archive_project`, `restore_checkpoint` |
| authoring | `author_graph`, `apply_project_commands`, `checkpoint_project` |
| canvas | `get_canvas`, `add_nodes`, `connect`, `configure_node`, `move_items`, `arrange_canvas` |
| graphs | `create_graph`, `rename_graph`, `assign_to_graph`, `dissolve_graph`, `remove_graph` |
| views | `list_views`, `describe_view`, `save_view`, `revise_view`, `delete_view`, `call_view_tool` |
| runs | `start_run`, `wait_for_run`, `list_instances`, `get_instance_result`, `cancel_run` |
| library | `list_library`, `upload_file`, `reserve_upload`, `complete_upload`, `save_result_to_library`, `save_artifact_to_library`, `create_library_folder` |
| artifacts | `list_authorable_artifact_types`, `create_artifact`, `read_artifact_text`, `read_table_page`, `query_table`, `patch_table`, `diff_table`, `get_geo_render`, `query_geo_features`, `patch_geo_features`, `get_image_info` |
| independent inspections | `open_view_session`, `get_view_session`, `update_view_session`, `close_view_session` |
| rendered layouts | `render_canvas`, `render_view`, `render_pane` (with `label_features` for map labels) |
| source images | `get_source_info`, `view_source_image`, `view_source_region` |
| TIFF text regions | `inspect_tiff_regions`, `patch_tiff_regions`, `diff_tiff_regions` |
| review | `inspect_review_items`, `list_review_decisions`, `propose_review_decisions`, `handback_review_decision` |
| secrets | `get_node_secrets`, `bind_node_secret`, `verify_node_secret` |

A Project is one canvas (ADR 0041). A Graph is a named frame on it, and a step outside
every frame is loose. Ids are unique on the whole canvas, so node, card and note tools
take only an id. `author_graph` writes one Graph and leaves the rest of the canvas as it
is. `dissolve_graph` removes a frame and keeps its members; `remove_graph` removes them
too. Both refuse while a call node still calls the Graph.

`author_graph`, `add_nodes`, `add_call_node`, `add_card` and `add_note` place whatever
has no `x` and `y` on free canvas and move nothing that is already there.
`arrange_canvas` lays out the whole canvas again, each Graph as one block, or only the
Graph you name.

The server also offers a `build-graph` prompt that plans a Graph for a goal, and two
resources: `grafy://catalog` (every node the Workspace can use, with its ports) and
`grafy://projects/{project_id}/canvas`. Artifacts are referenced as
`id@version`, for example `file.csv@1`.

## Upload a file

Use `upload_file` for up to 2 MiB of decoded data on deployments that accept
bytes at the API. For larger files or any file on S3/MinIO, use a client that
can stream a raw HTTP PUT between two MCP calls. Both calls require `edit_project`.

1. Call `reserve_upload(filename="rows.csv", byte_size=4)` for the four bytes
   `x\n1\n`. Use the exact file length. The extension selects the format, and
   the API infers the MIME type unless you pass `content_type`.
2. Before `expires_at`, PUT the raw bytes to `url` with the returned `headers`.
   Avoid base64 and multipart encoding.
   - For `kind="storage"`, use the signed URL unchanged in a client without
     cookies or an Authorization header. Preserve `If-None-Match: *`. The URL
     grants temporary create-only access. Keep it out of logs and shell history.
   - For `kind="api"`, resolve the relative path against your Grafy API origin.
     Use a client with bearer authentication configured in its credential store.
     Keep the PAT out of tool arguments and shell commands.
3. After the PUT succeeds, call `complete_upload(upload_id=...)` with the ID
   from the reservation. It saves to the Library by default. Pass `folder_id`
   to file the item. Use the returned `artifact_id` and `artifact_type` with
   `place_artifacts`, which can look up the hash in the Library.

With `save_to_library=false`, omit `folder_id`. The result has a null
`content_hash`. Pass the SHA-256 hex digest of the original bytes as
`content_hash` to `place_artifacts`, or call `save_artifact_to_library` first.

## Build a Named view and call its tool

A Named view is a saved split layout shared by everyone in the Project (ADR 0030).
Its `live-tool` pane binds a Node or a Graph, and `call_view_tool` computes
that binding on temporary arguments: no Run, no edit, and no call node on the canvas (ADR 0032). Reading views needs `view_project`; saving, revising and
deleting need `edit_project`; calling needs `view_project` and `start_run`, and
reading a table result also needs `view_artifacts`.

1. `list_views(project_id)` lists each view's `id`, `version`, panes and bound tools.
   Pass the `view` field from `describe_view` directly to `save_view` with its
   sibling `version` as `expected_version`. The separate `tools` map describes
   each live pane by id, including inputs, outputs and binding problems.
2. `save_view(project_id, view)` creates a view (omit `view.id`) or
   replaces one. `layout` nests splits around pane ids:
   `{"axis": "row", "ratio": 0.6, "first": "map", "second": "lookup"}`; omit it
   for equal columns. `row` puts `first` left of `second`, `col` puts it above.
   A pane's `source` is one of `output`, `card`, `node`, `decision-queue`,
   `review-slot`, `live-tool` or `flow`:
   - `{"kind": "live-tool", "node_id": "n"}`: a Node of the canvas.
   - `{"kind": "live-tool", "graph_id": "g"}`: a Graph itself, on the ports its
     steps leave open. Set `output_port`, and
     `output_id_column`, `output_label_column`, `output_lon_column` and
     `output_lat_column` when its table does not use `id`, `label`, `lon`, `lat`.
     `target_map_pane_ids` names the map panes that get overlays; `[]` means
     results only.
3. `revise_view(..., expected_version, operations)` changes part of a view and keeps
   the rest: `add_pane`, `update_pane` (including a `tool` patch of the binding),
   `remove_pane`, `set_layout`, `set_split`, `set_coordinator`, `set_title`.
4. `call_view_tool(project_id, view_id, pane_id, arguments)` computes the
   pane's tool. An argument is `{"port": "...", "artifact": {...}}`, a `sequence`
   of artifacts, or an `inline` JSON value. A table output comes back as
   `candidates` rows (`preview_rows`, at most 100); `read_table_page` on the output's
   artifact id reads further. Unchanged computations can reuse cached results.
   Calling a tool explicitly authorizes that invocation. `has_http_egress` describes
   the direct operator only. A null value means unknown. A nested Graph or provider
   may still contact a network service.
5. `delete_view(..., expected_version)` removes it. Nodes, cards and results stay, and
   `restore_checkpoint` brings the view back.

Replacing, revising and deleting need the view's current `version`. If someone else
changed the view, the tool answers with a conflict and writes nothing; `describe_view`
again and re-apply your change. An edit elsewhere on the canvas does not conflict, and a
view write touches nothing but the view. A view with a bound Graph or Node that is later removed loses that pane
and keeps the rest, as in the Workbench.

A Graph declares no interface of its own: its ports are the ports its
steps leave open. Author one with `author_graph(..., open_inputs=True)`, so
required inputs left unconnected become the Graph's inputs, and place it with
`add_call_node`, which returns the derived `ports` (names, titles, types and
whether each is required) to wire by name.

## Follow an inspection or work without a browser

After a server upgrade, reconnect the client and refresh `tools/list`. Look for
`open_view_session`, `render_pane` and `propose_review_decisions`. If a host
caches tools for the lifetime of a conversation, start a fresh conversation in
that host. Grafy itself does not require a new conversation. Use a client that
passes MCP image blocks to a vision-capable model.

1. With `view_project` and `view_artifacts`, use `list_views` and `describe_view`
   to find the View and pane ids. To build or change a layout, also grant
   `edit_project`. Open the saved layout with `open_view_session(project_id,
   view_id)`. Keep the returned session id and revision.
2. Call `update_view_session` with that revision. This example frames the top
   left fifth of the first page horizontally and its top tenth vertically.
   Substitute your ids and the latest revision.

   ```json
   {
     "project_id": "<project UUID>",
     "session_id": "<session UUID>",
     "expected_revision": 1,
     "active_pane_id": "scan",
     "panes": [{
       "pane_id": "scan",
       "viewport": {"kind":"image","page":0,"x":0,"y":0,"width":0.2,"height":0.1}
     }]
   }
   ```

3. Use fractions of the upright page for image viewports, longitude then
   latitude for map centers, and zero-based indices for rows. To clear a
   selection or viewport send `null`. Clear filters with `[]`. On conflict,
   read `get_view_session` before deciding whether to repeat the edit.
4. Use `render_view` or `render_pane` with the session id and compare the
   returned `session_revision` with the update. Omit the id for the saved
   layout. `render_canvas` returns the canvas, or one Graph of it, with world bounds.
   These PNGs are drawn on the server and can include placeholders. Use
   `view_source_region` for the actual source pixels.
5. In the Workbench, open the avatars and choose **Follow** on the agent.
   **Take over** keeps a local copy. Use **Clear inspection** to release its
   shared filters and candidate list. Following alone never invokes a lookup.
   To publish candidates deliberately, pass `session_id` and
   `expected_revision` together to `call_view_tool`. This requires
   `start_run` and may send data outside Grafy. Check `has_http_egress` first.
6. Close with `close_view_session`. The session expires after five minutes
   without an update. Reading it does not extend its lifetime.

## Look at scans, images and PDFs

Three read-only tools show an agent what a person sees on the canvas. They work for
TIFF/COG scans (including large tiled ones), PNG/JPEG/WebP/GIF/BMP images and PDFs,
and need the `view_artifacts` scope on the token; an artifact in another Workspace
is a 404 whatever the token.

- `get_source_info(artifact_id, page=0)` returns the page's pixel size, the page
  count, the georeference of a TIFF and the limits, without a picture.
- `view_source_image(artifact_id, page=0, max_edge=1024)` returns the whole page as
  a PNG at most `max_edge` (64 to 1024) pixels on its longer side.
- `view_source_region(artifact_id, x, y, width, height, page=0, max_edge=1024)`
  returns exactly that pixel rectangle at native resolution.

Each picture is an MCP image content block (`image/png`) followed by a text block,
and the same description as structured content:

```json
{
  "artifact_id": "…", "source_kind": "tiff", "media_type": "image/tiff",
  "page": 0, "page_count": 3, "source_width": 40000, "source_height": 30000,
  "region": {"x": 12000, "y": 8000, "width": 800, "height": 600},
  "output_width": 800, "output_height": 600, "scale": 1.0,
  "georeferenced": true, "bounds_wgs84": [14.0, 49.0, 24.0, 55.0],
  "placement": {"affine": [2.0, 0.0, 500000.0, 0.0, -2.0, 6000000.0], "crs": "EPSG:2180"}
}
```

Pixels are zero-based from the top-left, x right and y down, and a rectangle is
half-open (`[x, x + width)`). `region` is the source rectangle shown; `scale` is
picture pixels per source pixel (at most 1; a picture is never enlarged), so picture
pixel `(u, v)` is source pixel `(region.x + u / scale, region.y + v / scale)`. A
raster image is measured upright (EXIF orientation applied) and a PDF page at the
resolution of its page preview. For a georeferenced TIFF, `placement.affine` maps
crop-local pixel corners at native resolution to `crs`.

Limits: a region holds at most 1,000,000 source pixels (for example 1000 × 1000) and
must lie inside the page. It is refused, never clipped. To scan a bigger area, look at
the overview first and then at several regions. The API never decodes a TIFF whole:
the overview is the tiler's thumbnail and a region is a native window, so a TIFF
needs the tiler (a deployment without one answers 501) and only 8-bit gray or RGB
pages. Design notes: `docs/design/mcp-source-views.md`.

## Patch and compare tables

`patch_table` edits a `table.data@1` artifact and stores the result as a new immutable
artifact; the base is never modified. It needs `edit_project` and `view_artifacts`.
The 1 to 100 operations are validated and applied as one atomic batch. Row indices
are zero-based indices into the base table, and columns are exact ids, never display
titles. After a `rename_column`, later operations in the same batch still use the old
id; only a cell may name a column added by that batch. Continue from the returned
`artifact_id`, because later patches address the new table's indices.

A batch holds at most 100 ops. The base may be at most 16 MiB and 50,000 rows; the
result may be at most 4 MiB and 1,000 columns. A base over 4 MiB (up to 16 MiB) is
therefore accepted only when the result fits within 4 MiB.

```json
{
  "artifact_id": "<base table UUID>",
  "ops": [
    {"op": "set_cell", "row_index": 0, "column": "name", "value": null},
    {"op": "update_row", "row_index": 1, "values": {"name": "New name"}},
    {"op": "add_row", "values": {"name": "Added"}, "insert_at": null},
    {"op": "delete_row", "row_index": 2, "reason": "duplicate"},
    {"op": "add_column", "name": "checked", "type": "text", "default": "pending"},
    {"op": "rename_column", "old_name": "n", "new_name": "count"},
    {"op": "delete_column", "name": "obsolete"}
  ],
  "expected_content_hash": "<base content hash>"
}
```

An explicit `value: null` clears a cell. `expected_content_hash` refuses a stale base
with 409. The receipt includes row and column counts, the row-index runs, added,
modified and deleted rows, column renames, and per-op counts.

`diff_table` needs only `view_artifacts`. Its default `baseline: "parent"` compares a
patched table with the artifact it was derived from; `"origin"` walks to the lineage
root. Pass `against: "<table UUID>"` to compare with an explicit table instead of
`parent` (it cannot be combined with `origin`). Each input may be at most 16 MiB,
and together they may contain at most 5,000,000 cells. `limit` defaults to 200 and
bounds one budget of preview cells across modified cells, deleted rows and added rows.
Summary counts remain complete, and `truncated` reports omitted previews.

## Propose decisions for a person to verify

A Review decisions step (`table.apply_decisions@1`) keeps one decisions table,
keyed by the step's key column. `inspect_review_items` and `list_review_decisions`
read the queue; `propose_review_decisions` and `handback_review_decision` write
proposals and handbacks. Reading needs `view_project` and `view_artifacts`.
Proposing and handing back also need `edit_project`.

`inspect_review_items` pages keys in queue order (`status: "pending"` by default,
`offset: 0`, `limit: 10`, at most 25). Undecided and `needs_review` records count as
pending. Status filters select live queue keys only. A saved decision whose item was
removed has `orphan: true` and remains readable by an exact `record_key` (which ignores
`status`, including keys containing slashes) or with `status: null`. Each item includes
its recorded decision, evidence hashes, `orphan`, item `rows`, and group or related
`candidates`. Rows have `row_index` and `cells`; candidates also have `id`,
`source`, `row_index` and `evidence_hash`, ready for a proposal. The tool returns at
most 20 rows and 20 candidates per item, 100 of each per call, 25 columns per query
and 256 characters per cell. Item and response `truncated` flags report every cap.
`next_offset` is null at the end; when a 100-row or 100-candidate budget stops a page
early, it points at the first unfetched item.

`propose_review_decisions` files 1 to 50 rows with status `proposed`. Each row
can carry evidence (a summary, a confidence from 0 to 1, and sources) and an
inspection context (the view, pane, selection and viewport you were looking at).
Those rows are not gold. `table.apply_decisions@1` leaves `proposed` and
`handback` out of its verified output and does not apply them to the source row.
A person accepts, corrects, rejects or hands a record back in the Workbench.
Accept becomes `approved`. A field edit saved from Review becomes `edited`.
Both are gold. A proposal on a record that already has a human decision comes
back as a conflict. Hand it back from Review before proposing again.

Use `lon` and `lat` together, or omit both, for a proposed point. `field_overrides`
names exact editable item column ids. A decision stores coordinates in only one
place: a complete point or coordinate cells in `field_overrides`, never both. The
server validates coordinate ranges, column types, override targets and this rule
before storing any part of the batch; invalid proposals return 422. Pair a
`picked_candidate` id with `picked_candidate_source` (`group` or `related`), and use
the item or selected candidate's `evidence_hash` as `based_on_hash` to reject changed
evidence.

`handback_review_decision` sets one record to `handback` with a note. Use it
when you cannot decide. Pass the record key as you read it, including spaces
and slashes. The key goes in the request body, so a slash stays one record.

`list_review_decisions` returns only recorded rows, plus counts for the whole
queue (`pending`, `proposed`, `handback`, `verified`, `rejected`, `total`); a fresh
pending queue therefore lists no decision rows. `verified` means `approved`,
`picked`, `manual_pin` and `edited`. Narrow recorded rows with `status` or
`record_key`, and use `inspect_review_items` for pending cells and pagination.
Design notes: `docs/design/research-review-proposals.md`.

For a batch of map labels, store each crop as a `source_region` with its
`artifact_id`, `content_hash`, `label`, zero-based `page` and pixel `region`
(`x`, `y`, `width`, `height`). Capture the corresponding `inspection_context`
for **each record** before moving on. Include the Graph and View ids, active
pane id and the session's returned `panes`. Passing only a batch-level
`session_id` gives every proposal without its own context the same current
inspection. Keep the saved View available so a reviewer can reopen the
recorded location even after the session closes.

## Troubleshooting

- **401 from the endpoint.** The bearer token is missing, expired, revoked, or not a
  PAT — or the request also carries the browser session cookie.
- **A tool error containing 403.** The token lacks that scope, or the holder's role
  does not have the capability in this Workspace.
- **A 409 on a canvas edit.** The Graph changed since you read it. Call `get_canvas`
  again and retry against the new head; a stale edit is refused rather than
  overwriting someone else's change.
- **A 413 on a source view.** The region holds more than 1,000,000 pixels, or the
  source is over the decode limits (64 MiB, 89 million pixels). Ask for a smaller
  rectangle.
- **A 422 on a source view.** The rectangle is not inside the page, or the file is
  unreadable; `get_source_info` gives the page size.
- **A 413 on MCP or an inline upload error.** JSON-RPC requests are capped at
  4 MiB and inline files at 2 MiB. [Stage the file](#upload-a-file) instead.
  A 413 from `reserve_upload` means the file exceeds the deployment's upload limit.
- **A signed PUT fails.** Check the exact URL, required headers and expiry.
  Reserve again if it expired before sending. If the PUT already succeeded,
  complete the existing upload instead of overwriting the object.
