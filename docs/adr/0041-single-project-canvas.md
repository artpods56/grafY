# 0041. A Project is one canvas, and a Graph is a named part of it

Accepted. Amends ADR [0020](0020-projects-hold-graphs-and-results-belong-to-nodes.md),
[0032](0032-live-invocation-from-views.md) and
[0040](0040-graph-ports-are-derived.md). Retires the canvas Agents of
[0021](0021-agents-are-canvas-objects-that-call-nodes-as-tools.md).

A Project held several Graphs, each with its own canvas, and a `section` drew a
named frame on one of them. People called both a graph, but only a Graph could be
called as a step. **Reuse as a step** bridged the two by copying a section into a new
Graph, and the copy and the original drifted apart. Now a Project holds one
`CanvasDocument`, and a `CanvasGraph` is a named frame on it that can be called
where it stands. Nothing is copied: an edit inside the frame reaches every call.

## One canvas

A Project starts empty. There is no `Main` Graph and no Graph outside the canvas. A
step placed outside every frame is loose until someone names it into a Graph.

Nodes, edges, origins, cards, bindings, notes and views are flat lists with ids
unique in the Project. `graph_id` on a node, card or note is a foreign key to its
Graph, or `None`. A frame has no stored size: its outline follows its members, and
`empty_position` places it while it has none. Graph names are unique in a Project,
ignoring case.

Membership means different things for different members. A node's `graph_id` decides
what the Graph computes. A card's or note's only decides which frame it moves and
folds with. Neither enters a fingerprint or an `InstanceKey`, so naming loose steps
or moving a step to another Graph loses no result, check or credential binding.

`InstanceKey` is `(project_id, call_path, node_id, map_index)`. A step on the canvas
has an empty `call_path`, and a step inside a call has the ids of the call nodes on
the way there.

## A Graph's interface comes from its inside

The open-port rules and names of ADR 0040 hold, read over the Graph's own nodes, the
enabled edges between them and its constant origins. Everything else on the canvas
is cut off before a call:

- A data edge from outside feeds the step where it stands. Its port is still open to
  a caller.
- An edge that leaves the frame does not hide an output. An output read inside stays
  hidden even when something outside reads it too.
- An origin says which of the two it is. `role: constant` is a value the Graph fixes,
  and it closes the port. `role: example` is a value to try the Graph on: it feeds
  the canvas, and a call never sees it.

So no wire drawn around a Graph can change what its callers see.

**The one exception is an engine.** A service port wired to a provider outside the
frame counts as fed, and every call uses that same provider, always the instance on
the canvas (`call_path = ()`), never a copy on the way. An engine is configuration,
not data. Asking each caller to wire the same OCR engine again would make Graphs
that share one useless as steps. Connecting or removing that wire therefore does
change the interface, and the Web says so.

Some Graphs run on the canvas and cannot be called, because the cut would change what
they mean. `callability_issues` names the reason: a `config.*` input fed from
outside, a list that is partly fed from outside, a mapped input whose list came only
from outside, an outside engine with a dynamic setting, one whose own call leads back to
the Graph, or a call inside to a Graph that cannot be called either. Adding a call to such a Graph is refused, and an existing call or
a live tool reports the reason instead of running on something else.

`collection_mode` stays on the edge and the origin. A node has no mode of its own,
because one node can map one input and take another whole.

## Running

A Run asks for steps, for one Graph (`project_runs.scope_graph_id`) or for the whole
canvas. A Run of the whole canvas leaves out the steps of a Graph that miss a required
input, together with what reads them there, and names them in its answer: a Graph
drawn only to be called is not a mistake. A loose step that misses an input still
fails.

A broken call breaks itself. Expansion records it and leaves the rest of the canvas
readable and runnable, and a Run is refused only when its targets depend on it.

A live tool call expands the Graph as a call would, under the reserved call id
`__live_call__`. An argument left out never falls back to an example.

## Commands

Each edit names the object it changes and the value it expects to find there. Two
people who edit different things never meet, and two who edit the same field get
`field_conflict`. Moves and removals take the last write.

`replace_canvas` is the only command that needs the exact sequence. Replacing the whole
presentation for one moved card is gone, and with it the most common conflict in a
shared room. Moving a frame is one batch of `move_nodes`, `move_cards` and
`move_notes`. A Graph that still has callers can be neither dissolved nor removed.

## Results already paid for stay

`compute_fingerprints` and `EXECUTION_EPOCH` do not change. These rules keep it so:

- `CanvasOrigin.value` is the exact stored `ArtifactRef` or `ArtifactRefSequence`,
  with order, metadata and sequence id. It is not rebuilt from the cards on it.
- `NodeExecutionContext.graph_id`, `NodeSecrets.graph_id` and the `graph_id` of
  `NodeSecretResolverPort` stay, and nothing reads them. An implementation digest
  covers the source of its whole import closure, so removing them from `plugins/` or
  `libs/workbench/` would recompute every result of those operators.
- The id of an input plug is part of a fingerprint, so nothing may ever rename one.

`test_fingerprint_golden.py` pins the digests themselves.

`LibraryProvenance` keeps `graph_id` and `graph_title`, now optional and set together:
a loose step has neither. Rows written before are a record of where an item came from
then, and are not rewritten.

## The 0016 rewrite

`0016_single_project_canvas` is another one-time rewrite under ADR 0038's exception,
for the head and every checkpoint. It works on raw JSON and imports no live model.

- **One id map per Project**, built from the head, all checkpoints and every table
  row that names a node. The first Graph that used an id keeps it and the others get
  a six-character hash behind it. A checkpoint and the head therefore agree on every
  id, and prefixes such as `card-` stay in front.
- **Port names carry node ids** (`port@node_id`), so they are rewritten wherever one
  is stored: edges, origins, call plugs and type bindings, cards, views and output
  checks. A name that would pass 255 code points becomes one that matches no port.
- **The first Graph opens up.** Its steps become loose and its sections become Graphs,
  unless something calls it, and then it is a frame like the others. The other Graphs
  become frames side by side, and sections inside them are dissolved.
- **Held values become constants**, which is what they were for every caller.
- **Pointers find their path again.** A row named the Graph of its step and the calls
  on the way, but not where the Run began. The head explains it, or the newest
  checkpoint that can. A pointer that nothing explains is removed with its history
  and logged. `node_results` and `map_item_results` are not touched, so even that
  step finds its result by fingerprint.
- **Rooms start again.** Receipts are cleared and the epoch rotates, since a command
  signed against the old document means nothing now.

The Agent tables are dropped. A live-tool pane whose Graph or step is gone is pruned,
and at most 100 views are kept per Project.

`schema_version` is 8, export `format_version` is 4 and the room protocol is 3. Older
exports are refused. As in ADR 0038 and 0040 the release is not rolling: stop, back
up, upgrade, start. The previous release cannot read one canvas, so the downgrade
refuses while a Project exists, and the backup is the way back.

## Lost on purpose

1. A section inside a called Graph is gone. A Graph does not nest in another; a call
   does that.
2. A Graph cannot be opened alone in its own document. Isolating a frame is a view of
   the one canvas.
3. A step belongs to at most one Graph.
