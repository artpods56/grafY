# 0040. A Graph's ports are the ports its steps leave open

Accepted. Amends ADR [0020](0020-projects-hold-graphs-and-results-belong-to-nodes.md),
[0032](0032-live-invocation-from-views.md) and
[0038](0038-clean-break-compatibility-purge.md).

A callable Graph declared its interface by hand. `graph.input` and `graph.output`
boundary nodes carried a `public_name`, and every caller wired to those names.
The declaration could drift from what the Graph held, and changing it meant
editing boundary nodes and rewiring call sites. A Graph's ports are now derived:
an input port that nothing feeds and an output port that nothing reads is a port
of the Graph. The boundary operators are rejected, and migration
`0015_derived_graph_ports` rewrites stored documents once.

## Every definition is a template

Any `GraphDefinition` in a Project can be called by any other Graph of the same
Project, the first one included, while the call relation stays acyclic. Nothing
declares an interface, so a definition is callable because it exists. The Web
lists every definition as a peer under its own name. The first one only decides
what a Project opens on, and the last remaining one cannot be deleted there. A
Graph with no exposed port in one direction is still callable; a direct call that
selects no artifact output returns `nothing_to_compute`.

## The open-port rules

An enabled edge uses both of its ends whether or not the other end is healthy,
so a broken connection is reported where it is rather than by a port that
reappears. Disabled edges neither hide a port nor satisfy one.

- **Inputs.** A declared input port with no enabled incoming edge and no origin
  is exposed, `required` preserved. Config ports never are. An origin hides the
  port: the template fixed that value, and a caller can no longer override it.
  A service socket with no engine wired is exposed. A member of an exclusive
  group whose sibling is fed is not exposed, because nothing may legally fill
  it. An unknown operator contributes no ports.
- **Outputs.** An output port with no enabled outgoing edge is exposed; one
  enabled consumer hides it, fan-out included. Shown on a card or bound to a
  View pane, it is still dangling and still exposed. A service output of an
  unwired provider is exposed but never computed by a call.

A call node's ports are its callee's interface, so a callee port the caller
leaves open is exposed again, with `source` naming the transitive leaf. The
derivation walks depth first, memoises per Graph and raises
`GraphCallCycleError` on a path that meets itself; the Web, which derives from
optimistic drafts, contributes no ports for a cyclic call instead of throwing.

An input fed in `map` mode runs its step once per item, so that step's exposed
artifact outputs widen to `many`. An operator is one step, so all of its outputs
widen; a call node repeats only the inner steps that own a mapped input, and
their outputs widen per inner step. A service output is never a list. The Web
derives the same widening (`graph-interface.ts`, `graph-semantics.ts`), held to
the same fixture.

## Names

A port keeps its bare name when that name occurs once in its direction.
Otherwise **every** colliding port becomes `port@node_id`, with the id escaped
(`%` → `%25`, then `@` → `%40`). Qualifying all of them, never "the first keeps
the clean name", is what makes an edit safe: with a first-wins rule, deleting
the first node would move the clean name to another port and a caller's edge
would silently read something else. Here the edge names a port that no longer
exists, which the call site reports, and undoing the collision heals it. Bare
names stay bare so a name follows the role: putting a cleanup step after `load`
keeps `table` working for callers.

Bare names contain no `@` and qualified names always do, and the escape removes
`@` from the id, so the last `@` splits a qualified name back into exactly one
port and node. The two sets cannot collide. A name over 255 Unicode code points
cannot be stored on an edge, so that port is not exposed.

**Names are never parsed.** Lookups go through the derived interface
(`graph_interface` in `libs/core/src/grafy_core/kernel/interface.py`,
`graphInterface` in `apps/web/src/features/workbench/authoring/graph-interface.ts`);
splitting an exposed name on `@` anywhere else is a defect. Core is
authoritative, and the Web and the SDK derive the same interface from their own
catalogs, with `libs/core/tests/unit/fixtures/graph_interfaces.json` holding all
of them to one answer. The interface is not exposed over HTTP: a route would be
a second source that lags behind optimistic edits.

## Sections stay presentation

A named graph on the canvas is a `section` annotation and remains presentation
only: membership never enters fingerprints and grants no permission. The bridge
to a callable template is **Reuse as a step**, one gesture that copies a
section's members into a new definition of the same name. Edges that cross the
frame are not copied, so a port they fed is open in the copy — with two
exceptions, both shown to the user as a notice. A variadic plug whose only
connection stayed outside the frame is pruned from the copy, and a list that
steps inside the frame still partly feed stays internal instead of becoming an
input. A cut `config.*` edge is not exposed either: settings cannot be inputs,
so the copy keeps their typed values. The original stays where it is.

## Expansion without boundary instances

Caller edges connect straight to the inner node, however many call levels are
crossed; no boundary instances exist. `Connection.optional_graph_input` is
deleted: an unwired optional input is simply an optional port with no
connection, and the operator's own default applies. Expansion takes a
`PortResolver` and raises loudly when a Graph with call nodes is expanded
without one. Variadic plugs and artifact-type bindings a call node supplies are
transplanted onto the leaf, renumbered so that two calls with equal lists share
one fingerprint.

An enabled connection onto a port the callee no longer exposes cannot be
placed. Expansion keeps it in `ExpandedGraph.broken` rather than dropping it,
and the Web opens the Graph with the call node marked invalid instead of
refusing to load. A Run or call whose targets depend on a broken connection is
rejected (`broken_connections`, `reject_broken_connections`,
`invalid_document`): the steps would otherwise run as if the connection did not
exist and succeed on inputs nobody chose. A disabled connection carries nothing
and breaks nothing.

## What a call computes

A call computes all exposed artifact outputs, or only those named in the new
optional `outputs` request field on both call requests. With boundaries the
author chose the outputs; now every dangling step is one, so without the filter
an unfinished or paid step inside a template would run on every live lookup and
one failing branch would fail the whole call. Required inputs are checked only
for leaves the selected outputs depend on. Each result is read from the leaf's
stored outputs under its exposed name, and the call fingerprint is unchanged.

## Lost on purpose

1. One public input can no longer feed two inner steps. The caller wires both.
2. An output that is used inside cannot also be published.
3. A pass-through Graph has no ports.
4. A value held inside is fixed, not a default the caller can override.
5. Public names and descriptions are the operator's.

## The 0015 rewrite and the release order

Rejection alone would make any Project with one boundary node unreadable,
because the document validates on load. `0015_derived_graph_ports` is therefore
the third one-time rewrite under ADR 0038's exception: it rewrites
`project_heads.document` and `project_checkpoints.document` in place, in pages
of 100, writing only changed rows and adding no revision. It works on raw JSON
with a frozen copy of the naming rule and imports no live model. Nested
templates are rewritten callees first, so a boundary wired to a call resolves
like one wired to any other step, however deep the calls go. Every reference
to a public name is rewritten to the derived name of the inner port that
replaces it; where there is no equivalent, the reference is kept under
`name@boundary-node-id`, which matches no real port and surfaces as a call-site
issue rather than silently reading another port.

A value held on a boundary input was a default a caller could override. It is
copied onto every call that leaves the input open; when the Graph has no
callers — a live-tool pane is not a caller — or cannot expose the port, it moves
inside onto the steps that read it. One that fits neither place is logged with
its artifact id. A saved live-tool pane that searched a GeoNames or SGKP lookup
by name alone keeps doing so: the derived interface exposes the optional point
input the lookup never took, and without `query_ignore_coordinates: true` the
pane would start sending the item's own coordinates.

Every rewritten field stays inside the limits the stored document is validated
against — 255 code points per identifier, 128 for an agent context port, 8 items
per conversion path. A rewrite that would cross a limit becomes a safe
unresolved name instead, shortened with a hash suffix (`@%~<digest>`) when even
`name@boundary-node-id` is too long: it matches no real port and cannot collide
with a derived one, so the document still validates and opens, and the call
site reports the issue. Downgrading changes nothing in the documents; only the
backup restores the originals.

Old and new code cannot read each other's data safely, so the release is not
rolling: stop, back up, upgrade, start, as in ADR 0038.

## What stays

`compute_fingerprints`, `RegistryImplementationDigests` and
`EXECUTION_EPOCH = "1"` do not change. Every affected fingerprint changes by
itself, because its upstream list no longer contains a boundary digest;
everything else keeps its result, and a step called through a template now
shares a result with the same step placed directly. `schema_version` stays 7,
export `format_version` stays 3 and the room protocol stays 2: no stored shape
changes. ADR 0038's checkpoint rule stands — this rewrite is a one-time
exception and sets no precedent for editing checkpoints in place.
