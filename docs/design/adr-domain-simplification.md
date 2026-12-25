# One Project canvas, named graphs and project data

Accepted for the workbench. Amends the authoring vocabulary in ADR 0020 and
the navigation in ADR 0026. Execution and the call interface stay compatible.
Amended by [ADR 0040](../adr/0040-graph-ports-are-derived.md): a callable
Graph's ports are derived from what its steps leave open, not declared.

## Boundaries

- Workspace owns membership and Library. Project owns collaboration, history,
  the main Canvas, data references and Views.
- Opening a Project without an explicit target opens its main Canvas. The
  first stored definition supplies that canvas. An empty Project creates its first definition on demand.
- Connecting unassigned steps produces anonymous graphs. Compute weakly
  connected components of enabled edges between those steps. An isolated
  unassigned step remains loose. Component identifiers have no durable meaning.
- Naming a component or a selection creates a named graph on the canvas.
  Persist its identifier, name and explicit members. Wires may cross the
  boundary without merging graphs. A member can belong to one graph at a time.
  Removing the name and boundary releases the members and retains their wires.
- A frame follows its members. Moving a card across the border alone cannot
  change membership. Dragging a frame moves the members. An empty frame can
  retain its last position until it is populated or removed.
- The Graphs panel groups the existing steps. Folding, hiding and isolation
  affect the local display only. A folded graph exposes the inner ports of
  crossing wires. Expanding it restores the original cards and positions.
  Isolation leaves other cards visible as context and excludes them from
  interaction.
- Canvas and Views are peers. The breadcrumb names the current graph or View.
  On the canvas, Run targets the isolated graph first, then a graph containing
  the whole selection. Without either, Run keeps the canvas scope. Engines
  are dependencies rather than independent targets. All scopes use the same
  dependency rules.
- A callable subgraph still has its own stored definition, and its ports are
  derived from what its steps leave open (ADR 0040). Creating one is an explicit
  action: **Reuse as a step** copies a named graph's members into a new
  definition, and edges crossing the frame are left behind. Creating a named
  graph on the canvas never allocates a sibling definition. All existing
  definitions, call sites, ids, links and deep links remain available.

## Storage

- Retain the ProjectDocument JSON shape, schema version, and annotation kind
  `section`. The annotation id becomes the graph id within the canvas. Its
  title and colour survive. `member_ids` in that presentation is the whole
  membership. It is never inferred from positions, and an empty list is an empty
  graph. Sections stored before the list existed became empty named graphs
  ([ADR 0038](../adr/0038-clean-break-compatibility-purge.md)).
- A presentation replacement always sends `views`. It never keeps the stored
  ones by leaving the field out.
- Keep this metadata in presentation. The call graph, execution plan, result
  identity, fingerprints, permissions and record lineage do not depend on it.

## Data

Project data includes source references and connected output cards deliberately
given a name. Naming the card promotes the live result. Clearing the name
removes that promotion without deleting a result. Its stable card id can
anchor a View when the producer changes. Intermediate outputs stay with the
steps in Graphs. Previewing a result opens the Stage and leaves the document
unchanged. Placing it explicitly creates a linked card or reveals the one
already there. Saving a version to the Workspace Library remains a distinct,
explicit operation.

## Views

A View belongs to its Project. Retain its owning definition as a storage
coordinate for existing layouts and links. Resolve project-wide navigation by
the pair of definition and view ids. Do not guess when old ids collide.
Sharing a link cannot grant access. A reviewer needs separate permission to
submit decisions, and that permission cannot authorize ordinary canvas edits.
