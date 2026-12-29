# Project Graphs on the canvas

- **Status:** Accepted; implemented (ADR 0041)
- **Audience:** Engineers changing Graph frames, call nodes, derived ports,
  or how the Project canvas focuses a Graph
- **Related:** [ADR 0041](../adr/0041-single-project-canvas.md),
  [ADR 0020](../adr/0020-projects-hold-graphs-and-results-belong-to-nodes.md),
  [Workbench realtime collaboration](workbench-realtime-collaboration.md),
  [Node discovery interaction](node-discovery-interaction.md),
  [CONTEXT.md](../../CONTEXT.md) (Project, Graph, Call node, Exposed port, Node instance)

This note holds what the code does not say on its own. The rules a Project
enforces (acyclic calls, refused delete, derived ports, callability) live in
`libs/core/src/grafy_core/kernel/project.py` and
`libs/core/src/grafy_core/kernel/interface.py`; the canvas mirrors them in
`apps/web/src/features/workbench/authoring/project-graphs.ts` and
`graph-interface.ts` so it can offer only what the server will accept and say
why when it cannot.

## One canvas

A Project holds one `CanvasDocument`. Opening it shows that canvas. There is
no Graph outside the canvas and no first definition to fall back to. A step,
card or note put down inside a frame, or beside one of its members, joins that
Graph (`shell/canvas-host/graph-placement.ts`). Anywhere else it is loose until
someone names it into a Graph.

A Graph is a `CanvasGraph` frame. Its card id is `frameCardId(graphId)`
(`graph:` plus the Graph id). Members name the Graph in `graph_id`. The frame
has no stored size: its outline follows its members, and `empty_position`
places it while it has none. Graph names are unique in a Project, ignoring
case.

The Graphs panel lists every Graph. Clicking one, or opening `?graph=`,
focuses the camera on that frame. Isolate keeps the rest of the canvas
visible as muted, inert context. Hide removes the chosen Graph from this
local view. Fold draws a capsule. These view choices stay local: they do not
write the document and they do not move a collaborator's camera.

Dragging a member into or out of a frame is one batch of moves plus
`assign_to_graph`. `canAssignToGraph` is the canvas check; the room applies
`graphCommandsFromCellMovesForDocument`.

**Tidy up** on a Graph runs `planCellGraphCleanup` with
`scopeGraphIds: [graphId]`. Other frames keep their internal layout and can
shift as a whole to make room.

For the whole Project, Tidy up keeps frames joined by wires together
and fits independent groups of frames into rows. When at least two such
groups have distinct numbered titles (for example `1. Read` and `2. Check`),
the first number in each group sets its place in reading order. Other
groups follow in their previous reading order. A wire takes precedence
over a title inside a group. The titles are hints for placement only and
do not change execution or the order of Graphs in the sidebar.

Artifact Cards hand off data from the first port row on the right, even
when the preview grows taller. Flow and Compact use free space in adjacent
columns to put connected cards on the same row. An existing straight
connection, a reserved wire track or another branch can take precedence.
Folded input grids, swimlanes and vertical layouts keep their own spacing.

A shared scorer belongs near the steps using it. Where several terminal
steps fit the same slots, their data inputs determine the reading order.
A shared origin can be a reference for an evaluation and the main input
to an earlier step. In that case the earlier step keeps its source. This
distinction is local to the arranged flow and independent of the origin's
`constant` or `example` role when the Graph is called. The editor and
`arrange_canvas` share the Flow layout fixtures.

## Graphs are callable where they stand

A Graph is a step of the Project. **Reuse as a step** is gone: nothing is
copied, and an edit inside the frame reaches every call.

**New graph** asks for a name and submits `create_graph` with a free place
near the middle of the view. Naming a selection does the same around the
chosen members. Dissolve (`dissolve_graph`) leaves
the members loose. A copy of a Graph is a new frame with new ids.

The Graphs panel notes how many others call each Graph. A Graph that still
has callers can be neither dissolved nor removed (`graphDeleteRefusal`,
`graph_has_callers`).

## Call nodes are not registered operators

Call nodes run no family code, so the API's node registry does not list them.
The web extends the registry it hydrates against (`registryWithProjectGraphs`)
with one call spec per Graph, whose ports are that Graph's derived interface
in document order (`graph-interface.ts`). An input fed in `map` mode runs its
step once per item, so that step's exposed artifact outputs widen to `many`.
A port with neither a type nor a variable cannot be encoded as a handle and
crashes the canvas, so an untyped exposed port becomes its own type variable,
named after the port.

A call node is saved as `kind: "call"`, `operator_id` = the callee Graph's id,
`operator_version` 1. The picker places it with an ordinary `add_node`;
`newNodeKind(spec)` is what sets the kind. The server rejects a cycle. Specs
for Graphs that would close a cycle stay in the registry with
`catalog_visible: false` so an existing call node still finds its ports.

The extended registry is held in state keyed by what the catalog depends on
(`projectCatalogKey`: the call specs of the Graphs the canvas may call), not
recomputed per accepted command; otherwise every collaborator's keystroke
would rehydrate the canvas.

## Origin roles and callability

An origin on a Graph input is either a **constant** or an **example**
(`origin.role`). A constant is a value the Graph fixes and it closes the
port. An example feeds the canvas so the Graph can run where it stands, and
a call never sees it. The pipe inspector toggles the role through
`graphCommandsFromOriginRole`.

A Graph that would mean something else once called still runs on the canvas.
`callabilityIssues` names the reason: a `config.*` input fed from outside, a
list partly fed from outside, a mapped input whose list came only from
outside, an outside engine with a dynamic setting, a call that leads back to
the Graph, or a call to a Graph that cannot be called either. Adding a call
to such a Graph is refused. An existing call or a live tool reports the
reason.

A service port wired to a provider outside the frame counts as fed, and every
call uses that same provider on the canvas (`call_path` empty). Connecting or
removing that wire therefore changes the interface, and the Web says so.

## An interface change is an issue at the call site, not a refusal

Editing a Graph is always accepted; no edit is refused because a caller might
break. A call node whose saved connections name a port its callee no longer
exposes, or whose shape or list mode the callee changed, hydrates as an
**invalid** node that keeps its edges and lists each missing or changed port.
The kernel reports the same cases as `call_site_issues`. Wiring an exposed
port inside the Graph makes it disappear, and the caller's edge is kept and
reported; undoing the edit heals it. A required input left unconnected is the
existing run-time requirement, not a hydration error.

A broken call breaks itself. Expansion records it and leaves the rest of the
canvas readable and runnable. A Run is refused only when its targets depend
on the broken call.

## Deleting a Graph

A Graph that still has callers cannot be deleted. The Graph menu refuses
before sending anything and names the calling Graphs; the server refuses
again (`graph_has_callers`) for a caller added in the meantime. The frame's
own menu and the Graph menu run the same delete: the frame goes with every
step, card and note in it, in one batch, and **Undo** in the notice puts all of
it back. Once the notice is gone the way back is Version history: restore a
version from before the delete.

## Opening a call

Selecting exactly one call node enables **Open call**. The canvas keeps
`callPath`, the ids of the call nodes entered so far, focuses the callee
frame, and offers **Back**. While a path exists, each node's state is read
from its instance under that path, so the callee shows its own freshness for
that particular call. Focusing a Graph from the panel clears the path and
shows the Graph's own instances (`call_path` empty).

A Run asks for steps, for one Graph (`scope_graph_id`) or for the whole
canvas. A Run of the whole canvas leaves out the steps of a Graph that miss
a required input, together with what reads them there, and names them in
`skipped_node_ids`. A loose step that misses an input still fails.

Calling the same Graph twice with the same inputs computes once; that
single-flight guarantee is proven in the kernel and run-service tests
(`test_two_calls_of_one_graph_with_one_value_compute_once`) and does not
depend on the canvas.

## Presence and Views

Presence (room protocol v3) and saved Views belong to the Project. Neither
carries a `graphId`. Following a person moves the camera on the one canvas.
A Project keeps at most `MAX_SAVED_VIEWS` (100) Views.

## Traps

- Never parse an exposed port name. Look it up in the derived interface
  (`interface.py`, `graph-interface.ts`); splitting one on `@` anywhere else
  is a defect.
- Frame card ids use the `graph:` prefix. `graphIdOfFrameCard` is the
  reverse; do not invent another encoding.
- `?namedGraph=` is gone. `?graph=` focuses a frame. Add no redirect for the
  old address (ADR 0038).
- Floating chrome on a phone sits under the Project frame's compact bar,
  whose height `--grafy-mobile-overlay-top` holds (52px, 44px on a phone on
  its side). Core contextual discovery reads it with `Number.parseFloat`, so
  it stays a bare pixel length, never `calc()` or `env()` (R14); the bar is
  in flow above the canvas.
