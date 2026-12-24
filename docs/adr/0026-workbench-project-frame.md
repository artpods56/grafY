# ADR 0026: The Project has its own frame

- **Status:** Accepted
- **Supersedes:** ADR 0009 (the workbench side panel is the docked home of work surfaces)
- **Related:** `docs/design/workbench-side-panel.md`, the workbench shell rebuild

Inside a Project (`/workspaces/{slug}/projects/{id}`, `/new` included) the
Workspace rail is not drawn. The Project brings its own frame: a 48px project
bar across the top (◆ All projects, the Workspace crumb, the Project name and
menu, Graph ▾, sync status, presence), a 64px activity bar down the start edge
(Data · Nodes · Graphs · Runs, then Help, Settings and Account), one panel host beside
it, and the canvas in what is left. `WorkspaceLayout` sets
`:root[data-frame="project"]`, which makes `--grafy-rail-width` 64 (0 on the
compact tier). On compact (≤ 720 wide or ≤ 500 tall) the frame is a 52px bar
(‹ · title block · Run), a tab bar (Data · Graphs · ＋ · View · Runs) that a selection
swaps for the selection action bar, and panels as non-modal bottom sheets. The
compact tab bar has no Nodes tab: its ＋ opens the Add sheet (ADR 0029).

## Decisions

- **One frame, one navigation system.** The rail's THIS PROJECT group (Save,
  Library, Results, Export) is gone, and with it the `WorkbenchChromeContext`
  edge from `features/workspaces` into the workbench. Save is automatic: the
  draft names itself "Untitled project" and saves after the first edit, so the
  rail's name prompt is deleted.
- **Docking changes (L3, P4).** Panels dock at 861px and up, not 1100px: with a
  64px activity bar instead of a 220px rail, a docked 320px panel at 1024 still
  leaves a 640px canvas. At 861–1023 the panel narrows toward 240 so the canvas
  keeps at least 480 (`shell/layout/frame-layout.ts`). At 721–860 the panel is
  a non-modal overlay over the canvas edge, with no scrim. The panel never
  opens by itself: the 1280px first-visit rule is deleted, and
  `--grafy-side-panel-width` is set only by `:root[data-side-panel="open"]`.
- **Fixed panel views.** The views are the union
  `"files" | "nodes" | "steps" | "runs"`, one module each under
  `shell/panels/{files,nodes,steps,runs}/`, each exporting
  `{ titleKey, icon, Body, badge? }`. A slice that rebuilds a panel changes
  only its own module; the activity bar reads badges from the modules. An
  unknown stored view reads as Data. The previous internal keys survive the
  [Data and Graphs rename](../design/adr-domain-simplification.md).
- **Siblings, never inside the canvas.** The panel host, notices and dialogs
  are siblings of the canvas region in `WorkbenchLayout`; only the starter,
  the dock and the zoom control render inside `CellCanvas`, behind a wrapper
  that stops `pointerdown`. Every panel body sits in a `KeyBoundary`, so ⌫,
  Delete, Escape and `f` pressed in a panel never reach the canvas.
- **Agents are hidden in the shell (an exception to P1).** The frame offers no
  way to add an Agent; the MCP adapter keeps `add_agent`, and Graphs that hold
  Agents still open and run.
- **A tolerated import.** The workbench shell imports `features/workspaces`
  for the Workspace context and the account, help and feedback controls
  (`AccountMenu`, `HelpMenu`, `FeedbackControl`), which the Workspace rail
  adopts later. Nothing in `features/workspaces` imports the workbench shell.
  The open Project's menu reaches the Project actions through
  `ws/project-actions.ts` and their dialogs through
  `ws/project-action-dialogs.tsx`, the other workbench → workspaces imports this
  ADR tolerates.
- **Amended by ADR [0038](0038-clean-break-compatibility-purge.md): no Library
  page.** The Workspace Library is a scope of the Project's Files panel.
  `/workspaces/{slug}/library` does not resolve, and `features/workbench/index.ts`
  exports no page for it.

## Consequences

- `features/workspaces/graph-actions.ts` and `GraphRowMenu.tsx` are deleted;
  the Projects page and the Project menu share `project-actions.ts`.
- The Runs list is content only; the Runs panel frames it.
- Phone users inside a Project reach Projects (‹), the panels through the tab
  bar, the adds through ＋, and the project menu, Graphs, Switch project,
  Workspace, People, Settings, Help and Account through the project sheet
  behind the title block.
