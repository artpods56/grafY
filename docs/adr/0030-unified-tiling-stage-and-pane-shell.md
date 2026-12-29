# ADR 0030: Unified tiling Stage, ArtifactPresentationRegistry, and PaneShell

- **Status:** Accepted
- **Related:** [ADR 0026](0026-workbench-project-frame.md) (the Project frame
  and its compact tier), [ADR 0028](0028-corrections-are-a-step.md) (Review
  writes a Correction), `CONTEXT.md` (Workspace, Project, Graph, Node,
  Origin, Run, Artifact, artifact card, selection link, live tool call,
  Correction, Review),
  `apps/web/src/features/workbench/shell/stage/`,
  `apps/web/src/features/workbench/artifacts/presentation/`

## Context

Enlarged inspection of an Artifact had three hosts.

`CellFocusView` drew the canvas card a second time, scaled up from the card's
9px type, and held it with no drag, wiring, resize, or remove. A TIFF did not
use it. `TiffArtifactView` opened its own fullscreen `WorkbenchModal`. Review
was a fixed two-pane `ReviewMode`, and `tiff-text` did not render there.

The card, the adapter, the focus view, and Review each switched on
`previewKind`. A kind added for the canvas was easy to miss in Review.

A person in the loop needs one surface that can hold a table beside a map, or
a scan beside its regions and a table.

## Decision

1. **One presentation registry, and metadata with no React.**
   `artifacts/presentation/metadata.ts` is the policy for an artifact card and
   for a pane: the size it opens at, whether the picture sizes it, full bleed
   under punched ports, stack backs on a sequence, which selection links it
   can join, and whether Review reads it. Lookup tries an exact
   `id@version`, then the preview kind, then `file`. The module imports no
   React and no DOM, so `selection-links-reducer`, `cell-artifact-adapter`,
   and `reviewable` share it without a cycle.

   `ArtifactPresentationRegistry` (`registry.ts`, with one entry per kind
   under `presentation/entries/`) resolves the viewer the same way, and
   throws when a type key or a preview kind is registered twice. The registry
   stays in the `artifacts` slice. `architecture.test.ts` still counts nine
   workbench slices.

2. **One chrome for a pane.** `PaneShell` is four rows: a 36px header, an
   optional sub-header, the workspace, and an optional viewport bar. The
   body publishes slots through `usePaneChrome`
   (`pane-chrome-context.tsx`). An absent slot draws nothing. On a canvas
   artifact card there is no `PaneShell`, `usePaneChrome` returns `false`,
   and the viewer keeps the controls on the card. Several publishers in one
   pane merge by slot. A field in the chrome stops key propagation, and
   Backspace or Delete on a chrome control does not reach the workbench's
   window listener.

   The main pane header starts with the title. A vertical divider separates
   it from the horizontal `toolRail` for interaction tools and undo/redo.
   In narrow splits these tools collapse into a menu in the same header.
   At the right, viewer and live tools (`headerTools`) precede
   `editorActions` and the pane menu. Cancel and Done replace Edit while
   editing. Done saves a changed draft and closes the editor. An always-open
   editor offers Discard changes and Save. This order holds regardless of
   which publisher mounts first. An inline editor for a single feature,
   such as a polygon's transcription, follows that feature in the viewport.
   Selection summaries and notices go in `subHeader`, detailed properties
   in the right `inspector`, and navigation, zoom and status in the bottom
   `viewportBar`.

   A sub-header may name a `subHeaderFoldWidth`. From that pane width the
   strip moves up into the header after the title, and row 2 is gone; the
   review bar does this (`review-bar-fold.ts`). The width is the pane's,
   measured with a `ResizeObserver`, not the viewport's, so a split pane
   keeps the strip on its own row. The fold width reserves room for every
   control the strip can show, not only those shown now, so a strip does not
   jump between rows when a control appears, and the folded strip never
   shrinks below its content: the title ellipsizes instead. The strip reads
   where it is from `usePaneSubHeaderPlacement`: `header` when folded, `row`
   in the pane's own strip (which draws the padding, surface and rule, so the
   strip draws none and fills it), `standalone` outside any `PaneShell`.
   Merged strips fold only when each allows it.

3. **One tiling Stage, opened from Canvas | View.** `shell/stage/` shows at
   most four panes (`MAX_STAGE_PANES`) in one split tree. `StageView` is
   JSON, so a URL and a saved layout can both store it. `SplitTreeRenderer`
   places every pane from `layoutSplitTree`, one flat keyed list, and hides
   a pane that is not shown with `display: none`. Splitting, closing a
   sibling, maximizing, or switching between the desktop dividers and the
   compact switcher leaves the pane mounted, so MapLibre and OpenSeadragon
   keep their zoom and scroll. A grid nested per split remounts them.

   Compact is the Project frame's compact tier, 720px wide or 500px tall
   (ADR 0026). The switcher names each pane. With exactly two panes it also
   offers Both. Past two panes there is no Both.

   A pane opened on a Node shows `PaneRunStatusControl` for that Node's Run
   state. `NodeConfigPane` shows the Node's inputs, key, settings, and
   outputs at reading scale in a 720px column, in place of the scaled
   operator card.

   Sequence review is a Stage coordinator (`kind: "sequence-review"`).
   `SequenceReviewBridge` hosts it: the reading and the output are
   `review-slot` panes, and further panes are extras, still inside the
   four-pane limit. Its address stays `?review=` with `output`, `item`,
   `compare`, and `history`. Any other view is `?pane=` and `?layout=`.
   Parsing one URL twice returns the same view. Pane ids are `p0`, `p1`, …
   and split ids are `s0`, `s1`, … in preorder.

   `F`, Inspect, and fullscreen open the artifact card or the step here.

4. **A selection can run a Graph step.** These calls are implemented in
   `artifacts/presentation/`, over
   `POST .../projects/{project_id}/nodes/{node_id}/call`
   (`CONTEXT.md`: live tool call). `selection-tools.ts` is the policy with no React,
   DOM, or fetch: a `PaneSelection` (a drawn TIFF window, a subset of its text
   regions, a geo-query, or one artifact value) becomes the configured nodes that can
   take it. `matchingGraphNodesForSelection` matches an artifact input port over the
   catalog's canonical conversions. A selection fills no config field. The match
   leaves out service-provider nodes, graph boundary nodes, and a node whose required
   service input has no enabled edge. In a geo-query the place name goes to the
   node's one `scalar.text` input and the record's pin to its one `geo.point` input,
   a node with two of either is not offered, and it must answer with a `table.data`
   of places (ADR 0032, ADR 0038). The result table's label and coordinate columns
   are read by name unless the binding names them. `useLiveNodeTool.ts` owns one live call per
   scope key: a second run, a Stop, or the pane moving to another page or record
   aborts the previous call and drops whatever it answers later, so a window on page
   2 can never paint over page 3. `LiveToolRunnerMenu` is a `headerTools` control and
   `LiveToolResultBar` is the `subHeader` line, so neither adds a row or a host.

   What a result means is the viewer's business, so a pane builds its own
   `PaneToolResultPreview`. The TIFF text editor previews returned regions and offers
   merge into the page, replace the window, or apply the readings, each as one Undo
   step. Map and the DecisionQueue turn a geo lookup's table or feature collection
   into temporary pins on the edit overlay. A viewer that reads the output type
   otherwise opens it in a pane beside.

   A place lookup can also be pinned to a `live-tool` pane (`{ kind: "live-tool",
   nodeId }`, saved in a Named View like any other source). The pane then searches
   every record the decision queue moves to, without a click: `DecisionQueueBridge`
   owns one `usePinnedLiveTool` per review, which drives the pure
   `pinnedLiveToolReducer` (one request at a time, a late answer for a record already
   left is dropped, every status line names the tool and the record). It searches by
   the record's name and the pin its source row carries, not the pin as moved, so
   choosing a candidate does not reshuffle the table it came from. The pane shows the
   answer as numbered rows. The map draws the same rows as a separate numbered layer
   with a legend, and hovering a row lights its pin and the other way round. `Choose`,
   in the table or on a pin, writes `picked_candidate` and the candidate's point into
   the record's draft. Results stay with the person; only a chosen candidate reaches
   the Graph, on `Save`. Outside a review the pane has no record and says so.

5. **The other hosts are retired.** `CellFocusView`, `card-focus`,
   `use-card-focus`, `use-focus-route`, and the private fullscreen
   `WorkbenchModal` in `TiffArtifactView` are deleted. A TIFF uses the same
   Stage as every other Artifact.

## Consequences

- A later review flow plugs into `ArtifactPresentationRegistry` and, when
  several panes move together, a Stage coordinator. A keyed table-and-map
  queue uses the `decision-queue` coordinator. A Project View stored on
  `GraphPresentationDocument` uses the same Stage. In Use mode Stage renders
  only the data and review panes, without mounting author tools. The saved
  tree remains available for Edit, including the panels omitted in Use.
- A live call on a selection stores its result and moves no instance pointer, so a
  pane can run a step without changing what that step's card shows. It needs
  `view_project` and `start_run`, and the menu is disabled without them.
- `apps/web/src/architecture.test.ts` still allows exactly the nine workbench
  slices (`agents`, `artifacts`, `authoring`, `cell-canvas`,
  `collaboration`, `config-ui`, `execution`, `shell`, `test`). There is no
  tenth. `stage-types.ts`, `stage-layout-reducer.ts`, and `metadata.ts` stay
  free of React, DOM, and fetch. A React import in `metadata.ts` cycles the
  selection-link reducer, the card adapter, and Review.
- A pane that is hidden stays mounted. Unmounting it to reclaim a hidden map
  or scan drops the zoom and the scroll.
- The Stage never opens a fifth pane.
