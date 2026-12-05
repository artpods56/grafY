# ADR 0027: Map items are remembered

- **Status:** Proposed
- **Amends:** [ADR 0020](0020-projects-hold-graphs-and-results-belong-to-nodes.md)
  (the result store gains a second append-only table, keyed by item rather than
  by fingerprint)
- **Related:** `CONTEXT.md` (Edge collection mode, Result store, Refresh
  generation), `docs/design/provider-operation-cache.md`,
  `libs/core/src/grafy_core/kernel/fingerprints.py`,
  `apps/api/src/grafy_api/runs/node_execution.py`

## Context

A mapped step runs its operator once per item of a list, for example once per
page of a 200-page scan. Under ADR 0020 its result is one entry in the result
store, written only when every item has succeeded. Two pages that fail, a stop at
page 57, or one page added to the list all meant reading every page again, and
each page is a paid provider call.

A mapped step now runs every item to the end and fails with `items_failed`
naming the items that failed (it stops early only after five items in a row,
in the order they finished, failed for the same reason). That makes "read only
what is missing" the natural next step: the finished pages already exist as
artifacts, they just had nothing that named them.

The provider-operation cache (`core/provider_cache.py`, table
`provider_operations`) is prior art for remembering answers per Workspace, but it
is opt-in per operator, has a TTL, and keys provider requests, not step items.

## Decision

### The item key

Each item of a mapped step is remembered under an **item key**:

- the step's **item base**: the step's own fingerprint document (ADR 0020) with
  each map-mode connection's upstream fingerprint and each map-mode origin's
  value replaced by the marker `"<item>"`. Everything else stays in: operator and
  version, implementation identity, config, fed plugs, bindings, secret
  revisions, refresh generation, every connection's ports, plug, collection
  mode, projection and conversion path, and every other input's upstream
  fingerprint (an engine is one of those);
- the ids of the artifacts each map-mode input hands this item, in the step's
  map-input order, before any conversion (the conversion is in the base);
- the item's position in the list, **only** for an operator registered
  `index_sensitive=True`.

`map_item_base_fingerprint` and `map_item_fingerprint` in `kernel/fingerprints.py`
compute these. The instance fingerprint itself does not change.

The base is derived in `RunService.start`, beside `compute_fingerprints`, because
only there are the fingerprint facts at hand. It travels on the plan
(`ComputationPlan.map_base_fingerprint`) and the request
(`ComputationRequest.map_base_fingerprint`) to the runner. Agent tool calls do not
derive one, so they remember nothing.

### Position

An ordinary step computes an item from the item alone, so the same artifact at a
different position is the same item: removing page 57 of 200 reads nothing, and
a reordered list reuses every page. Operators that write `invocation_index` into
their output (`eval.text`, `eval.table`, `eval.geo_points`, `eval.tiff_regions`,
`eval.tiff_ocr`) are `index_sensitive`; for them removing page 57 reads pages
58 to 200 again.

A remembered artifact of an ordinary step keeps the provenance it was written
with. Its `item_index` names the position the item had in the run that first
produced it, which can differ from its position now. That is accepted: the
provenance records where the artifact came from, not where it sits.

### The store

`map_item_results(workspace_id, item_fingerprint, outputs, output_metadata,
created_at)`, primary key `(workspace_id, item_fingerprint)`, cascading with the
Workspace (migration `0008_map_item_results`). Rows are appended once and never
updated, like `node_results`. `outputs` holds the item's own refs, one per output
port. `output_metadata` holds what the item recorded on its execution context
(for example `unsupported_outputs`), because the step merges it into its output
sequences and a downstream binder reads it there.

Both store layers carry it: the kernel `ResultStore` (`get_item_result`,
`put_item_result`) and the Workspace repository port (`get_item_result`,
`put_item_result_if_absent`), with in-memory and SQL adapters.

### When it is read and written

Before any item is scheduled, every item is looked up. A remembered item is
finished: it is not run, its outputs and metadata take its place, and the step's
count starts at the remembered items. Every other item runs, and is remembered
the moment it succeeds, so a stop or a failure part way still keeps what
finished. A write that fails is logged and costs a re-read later; it does not
fail the item.

A Run only reaches a mapped step when its fingerprint has no result. So the memo
acts exactly when something changed: a list that grew, shrank or was reordered,
or a step that failed or was stopped. Any other change moves the base and reads
every item.

### NEVER-cache steps

`NEVER` is the default cache policy, and most provider steps (including
`ocr.read_document`) have it. In this codebase it means "computed again only
when refreshed": the step's fingerprint carries its refresh generation, and its
result is reused until a refresh. The item base carries the refresh generation
too, so a refresh reads every item again and nothing else does. Excluding NEVER
steps from the memo would exclude the steps it exists for.

### Rollback

`ExecutionConfig.map_item_memo` (`GRAFY_MAP_ITEM_MEMO`, default `true`). Off,
the runner hands the step no store: no item is read or written, every item is
read, and running every item to the end, the abort rule and the progress frames
stay. It is removed once the memo has run in production without a wrong-item
report.

### Garbage collection

There is no result-store collector yet. When one is written, `map_item_results`
is one of its roots: a remembered item keeps its artifacts alive. A remembered
item never holds a Library item, so `artifact_is_referenced`, which guards
Library deletes, does not read it.

## Consequences

- Retrying a step with 2 failed pages of 200 reads 2 pages; running again after a
  stop at 57 reads 143.
- The table grows with every distinct item a Workspace has read and is not
  trimmed until garbage collection exists.
- A wrong item key serves a wrong page. The key is derived from the golden-tested
  fingerprint document rather than listed by hand, so a new fingerprint input
  reaches it without a second change; `fingerprints.py` pins a known answer for
  both.
