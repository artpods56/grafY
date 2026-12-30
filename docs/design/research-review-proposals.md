# Evidence-backed review proposals and handback

An MCP agent working a research workspace (issue #503, stage 6) reads sources and
proposes decisions on records; a historian verifies them. The line the design has
to hold is authority: **an agent proposes, a person decides.** Proposals, notes,
source evidence and reproducible inspection context are recorded durably so the
person can check each claim without re-doing the inspection, and a record the
agent cannot settle goes back to the human as an explicit handback. As everywhere
in the MCP surface, the tools are thin `grafy_client` calls over REST (ADR 0023),
so tenancy, role ∩ PAT scope ∩ capability and the Workspace lock live in the
routes once.

## One artifact, keyed by record

A review node's decisions are a single digest-addressed artifact keyed by
`record_key` (durable things are digest-addressed; the queue is no exception).
Every read (`GET .../reviews/{node_id}/decisions`) answers the whole queue with
`ReviewQueueCounts` — `pending`, `proposed`, `handback`, `verified`, `rejected`,
`total` — so an agent sees the work left and a person sees the queue they will
work. The handback key is a JSON field on `POST .../decisions/handback`, not a
path segment. A slash in a path segment is decoded before routing and becomes
a different URL, so `osada/50` would miss the route. In the body it stays one
record.

## The statuses and who may set them

- `proposed` — an agent's (or a person's) draft decision, written only through
  `POST .../proposals` in batches of 1..50. A proposal is never a gold decision:
  nothing downstream treats it as verified.
- `approved`, `picked`, `manual_pin`, `edited` — the human-verified gold
  decisions: the record accepted as is, answered by choosing a candidate, pinned
  at coordinates by hand, or corrected field by field. Together they are
  `verified` for the queue filter, and they are what a step's `decisions`
  artifact carries as gold rows (pending and rejected omitted, see CONTEXT.md
  "Origin").
- `rejected` — a human rejection; the record is decided, negatively.
- `handback` is a non-gold status with a note. An agent writes it
  (`POST .../decisions/handback`, and the MCP tool of the same
  name) when it cannot decide. A person writes the same status from Review
  ("Hand back") to send the record back for another pass. That write clears a
  human decision, so the agent may propose again. Until then a proposal on
  `approved`, `picked`, `manual_pin`, `edited` or `rejected` is a 409 and the
  decisions artifact is unchanged.
- `pending` includes undecided records and those awaiting re-review. The
  stored human answer stays in the source artifact. The API reports
  `needs_review` and excludes it from the verified filter. A key that disappears
  remains available as an orphan until explicitly removed.

## Record identity and evidence

Review resolves the configured key against the items schema. A single-row
queue requires unique keys. A grouped queue preserves row order within each
key. Record Lineage is available for inspection across the steps of one Run.
It never reassigns an orphan. See [ADR 0033](../adr/0033-table-identity-and-review-evidence.md).

When a wired input has no result yet, the queue and both MCP reads name it in
`waiting_for` (`items` or `candidates`). Counts then describe saved decisions only.
Inspection returns no live rows, and the server withholds evidence hashes and
blocks new decisions until the input arrives. Disconnecting optional candidates
allows item-only evidence again. An unreadable stored result remains a conflict.

The queue returns the input artifact IDs and `evidence_hashes` for current
keys. Read `item_keys` and, in group mode, `group_candidate_ids` in item row
order. Each `related_candidate_keys` pair gives the record key and candidate
ID in candidate row order. These strings preserve numeric IDs beyond browser
precision. Use `item` for an item or a group choice and `related[id]` for a
related choice.

The READ tool `inspect_review_items` composes those existing REST reads into a
paged queue view; it adds no route and decides nothing. Keys stay in queue order,
with undecided and `needs_review` records treated as `pending`. Status-filtered
calls select only live queue items so `total_matching` matches queue counts;
orphaned saved decisions remain reachable by exact `record_key` or with
`status=None`, flagged with `orphan: true`. An exact `record_key` ignores the
status filter and must exist in the live queue or saved decisions. Each item
contains its decision, evidence hashes, item rows and candidates. Rows are
`{row_index, cells}` objects; candidates add `id`, `source` (`group` or
`related`) and `evidence_hash`, so a proposal can use the returned values
directly. Group candidates reuse the item rows aligned with
`group_candidate_ids`; related candidates batch-query the candidate table aligned
with `related_candidate_keys`, issuing at most one table query per artifact.

Inspection is bounded to 20 rows and 20 candidates per item, 100 of each per call,
25 columns per query and 256 characters per cell. When the next item would exceed
the per-call row or candidate budget, the page stops early and sets `next_offset`
to that item so nothing is returned with missing rows. Item and response
`truncated` flags report row, candidate, column and cell caps. `offset`, `limit`
(at most 25) and `next_offset` page keys, not table rows. Empty queues return no
items; missing input artifact ids produce empty cells and set `truncated` rather
than crashing.

The server hashes the resolved key, mode, join, candidate and coordinate
mappings, sorted exclusion sets, ordered item rows and the selected related
row. Column references resolve separately on each table. Exclusions default
to empty and cannot hide identifiers, configured coordinates or a corrected
field. Presentation settings such as the label mapping are outside the policy.

Every stored decision requires a valid `based_on_hash`. A mismatch emits
`stale` with untouched source values and the saved note before any choice,
correction or rejection takes effect. A decision holds its coordinates in
exactly one place: either a complete `decision_lon`/`decision_lat` point with no
configured coordinate column in `field_overrides`, or a null/null point with
coordinate changes in `field_overrides`. The last browser gesture wins. A pin or
complete candidate point replaces coordinate overrides; editing a coordinate cell
dissolves the point and writes the shown cells. A related pick never borrows a
configured coordinate from the original item, and a candidate missing one or both
coordinates leaves the missing cells empty. Approve accepts the current source.
Keep decision reapplies the earlier corrections. Editing a note alone never
renews evidence.

A proposal may supply its observed hash as a precondition. A mismatch returns
409. Without that precondition the server captures current evidence. Each
retry reads the configuration and inputs again against the new Project head.
Even a stale human decision blocks proposals until handback.

Proposal coordinates are named `lon` and `lat` and must be supplied together or
omitted together. Before anything in the batch is stored, the server validates
the point and `field_overrides` against the editable item columns, their value
types and coordinate ranges. It also refuses a point combined with an override of
a configured coordinate column and a non-integral point on an `integer` column.
The same correction validator guards human changes, so an invalid proposal fails
at propose time with 422 instead of reaching the person as a delayed acceptance
error; the whole batch remains unchanged.

## Evidence and reproducible inspection context

Every proposal can carry two things a verifier reads instead of re-deriving:

- `ProposalEvidence` — a `summary`, an optional `confidence` bounded to 0..1,
  and bounded `sources`. Each source names its kind (`source_region`,
  `candidate`, `table_row`, `artifact`, `external`) and only the provenance
  that kind has: artifact id + content hash + page + pixel region, a candidate
  id, a row index, or a URL with a quote.
- `InspectionContext` — the View session the decision came out of: graph, view
  (id, version, title), active pane, capture time, and the panes reusing the
  view-session pane shape, so selection, filters, viewport and temporary
  candidates can be reopened exactly as the agent saw them (ADR 0032).

Evidence and context describe a proposal; they never substitute for the
decision itself, and they ride the same durable artifact as the decision, so
provenance cannot drift away from the claim it supports.

## Surfaces

Both Edit and Use submit human changes to `POST …/reviews/{node_id}/decisions`.
It requires `view_project`, `view_artifacts` and `submit_decisions` in the
Workspace. The client supplies the expected decisions artifact id, changed
keys with their answers, and keys to reset. Author, time and evidence stay
under server control. A note alone preserves the original review basis.
The server checks the current input and candidate, preserves unedited rows,
then verifies the room epoch and sequence before binding the new table at
the existing review step's decisions port. A conflict leaves drafts available
for review. General project commands still require `edit_project`.

There is deliberately no MCP submit tool. `POST …/reviews/{node_id}/decisions`
with a PAT still returns 403 ("Human decisions require a browser session"), so an
agent cannot turn its own proposal into gold through another surface.

`grafy_client.reviews` mirrors the view-session client: models are
`extra="forbid"`, frozen and reject infinity or NaN — a `NaN` coordinate or
confidence is a caller bug, refused at the boundary. The MCP tools
`inspect_review_items` and `list_review_decisions` (READ), plus
`propose_review_decisions` and `handback_review_decision` (EDIT, tagged `reviews`),
take the Workspace from the token and do nothing the REST routes do not expose.
The list tool returns recorded rows only; the inspection tool shows the live cells. The Workbench Review bar is the human half. It reads the same queue, shows
the evidence and an Inspect agent view action for the stored inspection
context, and accepts, corrects, rejects or hands a record back. Accept on a
`proposed` row promotes it. A field edit saves as `edited`. `proposed` and
`handback` stay out of the verified output of `table.apply_decisions@1` and
do not change the source row.
