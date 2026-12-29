<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

<!-- BEGIN:grafy-workbench-rules -->

# CellCanvas checks

- Inline editors must stop all key propagation because the canvas Delete/`F` guard does not cover kit controls (`Checkbox`, `Button`, `SegmentedControl`, `IconButton`).

- Library drops and materialized output-port drops create artifact cards.
  `artifacts/card-presentation.ts` maps them to `document.cards`. Use
  `card-` for card IDs, `card-link-` for producer links and `card-binding-`
  for interaction bindings. A change to these IDs must migrate saved references
  too, including picked items in feedback reports (ADR 0038).

- A card mounts its live viewer (OpenSeadragon, MapLibre, the regions viewer)
  when explicitly activated on a selected card or spread item, during inline
  edit, in the Stage, or for a Selection Link that needs it. Selection alone
  keeps the static picture and exposes the interaction toggle. Every other card
  near the viewport is `settled`: a static picture with no `data-cell-interactive-viewport`, so
  the wheel always zooms the canvas. A settled map shows a frame from
  `artifacts/geo-map/map-snapshot-store.ts`, drawn one at a time on a hidden
  map. Never mount MapLibre per visible card: a browser keeps about 16 WebGL
  contexts and drops the oldest.
- Settled previews share the `artifacts/preview-queue/` budget across `light`,
  `heavy` and `map` lanes. Maps draw one at a time while the camera rests.
  Selection gets priority. A renderer that fetches on mount skips the queue,
  so register a new kind's load in `cards/plate-preview-load.ts`. Until its
  first picture arrives, show the matching `PreviewSkeleton`. Waiting marks
  stay still and active loads shine. Keep motifs, checkerboards and `FileTile`
  descriptors off loading plates.
- Operator config forms simplify to a faithful lightweight static face
  (`cards/CellConfigSummary.tsx`) via a per-card external store
  (`cell-canvas/use-operator-lod.ts`, `operator-lod.ts`) so batch updates never
  re-render `CellCanvas`. Small scenes (≤ 6 configurable operators) restore
  above 46% (simplify below 38%); larger scenes freeze mounts and collapses
  during camera motion, auto-hydrate only on-screen cards above 78% (simplify
  below 72%) in budgeted batches of 2 adds / 3 removes per frame after camera
  rest, and warm hovered (45ms intent) or sole-selected / pressed cards at
  reading zoom (≥ 50%, LRU of 6). Keep card geometry identical, preserve bound
  config-port drop anchors, and never unmount a card with focus, an open popup,
  or an unsaved `CommitOnBlur` draft. Unchanged scene models and resting pipe
  routes stay referentially stable across single-card updates
  (`stabilize-cell-scene.ts`, `cell-routing-cache.ts`).
- Card interiors are passive below 50% zoom, restoring at 54%
  (`cell-canvas/zoom-lod.ts`): artifact previews are `inert`, so the wheel zooms
  the canvas, hover-only chrome is hidden, and a double press flies the camera
  to 100%. The focused, renaming, or inline-edited card stays live. Zoom never
  defers or unmounts a preview.
- Small type fades as the canvas zooms out, so it does not shimmer. The canvas
  sets `--cell-micro-text-opacity`, `--cell-title-opacity` and
  `--cell-headline-opacity` on its world planes; styles read them through
  `lib/stylex/zoom-ink.ts` or with a fallback of `1`, so the Stage and Review
  stay solid. Fade the type only: never swap in a skeleton, resize a title, or
  move a port for zoom. Pictures and maps never fade.
  The properties are inherited, so each change restyles every element on the
  canvas. Above 8 cards `use-fade-zoom.ts` holds them until the zoom rests or
  interiors turn passive or wake. Never set an inherited property on a world plane once
  per frame.
- When changing an artifact card's default size, update its drop placement and
  multi-card spacing. Verify a mixed selection lands without overlapping bodies.
- A gesture that places a node, card, or annotation hands the new thing the whole
  selection. Selection has four writers — node ids, edge ids, each card's
  `selected`, each annotation's `selected` — so write them through
  `useCanvasSelection` (`authoring/workbench-canvas-selection.ts`) and verify with a real
  pointer drag that the thing held before the drop gave up its plate.
- After changing node dimensions, handles, edge SVG styles, or canvas layout,
  verify at least one real pointer-drag connection in the rendered workbench.
  Compilation and programmatic edge insertion do not prove that wiring works.
- During a connection drag, wait for target-port reveal animations before
  measuring the handle. Playwright trial clicks can scroll clipped ancestors
  and give stale target coordinates.
- After changing canvas pointer/touch handlers, manually verify touch pan, pinch,
  cancellation, deselection, node dragging, port wiring, mouse marquee selection,
  the mouse pans (right drag, middle drag, Space+drag, the Hand tool), the
  wheel zooms around the pointer, and that a right click without moving still
  opens the canvas menu.
- A mouse press on empty canvas draws a marquee, never a pan: a Playwright
  step pans with the right or middle button. A right drag moving
  more than 5px opens no menu (`useCanvasMenuTrigger.ts`). While Space is held
  or the Hand tool is on, a pan cover (z 7, over the cards' overlays at 6) takes
  every press on the canvas, so a control that must stay usable then belongs in
  the canvas chrome (z 10).
- `F`, Inspect, and fullscreen open the artifact card or the step in the Stage
  (`shell/stage/`, from Canvas | View). `CellFocusView` and the private TIFF
  fullscreen modal are gone. A new inspection opens in the Stage.
- `SplitTreeRenderer` lays panes out from `layoutSplitTree` as one flat keyed
  list, and hides a pane that is not shown with `display: none`. Splitting,
  closing a sibling, maximizing, or switching desktop and compact must leave
  the pane mounted: MapLibre and OpenSeadragon keep their zoom and scroll.
  A grid nested per split remounts them.
- Inside `PaneShell`, publish controls through `usePaneChrome`
  (`artifacts/presentation/pane-chrome-context.tsx`). Use `editorActions`
  for Edit and its completion actions. The main header starts with the
  title, a vertical divider and a horizontal `toolRail` for interaction
  tools and undo/redo. It ends with `headerTools`, Cancel and Done
  (Discard changes and Save in an always-open editor), then the pane menu.
  Anchor a single feature's inline editor to the feature, as with OCR text
  on a polygon. Keep selection summaries and notices in `subHeader`,
  detailed properties in the right `inspector`, and navigation, zoom and
  status in the bottom `viewportBar`. A `subHeader` with
  a `subHeaderFoldWidth` moves up into the header in a pane that wide (ADR
  0030); moving there remounts the strip. On a canvas card
  there is no pane, so `usePaneChrome` returns `false` and the viewer keeps
  its card controls.
- `artifacts/presentation/metadata.ts` imports no React and no DOM.
  `selection-links-reducer`, `cell-artifact-adapter`, and `reviewable` share
  it. A React import there cycles those modules.

<!-- END:grafy-workbench-rules -->

<!-- BEGIN:web-app-conventions -->

# Web app conventions

## Sandbox

- `/sandbox` is a **development-only** UI spike host (`src/sandbox/`). It
  `notFound()`s in production and is not linked from product navigation.
- Put visual explorations there when they must use real Grafy chrome (tokens,
  overlay, `CatalogNodePreview`, port marks). Do not patch workbench feature
  files to make a spike render. Sandbox may import `features/`; never the reverse.
- Register spikes in `src/sandbox/catalog.ts` and `src/sandbox/SpikeHost.tsx`.
  See `src/sandbox/README.md`.
- Run `just lab-web` for render fixtures without an API. See the
  [Canvas lab reference](../../docs/agents/web-canvas.md) for URL options and geometry hooks.

## Routing

- **Project** is the primary user object (ADR 0020, ADR 0041). A Project is one
  canvas; a Graph is a named frame on it. The workbench route is
  `/workspaces/{slug}/projects/{projectId}`, and `/projects/new` inside a
  Workspace opens an unsaved Project. `?graph=` focuses that Graph's frame.
  `?review=` and `?view=` name a step or a saved View of the Project, with no
  Graph id. `?namedGraph=` is gone. No page redirects an address from before
  Projects: add no redirect for a renamed route (ADR 0038).
- `src/app/page.tsx` (`/`) shows "Opening your projects…" and `replace`s to the
  chosen Workspace's Projects page (`/workspaces/{slug}/projects`). There is no
  Library page: the Workspace Library lives in a Project's Files panel. Settings
  is an overlay over the mounted page, opened by `?settings={section}`
  (`features/workspaces/settings-overlay/`). `/workspaces` opens it at Teams, and
  `/workspaces/{slug}` redirects to Projects. The Stage opens from `?review=`,
  `?pane=` and `?view=` only.
  The section ids and `withSettingsParam` live in `features/workbench/routes.ts`.
  Inside a Project, Settings links stay in the tab: `config-ui` gets callbacks
  (`onManagePacks`), and the cards' `<a>` links are built as
  `{project path}?settings=…` so `CanvasHost` opens the overlay instead of
  navigating (no card change).
  Do not expose slugs, roles, capabilities, or user UUIDs on authoring surfaces.
- Route changes must update the pages and `features/workbench/routes.ts` together.

## A green typecheck does not prove the app builds

`tsc --noEmit` has passed on a tree where a module declared the same binding twice
and Babel refused to compile it — every Project route returned **HTTP 500** and the
whole browser suite failed with an unhelpful message. The same is true in the other
direction at runtime: a **missing value export** (`import { useThing } from "…"`
where the module no longer exports it) type-checks nothing and throws when the
browser loads the module, so the canvas never mounts and the failure looks like a
timing problem.

So when a route is broken, prove the two things the typecheck cannot:

```bash
bun --bun run next dev --webpack -p <port> &   # capture $!
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:<port>/workspaces/<slug>/projects/new
kill <that pid>                    # never a pattern match: several servers run here
```

and read the **browser console** of a failing browser test, which names the
missing export in one line.

StyleX has the same blind spot: `bun --bun run check:stylex` compiles every module
with the real Babel plugin and catches a cross-module style import the build
cannot resolve, which `tsc` and Vitest both pass.

## Browser targets

`browserslist` in `package.json` repeats Next's own default on purpose. StyleX needs
`babel.config.js`, and with it Next compiles through Babel, which ignores that default
and emits ES5 for every browser when the list is missing. The preset also rewrites
object spread whatever the list says, so `babel.config.js` takes that plugin out.
Delete `.next/cache` after changing either: the build cache does not notice.

## Shared components and call sites

- `src/components/ui` holds the shared controls, Base UI underneath and StyleX
  on top. The kit includes `Button` and `ButtonLink`, `IconButton`, `Field` with
  `TextInput`/`TextArea`/`Select`, `Switch`, `Checkbox`, `Slider`,
  `ColorWell`/`ColorField`, `SegmentedControl`, `Surface`, `Dialog`, `Menu`, and
  `Notice`. Use them before hand-styling a button, a menu, a toggle, a colour
  well, or an alert. Pass local style overrides through `xstyle`. A Base UI
  trigger draws one with `render={<IconButton label="…" />}` and passes in its
  children.
- Take the kit's size rather than overriding it, and say so in the change when you
  do. Controls inside a canvas card use the `dense` step (`Field`, `TextInput`,
  `Select`, `Switch`, `Checkbox`, `Slider`, `ColorWell`): a card's rows are 25px and
  its type is 9px, and a 32px control there costs the card half its visible controls.
- A `role="switch"` or `role="checkbox"` is not a labelable element: a `<label>`
  wrapped around one gives its text to the hidden input, not the control. The kit's
  `Switch` and `Checkbox` point at the label with `aria-labelledby`; if you draw such
  a control yourself, do the same or it has no accessible name.
- `phoneTouch` names the three breakpoints that promise a 44px target — `on` at the
  shell's 620px, `rail` at the workbench's 720px, and `@media (pointer: coarse)` which
  two surfaces still carry locally. Never compose it with a recipe that sets
  `min-height`, and never apply it to a control inside a canvas card, which keeps its
  pixel size at every viewport. Whether the app should have three families is open
  (issue #211); collapsing one into another silently removes a target, so don't.
- The workspace layout (`[workspaceSlug]/layout.tsx`) draws the Projects page
  in the Project frame's chrome: `AppHeader` is the breadcrumb bar (`Y › Workspace`,
  the Y leads back to Projects) and `WorkspaceActivityBar` is the Project's
  `ActivityBar` with no panels (Help, Settings, account). `<html data-frame>`
  is `workspace` there and `project` in a Project; both set `--grafy-rail-width`
  to 64, and 0 on compact (`breakpoints.compact`, ≤ 720 wide or ≤ 500 tall),
  where the header carries ⚙ and the avatar and there is no tab bar.
- `WorkspaceRail` is left only on `/workspaces`, outside the workspace layout (no
  Settings overlay there, so ⚙ is a link). Its feedback item goes straight to
  `/workspaces/{slug}/admin/feedback`. Any prop added outside its core interface
  must be optional.
- `graphAgeLabel`, `sortGraphsByRecency`, and `filterGraphsByQuery` live in
  `WorkspaceGraphPanel.tsx` (the panel component itself is gone) and should
  remain importable. Project row actions live in `workspaces/project-actions.ts`
  and `project-action-dialogs.tsx`, shared by the Projects page and the open
  Project's menu.
- Breakpoints: `lib/breakpoints.ts` (`COMPACT_QUERY` for `useMediaQuery`) and
  `lib/stylex/breakpoints.stylex.ts` (`breakpoints.compact` for StyleX). Layers:
  `lib/stylex/layers.stylex.ts` is the z-order contract.
- `DialogContent` owns dialog frame geometry through its typed `size` prop.
  Consumers may own their internal layout, but must not override popup width,
  height, or responsive frame constraints inline.
- Use `useMediaQuery` for reactive JavaScript breakpoint state. Keep ARIA and
  behavior breakpoints aligned with the corresponding CSS media query.
- After changing popup geometry, manually verify phone, tablet, desktop, and short
  landscape sizes. Keep the primary action visible inside the viewport.

## CSS

- Legacy `.grafy-*` rules live in `@layer legacy`. `globals.css` declares
  `@layer resets, legacy` before `@stylex`, and StyleX (`useCSSLayers: true`) appends
  its `priority*` layers after that list. A kit style or an `xstyle` wins on every
  property it sets. A property only the global rule sets still applies, including
  layout and a `min-height: 44px` floor where the kit does not set `min-height`.
- These stay unlayered, which is what lets them beat StyleX:
  - `@font-face`, `@keyframes`, and `:root` / `[data-*]` custom properties, including
    the breakpoint overrides of `--grafy-rail-width`.
  - Dialog, focus-view and toast motion (`.grafy-dialog-backdrop`,
    `.grafy-dialog-popup`, `.grafy-focus-stage`, `.grafy-workbench-toast`) and
    `.grafy-dialog-stack`'s 12px rhythm. The motion rules supply `transform` while
    `data-starting-style`, `data-ending-style`, or `data-swiping` is set. The stack
    rule supplies the gap above `Notice`'s margin.
  - MapLibre cursor overrides, `[data-canvas-lab-frozen]`, and the lab panel's 44px
    floor (`max-width: 620px` together with `pointer: coarse`).
- Member-form and member-row selects are the kit `Select` with `xstyle={phoneTouch.on}`.
  Their old border, background, radius, and global 44px rule are gone. Token-form
  selects are the kit `Select` at its `md` size (32px); that form had no 620px floor.
  When a control moves onto the kit, delete its global skin once the kit owns the look
  and the phone target. Leave the three `phoneTouch` families separate (issue #211).
- Global classes use the `.grafy-` prefix with BEM-ish structure:
  `.grafy-workspace-rail__item`, `.grafy-home__section-header`, etc.
- Shared shell and route styles live in `src/app/globals.css`; complex feature
  components may keep component-scoped styles in their `.tsx` file with StyleX.
  Do not split one layout contract between global CSS, StyleX, and inline styles.
- Light/dark theming uses `light-dark()` — do not use raw hex literals for
  component styling.
- StyleX ranks `:hover` above `:disabled`, so a plain `":hover"` colour also
  paints a disabled control. Key hover as `":hover:not(:disabled)"`.
- `--grafy-rail-width` is the single source of truth for sidebar width. Main
  content padding must reference it via `calc(var(--grafy-rail-width, 200px) + …)`.

## Artifact type labels

- `features/workbench/artifacts/artifact-type-label.ts` is the single place that
  names an artifact type for a person: the catalog title (`Text value`,
  `List of Text value`), with the schema version inline as `Text value · v2`
  — the node catalog's separator — only once it is past `@1`. Keep the full
  `id@version` reachable in a tooltip or the port type inspector.
- Every label helper takes its catalog as a required argument. A call site with
  a registry passes `registry.artifact_types`; one without passes `null` on
  purpose, and reads back the full identity (`scalar.text@1`) — never a bare
  id. Omitting the catalog is a type error, so a surface cannot quietly degrade
  to raw ids.
- `artifactTypeKey` in `artifacts/artifact-type-key.ts` is identity, not a label:
  port compatibility, handle ids, saved bindings, and API payloads compare it.
  Never swap a label into one of those, and never print one as a card or port
  caption.

## State machines and reducers

- Interactive surfaces with multiple phases, async flows, or gesture interrupts
  belong in a pure TypeScript reducer (`(state, action, exec) => nextState`),
  not a bag of interdependent `useState`/`useRef` flags inside a `.tsx` file.
- Define `State`, `Action`, and `Effect` as discriminated unions in a sibling
  pure module (zero React, zero DOM, zero `fetch`, zero `requestAnimationFrame`).
  Model mutually exclusive phases as union variants so illegal flag combinations
  cannot compile, and declare side effects as plain data via `exec(...)` so both
  state transitions and emitted effects are unit-tested directly without jsdom.
- Keep the React component thin: render from `state`, translate UI events into
  `dispatch(action)`, and run declared effects in one adapter hook.
- Keep layout/sizing bounds in one canonical module and derive grid-cell bounds
  from it; do not repeat floor/ceiling magic numbers across drag math, adapters,
  and serializers.

## Tests

- `@testing-library/react` is **not** installed. Tests use
  `renderToStaticMarkup`, import pure functions directly, or mount interaction
  tests with `react-dom/client` and `act`.
- Test files need `.tsx` extension when they contain JSX.
- A test double for a Base UI part must honour `render` (clone the element with
  the part's props and children). A trigger drawn through a shared component
  takes its accessible name from that element, so a double that ignores
  `render` drops the name.
- `bun --bun run test` runs the Vitest suite (`vitest run`).
- The real-backend e2e flows (`tests/*.e2e.ts`) use a disposable API in dev login
  and a Next server. Run `bun run test:e2e`; see `docs/how-to-run-e2e.md` at the
  repo root.
- Run it serially and stop this checkout's `just web` first. Never reuse another
  checkout's server or kill processes by pattern.
- `bun run test:a11y` scans the key screens with axe (WCAG 2.1 AA) and walks the
  main flow by keyboard. A new screen or dialog gets a scan there; an accepted
  violation goes in `tests/fixtures/a11y-exceptions.ts` with its reason, never
  as a blanket rule off. See `docs/how-to-run-e2e.md`.

## API hooks

- Cross-workspace data (e.g., graphs from all workspaces) requires an explicit,
  typed multi-request SWR key and fetcher. See `useAllWorkspacesGraphs` in
  `src/hooks/use-api.ts`; do not pass an array of URLs to the global string
  fetcher.
- Import Project, Run, Review, View session and rendering requests directly from
  `@/lib/api/{projects,runs,reviews,view-sessions,renders}`. Artifact access,
  uploads and field options live in `@/lib/api/{artifacts,uploads,node-fields}`.
  Mock the same module in tests. Use `@/lib/api/contract` for wire types.
  `@/lib/api` still exposes shared types and unrelated clients.

## Error boundaries

- A render error is contained where it happens. `components/error-boundary.tsx`
  is the one boundary (`boundary` names the surface, `resetKeys` clears it when
  the artifact or node changes) and `lib/report-client-error.ts` is the one
  reporting hook: every boundary and `error.tsx` calls `reportClientError`, so
  an error tracker plugs in there and nowhere else. Boundaries sit around a
  Stage pane's body (the pane header stays), each artifact viewer in Review, each
  canvas card (`CellCardBoundary`, a fallback card that can still be removed) and
  its artifact preview, each side panel body, each Workbench dialog
  (`DialogBoundary`) and the Stage as a whole (`StageBoundary`).
- Reset keys are identities (an artifact id, a pane source key), never an object
  rebuilt per render: a changing key retries the children, and a child that
  keeps failing reports again on every retry.
- An `error.tsx` wraps the layouts and pages below its segment, not the layout of
  its own segment. The Workbench is drawn by `projects/layout.tsx`, so a
  Workbench failure reaches `workspaces/[workspaceSlug]/error.tsx` (inside the
  Workspace header and activity bar), and a failure of `WorkspaceLayout` itself
  reaches `workspaces/error.tsx`. `global-error.tsx` replaces the root layout, so
  it has no providers and no router context: keep it to the kit, `t()` and plain
  actions.
- Event handlers and async work throw outside React's render and are not caught
  by a boundary; they report through their own error state.
- Next.js here offers `unstable_retry` (re-fetch and re-render) beside `reset`;
  the `error.tsx` files use `unstable_retry`.

## Browser APIs and storage

- Workbench IDs must support plain HTTP LAN origins used for mobile testing.
  Use `createUuid` from `features/workbench/authoring/uuid.ts`; it uses
  `crypto.getRandomValues` when the secure-context-only `crypto.randomUUID`
  API is unavailable.

- Web Storage is for device-local presentation preferences only. Current keys
  cover theme (`grafy-theme`), workspace-rail collapse
  (`grafy-workspace-rail-collapsed`), the side panel (`grafy-side-panel-open`,
  `-view`, `-width`), the Files scope (`grafy-files-scope`), collapsed Library
  folders (`grafy-library-folders-collapsed`), and canvas-grid settings.
- Do not persist workspace selection, graph state, collaboration state,
  credentials, authorization data, or server-owned user settings in
  `localStorage` or `sessionStorage`.
- Do not add compatibility reads for retired product-name keys. Preference
  migrations must be explicit and time-bounded when they are genuinely needed.

<!-- END:web-app-conventions -->
