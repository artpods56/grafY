# ADR 0032: Live Invocation from Views

- **Status** Accepted
- **Amends** [ADR 0030](0030-unified-tiling-stage-and-pane-shell.md) on pinned tools and automatic lookup
- **Amended by** [ADR 0040](0040-graph-ports-are-derived.md) (lookup Graph shape, argument binding, default Origins, stored boundary fingerprints, the `outputs` request field)
- **Related** [ADR 0020](0020-projects-hold-graphs-and-results-belong-to-nodes.md), [ADR 0021](0021-agents-are-canvas-objects-that-call-nodes-as-tools.md), [ADR 0031](0031-artifact-and-record-lineage.md)

## Context

A person comparing a record with a map may need a single lookup or a Graph
that combines several sources. Placing a call node just to open that tool
would add a computational dependency to the Graph under review. Authoring a
fresh Artifact for each visit would give the same query a different Origin
each time and require permission to edit the Project.

## Decision

### A live lookup answers with a table

A lookup operator emits `table.data@1`, one row per place, not a type of its
own. Table and GIS steps compose with it without an adapter, and a place with no
coordinates keeps its row. A `live-tool` binding reads the label, id and
coordinate roles from the result's columns. `output_id_column`,
`output_label_column`, `output_lon_column` and `output_lat_column` name them for
a table that does not use the standard `id`, `label`, `lon` and `lat`; unset
leaves the choice to the client. No other answer type is read
([ADR 0038](0038-clean-break-compatibility-purge.md)).

### A Named view binds a tool

A `live-tool` pane names a configured Node in its own Graph, a Node in a
sibling Graph, or the public interface of a sibling Graph in the same Project.
The last form supplies `graph_id` alone. The binding can select query columns,
an output port and the map panes that receive temporary overlays. An absent
target list leaves the choice automatic. An empty list means results only.

The binding belongs to presentation. It adds no edge, computational caller,
cycle or fingerprint input. Review's **Look up places** keeps it that way when
no tool exists yet: it adds a sibling Graph (`name` and optional `near` inputs,
a GeoNames or SGKP lookup, a `candidates` output), binds the GeoNames API key
where there is one to bind (SGKP needs none), and the pane calls that Graph's
interface. The Graph under review is not edited. Nodes retain ordinary Run semantics and have no
`ON-DEMAND` batch flag. Removing a Graph prunes panes that name it. Removing
a local Node or card prunes its panes. In each case the split tree collapses,
empty views disappear and surviving tools lose only the removed map targets.
Removing the last explicit target leaves an empty list.

### One execution path

Under `/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}`,
`POST /nodes/{node_id}/call` invokes a configured Node and `POST /call`
invokes the Graph directly. Both require `view_project` and `start_run`.
Neither modifies the Project or requires `edit_project`.

A direct Graph call expands the Graph at the root. A placed call enters the
same machinery at its call path. Arguments bind by public input name and
replace the corresponding boundary feeds for this call. Unspecified inputs
keep their existing wires or default Origins. An unsatisfied required input
prevents scheduling. An omitted optional input emits no value, so an optional
consumer can apply its default. A Graph must publish at least one output.

Both paths use the usual fingerprints, planner, single-flight scheduler,
Project concurrency budget and Workspace result store. Cancelling withdraws
the caller's demand. The call records no Run and conceals the callee's
instance pointers, including nested calls. Each public output names its
stored boundary fingerprint. A single output keeps that fingerprint as the
call identity. For several outputs the identity is the SHA-256 digest of the
sorted public name and fingerprint pairs. The individual fingerprints remain
the addresses of the stored results.

### Argument identity survives a return to a record

Each argument supplies an existing Artifact reference or sequence, or one
typed inline JSON payload. The server checks references in the Workspace.
It validates inline values against the registered schema and resolver, limits
each to 1 MiB of canonical UTF-8 JSON, and uses the Agent argument namespace.
Sorted keys, compact separators and unescaped Unicode give stable bytes.
UUIDv5 combines the Workspace, versioned artifact type and SHA-256 of those
bytes. Concurrent identical writes share one Artifact. On a visit from A to B
and back to A, the same arguments and unchanged computation reuse A's
`EXACT` result.

### Each participant owns their interaction

In the Workbench, the Stage session owns selection, requests, previews, hover and
temporary map overlays. Moving on withdraws demand and discards late answers. The
Named view can save a paused binding. Resuming it still respects execution
policy. Automatic refresh requires a known safe computation. The catalog
reports declared `http_egress` as `has_http_egress`. A tool that can contact
a network service, including through a provider or a nested Graph, needs
explicit invocation. If that cannot be determined, keep it manual. Choosing
**Follow** for a pane, directly or through setup, is that explicit consent for
the current Stage session only. The Named view never stores it, so opening a
saved view starts no outside call, and **Pause** withdraws it at once. A cache
hit is never a guarantee that the next request will stay local.

Stored arguments and cached results do not publish a selection to the Project.
Only an explicit promotion such as **Choose candidate**, **Save evidence** or
**Use as layer** carries a result into shared work. Where a choice edits a
draft, the ordinary Save commits it. Closing a pane or clearing a selection
can discard the rest without undoing a Graph edit.

### Following an external inspection

A PAT client has no mounted Stage. It can open a temporary View session on the
owning API process. The saved layout identifies the panes and their bindings.
The session carries the active pane, record selection, filters, map or image
viewport and temporary results. A change to the saved layout requires opening a
fresh session. The inspection never enters a checkpoint.

A collaborator opts into following a session. The room carries a pointer and a
revision. The browser reads the inspection separately with Project and artifact
access. Following an agent grants no consent to run the pane's tool. The browser
shows the returned candidates and never repeats the external query on the
agent's behalf. Taking over keeps a local copy and stops applying later updates.
The agent retains its own session.

A live call can finish after the agent selects another row. Every update must
match the current revision, including the publication of a result. Changing a
selection or filter clears the old candidates. A late reply cannot attach the
previous row's evidence to the next one.
