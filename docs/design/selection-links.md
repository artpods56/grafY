# Selection links

A selection link shows the rows or features selected in one artifact card in
another card: click a volost in a table and the map zooms to its centre. The
vocabulary entry is in `CONTEXT.md` (Selection link). This note records the
decisions that the code does not make obvious.

## What is stored and what is not

The link is a presentation binding in the graph document
(`GraphPresentationBinding`): source card, target card, up to eight field pairs
and its effects. It travels with the rest of the presentation through
`replace_presentation`, so collaborators, checkpoints and agents see the same
links, and the server already refuses a link whose card is missing.

The selection, and the fields each card publishes, are runtime state. They live
in one pure reducer (`artifacts/selection-links/selection-links-reducer.ts`)
next to the link editor's phases, and are never saved. Saving or removing a link
is an effect the adapter hook carries out with `commitCardLayer`, the same
commit path as every other card edit, so a read-only session cannot change
links but can still use them.

## Which previews take part

`selectionLinkCapability(previewKind)` is the one place that says so. A preview
takes part by implementing `ArtifactCardInteractionContext`: it publishes its
fields, reports a selection as field values, and applies the effects it lists.
Tables (filter, highlight) and maps (focus, filter, highlight) do today. A new
preview, such as a scan with clickable rows, joins by implementing the context
and adding a case there; nothing else changes.

## Matching is exact

A target matches when every paired field equals the selected value
(`targetRowsForBinding`, then `/table/query` or `/geo/query`). There is no fuzzy
matching here: values that only nearly agree are made equal in the graph first,
for example by carrying the reference columns through a match step. The editor
suggests one pair, preferring a field whose id or title matches on both sides
and two text fields over others, because a numbering column shared by both
sides is often blank in OCR output.

## Feedback loops

Previews republish their fields whenever their interaction context changes, and
the context changes whenever any selection does. The reducer therefore returns
the identical state for equal fields or an equal selection, so the adapter does
not re-render and the loop stops after one round.

## Shared record editing in Stage

A selection link stays read-only. It highlights and focuses rows or features
between cards and panes. It does not write an artifact.

A `decision-queue` coordinator in Stage, opened on a `table.apply_decisions@1`
step, shares one draft across the items table, its candidates and the map.
That draft is the `SharedRecordEditSession` in
`artifacts/presentation/shared-record-edit-reducer.ts` (`reduceSharedEdit`).
Field edits and the map pin for one `record_key` sit in it together.
`GeoMapPreview`'s `editOverlay` draws the active pin, candidate pins, and an
opt-in geodesic radius ring only when an active spatial search supplies a
positive radius (no permanent radius pills sit in the map header). Its tools
are Select, Move pin, and Drop pin, and those tools write the draft. The map
still publishes a selection for a selection link. Placing a pin or picking a
candidate leaves that published selection as it was.

### Related candidates during Review

Connect a table to **Related candidates** on Review decisions. The table may
come from a step or an artifact. Its record key defaults to the item key
column ID. Set **Record key in candidates** when the names differ. Each
candidate needs an ID unique within its record, by default `candidate_id`.
Use the same key representation in both tables. Label and coordinate columns
are optional. A row without a point can still be chosen.

Opening a review with a connected candidate table places **Match candidates**
below the items in its own movable pane. In an existing layout with the table
inside **Review decisions**, choose **Open match candidates in a separate pane**.
Closing it returns a collapsed strip. Saving the View stores the second pane
as the same `decision-queue` source with mode `candidates`, including its own
visible columns. Only the items pane drives the active record.

On the companion map, the review frames the original and current points and
candidates within 5 km of either. The distance affects framing alone. Linked
areas stay highlighted while the points control the camera. With no record
point the map frames all available candidates. Click a candidate number to
preview it without choosing. **Show all candidate pins** includes distant
matches, and **Center on active pin** restores the local view.

Review follows the active item. A choice stores the raw ID in
`picked_candidate` and its source in `picked_candidate_source` (`group` or
`related`). An ID may contain any prefix. Choosing a live lookup result
records a manual pin because the lookup has no durable candidate row.
When the graph runs, the chosen row supplies fields with matching column IDs
and adds its own fields to the output schema. The item key is protected and
the foreign key is omitted. Rename unrelated fields with the same ID before
joining. Explicit field and pin edits take precedence. Both resolved and
verified rows trace back to the chosen candidate. If the chosen ID disappears,
reconnect the source or reset the choice before running Review again.

Start Review reads the output port's declared key, candidate port and
exclusions. It seeds ordinal exclusions on both tables. Auto-fill uses the
same key suggestions and preserves the existing evidence policy. A populated
Review keeps its key until someone deliberately changes it.

For Match places, configure **Stable reference key** and **Stable candidate key**
with unique nonempty source columns. The producer copies those keys into
`reference_id` and `candidate_id`. Without a source key it derives an ID
from row contents and duplicate occurrence, so an edit may orphan a decision.
Starting from **Matched places table** wires **Match candidates** too and
excludes the generated position `match_id` and run statistic
`shared_match_count`. The rank and score remain evidence.

The candidate limit defaults to ten positive scores per reference plus ties
at the cutoff. The list includes candidates below the acceptance threshold.
`match_score` measures name similarity. The expected sheet bonus contributes
to `rank_score` and the gap between the top two ranks (`match_margin`).
A missing margin means there was no runner-up. `shared_match_count` counts
automatic suggestions of that OCR row across records, independently of
reviewer choices.

### Place lookup during Review

A lookup reads the reviewed name, including an accepted cell edit before
Save. Clearing the name clears the query. A tool following the record can
therefore receive a correction before it is saved, subject to the session
consent in ADR 0032. Typing in an open cell editor does not submit a query.
A pinned search keeps the original search centre when a reviewer picks a
result, so the list stays stable while they compare candidates.

Each target map draws temporary lookup pins above its document layers.
Hiding a source in that map's inspector also excludes it from camera framing.
It leaves the lookup running and other maps unchanged. Reset all restores
visibility. Removing a map from the lookup's targets stops sending it pins.

## Record lineage linking and contextual Split in Stage (ADR 0031)

In Stage, panes whose artifacts share backend record lineage
(`POST /artifacts/lineage/resolve`) link automatically across any number of
intermediate steps (`table.match_places`, `table.apply_decisions`,
`table.concat`, `table.filter`, `table.join`, `table.aggregate`,
`gis.spatial_join`, `gis.table.to_features`, `gis.features.to_table`,
`ocr.places_table`, `ocr.collect_map_places`, `ocr.georeference_places`,
`ocr.filter_tiff_readings`, `table.transliterate_cyrillic`,
`extract.from_table`) without drawing dashed selection links on Canvas.
(`table.aggregate` produces grouped summary rows whose lineage maps each
summary row back to all source rows in its group.)

`table.join` can preserve the left schema and order with **Attach lineage**.
One left row can refer to several right rows without being repeated. Open the
new output in Stage to follow those sources. The original inputs stay intact.

**Links only** keeps the two original tables as the interaction endpoints.
It produces a table of zero-based `left_row` and `right_row` indices, backed
by the exact input versions in its record lineage. Stage includes current
pair tables in its bounded graph and Split requests even when their own panes
are closed. Changing the join settings retires the previous result from
automatic discovery until the step succeeds again.

For curated correspondences, connect one **Links only** join from the first
table to the mapping table and a second from the mapping table to the other
source. Use the respective stable identifiers as keys. The shared mapping
row carries the selection across both joins. This costs four hops and works
in both directions. An ordinary join with the same keys leaves the inputs
independent. Removing either link step removes that route from the graph.

Connect a register to **Left table** and an ordered image list to **Scans**
on one `table.join`. Choose **Links only** and **Many to one** to link several
rows to the same image. Match the register's page column to `position` (the
first scan is 1) or its file column to `filename` (the original basename when
available). Inserting a cover or missing scan shifts subsequent positions.
Use an explicit mapping table when neither key describes the correspondence.
The optional `sequence.to_table` step exposes the same columns as a reusable
table for other operations on ordered lists.
The image pane follows each matched artifact by identity. The item index
within a single image is always 0, even for the fifth scan in a list.

`table.join` takes one list of 1–16 pairs, for example
`keys=[{"left":"id","right":"number"},{"left":"district","right":"area"}]`.
All pairs must match together. Null components never match. Row position
is a separate choice for aligned tables of equal length. Sorting or filtering
breaks that assumption, so use stable keys or explicit Python mappings for
those transformations.

By default, `table.join`, `lineage.by_key` and `table.aggregate` distinguish
`"001"`, `"1"` and the number `1`. Set `strict_text=False` to compare numeric
strings by value. For `table.filter`, the target is always entered as text.
Its equality and membership conditions accept numeric values by default.
Enable strict text on a condition to match only text cells.

CSV and XLSX imports use trimmed headers as IDs. When columns move, unique
headers keep their IDs. Blank headers receive names such as `Column 3`.
Repeated headers keep the same title and get IDs such as `City__1` and
`City__2`, skipping names that already exist. Headers longer than the ID
limit get short IDs derived from the full title. Use the ID shown in the
column picker to select one occurrence. The order of identical headers
determines their numbering, so rename them at the source if they can swap.

- **Bidirectional exact indices:** table clicks publish 0-based `row` indices;
  map clicks publish 0-based `feature` indices via `/geo/features.geojson?include_indices=1`
  (internal `__grafy_feature_index` is stripped from user-facing property
  inspectors, and coincident hits offer a chooser). Table `Filter` queries exact
  rows via `filter_row_indices`; `Follow` highlights and jumps to the matched
  page without re-publishing.
- **Per-pane sync mode:** `Follow`, `Filter`, `Pinned` (freezes the current
  match until unpinned or the pane's artifact changes), and `Off` live in
  `artifacts/selection-links/stage-lineage-reducer.ts`. Saved Named Views
  (`presentation.views`) may persist `"follow" | "filter" | "off"` per pane,
  while `Pinned` stays session-only. `PaneSyncControl` surfaces which pane is
  currently driving the linked selection (with hop count) and offers a shortcut
  that opens or focuses the Stage `Data flow` tile (docked full-width at the
  bottom when opened from the menu). Manual `SelectionLink` bindings remain for
  unrelated datasets without shared execution lineage.
- **Table conditions.** A Named View can store up to eight column conditions
  per pane. All must match, together with any filters from a followed session
  and any linked row restriction. The query keeps original row indices, even
  when filtering on a hidden column. Review checks the cells after applying
  candidate picks, field edits and pins, then uses the matching indices for
  both the table and navigation. Headless renders see committed decisions.
  Changes in Use stay local and reopening the View restores its conditions.
  Empty means null or blank text. Both `ne` and `not_in` include null because
  comparison operands cannot be null.
- **Contextual Split, `Data flow` Stage tile & pane rearrangement:** Stage holds
  up to 8 panes (Split buttons stay visible and disable with a tooltip at the
  ceiling). Clicking Split opens an ephemeral `chooser` pane (omitted from
  `?pane=` URL serialization) backed by `POST /artifacts/lineage/related`,
  defaulting to a visual read-only `LineageFlowGraph` (with `Graph | List`, a
  1-click `Data flow` tile button, and collapsible technical plumbing steps)
  beside matching live tools and a searchable catalog. The `Data flow` tile
  (`kind: "flow"`, persisted in Named Views and `?pane=...,flow`) renders the
  same DAG inside a standard `PaneShell`, lights up the active Record Lineage
  path across branches when brushing, highlights matching Stage panes on hover,
  and focuses or opens nodes on click. Any Stage pane can be rearranged by
  dragging its header to another pane's center (swap), edge (split), or Stage's
  outer edge (dock full-width / full-height) without remounting MapLibre or
  OpenSeadragon panes.

Edit and Use send deltas to the Review decisions endpoint with the expected
decisions artifact and the evidence read for each choice. The server validates
the delta, writes a new immutable table linked to its predecessor and binds
it to the step. A conflict preserves the local draft.

A later table from another collaborator is merged deterministically per
`record_key`, against the artifact the draft started from. A key only one
person changed is kept. A key both people changed keeps the local draft and
records a conflict for that key. When several keys collide, the conflict
shown is the active key. The same artifact id is ignored.
