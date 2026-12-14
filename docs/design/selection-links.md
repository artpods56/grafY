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
is an effect the adapter hook carries out with `commitArtifactViewers`, the same
commit path as every other card edit, so a read-only session cannot change
links but can still use them.

## Which previews take part

`selectionLinkCapability(previewKind)` is the one place that says so. A preview
takes part by implementing `ArtifactViewerInteractionContext`: it publishes its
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
step, shares one pure draft between the left `DecisionQueuePane` and the right
`GeoMapPreview`. That draft is the `SharedRecordEditSession` in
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

Review follows the active item. A choice records `related:<id>` in
`picked_candidate` so it can be distinguished from a lookup result.
When the graph runs, the chosen row supplies fields with matching column IDs
and adds its own fields to the output schema. The item key is protected and
the foreign key is omitted. Rename unrelated fields with the same ID before
joining. Explicit field and pin edits take precedence. Both resolved and
verified rows trace back to the chosen candidate. If the chosen ID disappears,
reconnect the source or reset the choice before running Review again.

Creating Review directly from a freshly ranked **Matched places table**
connects both outputs and picks `reference_id`. To add the ranking manually
to an existing Review, connect **Matched places table** to **Items** and
**Match candidates** to **Related candidates**. Use `reference_id` as the item
key on a new Review. An existing Review can keep an existing key present on
both outputs. Changing the key on a populated Review would orphan decisions.
`match_id` is a position after sorting. Generated reference and candidate IDs
are based on row contents and duplicate occurrence, so reordering distinct
rows keeps their IDs but editing those rows can change them. Prefer a durable
business key from the reference table where available.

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
`table.concat`, `gis.table.to_features`, `gis.features.to_table`,
`ocr.places_table`, `ocr.collect_map_places`, `ocr.georeference_places`,
`ocr.filter_tiff_readings`, `table.transliterate_cyrillic`,
`extract.from_table`) without drawing dashed selection links on Canvas.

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

Save authors a new immutable `table.data@1` artifact.
`derived_from_artifact_id` names the decision table the draft started from,
when there was one. One graph command then retargets the step's cardless
`decisions` origin at that artifact: `add_origin`, or `update_origin` when
the port already has one.

A later table from another collaborator is merged deterministically per
`record_key`, against the artifact the draft started from. A key only one
person changed is kept. A key both people changed keeps the local draft and
records a conflict for that key. When several keys collide, the conflict
shown is the active key. The same artifact id is ignored.
