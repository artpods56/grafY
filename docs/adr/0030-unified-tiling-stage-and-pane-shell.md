# ADR 0030: Unified tiling Stage, ArtifactPresentationRegistry, and PaneShell

- **Status:** Accepted
- **Related:** [ADR 0026](0026-workbench-project-frame.md) (the Project frame
  and its compact tier), [ADR 0028](0028-corrections-are-a-step.md) (Review
  writes a Correction), `CONTEXT.md` (Workspace, Project, Graph, Node,
  Origin, Run, Artifact, artifact card, selection link, Correction, Review),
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
   body publishes five slots through `usePaneChrome`
   (`pane-chrome-context.tsx`): `headerTools`, `subHeader`, `toolRail`,
   `inspector`, and `viewportBar`. An absent slot draws nothing. On a canvas
   artifact card there is no `PaneShell`, `usePaneChrome` returns `false`,
   and the viewer keeps the controls on the card. Several publishers in one
   pane merge by slot. A field in the chrome stops key propagation, and
   Backspace or Delete on a chrome control does not reach the workbench's
   window listener.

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
   A legacy `?focus=` link opens the same Stage, as artifact cards or Nodes.
   Parsing one URL twice returns the same view. Pane ids are `p0`, `p1`, …
   and split ids are `s0`, `s1`, … in preorder.

   `F`, Inspect, and fullscreen open the artifact card or the step here.

4. **The other hosts are retired.** `CellFocusView`, `card-focus`,
   `use-card-focus`, `use-focus-route`, and the private fullscreen
   `WorkbenchModal` in `TiffArtifactView` are deleted. A TIFF uses the same
   Stage as every other Artifact.

## Consequences

- A later review flow plugs into `ArtifactPresentationRegistry` and, when
  several panes move together, a Stage coordinator. A keyed table-and-map
  queue uses the `decision-queue` coordinator. Live tool calls on the
  selected pane, and a named view stored on `GraphPresentationDocument`,
  use the same Stage. None of them adds a fullscreen host.
- `apps/web/src/architecture.test.ts` still allows exactly the nine workbench
  slices (`agents`, `artifacts`, `authoring`, `cell-canvas`,
  `collaboration`, `config-ui`, `execution`, `shell`, `test`). There is no
  tenth. `stage-types.ts`, `stage-layout-reducer.ts`, and `metadata.ts` stay
  free of React, DOM, and fetch. A React import in `metadata.ts` cycles the
  selection-link reducer, the card adapter, and Review.
- A pane that is hidden stays mounted. Unmounting it to reclaim a hidden map
  or scan drops the zoom and the scroll.
- The Stage never opens a fifth pane.
