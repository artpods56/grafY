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

Review compares the ordered items for each key before selecting a candidate,
applying corrections or dropping a rejection. A mismatch emits `stale` with
the untouched source values and the saved note. A standalone manual pin with
both coordinates configured supplies its own point. A blank Review digest
requires confirmation. The operator still accepts hand-authored tables that
predate the digest column. For Match places keyed by `reference_id`, new
snapshots omit only the generated `match_id` ordinal. Old exact snapshots
still match unchanged inputs. A related pick includes the chosen candidate
row in its snapshot. Older nonempty hashes lacking that row need confirmation
once. Editing a note alone does not confirm changed data. On a changed row,
Approve accepts the displayed source values. Keep decision explicitly reapplies
the previous choice and corrections. Both keep the reviewer's note.

A proposal may carry `based_on_hash`. When the caller omits it and the review
node has an items table, the service stores the digest of the matching items
rows. A proposal remains unverified until a person acts. Its hash does not
by itself reject the batch. An existing human decision still causes the 409
above, even when it needs re-review.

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

The browser's Use mode submits changes to `POST …/reviews/{node_id}/decisions`.
It requires `view_project`, `view_artifacts` and `submit_decisions` in the
Workspace. The client supplies the expected decisions artifact id, changed
keys with their answers, and keys to reset. Author, time and evidence stay
under server control. A note alone preserves the original review basis.
The server checks the current input and candidate, preserves unedited rows,
then verifies the room epoch and sequence before binding the new table at
the existing review step's decisions port. A conflict leaves drafts available
for review. General project commands still require `edit_project`.

`grafy_client.reviews` mirrors the view-session client: models are
`extra="forbid"`, frozen and reject infinity or NaN — a `NaN` coordinate or
confidence is a caller bug, refused at the boundary. The MCP tools
`list_review_decisions` (READ), `propose_review_decisions` and
`handback_review_decision` (EDIT, tagged `reviews`) take the Workspace from the
token and do nothing the REST routes do not expose. The Workbench Review bar is the human half. It reads the same queue, shows
the evidence and an Inspect agent view action for the stored inspection
context, and accepts, corrects, rejects or hands a record back. Accept on a
`proposed` row promotes it. A field edit saves as `edited`. `proposed` and
`handback` stay out of the verified output of `table.apply_decisions@1` and
do not change the source row.
