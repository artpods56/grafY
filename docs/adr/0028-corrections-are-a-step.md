# ADR 0028: Corrections are a step

- **Status:** Proposed
- **Related:** [ADR 0020](0020-projects-hold-graphs-and-results-belong-to-nodes.md)
  (results belong to node instances), [ADR 0027](0027-map-items-are-remembered.md)
  (the source item ids a mapped output records), `CONTEXT.md` (Correction, Origin,
  Edge collection mode), `libs/workbench/src/grafy_workbench/sequence/nodes.py`,
  `libs/workbench/src/grafy_workbench/value/nodes.py`,
  `libs/core/src/grafy_core/domain/collaboration.py`

## Context

A person reviewing a step's output (an OCR reading of 200 pages, say) wants to
fix one page and have every later step read the fix. Three shapes were weighed:

- corrections anchored inside the output document (a new document schema and a
  kernel change);
- corrections keyed by the position of the page in the list (no schema change,
  but a list that is reordered, filtered or read again puts a fix on the wrong
  page, which is the one outcome that cannot be allowed);
- a visible step that reads the output and the corrected pages and hands on the
  list with the fixes in place.

Results are append-only and digest-addressed (ADR 0020), so an output is never
edited in place. A fix has to be a new artifact and something has to apply it.

## Decision

### Two operators

`sequence.apply_corrections@1` for a list and `value.apply_correction@1` for a
single output. Both are titled **Corrections**, cache `EXACT`, and are unlisted:
Review places one after asking the person once, and the step library does not
offer it. Each reads the producer's output (`items` / `item`) and the corrected
artifacts (`corrected`, optional), and outputs the output with the fixes in
place; a list keeps the producer's metadata.

The config holds `entries`, hidden in the config form, one per corrected
artifact and aligned with `corrected`: `{source_id, based_on}`. The key names
never say `artifact_id`, `upload_key` or `uploads`, because portable transfer
drops config keys with those names wherever they appear.

### Which page a correction is for

For item `k` of the list:

1. Its source item id `s_k` is `metadata.source_item_ids[k]`, which every
   single-input mapped output records (ADR 0027) and which survives a plain edge
   and a converting one.
2. An entry with `source_id == s_k` replaces item `k`. This is **sticky**: it holds
   when the producer read the page again and the reading changed. Review flags
   that page as a new reading and lets the person keep the correction or drop it;
   nothing is dropped silently.
3. Where the list carries no source ids (results made before ADR 0027, or a list
   step in between that builds a new list), or the entry has none, an entry
   applies only where `based_on` equals the item's artifact id: only the exact
   reading that was corrected.
4. An entry that matches no item is not applied. A correction never lands on
   another page.

Entries that do not line up with `corrected`, and two entries for one page, fail
the step with a sentence that sends the person back to Review.

A single output has one item, so its correction is sticky without a key; Review
compares `based_on` with the current reading.

### The corrected artifacts are a cardless origin

Review creates each corrected artifact with `POST /artifacts` and
`derived_from_artifact_id` set to the reading it corrects, and places it on the
step's `corrected` input through an origin with `source_card_ids=None`. That
origin's comment describes a *cardless Library contribution*; a corrected
artifact is not in the Library. Validation accepts it today
(`tests/unit/collaboration/test_cardless_correction_origin.py`), and this ADR
widens the meaning: a cardless origin holds an artifact the Workspace owns that
no card on the canvas shows, whether it came from the Library or from Review.

### Transfer

Cross-Workspace copy and portable export already drop every origin. They also
clear `entries` on these operators, or the step would hold corrections it can no
longer read and fail its shape check. Portable transfer counts them
(`PortableSanitizationSummary.stripped_corrections`), and import reports
"{n} corrections removed". A copy has no channel for a count, so its dialog says
"Corrections stay in {workspace}" up front. A duplicate inside one Workspace
crosses no tenancy line and keeps them.

## Consequences

- No kernel change and no document-schema change: a correction is a node, an
  origin and config, and the room, undo, checkpoints and fingerprints treat it
  like any other edit. Saving one makes the Corrections step and everything after
  it out of date; the producer stays up to date.
- A step wired to the producer's raw output keeps reading the machine reading.
  Review re-points existing edges when it adds the step, and the shell nudges
  later wiring to the corrected output, but a wire dragged from the raw port is
  not intercepted.
- A list step between the producer and Corrections that builds a new list
  (`sequence.slice`) drops the source ids, and corrections then hold only for
  the exact reading they were made against.
- Should this be rejected, the fallback is corrections anchored in the output
  document, never corrections keyed by position.
