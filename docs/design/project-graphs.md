# Project Graphs on the canvas

- **Status:** Accepted; implemented (issue #197, epic #193)
- **Audience:** Engineers changing the Graph switcher, call nodes or derived
  ports, or how the canvas opens a Graph of a Project
- **Related:** [ADR 0020](../adr/0020-projects-hold-graphs-and-results-belong-to-nodes.md),
  [Workbench realtime collaboration](workbench-realtime-collaboration.md),
  [Node discovery interaction](node-discovery-interaction.md),
  [CONTEXT.md](../../CONTEXT.md) (Project, Graph, Call node, Exposed port, Node instance)

This note holds what the code does not say on its own. The rules a Project
enforces (acyclic calls, refused delete, derived ports) live in
`libs/core/src/grafy_core/kernel/project.py` and
`libs/core/src/grafy_core/kernel/interface.py`; the canvas mirrors them in
`apps/web/src/features/workbench/authoring/project-graphs.ts` and
`graph-interface.ts` so it can offer only what the server will accept and say
why when it cannot.

## Opening a Project

A Project opened without a target shows the first definition in its head. The
[domain decision](adr-domain-simplification.md) defines loose steps, anonymous
graphs, and the explicit membership of named graphs on that canvas. Naming,
moving or dissolving one leaves the other definitions and call sites intact.

The breadcrumb follows focus. The Graphs panel can run the group's steps.
Isolate keeps the rest of the canvas visible as muted, inert context. Hide
removes the chosen group from this local view. Both leave dependencies
available for a Run. The panel keys `steps` and `files` still read older
preferences for Graphs and Data.

The expanded frame and collapsed capsule use the same annotation id. Fold,
isolation and visibility are local to the current definition. A capsule is a
rendering of crossing edges. One socket per inner card, direction and port
preserves the operator's contract even when multiple connections fan out.
The original edge ids remain available for inspection. Expand to connect or
move members. A link with `graph` and `namedGraph` opens the owning definition
and focuses the boundary once, without changing collaborators' cameras or
writing any of these view choices to the document.

## Definitions are peers

The Graphs panel lists every definition under its own name, the first one
included, and notes how many others call it. An explicit **New graph** asks for a
name and submits one `add_graph`. A copy carries the source document, including
its local ids.
**Reuse as a step** (`graph-from-section.ts`) copies a named graph's members
into a new definition of the same name; edges that cross the frame are not
copied, so a port they fed is open in the copy. Two cannot be: a list that
steps inside the frame still partly feed stays internal, and a cut `config.*`
setting cannot be an input, so the copy keeps its typed value. Both are shown
in a notice, and Agents, saved Views and provider keys stay behind. Provider key
selections are keyed by definition id, so the copy asks for a key on first use.
Definition names are unique in the Project ignoring case.

A caller can open its callee, and only then does the canvas offer a way back to
the caller. Switching directly to a definition from the Graphs panel starts no
such trail, and deleting a caller ends it. Either way this projects another part
of the same head. Switching waits for edits to be confirmed.
Active Runs continue in the background while you edit or switch definitions
(ADR 0020). If a peer removes the open definition, the next sync falls back
to the first one. The Web keeps a Project's last definition and refuses to delete
one that is still called.

## Call nodes are not registered operators

Call nodes run no family code, so the API's node registry does not list them.
The web extends the registry it hydrates against (`registryWithProjectGraphs`)
with one call spec per other Graph, whose ports are that Graph's derived
interface in document order (`graph-interface.ts`). An input fed in `map` mode
runs its step once per item, so that step's exposed artifact outputs widen to
`many` — per inner step for a call, where only the callee steps that own a
mapped input repeat; a service output never widens. A port with neither a type
nor a variable cannot be encoded as a handle and crashes the canvas, so an
untyped exposed port becomes its own type variable, named after the port.

A call node is saved as `kind: "call"`, `operator_id` = the callee Graph's id,
`operator_version` 1. The picker places it with an ordinary `add_node`;
`newNodeKind(spec)` is what sets the kind. The server rejects a cycle when the
Graph is replaced. Specs for Graphs that would close a cycle are kept in the
registry with `catalog_visible: false` so an existing call node still finds its
ports. Callable siblings appear at the bottom of All in multi-Graph Projects
and under the reuse Task when the Workspace subscribes to Sub-graphs & Constants.

A named graph on the canvas is presentation: its folded capsule draws sockets
for connections crossing the frame, and collapsing or expanding it never inserts
anything into the saved document. Making it callable means **Reuse as a step**,
which copies members into a new definition rather than wiring the frame itself.

The extended registry is held in state keyed by what the catalog depends on
(`projectCatalogKey`: the call specs of the Graphs the open one may call), not
recomputed per accepted command; otherwise every collaborator's keystroke would
rehydrate the canvas. The open Graph and its callers are left out of the key on
purpose: their ports move with every wire drawn, and a key that included them
would rehydrate the canvas on ordinary edits.

## An interface change is an issue at the call site, not a refusal

Editing a Graph is always accepted; no edit is refused because a caller might
break. A call node whose saved connections name a port its callee no longer
exposes, or whose shape or list mode the callee changed, hydrates as an
**invalid** node that keeps its edges and lists each missing or changed port.
The kernel reports the same cases as `call_site_issues`. Wiring an
exposed port inside the template makes it disappear, and the caller's edge is
kept and reported; undoing the edit heals it. A required input left unconnected
is the existing run-time requirement, not a hydration error. Opening stays safe,
but running is not: a Run or call whose targets depend on a broken enabled
connection is rejected (`ExpandedGraph.broken`, `invalid_document`) rather than
running as if the connection did not exist. A disabled connection carries
nothing and breaks nothing.

## Deleting a Graph

A Graph that still has callers cannot be deleted. The Graph menu refuses before
sending anything and names the calling Graphs; the server refuses again
(`graph_has_callers`) for a caller added in the meantime. The way back from an
accepted delete is Version history (name ▾ › Version history…): restore a version from before the delete.

## Opening a call

Selecting exactly one call node enables **Open call**: the callee opens and the
canvas keeps a trail of the Graphs it was reached through. **Back** pops it.
While a trail exists, each node's state is read from its instance under that call
path (`call_path` = the call-node ids entered from the root Graph), so the callee
shows its own freshness for that particular call. Opening a Graph from the
switcher clears the trail and shows the Graph's own instances (`call_path` empty).

A Run started from a callee view runs that Graph directly. Calling the same Graph
twice with the same inputs computes once; that single-flight guarantee is proven in
the kernel and run-service tests (`test_two_calls_of_one_graph_with_one_value_compute_once`)
and does not depend on the canvas.

## Traps

- Never parse an exposed port name. Look it up in the derived interface
  (`interface.py`, `graph-interface.ts`); splitting one on `@` anywhere else is
  a defect.
- Keep the open Graph and its callers out of the Web catalog key
  (`projectCatalogKey`). Their ports move with every wire drawn on the canvas,
  and a key that included them would rehydrate the canvas on ordinary edits.
- Floating chrome on a phone sits under the Project frame's compact bar, whose
  height `--grafy-mobile-overlay-top` holds (52px, 44px on a phone on its
  side). Core contextual discovery reads it with `Number.parseFloat`, so it
  stays a bare pixel length, never `calc()` or `env()` (R14); the bar is in
  flow above the canvas.
