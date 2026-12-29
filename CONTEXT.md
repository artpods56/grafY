# Grafy Workbench Context

## Product scope

The active product is the typed artifact-graph workbench. This repository
intentionally contains only that product slice; legacy extraction pipelines,
Dagster jobs, distributed workers, experiments, and compatibility modules are
outside its scope.

## Domain vocabulary

### Accepted identity vocabulary

These terms are product vocabulary for authentication and tenancy. They are
distinct from the filesystem/workbench data root (`Settings.workspace` /
Compose volume): that path stores runtime files; it is not a collaboration
boundary.

| Term | Meaning |
| --- | --- |
| `User` | Internal account provisioned only after a valid OIDC callback. Profile email/display name are not authorization keys and never link identities. An issuer-asserted email domain may grant membership in a configured shared Workspace. |
| `Operator` | Deployment-level account named in `GRAFY_OPERATOR_EMAILS` by its issuer-asserted email, without requiring `email_verified` (the same trust as domain Workspace grants). Only an operator may disable or re-enable a `User`, through `/v1/admin/users/{id}`; it is not a Workspace role, carries no Workspace access, and is never conferred by a PAT. An operator cannot disable their own account. |
| `FeedbackReport` | What a signed-in `User` sends from the app about one picked screen element or a whole page: kind, message, the element's description, and optionally a cropped screenshot. It belongs to the deployment, not to a Workspace: the Workspace the page was in is recorded as context after checking the reporter's membership. Only an `Operator` reads, resolves, reopens, links to a GitHub issue, sends it to the private feedback repository, or deletes one, at `/workspaces/{slug}/admin/feedback`. |
| `OidcIdentity` | Exact `(issuer, subject)` link from the configured OpenID Connect provider to one `User`. |
| `Workspace` | Sole collaboration and tenancy boundary. `personal` has one owner and no other members; `shared` holds `viewer` / `editor` / `owner` memberships. |
| `WorkspaceMembership` | Active or revoked role of one user in one workspace, with a monotonic authorization version. |
| `Graph` | Primary user object and post-login destination. Every graph is durably owned by exactly one Workspace even when that Workspace is presented as `My graphs` or a Team save/share location. |
| `GraphFolder` | Optional one-level organization of graphs inside exactly one Workspace. A graph with no folder is `Unfiled`; folders never nest and never widen access. |
| `GraphOrganization` | Workspace-shared graph metadata for optional folder assignment and archive lifecycle state. It is separate from the collaborative graph document and its immutable checkpoints. |
| `UserGraphState` | Per-user state for one workspace-owned graph: starred and last-opened activity. It is never shared graph state and never grants access. |
| `OidcLoginTransaction` | Short-lived, single-use Authorization Code + PKCE handshake state. |
| `AuthSession` | Opaque, revocable browser session (raw secret never persisted). |
| `PersonalAccessToken` (`PAT`) | Workspace-bound bearer credential for SDK, CLI, MCP, and other non-browser HTTP automation; effective permission is token scope ∩ current membership. |
| `SecurityAuditEvent` | Metadata-only security audit row; never stores credentials, provider payloads, or command/config bodies. |
| `GraphRoomSession` | Ephemeral WebSocket participant identity inside one `(workspace_id, graph_id)` collaboration room. |
| Capability | Permission derived from Workspace membership and intersected with PAT scopes. Examples include `edit_project`, `start_run` and `join_project_room`. A browser session can have `submit_decisions` independently of `edit_project`. |

“Team” and “organization” in conversation both mean a shared workspace. There is
no second grouping aggregate, per-graph ACL, or public-link grant in the first
delivery.

### Artifact

A typed, versioned value that a node can produce or consume and that a user or
agent can author when its registered type accepts JSON authoring. Its payload
may be inline or stored as content. Its artifact type and schema version are
always explicit. Authoring an edit creates a new immutable artifact in the
same Workspace and can record a reference to the prior artifact as provenance.

### Evaluation

An evaluation node compares a prediction with a reference using a typed scorer
provider. Mapped inputs pair by position. Give each item a stable key when
comparing runs. An evaluation summary keeps the per-item scores for paired
comparisons and pools the scorer's counts for dataset-level metrics. TIFF OCR
uses region exact match as its primary metric across text and blank tiles.
Only regions with reference text contribute to transcription scores such as
character error rate. Blank specificity counts spurious readings separately.

### Artifact type

The contract for an artifact payload. It owns the stable type id, schema
version, payload schema, display title, materialized JSON shape, declared field
projections and exports, and an exact portable bundle format/version. Another
Plugin may reference the type only by carrying the same complete serialized
contract as an artifact-type dependency; a matching id/version with different
contract bytes is a collision. Versioned conversions between artifact types
are deployment-owned canonical behavior, not an asset of either endpoint's
family.

An inline artifact type also declares every field that contains persisted
artifact references, including the JSON path, target artifact type, and whether
the field contains one reference or many. Isolated execution follows only these
declared references. It stages the exact referenced artifacts as read-only
dependencies in the guest artifact store, without turning them into extra node
ports or granting access to unrelated Workspace artifacts.

`html.page@1` stores the artifacts its template reads under `sources`, keyed by the name the page's author chose. Those names and target types vary, so the type declares no artifact-reference field, and copy, deletion and retention do not follow them.

An artifact type is a payload contract, so two nodes that move the same payload
share one type. A second type id for an identical contract is a catalog bug, not
a Plugin namespace: an image Plugin that declares `photos.shot@1` over the
`image.raster@1` payload cannot connect to nodes that expect a raster.
Specialized types exist only where the contract differs, as `geo.feature_collection@1`
(exact WGS84 geometry rather than pixels) and `geo.map_layer@1` (a drawing recipe
rather than pixels) do. A node does not escape this by declaring a type variable: `T`
belongs to generic operations such as Collect, Slice, and Pick. The same holds
for file formats: one deployment-wide type per format, so two plugins that read
CSV share one CSV artifact type instead of each shipping their own.

### File format artifact

An artifact type whose id names a file container: `file.csv@1`, `file.geojson@1`,
`file.tiff@1`. Its contract is encoded bytes plus the declared format, never an
interpreted payload, so a `file.csv@1` artifact is not a Table artifact and a
`file.tiff@1` artifact is not a raster. The `file.` prefix is the marker for the
whole family: an id under `file.*` names a container and every other id names an
interpreted payload, so the type alone says whether anything has interpreted the
bytes yet.

Ingest is extension-driven: the deployment maps a known extension to its format
type, checks the content against it, and rejects the upload when the two
disagree. Where content cannot confirm a format, as with CSV or plain text, the
extension decides. One format can answer to several extension strings, so `.jpg`
and `.jpeg` both produce `file.jpeg@1`, and `.tif` and `.tiff` both produce
`file.tiff@1`. A plugin claims `.las` by declaring that mapping rather than by
shipping an upload node.
Configurable interpretation is a visible node, so `file.csv@1` becomes
`table.data@1` through an import node whose delimiter and header choices the
user can see and change; parameterless container conversions such as
`file.txt@1` to `scalar.text@1` and `file.{png,jpeg,webp,tiff,bmp}@1` to
`image.raster@1` run as canonical artifact conversions on the edge.
_Avoid_: upload artifact, source node

### File JSON artifact

`file.json@1` is the container for a `.json` file. Ingest confirms the bytes
parse as a JSON object or array. It does not assert GeoJSON or SGKP shape.
_Avoid_: json file, generic json

### Extension claim

The mapping a `file.*` artifact type declares from one extension string to
itself, carried in the artifact type contract and registered with the type. One
extension maps to exactly one format type, so a type cannot claim an extension
the deployment already holds, and composition refuses a family whose claim would
collide. A claim states which bytes belong to the format.
Confirming those bytes is the format's own rule.
_Avoid_: file type registration, extension mapping, upload node

### Confirmation rule

The closed check a file format artifact declares for its bytes: `magic`, `json`,
`json_document`, or `none`. `json` means a JSON object, `json_document` means a
JSON object or array, and `magic` means the bytes match a declared signature.
Agreement is a prefix check rather than a full parse, so a truncated or corrupt
file fails in the edge conversion or in the visible import node.

### File blob artifact

The format type for bytes whose extension the deployment does not recognize:
`file.blob@1`. It is the fallback member of the same family and carries the same
reading, that nothing has interpreted these bytes yet. A blob has no domain
meaning and projects no fields. Recognizing the format later does not rewrite a
stored blob: a Plugin that claims an extension types the next upload, and rows
already stored stay `file.blob@1`. Nothing claims those bytes afterwards. No port
takes a blob and no node retypes one, so they reach no typed node until the
deployment claims their extension and they are uploaded again. A blob never gains
a format in place.
_Avoid_: opaque file, raw file

### Artifact bundle contract

The provider-neutral wire and storage shape used to move one artifact value
across a release runtime boundary. Canonical JSON values use
`inline-json@1`; structured tables use `table-bundle@1`. A bundle format is
independent from the artifact type id, and runtime support is selected by the
exact format/version rather than a hard-coded list of type names. A release is
not runnable when any required bundle adapter is unavailable.

### Artifact reference

A lightweight reference to a persisted artifact. Graph execution moves
references between nodes and materializes Python values only at a node input.

### Origin

A node input satisfied by a direct reference to a Library artifact instead of by
an edge from an upstream node. A Corrections step's corrected artifacts also reach it
as an origin that no card owns (see Correction). A person authors a keyed decision
table (`table.data@1`) in Stage for `table.apply_decisions@1` (builtin Table
family) and attaches it the same way, as a cardless origin on that step's
`decisions` port. The step writes `resolved` and `decisions`. `decisions` holds
the human-verified gold rows, pending and rejected omitted, for an evaluation
node such as `eval.geo_points`. An origin holds the exact `ArtifactRef` or
`ArtifactRefSequence` the user placed there, plus a declared artifact conversion
path when the artifact's type is not already one the input accepts, and it adds
no node to the Graph; on a `many` port, several artifacts group into one
sequence. It names an artifact by identity rather than searching for one. An origin and an
enabled edge never satisfy the same input, though a disabled edge may wait beside
one. An origin whose artifact can no longer be read stays in the Graph document
exactly as written and leaves its input unsatisfied. An origin therefore belongs
to the Workspace that owns its artifact: copying a graph into another Workspace
drops the origin and leaves that input unsatisfied, rather than moving bytes
across the tenancy boundary.
_Avoid_: source node, source operator, input node

### Correction

A person's fix to one item of a step's output, saved in Review as a new artifact
derived from the reading it corrects. A **Corrections** step
(`sequence.apply_corrections` for a list, `value.apply_correction` for a single
output) placed after the producer reads the output and the corrected artifacts,
and hands on the output with each fix in place. It keys a fix by the source item
the producer read, so the fix stays when that item is read again and never lands
on another item; an item it cannot match keeps the producer's reading. The
corrected artifacts reach it through a cardless origin. Copying to another
Workspace and portable export drop corrections (ADR 0028).
_Avoid_: edit, override, patch

### Project

The Workspace-owned collaborative document and the unit of append-only
checkpoints. A Project owns its Graphs, data references and Views. Folders,
archive, starring and last-opened state attach to it. Every Project belongs to
one Workspace. Workspace membership, token scope and capability govern access.
There is no per-Project ACL.

Deleting a Project moves it to the Workspace Trash. Only members with
`delete_project` can list or restore trashed Projects. Trash hides a Project
from ordinary reads and editing. Its draft, checkpoints, Run results and
Library references remain intact. Restoration keeps the same Project identity
and archive state. There is no automatic expiry.
_Avoid_: saved graph, workspace document, canvas

### Canvas

The Project's authoring surface. It shows one stored graph definition at a time
and can hold loose steps, connected anonymous graphs, named graphs, notes and
data cards together. Opening the Project without a target shows the first
definition. The definitions are peers: each can be opened, run, renamed, deleted
while another remains and nothing calls it, or called by a sibling.

### Graph

A named part of a Project's canvas, drawn as a frame around its members and callable
as a step where it stands (ADR 0041). Every node, card and note names its Graph in
`graph_id`, or stands **loose** beside them all. A node's Graph decides what the Graph
computes; a card's or note's only decides which frame it moves and folds with.
Naming loose steps, moving one to another Graph or dissolving a Graph loses no result.
Graph names are unique in a Project, ignoring case. The frame follows its members and
has no stored size.

Its ports are derived from its own nodes and the wires between them (see Exposed
port). A Graph can be run where it stands, called by a Call node or used by a View.
An **example** value or a wire from outside lets it run on the canvas and is left out
of a call; a **constant** goes along. A Graph that would mean something else once
called is refused as a step, with the reason.
_Avoid_: workflow, module, section

### Data

The Project tab contains source references and live results the author named
on connected output cards. Clearing a card's name removes it from this list.
Other outputs remain available under their steps in Graphs. The Library tab
shows the Workspace's resources. Saving a version to the Library is explicit.

### Call node

A node that runs a Graph of the same Project as one step. Its ports are that Graph's
exposed ports, derived from what the callee's steps leave open. The reference is
live: caller and callee are checkpointed together, so there is no release or pin.
The call relation is acyclic and a Graph that still has callers cannot be removed.
Changing a Graph's exposed ports surfaces the broken connections at its call sites
as connection issues instead of rejecting the edit. A call node never becomes an
instance. Expansion connects caller edges straight to the callee's inner nodes. A
View reference is presentation only and never counts as a caller.

### Exposed port

A port of a Graph that a caller can wire to. An input port is exposed when no enabled
edge from inside the Graph and no constant feeds it; an output port is exposed when no
enabled edge inside the Graph leaves it. Wires to the rest of the canvas do not count. Config ports are never exposed, and a held value
(an origin) hides the port rather than defaulting it. When a name collides with
another exposed port in the same direction, every colliding port is exposed as
`port@node_id` instead of bare. A call node's ports are its callee's exposed
ports, so a port left open at every level reaches the outermost caller. Exposed
names are looked up in the derived interface and never parsed (ADR 0040).
_Avoid_: boundary port, graph input, graph output

### Note

Text pinned to the canvas. It may belong to a Graph, which only makes it move and fold
with that frame.

### Node instance

`(project, call path, node id[, map index])`: the unit that owns a fingerprint and a
derived state. The call path is empty for a step on the canvas and names the call nodes
on the way there for a step inside a call, so a node called twice has an instance per
call beside its own. The Graph is not part of it.

### Fingerprint

A digest over a node instance's operator id and version, implementation identity,
config, secret state, artifact type bindings, ordered input plugs and, for each
incoming connection, the upstream fingerprint, projection and conversion path.
Origins contribute their artifact identity. Node ids, positions and the instance
key never enter it, so identical content with identical upstream shares one
fingerprint. A `NEVER`-cache node also carries its refresh generation. An operator
the build does not register is an error, never a default policy.

### Result store

Append-only map from fingerprint to the successful outputs of a computation,
scoped by Workspace. Entries are never mutated. Failures are recorded on the
instance, not in the store. The only mutable per-instance record is its pointer to
the last result and last failure, so a stale node keeps showing what it last
produced. The store subsumes the invocation cache and the materialized output
binding. Beside results it remembers each finished item of a mapped step under an
item key: the step's fingerprint with its mapped inputs masked, plus the ids of
the artifacts that item reads, plus its position only for an `index_sensitive`
operator (ADR 0027). A remembered item is never run again, so removing,
reordering or adding items reads only what is new, and any other change to the
step or its other inputs reads every item. Each instance also keeps an output
history: the last 20 results its pointer moved to, each with the Run, the person
and the public settings that produced it. Pointing back at a result already in the
history (an Undo) adds nothing, so the history records computations, not pointer
moves. It has no garbage collection yet; remembered items and history entries will
be among its roots.

### Instance state

Derived, never stored: **fresh** when the current fingerprint has a result,
**queued** or **running** while a computation for it is in flight, **failed** when
the last attempt at this fingerprint failed, otherwise **stale**. An edit during a
Run leaves the instance stale; the Run's result is stored under the fingerprint it
started with. A service node has no stored result, so stale is omitted: it shows
an in-flight or failed condition, or nothing.

### Refresh generation

The counter a `NEVER`-cache node carries in its fingerprint. Refreshing is a
Project command (`refresh_node`), so every participant sees it and a checkpoint
records it.

### Run

A demand for a set of target node instances to become fresh. It schedules only the
stale part of their upstream closure. Any number of Runs are active in one Project,
started by any member with `start_run`. Computations are single-flight per
fingerprint; cancelling a Run withdraws its demand and cancels a computation only
when no active Run still needs it. A Run record holds who started it, its targets
and its status (`running`, `succeeded`, `failed`, `cancelled`, `interrupted`); it
holds no outputs. On API restart unfinished Runs are marked `interrupted` and stored
results stay fresh.
_Avoid_: execution, workflow run

### Provider credential

A Provider credential belongs to exactly one Workspace. Workspace members with
`manage_secrets` can create, rotate, verify, and delete credentials and curate
field suggestions for supported providers. Members with `view_project` can
list credentials. A node secret binding selects a Workspace
credential or an explicitly selected deployment default. An unbound slot has
no usable key. Members with `edit_project` can change the binding, and members
with `start_run` can run using it. There are
no personal credential scopes or per-user node overrides. A Personal Workspace
keeps its credentials private through Workspace membership. Curated suggestions
are optional. A Graph editor can still ask for all live provider options.

### Library artifact

The artifact a Workspace owns, shown in the Library drawer. There is one Library
per Workspace and every member sees it. Any stored Workspace artifact is
eligible, including uploads, node results, and artifacts authored on the
canvas. A Library artifact is Workspace-owned and independent of any
Project: Projects reference it, and deleting a Project or a checkpoint
never deletes it. It is a retention root in its own right, so nothing
collects it while it sits in the Library. Saving into the Library promotes an
artifact that already exists in the Workspace. Identity is the exact
artifact reference, so saving the same artifact twice yields one Library
artifact, and picking one never means taking the newest artifact of a matching
type. An artifact has one placement in the Library, and moving it never changes
its reference. Removing an artifact from the Library clears its placement and
leaves the row and its bytes alone. Deleting a Library artifact is refused while
any Project head or checkpoint references it, and the refusal names those
Projects. When deletion succeeds, the row is removed. Only an exclusively
owned upload can release its bytes immediately after commit. Registered and
digest-addressed objects remain available to concurrent writers.
A forced delete removes the origin from each referencing Project head and
leaves the input unsatisfied.
_Avoid_: kept, saved asset, staged, library item, source

### Library folder

A named folder inside the Workspace's Library, used to organize Library
artifacts. Folders nest, and a folder may be empty. A folder holds no payload,
so it is not a retention root, and deleting an empty folder leaves every
artifact and stored byte untouched. Deleting a folder that still holds artifacts
is refused. Creating, renaming, moving, or deleting a Library folder takes the
same capability as saving an artifact into the Library.
_Avoid_: directory, collection

### Run artifact

An output a node instance's result holds, shown as an Outputs row under its step in
the Graphs panel (and opened in Review). The panel is a view of the Project's stored results (the last result of each instance), so an
item stays visible after the node goes stale and one reaches the Library only through
an explicit save. Saving into the Library adds a reference to the same identity
rather than moving or copying it.
_Avoid_: produced, generated, result

### Room instance and Run events

Transient room frames: `run.started` / `run.finished` announce the active-Runs list
with who started each, and `instances.changed` carries instance-state deltas keyed by
full instance key. Instance state is recomputed and diffed per Project after
scheduler transitions, accepted command batches and secret changes. Frames are
best-effort observation and never block or cancel a computation; the REST list of
Runs and instance states is the source of truth. The room assumes one API owner.

### Agent (retired)

The canvas object that held conversations with a model, with its Agent
conversations, Turns, Turn receipts and Agent tool links (ADR 0021), is removed.
Stored Graph documents may still carry `agents`, which nothing runs or
shows. An "agent" in Project presence is unrelated: a PAT or MCP client.

### Live tool call

A configured Node or a callable Graph computed on temporary arguments
(ADR 0032). A View binds the tool without changing how a Run treats the Node.
Under `/v1/workspaces/{workspace_id}/projects/{project_id}`,
`POST /nodes/{node_id}/call` invokes the Node and `POST /graphs/{graph_id}/call`
invokes the Graph directly on its exposed ports. Both require `view_project` and `start_run`.
Each argument becomes a temporary Origin from a Workspace Artifact reference,
a sequence or a validated inline JSON value. The server derives inline Artifact
ids from Workspace, versioned type and content so revisiting a record can
reuse its exact result without `edit_project`.

Only scalar fields published by `NodeRegistration.config_input_ports` may
enter `config_overrides` before fingerprinting. Direct and placed Graph calls
take exposed inputs, omit absent optional values and reject overrides. They
compute every exposed artifact output, or only those named in the optional
`outputs` request field, and return each selected output's fingerprint and one
deterministic call fingerprint.
Calls share the Project's concurrency budget and single-flight computations.
Cancellation withdraws demand. No Run is recorded and the called Node or
Graph keeps its instance pointers. Tools with HTTP egress require explicit
invocation.
_Avoid_: ad-hoc run, dry run, node preview

### Field projection

A path from one compound artifact payload to a value that can be materialized as
another artifact type. The registry derives structural projections for nested
JSON Schema `string` and `integer` leaves when canonical scalar targets are
registered; plugins may explicitly override a path when they need a different
target or title. A projection is selected on an edge, persisted by exact path,
and validated again at runtime. It is not a visible adapter node and does not
introduce operation-specific leaf artifact types. Arrays and schema-less dynamic
properties are not inferred as scalar projections.

### Materialized scalar

An artifact type that declares it can materialize one JSON primitive runtime
value. `scalar.text@1` consumes and produces runtime `str`. The declaration
stores that primitive in the stable `{ "value": string }` payload and loads
the payload back out as `str`. `scalar.integer@1` does the same for runtime
`int`. Storage envelopes must not leak into node input, output, projection, or
conversion callables.

### Artifact conversion

A deployment-owned, versioned, shape-preserving conversion from one artifact
type to another, such as `scalar.integer@1` to `scalar.text@1`. The exact key and
version identify one immutable contract and implementation; changing either
requires a version bump. A conversion changes the artifact representation;
unlike a field projection, it does not select a nested value. Configurable,
lossy, or domain-significant transformations remain visible nodes.

`file.txt@1` to `scalar.text@1`, `file.{png,jpeg,webp,tiff,bmp}@1` to
`image.raster@1`, and `file.geojson@1` to `geo.feature_collection@1` are the
conversions that start at a File format artifact.
`file.txt@1` reads the stored bytes and decodes them as UTF-8, dropping a
leading byte-order mark, and the raster image conversions verify that the image
container parses cleanly as its declared format, with no choices to make, so
they need no node; corrupt or mismatched bytes fail the conversion step.
Formats with parsing options, such as CSV or Excel tables, still go through a
visible import node. Uploaded `.gpkg` files stay raw `file.gpkg@1` and are read
explicitly via `gis.gpkg.read@1` because a GeoPackage can hold multiple layers,
so a silent conversion would hide that choice.

`text.markdown@1` to `scalar.text@1` is the source text of the Markdown, byte
for byte; attached images are left out. The `markdown` field of the same value
delivers the same text, so a wire offers the field and never the conversion
beside it. An uploaded `.md` file is a `file.txt@1`.

### Artifact conversion path

A bounded, ordered sequence of exact conversion keys stored on one edge. The
canonical conversions form a directed graph, so declarations `X -> Y` and
`Y -> Z` make `X -> Z` authorable without an adapter node. Each selected path is
simple: it cannot revisit an artifact type, even though the canonical map may
contain conversions in both directions. Deployment construction rejects a step
whose source declaration is not the artifact type produced by the previous
step. Authoring may automatically select one unambiguous shortest path, but
execution never searches plugin registry state. It validates and replays the
stored keys against the immutable deployment map, awaits each conversion, and
materializes only the final target-typed artifact.

### Spatial artifact model

Spatial sources and map presentation are separate artifact roles. A
`geo.feature_collection@1` is an exact, canonical WGS84 vector dataset whose
features may contain points, lines, polygons, multipolygons, or geometry
collections. Its logical source is stored in bounded chunks and stays the only
copy of the geometry: no derived rendering projection is written beside it, and
reading one feature or querying matched features reads the stored chunks. A
map draws a collection by fetching those chunks whole, as one GeoJSON document
served on request, and styling it in the browser; a collection too large to
fetch whole is refused rather than tiled. A map raster is an uploaded georeferenced
`file.tiff@1` read on demand by the tiler, which renders one XYZ tile per
request; nothing precomputes a pyramid or a Cloud Optimized copy.

A `file.geojson@1` upload converts canonically to `geo.feature_collection@1`
through `builtin.file.geojson_to_feature_collection`, so imported GeoJSON and
features written by GIS nodes share the same stored representation. An agent or
person edits one by patching its features by index, which stores a new artifact:
`/v1/workspaces/{ws}/artifacts/{id}/geo/patch`, the MCP tool
`patch_geo_features` (EDIT).

A `table.data@1` is edited through `/v1/workspaces/{ws}/artifacts/{id}/table/patch`
and the MCP tool `patch_table` (EDIT), then compared through `table/diff` and
`diff_table` (READ). A patch is one atomic batch addressed by zero-based base row
indices and exact column ids, never titles; after a rename, later ops in the batch
use the old id. It stores a new immutable artifact, and chained patches continue
from the returned `artifact_id`. Diffs compare against the parent, lineage origin
or an explicit table, with complete summary counts and bounded cell previews.

A `geo.map_layer@1` is an inline, lightweight drawing recipe. It references one
feature collection, one georeferenced raster (`file.tiff@1` or
`image.virtual_raster@1`), or an ordered list of such rasters as a mosaic, or
declares one public remote WMS source, and owns visibility, zoom range, opacity,
attribution, and vector or raster style.
A `geo.map_document@1` contains only an ordered list of artifact references, drawn
bottom to top, an optional basemap, and optional initial bounds. An entry is a
map layer, or a feature collection, TIFF or virtual raster referenced directly
and drawn with the default style. It never embeds source geometry, pixels, or
tiles. The same exact source can therefore participate in several independently
styled maps without data duplication.

The artifact HTTP adapter resolves those references into one small immutable
render descriptor. A raster layer in it is a tile source: a TIFF, a mosaic or a
remote WMS read through TileJSON plus one tile per request. A feature layer
names its collection's GeoJSON URL and property fields. Storage bucket names
and object keys never cross the API boundary. Renderer
controls are local preview overrides
unless a workflow deliberately produces another map-layer artifact.

Remote spatial services follow the same ownership split. WFS import takes a
bounded snapshot and produces an exact feature collection. WMS remains a remote
raster source referenced by a map layer and is fetched through the narrow image
proxy. Spatial service URLs are public, credential-free HTTP(S) endpoints;
secrets, arbitrary proxy targets, redirects, and browser-forwarded credentials
are outside this contract. Attribution remains attached to the source and is
carried into the renderer.

### Virtual raster

`image.virtual_raster@1` is an inline, geometry-preserving lazy view over one
`file.tiff@1` artifact: a declared reference to the root `file.tiff@1` (`source`),
an ordered list of up to 32 pixel-filter steps (`transform_id`, `version`,
`config`), a bounded list of spatial `RasterMask` entries and an optional
`window`. Preprocessing and masking preserve a selected window. Each mask's
`features` reference points to a `geo.feature_collection@1`; raw polygon
coordinates are never embedded in the virtual raster. Chaining preprocessing
steps flattens onto the original `file.tiff@1` reference so virtual rasters never
nest, and no derived multi-gigabyte raster is written to object storage.

Transform implementations (`RasterTransform`) are registered by Plugins on
`PluginRegistry` with globally unique `(transform_id, version)` keys (Inversion
of Control); `apps/tiler` and `libs/crypto` stay unaware of transforms. Shift-invariant
transforms with finite `halo_px` match full-frame rendering across display tiles
and native windows, whereas histogram-based `image.autocontrast@1` is global on
eager `image.raster@1` images and tile/window-local on virtual rasters. Spatial
mask compilation is separate from pixel filters. `RasterMaskCompiler`, supplied
by `plugins/gis` through `PluginRegistry`, turns referenced feature collections
into pixel and geographic masks and caches them by digest. Masked-out pixels
become transparent with the configured fill RGB underneath (`alpha = 0`,
`(*fill, 0)`). Disjoint tiles and windows short-circuit before tiler I/O and
pixel filters. `open_run_tiff_page` wires `window_is_empty` so
`ocr.split_tiff_windows` and `detect_area` skip outside windows without reading
pixels or calling detectors. GIS map layers and map previews
(`ArtifactGeoService` and `ArtifactGeoTileService`) also render masked virtual
rasters, alone or as sheets of a mosaic, with WGS84 bounds clipped to the mask.

The API image, thumbnail, source-view, and native-window services resolve
`image.virtual_raster@1` on demand, key HTTP ETags and `TiffPage.source_sha256`
by `derived_raster_digest`, and preserve the root TIFF's dimensions, page count,
and georeferencing. Downstream OCR artifacts (`ocr.tiff_text_regions@1` and
`ocr.tiff_recognized_text@1`) keep `source` pointing at the canonical
`file.tiff@1` and optionally carry `raster` pointing at the virtual raster so
recognition can read either original or preprocessed pixels and viewers can
toggle between them without moving coordinates.

### TIFF window

The optional `window` on a virtual raster fixes one zero-based TIFF page.
The rectangle starts at `(col, row)` in native
page pixels and extends right and down by `width` and `height`. A whole page
is the rectangle starting at the origin with the page's full dimensions.

Select area produces a virtual raster with a window. Given a window, it keeps the input
page and selects all or part of that rectangle in native page coordinates.
Split TIFF into windows subdivides the input in row-major order for mapped
detection. Both splitting and detection use the entire first page when
given a TIFF or a virtual raster without a window. A window carries no OCR result.
Detect text records the scanned rectangle alongside any regions it found,
including when it found none. It links the raster only for filters or masks. See [ADR 0036](docs/adr/0036-tiff-windows-are-artifacts.md).

### JSON Schema

A provider-neutral Draft 2020-12 object schema stored as serialized JSON text in
the nominal `json.schema@1` artifact type. A person sees it as an **Answer
format**: every port that takes or gives one carries that title, and a new one
is created from the empty input that needs it and edited on its card. The Schema
Builder is for composing formats on the canvas. It owns an ordered field list:
primitive and primitive-sequence fields are configured inline, while an object
field or object-sequence item consumes another JSON Schema through a stable
field-owned input plug. The builder inserts connected child schemas into the
parent, so canvas composition occurs at reusable object boundaries rather than
exposing every JSON Schema token as a node. A runtime schema does not create a
new artifact type or dynamic output ports; provider results remain fixed typed
envelopes containing schema-governed JSON objects.

### Structured data

`json.data@1` is one JSON object stored directly as the artifact's inline payload.
There is no `value` wrapper. The type declares no export format of its own; the
artifact HTTP adapter already offers `json` for every inline payload.
Make table (`table.from_structured`) reads that object together with the answer
format that names its fields, and writes a table. A chosen list becomes one row
per item, with other fields copied onto every row, and several Make table nodes
can read the same object. The object has no addressable record identity, so the
table carries artifact provenance only.

### Structured extractor

`extract.structured@1` reads text, an image, a PDF, or text together with a
document and returns one JSON object checked against a JSON Schema. A `None`
cache revision bypasses ProviderCache. The builtin `extract.structured` node
calls one extractor once. `extract.from_table` calls it once per source row,
with a concurrency limit and an optional provider cache. A chosen list becomes
one row per item, named fields that are not lists can be copied onto every one
of those rows, and a record can be split into one column per field. Provider
engines stay in the `llm` Plugin.

### Node

A typed operation with configuration, graph inputs, and artifact outputs.
Authors can declare a node through a typed callable or explicit configuration,
input, and output models. Both forms describe the same versioned port contracts
and execution semantics. Calling an authored Python function directly returns
its Python value; a graph execution also materializes and persists its artifacts.
Changing the artifact key or value shape of a fixed port requires a new operator
version or an explicit saved-graph migration; the host does not silently rewrite
older contracts.

### Programmatic graph authoring

Programmatic authors build the same versioned `SavedGraphDocument` persisted by
the API and edited by the Workbench. A client resolves each local Node class
against the deployment catalog, records the operator id and version, validates
port shapes and artifact-type bindings, and submits the
ordinary nested `{ name, document }` graph contract. There is no automation-only
graph representation or execution path. A Run reloads the requested
revision on the server and derives the runtime request from that canonical
document; the client cannot replace its topology at execution time. MCP tools
author through the same client and the same REST routes, never a service beneath
them, and place artifact cards only in the forms the Workbench creates (ADR 0023).

### Input plug

A stable, ordered input position owned by one node instance for a port that
explicitly supports instance plugs. Each plug accepts exactly one incoming edge
and keeps its identity when reordered, so the saved plug order—not canvas
coordinates or edge creation order—defines execution order. The edge continues
to own its projection and artifact conversion path. A port may declare spare
plugs (Collect does): the canvas keeps one empty plug there for the next member,
and a Run ignores any plug no edge feeds. Every other plug must be fed.

### Builtin family

A node family that ships inside the `grafy-workbench` package rather than in its
own package under `plugins/`. Its nodes take their implementation identity from
their own source, as a Plugin's do (ADR 0020).
_Avoid_: bundled plugin, host plugin, system builtin plugin

### Plugin

A node family under `plugins/` that the API process loads at composition: nodes,
artifact types, and the declarations that load and store those types, under one
stable slug. One package may hold several: `plugins/ai` holds a Plugin per
provider. A Plugin is application code, not a deployable. It ships in the API's
own image and lockfile and is installed into the same `PluginRegistry` as the
builtin families from one static tuple. Which families exist is a build decision: a family absent
from the tuple has no nodes, no artifact types and no catalog entry.
_Avoid_: release, revision, installation, selection, revocation, publication,
promotion, registry, sandbox, isolated-only, system plugin

A Plugin keeps its own package and third-party dependencies, so a heavy native
or provider dependency set stays out of `grafy-workbench`. It depends inward on
core contracts and ports, never on the API host or concrete storage adapters,
and it owns no HTTP route. What ADR 0017 took away is the ability to be
versioned, published, or executed in another process; the import name is still
never catalog identity, and the slug is.
See [ADR 0017](docs/adr/0017-plugins-are-application-code-in-process.md).

The legacy `external.python` Plugin and its presets remain retired. The builtin
`code` family pairs `python.execute@1` with the deployment-controlled
`code.docker@1` Provider for isolated Python execution
([ADR 0042](docs/adr/0042-instance-defined-ports-and-isolated-python-execution.md)).
There is no SQL family.
Every registered node, builtin or Plugin, is identified by its operator id and
version, the source it imports within its family package, and the locked
third-party versions that source uses (ADR 0020). A deploy that changes none of
these keeps the node's results.

### Egress guard

The single place that decides whether a destination named in node configuration
may be dialed: it resolves the host, refuses the address set unless every answer
is a global address, and holds the connection to one of those answers by
dialing the validated address. Every user-supplied destination goes through it
— LLM and Mistral `base_url`, WFS and WMS — so the deployment's own Postgres, MinIO and Keycloak are
unreachable from a graph. A trusted private destination comes from operator
configuration only; a node, a graph and a Workspace can never widen it.
_Avoid_: egress broker, network policy, sandbox network

### Task

Something a person sets out to do, named the way they would say it: `Read
text from a document`, `Extract structured data`, `Put place names on the
map`. A Task lists the nodes that do it, in the order a Graph usually uses
them, and the Service contracts whose Provider nodes are its engines, so a new
engine Plugin joins its Task without an edit. Tasks are code-defined in
`apps/api/src/grafy_api/features/catalog/definitions.py`; a Plugin never declares one. A node
may belong to several Tasks, and every listed node belongs to at least one.
A Task may also name an assembly: some of its nodes and the wires between
them, checked against the nodes' real ports at startup. The Nodes tab draws
the assembly with an engine and a file slot in front of each open required
input, lets a person drag one node out or place the whole assembly wired, and
`list_tasks` returns its wiring.
The Nodes tab and Add node browse by Task. Tasks govern discovery only: they
never enter a Graph document, a fingerprint or a result.
_Avoid_: job, recipe, use case, workflow

### Area

One of a short fixed list that Tasks sit in for browsing: Documents, AI, Maps
& GIS, Tables, Images, Quality, Graph building. An Area is a field on a Task,
not a grouping of its own; only app code adds one.
_Avoid_: category, domain, section

### Pack

A code-defined bundle of Tasks, shown in the Workbench as a Tool pack: the
switch a Workspace turns on to see them (for example `Essentials`, `Document
OCR`, `Maps & GIS`, or `Historical Map Toponyms`). A Pack groups nothing by
itself; its nodes are its Tasks' nodes and engines, from any builtin families
and Plugins. Deployment configuration (`GRAFY_CATALOG_CONFIG`) sets the
default subscriptions for new Workspaces and deployment-wide Pack or
operator-id disablement. Only Workspace owners subscribe or unsubscribe Packs
through `manage_packs`, except `always_on` Packs (`Essentials` is always on).
Packs govern discovery only: hiding a node or unsubscribing a Pack sets
`catalog_visible: false` without removing the node from the registry, and a
Task whose Packs are all off is not offered. Subscriptions change the picker
and leave stored Graphs, execution, and result identity intact; they never
break existing saved Projects and never enter node fingerprints.
_Avoid_: plugin bundle, plugin marketplace, artifact bundle contract

### Node catalog / Add node

The node registry describes every installed operator by id and version. The
catalog lists every registered node from the builtin families and Plugins
installed in this deployment, grouped for browsing by Area and Task over the
Workspace's subscribed Packs, plus client-synthesized call nodes whose ports are each
Graph's derived exposed ports.
Saved Graphs resolve their nodes against that registry, including steps
hidden from Add node. Every registered node remains present in the Workspace
catalog response even when hidden by deployment configuration or Pack
subscriptions (`catalog_visible: false`), so existing saved Projects hydrate
and run cleanly. An operator id absent from the deployment registry is a
compile error.

Grafy's builtin families contain broadly reusable, dependency-light, vendor-neutral operations: Image, Sequence, Value, Text, Schema, Extract, Table, File, OCR, Eval, and Code. A builtin artifact type must have precise, producer-neutral meaning and be independently reusable. A builtin node must be broadly reusable, dependency-light, and must not duplicate projection, conversion, mapping, or other edge/runtime behavior; deterministic builtins use exact caching, while user-authored `python.execute@1` defaults to `NEVER` with opt-in `deterministic_cache` (ADR 0042).
Image owns the producer-neutral `image.raster@1`, `image.virtual_raster@1` and
`image.regions@1` artifacts, the raster storage writer, and the deterministic decode that turns a
`file.png@1` or `file.tiff@1` artifact into a raster. It also owns the pixel
transforms, the polymorphic `image.preprocess@1` node, and drawing and cropping regions. Table owns
the producer-neutral `table.data@1` artifact: stable ordered columns with
duplicate-friendly display titles, declared value types, and rectangular rows
keyed by column id, plus CSV and XLSX import (`table.import@1`), generic Markdown table extraction (`table.extract_from_markdown`), concatenation, and `table.apply_decisions@1`.

Spreadsheet imports use a trimmed, unique header as the column ID. Duplicate
headers keep their display titles and get numbered IDs. A missing header
gets a name based on its column number.
Graph column pickers store IDs. Table operators resolve an exact ID before
trying a unique title. Handwritten Python lineage rejects ambiguous references
and accepts an explicit ID via `lineage.column_id`.

Sequence provides `Collect<T>`, Count, Slice, and Pick item; image- and
text-specific collectors are not separate builtin nodes. Schema provides one
recursive JSON Schema Builder. A Builder owns its inline objects and named
object or string choice definitions. Only connected formats on top-level
fields own input plugs. Import and Answer format conversion preserve validation
rules or identify the unsupported keyword before replacing the schema.
Required controls presence and Nullable controls acceptance of JSON null. A
field without a Nullable setting does not accept null.

Extract turns text, images, PDFs, and table
rows into schema-checked JSON; provider-backed execution stays in the
`llm` Plugin. Plugin families provide vendor/gateway providers, heavy
native-dependency domains, and experimental project-specific vertical pipelines
through the same registry as the builtin families.

### Service contract

A nominal protocol under `grafy_core.contracts` registered with an id, version and title (such as `DocumentOcr` / `ocr.document@1`, `TextBoxDetector` / `ocr.box_detector@1`, `CropTextReader` / `ocr.crop_reader@1`, and `StructuredExtractor` / `extract.structured@1`). A class implements the contract only by subclassing it; a matching method name is not enough. The object that satisfies it is built while a consumer runs and is gone when that computation ends. It is never an artifact: it is never stored, never logged, and never part of metadata. Contracts whose consumers cache per-tile or per-crop calls expose `cache_identity()` returning deployment, optional immutable revision, and request options; a `None` revision bypasses the provider cache.
_Avoid_: DI service, capability provider object

### Service port

A node input or output typed as a service contract (or, on an output, a class
that subclasses one). It carries contract keys, not an artifact type, and on a
service output carries contract-scoped declared features. Its type identity is
a service contract key. A service output feeds only a compatible service
input, and the reverse. A node with a service output declares no artifact input
ports, has exactly one service output port, and implements one service contract
in v1; its scalar settings may still be fed through derived `config.<field>`
ports. The planner never plans a service node itself, though it walks through
one to schedule any stale upstream node feeding its `config.<field>` settings;
the consumer's runner builds the connected provider in-process and validates
any `RequiresServiceFeature` optional outputs generically. A live tool call
never takes a service input as an argument; it leaves that input to the Graph.
_Avoid_: OutPort/InPort for services

### Provider node

A node with no declared input ports and a single service output implementing one
contract in v1. Its scalar config fields may be bound as single-value
`config.<field>` inputs from an upstream node or a Library `Origin`. Its
resolved config and node-scoped secrets shape the live object the consumer's
runner builds in-process. The planner never schedules it, but walks through its
`config.<field>` connections when planning a consumer. Its config, wired
settings, and key enter the consumer's fingerprint through
`upstream_fingerprints`.
_Avoid_: capability node, OCR vendor node as a synonym for every provider

### Isolated Python execution

Execution of a Graph author's Python function through the `PythonExecution`
Service contract. The deployment controls which environments and resource
limits are available. Only the submitted program runs in a disposable
container. Authoring and signature checks work with execution disabled.

### Config input port

A derived single-value optional input port (`config.<field>`) automatically
exposed from a node's scalar `NodeConfig` fields (`scalar.text@1`,
`scalar.integer@1`, `scalar.number@1`, `scalar.boolean@1`), excluding secrets,
credential dependencies, egress-affecting fields, shape-driving fields, and
hidden/complex fields. It works identically on operator nodes and provider
nodes, accepts either an upstream edge or a Library `Origin` (never `MAP`),
and overlays the materialized scalar onto the saved config before Pydantic
validation. Config input ports stay separate from declared `input_ports` and
are never live tool call arguments. The same published list is the allowlist
a live tool call's `config_overrides` is checked against.

### TIFF text regions

A result on one page of a stored TIFF. It records the native window that was
read and the detected polygons in full-resolution source page pixels, with the
top-left as the origin. A `TextBoxDetector` takes the window PNG and returns
window-relative polygons, optionally with readings. The detection node places
them in source pixels before persistence. The result references the exact
Workspace artifact so its card can overlay the polygons on that page as it zooms.

A prepare node joins boxes on one baseline into a span in source pixels. The
join can cover several words. When the rotated envelope would extend past the
members' pixel bounds, the span uses their convex hull. Recognition reads the
span once through a `CropTextReader`, stitching native TIFF reads for larger
crops. A filter node keeps name-like readings. The places table gives each
candidate's name, confidence, page, and centroid. It strips explicit Cyrillic
settlement prefixes and skips readings with explicit water-feature prefixes.
The collection node combines readings from multiple TIFF sheets into one places
table. Each row includes the source TIFF artifact ID alongside its page and
pixel coordinates.

The contracts (`TiffTextRegions`, `TiffRecognizedText`, `TextRegion`,
`TiffRecognizedRegion`, `TextReading`) live in `grafy_core.contracts.ocr` and are
promoted Core types. Agents inspect, patch and compare regions through the MCP
tools `inspect_tiff_regions` (READ), `patch_tiff_regions` (EDIT) and
`diff_tiff_regions` (READ), thin wrappers over the REST routes
`/v1/workspaces/{ws}/artifacts/{id}/regions/{inspect,patch,diff}`. A diff lists
the regions added, deleted and modified since the artifact's parent, its lineage
origin or another artifact of the same page.
Inspection returns a PNG of a native-pixel rectangle with regions drawn on a
grid, plus `visible_regions` (base indices `0..N-1`) and `suggested_tiles`, which
cover the artifact's window with at most 64 tiles that hold regions
(`tiles_truncated` says when more exist). `detail` is `native` when the picture was
read from the page's own pixels and `overview` when a rectangle over the native
limit was cut from the page overview.
Patching applies a batch of ops (`delete`, `set_text`, `adjust`, `set_polygon`,
`merge`, `split`, `add`) addressed by those base indices and stores a new
immutable artifact; the receipt's `index_map` says where each base region went,
so chained patches continue from the returned `artifact_id`. `set_text` with
`text: null` clears `text` and `score` on `TiffTextRegions`; on
`TiffRecognizedText` it clears `reading` and keeps the detector `text` and `score`.
`split` drops the region's text unless `texts` is supplied. A
`preview_crop` closes the visual loop: the committed artifact is rendered and
returned as a picture; a rendering failure after commit returns `receipt` plus
`preview_error` without duplicating the artifact. Base64 never appears in MCP
text or structured content.

### OCR node

The app-owned builtin (`Document OCR`, `ocr.read_document`) that takes a
`RasterImage | PdfFile` document and a `DocumentOcr` (`ocr.document@1`)
service input. It names no vendor and accepts no remote document URL. It
produces transcription markdown. Its optional `blocks` and `regions` ports
each require a feature of that engine's contract (`RequiresServiceFeature`).
The runner omits an unsupported output from the stored result and records it
in `unsupported_outputs`, so a downstream node fed by that port fails naming
the provider, not with an empty artifact.
_Avoid_: Mistral node / Reducto node (those are Provider nodes or the legacy
read-with-vendor operators)

### Port

A named node input or output that declares one or more accepted concrete
artifact types or a single named artifact-type variable, plus cardinality — or,
for a service port, the service contract keys it accepts or produces. An
artifact input that declares several concrete types accepts any one of them; an
origin or edge whose artifact type is none of them is refused unless a declared
artifact conversion reaches one of them. Every use of the same variable on one
node shares one concrete binding owned by that node instance. Ports may
carry one artifact, an ordered artifact sequence, or variadic incoming edges when
explicitly declared. Port cardinality describes the value seen by one operator
invocation; it does not decide how many times the operator runs.

### Instance-defined port

An artifact input or output declared by a node instance's configuration
alongside the operator's fixed ports. It participates in wiring, binding and
Graph interface derivation like any other artifact port. For `python.execute`,
the applied function signature supplies these ports.

### Optional input and connection state

Requiredness belongs to an input port's contract. A required input must receive
an active connection before its node can run; an optional input may be omitted
and lets its input model apply the declared default. Omission and explicit
nullability remain separate contract properties. A missing optional artifact is
never represented by inventing a null artifact.

Enabled state belongs to the edge that connects two ports. A disabled edge stays
in the Graph document, retains its route, projection, conversion path, collection
mode, and target-slot reservation, and remains structurally validated so it can
be enabled again safely. It does not participate in execution ancestry, mapping,
required-input satisfaction, or fingerprint inputs. Runtime
edge requests therefore contain active edges only. Existing saved edges default
to enabled when the field is absent.

### Edge collection mode

The transport policy stored on an edge. `direct` passes the produced value to
the target with its collection shape unchanged. `map` connects a produced
sequence to one input, calls the target operator once for each item,
broadcasts its other inputs, and aggregates required item outputs into
source-position-aligned sequences. That input is not variadic and may be
optional. The edge selects it. A single-value input receives the item itself; a
sequence input receives a sequence of one holding the item, so a sequence feeding
a sequence input may be passed whole or mapped. An empty source sequence fails the
run. The runtime derives its internal invocation policy from incoming edges. A
target may have several map edges, one per input; their sequences pair items by
position and must have equal lengths. With several map inputs, every sequence
must be ordered. Cartesian products and implicit flattening are not part of
the contract.

Ordered sequence consumers that need cross-item context receive a `direct` MANY
input and execute once. `map` is reserved for invocations whose items are
independent; it never assembles items into one value. Mapping a sequence of
pages into one reader runs one read per page rather than handing the reader
the whole sequence at once. Node results are whole-node entries in the result
store; each finished item is also remembered on its own (see Result store), so a
mapped step that stopped or failed part way reads only its unfinished items when
it runs again.

A mapped step runs every item to the end: one failed item does not stop the
others. If any item failed, the step fails with `items_failed`, whose detail lists
each failed item's index, reason and sentence (at most 200), with `count`, `total`,
`attempted` and the `first` failed index; when no item succeeded and every item
failed for the same reason, that reason is the step's instead. The step stops
starting items after five in a row, in the order they finished, failed for the same
reason (a provider refusing every request): items already started finish, and the
rest are not attempted. While it runs, the step reports its own count of finished
items as a `node.progress` frame with `unit: "items"` and an empty
`invocation_path`, at most four a second, beside the frames its items report.
A single-input mapped output records the ids of the items it was mapped over, before
any conversion, as `metadata.source_item_ids`, index for index; a conversion that
writes a converted sequence keeps the sequence's metadata, since it writes one
artifact per item.

A node instance participating in concurrent MAP execution must be task-reentrant.
Its `run` calls may overlap on the same event loop, so implementations must keep
invocation-local state in the call and must not mutate that state on the shared
node instance. Implementations may clean up after task cancellation but must not
suppress it, so failed or cancelled MAP invocations can drain their active items.
Reusable runtime collaborators follow the same concurrency boundary: production
SQL unit-of-work sessions are task-local, while the in-memory adapter serializes
its transactions to preserve deterministic commits.

The host keeps Run responsibilities separate. The Run service plans a Run from the
expanded Project Graph and its fingerprints and hands computations to the kernel
scheduler (one concurrency budget per Project, single-flight per fingerprint). The
node computation runner reads upstream results from the result store by fingerprint,
applies each edge's projection and conversion chain, and executes ONCE/MAP semantics;
scalar MAP items run concurrently inside the node executor, bounded by
`GRAFY_MAP_MAX_CONCURRENCY` (default `4`), and aggregation stays aligned to source
position. `NodeRuntime` executes and persists exactly one scalar node invocation; it
does not schedule graphs or implement collection mapping. Grafy remains the source of
truth for artifacts, stored results and encrypted provider credentials; decrypted secrets and
live runtime collaborators never leave the process. In-flight state lives in the single
API owner; the current design defines no multi-worker or remote scheduling.

### Collect node

The generic cardinality-changing operation `Collect<T>`. A Collect node instance
binds `T` to one concrete artifact type; every ordered input plug then accepts
either one `T` artifact or one `T` sequence, and its output is a sequence of `T`.
It appends scalar references and expands sequence references exactly one level in
plug order, producing a fresh `ArtifactRefSequence` without rewriting its
artifact items. Different shapes may be combined, but different artifact types
may not. If any source sequence is unordered, that unordered state propagates to
the result. Collection is node behavior; every incoming edge remains `direct`,
and `map` is not valid for a Collect input.

### Workflow graph

The set of configured node instances and directed edges of one Graph. It must be
validated for operator identity and version, edge collection modes, port
existence, required inputs, effective cardinality, compatibility, declared
projections and conversions, and cycles before any node executes. Edge value
handling has one fixed order: optional field projection, zero or more stored
artifact conversions, then `direct` or `map` collection handling.

### Canvas document

The durable content of one Project: flat lists of Graphs, nodes, edges, origins, cards,
bindings, notes and Views, with ids unique in the Project. It stores configured node identities, positions, semantic edge
endpoints, origins, ordered instance input plugs, node artifact-type bindings,
projections, conversion paths, collection modes, and edge routing offsets. A generic binding
survives even when its incident edges are temporarily removed; users reset it
explicitly before binding the node to another artifact type. Registry metadata,
callbacks, selection, viewport state, and execution results are derived or
runtime state and are not part of the saved aggregate.
Results are durable records keyed by fingerprint in the result store, not
fields inside the document. Drafts may be saved before they are executable.

Artifacts render directly on the canvas as node-less artifact cards, either
carrying artifact references or following a node output. A card's `source` says which:
an artifact, an output, or nothing once the node it followed is gone. Interaction
bindings identify both source and target cards. Cards present
artifacts and execute nothing. Separate cards may reference the same
artifact. New input connections record one source card identity per artifact reference, with cardless Library contributions marked separately, so editing
or removing one copy does not change another copy’s connections. Older saved
connections without source card identities retain value-based matching.
For an artifact input with no matching card the canvas derives a named source
from its origin. Direct contributions to a list share one wire, in order.
Disconnecting it removes only those contributions. The label and wire have no
saved layout or execution identity. Inline settings and values maintained by
Review keep their own controls. One reference
presents one artifact; a sequence presents them in the order the card passes them
on, and two artifact types never share one card. Passing a card into a node writes an origin on that input, and
the origin stays the executable truth: the card owns the order, so reordering a
bound card rewrites the origin that carries it, and removing the card removes
what it passed in. The reference is durable document state and is never dropped
when the artifact is deleted, becomes inaccessible, or cannot cross a Workspace
or Workspace boundary; the card stays and reports the reference as missing until
the user removes the card deliberately.

Collect replaces selected, unconnected artifact cards with one sequence card.
It requires the same artifact type and schema version, orders cards top to
bottom then left to right, and preserves each contribution in its own input plug,
including separate cards referencing the same artifact or producer output.
Adding an artifact already present in a collection adds another member. Ungroup
replaces that sequence with individual cards in its current order. Neither
operation deletes artifacts. Cards with producer links, interaction bindings, or
input origins must be disconnected before grouping or ungrouping. Tidy-up
changes card positions without changing references or sequence order.

Image cards keep the filename and artifact contract above the image, dimmed
when unselected. Info and action controls sit outside the image. Single values
use one connector ring; sequences use two, including a sequence of one item.

Project commands are validated batches applied against the live head. An accepted
batch is durable as soon as it commits. Checkpoints are immutable snapshots of the
live head that can be restored as a new revision.

### Record lineage

Item-level provenance stored alongside an immutable Artifact so Stage and APIs
can trace individual rows, map features, and OCR text regions across multi-hop
Graph pipelines without mutating user schemas or guessing from display labels.
An operator records port-relative mappings on `NodeExecutionContext`; the
runtime resolves them against the run's materialized input artifacts, writes a
digest-addressed `RecordLineageDocument` blob to object storage, and stores a
compact descriptor in `artifact.metadata["record_lineage"]`. Multi-hop
resolution walks upstream, downstream, across shared ancestors and through
explicit record links (unpacking composed maps into their vector and raster
sources) to drive Stage brushing, linking, and contextual Split suggestions.
_Avoid_: hidden lineage columns, frontend topology guessing

### Record link

A declared correspondence between rows of two immutable Artifacts. The
`Links only` mode of `table.join` saves one row per pair and marks the result's
record lineage as a relation. Stage can then traverse those pairs in either
direction, including through a manually curated table of keys. A record link
alone implies neither derivation nor a verified Review decision. Use
`Attach lineage` when the left rows actually derive from the right rows and
the new output should carry that provenance.

### Selection link

A stored presentation binding between two artifact cards: rows or features
selected in the source card are shown in the target card. A link names up to
eight field pairs and its effects (`focus`, `filter`, `highlight`) and lives in
the canvas document beside the cards it joins; removing either
card removes it. Matching is exact: a target row or feature matches when every
paired field equals the selected value, so both sides need a shared key. The
selection itself is per session and never saved. A preview takes part by
publishing its fields and selection and by applying effects; tables and maps do.
The canvas draws a link as a dashed line between its cards, and the card menu
creates, edits and removes it.

### Named view

A Project's saved split layout of up to eight panes. It belongs to the
Project and not to a Graph, and its id is unique there.
Edit lets authors arrange and save panes. Use opens the saved data and review
panes without authoring controls or tool invocations. It grants no additional
access. A pane shows a Node output, artifact card, Node,
decision queue, review slot, live tool or interactive data-flow tile (`flow`).
A recursive split tree places the panes. A view may name a decision-queue or
sequence-review coordinator. A live tool can bind a Node
or a whole Graph on its exposed ports. Stage keeps
a person's current selection, requests, previews, hover and map overlays local.
An external agent can open a temporary View session against a particular saved
layout. A participant can follow its inspection or take over a local copy.
Neither action changes the agent's selection or the shared layout.
Only explicit promotion carries a result into shared work.

An MCP client authors the same views with `save_view`, `revise_view` and
`delete_view`, computes a bound live tool with `call_view_tool`, and sees a saved
layout through `render_view` or `render_pane` with no connected person. Each write
is one `upsert_view` or `remove_view`, and replacing or deleting a view needs the
`version` the client read.

An output with one unambiguous, named, directly connected result card can bind
to that card's id. Rebuilding the producer leaves the card and the View intact.
Reconnecting the card restores its data. Removing an unbound Node, card or
referenced Graph drops dependent panes and collapses their splits. Removing a
coordinator releases the independent panes and drops its review slots. A View
goes with its last pane. Removed map targets leave the remaining list explicit,
even when empty. Portable transfer keeps step references and drops
panes pointing at Workspace-local artifact-ref cards.
_Avoid_: per-user saved views, dangling panes, wiping views on canvas edits

### Review decision

One record's answer in a Review node's queue. Its `record_key` is the value of
the configured key column within that queue. Single-row keys are unique.
Candidate groups share one key and preserve row order. A table producer may
identify natural keys, content hashes, ordinals and run metadata. Review owns
the key choice and evidence policy. A missing key leaves an orphan. Record
Lineage traces provenance within a Run. A **proposal** (status
`proposed`) is a draft decision an agent or person files with evidence (a summary,
an optional 0..1 confidence, and sources naming the page region, candidate, table
row, artifact or URL behind the claim) and a reproducible inspection context (the
View session's panes as seen at capture). Only a person turns a proposal into a
gold decision (`approved`, `picked`, `manual_pin` or `edited`, together `verified`
for queue counts) or a rejection (`rejected`). A **handback** (`handback`) stays
out of that gold table. An agent writes one, with a note, when it cannot decide.
A person writes one from Review to send the record back for another pass, and
that write also clears a human decision so the agent may propose again. `pending`
includes undecided records and records awaiting re-review. The server computes
`based_on_hash` from the resolved Review policy, the item's ordered rows and
any chosen related row, after explicit exclusions. Changed evidence makes a
human decision `stale` on the resolved output. Review
retains the saved answer and its note until a person confirms or replaces it.
A standalone manual pin supplies its own coordinates for the same key.
A proposal records current evidence and may require a matching digest. A proposal
on a record that already has a human decision is refused until that record is
handed back. The MCP tool `inspect_review_items` (READ) pages the live queue and
returns aligned item, group-candidate and related-candidate cells with their
record ids and evidence hashes; `list_review_decisions` returns recorded rows only.
Human gold decisions remain browser-only: there is no MCP submit tool and a PAT
cannot submit them.

An owner or editor can submit human decisions. A viewer needs an explicit
Workspace membership grant of `submit_decisions`. Both Edit and Use submit changed
rows and resets against the version the reviewer read. The server verifies the evidence
and binds its own decision table to the existing review step. The grant cannot
edit a graph, publish a View or start a Run.
_Avoid_: auto-approve, agent gold row, silent overwrite

### Workbench

The user-facing graph editor and its execution interface. Ordinary node
configuration is rendered on the node from JSON Schema; interactions that own
dynamic graph structure, such as Schema Builder fields and their input plugs,
use a dedicated node body. Nested artifact fields and collection
mapping are selected on each edge. Compatible declared conversion paths are also
stored and displayed on the edge; a unique route may be selected automatically
when the user connects otherwise-incompatible ports. Any Graph can be run directly, and any node can be a Run target: a Run schedules
only the stale part of its upstream closure, so getting one value does not rerun
the Graph. State is shared: every participant sees the same fresh, stale, queued,
running and failed instances and the same active Runs.

Every Project presented as a supported product workflow must be reproducible,
inspectable, and editable through the production Workbench UI. HTTP
APIs, scripts, and direct graph-document manipulation may automate only authoring
operations that the UI itself exposes; they must not populate hidden
configuration or create graph states that a user cannot subsequently maintain in
the UI. Registry schemas and backend validation establish that a state is
representable, not that it is product-authorable.

When a node requires essential configuration that the generic JSON Schema form
cannot render or edit, the dedicated Workbench interaction must be implemented
before that configuration is used in a persisted workflow. End-to-end acceptance
therefore includes creating or editing the workflow through the real UI, not only
saving it through an API and executing it successfully. Any deliberate
low-level-only exception requires explicit user approval and must be identified
as unsupported or experimental rather than presented as a completed UI workflow.
