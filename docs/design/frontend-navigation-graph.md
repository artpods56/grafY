# Frontend navigation graph

- **Status:** Reference map (current implementation)
- **Date:** 2026-08-12
- **Audience:** Engineers tracing how the web frontend moves between URLs, or
  changing routing/navigation
- **App:** `apps/web` (Next.js 16 App Router)
- **Related:** [Graph browser organization](graph-browser-organization.md)

This document is a _navigation graph_: the set of URL routes the frontend can
reach, and the edges between them. It is written so a reader can trace "what
happens when I click / open X" without reading every component.

## Route inventory

The App Router derives routes from `src/app`. Each route renders a feature
component. Dynamic segments are shown as `[segment]`; the workbench
route accepts a real Project UUID **or** the reserved literal `new`.

| URL                                    | Component                                          | Purpose                                                                              |
| -------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `/`                                    | `WorkspaceGraphRedirect` (`graphs/`)               | Splash "Opening your projects…", then `replace` → `/workspaces/[slug]/projects`      |
| `/graphs`, `/graphs/[id]`              | redirect                                           | Old bookmarks; land on Projects or on the Project that holds the Graph               |
| `/workspaces`                          | redirect / `TeamsSection`                          | `replace` → `…/projects?settings=teams`; create-or-join when no Workspace resolves    |
| `/workspaces/[slug]`                   | redirect                                           | `replace` → `/workspaces/[slug]/projects`                                            |
| `/workspaces/[slug]/settings[#id]`     | redirect                                           | `replace` → `…/projects?settings={section}` (client side, reads the fragment)        |
| `/workspaces/[slug]/projects`          | `WorkspaceGraphBrowser` (`graphs/`)                | The Projects page: Recent, Starred, All, Archived, folders, row menu                 |
| `/workspaces/[slug]/library`           | `WorkspaceLibraryPage` (`workbench/shell/library-page/`) | The Workspace Library outside any Project                                      |
| `/workspaces/[slug]/projects/[projectId]` | `Workbench`                                     | The canvas of one Project; `projectId` is a UUID or `new`                            |
| `(login)`                              | `AuthSessionBoundary`                              | SSO threshold rendered over any route                                                |

Settings is not a route: it is an overlay over whatever is mounted, opened by
`?settings={section}` on any Workspace page or Project.

> The `/templates` and `/templates/new` routes are gone: the Template aggregate
> was withdrawn in favour of duplicating a graph
> ([ADR 0016](../adr/0016-graph-reuse-is-copies-and-modules.md)).

### `/`

`/` is the post-login root. It shows "Opening your projects…" while it picks a
Workspace (the `?location=` hint, else the personal one) and `replace`s to that
Workspace's Projects page, carrying `q` and `view`.

## Query strings

Two surfaces put state in the address: the graph browser's filters, below, and
the workbench canvas's [focus view](#focus-view-focus). The browser owns three
parameters. `apps/web/src/features/graphs/browser-filters.ts` owns reading and
writing them, so no route parses `q` by hand.

| Parameter  | Values                                           | Omitted when                                |
| ---------- | ------------------------------------------------ | ------------------------------------------- |
| `q`        | Free-form search text, bounded to 200 characters | Empty                                       |
| `view`     | `recent` or `all`                                | `recent` (the default)                      |
| `location` | A Workspace **slug** — never an id               | Absent, blank, or read by a non-entry route |

Rules that hold across the family:

- **Defaults leave the address.** A browsed list is as short as a shared one, so
  `?view=recent` is never written.
- **Unrecognised values read as the default.** `?view=archive` is Recent; the
  bad value is cleaned out of the next address the browser writes.
- **Any other parameter belongs to another writer** (an analytics tag, a return
  path) and travels through untouched.
- **`location` is entry-only.** `/` and `/graphs` read it, then drop it when they
  hand off to `/workspaces/[slug]/graphs`; on the browser it is someone else's
  parameter.
- **A slug in the address is a request, not a fact.** The entry route matches it
  against the locations the person can actually reach and falls back to their
  usual location otherwise, so a stale bookmark never opens a Workspace they
  cannot read. The filters are still carried.
- **Commits use `router.replace`.** Typing does not leave one history entry per
  keystroke, so Back leaves the page instead of unwinding a word letter by
  letter.

The search field is deliberately uncontrolled: a field whose value comes back
from the address can be written back to a value the person already typed past,
which is how keystrokes get lost. `use-graph-browser-filters.ts` writes the
field only when the _address_ moved (reload, Back, Forward, a control such as
Clear search), never while a keystroke of the person's own is still in flight.

### Focus view (`focus`)

The workbench canvas can lift one card, or two side by side, into a full-viewport
focus view. Which cards are focused is per-viewer navigation, not document state,
so it lives in the address: `?focus=<cardId>` or `?focus=<a>,<b>`.
`features/workbench/cell-canvas/use-card-focus.ts` owns it and writes it with the
native History API, which Next keeps in step with `useSearchParams`.

- **Opening pushes one entry**, so Back (a phone's back swipe) closes the view.
- **Changing the panes while open replaces** that entry: comparing, swapping or
  dropping a card does not stack history.
- **Closing goes back over the entry it pushed.** A view the page was opened on (a
  shared link) has no entry under it, so closing that one replaces.
- **Ids that name no card on the canvas are ignored**, so a link to a card a peer
  has removed opens the plain canvas.
- Every other parameter travels through untouched, and the graph lifecycle's
  history handling compares only the pathname, so a `focus` entry never asks to
  switch graphs.

## Navigation mechanisms

The app uses four distinct navigation primitives. Knowing which one an edge
uses matters for back-button / history semantics.

| Mechanism                     | Where                                                                          | History semantics                                  |
| ----------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------- |
| `<Link>` (`next/link`)        | Projects rows, rail and tab bar destinations                                   | Normal push; browser back returns                  |
| `router.push(...)`            | Programmatic flows (create workspace, open graph, new graph, switch workspace) | Normal push                                        |
| `router.replace(...)`         | Post-save / post-delete / room-terminal redirects                              | **Replaces** current history entry (back skips it) |
| `window.location.assign(...)` | SSO login                                                                      | Full navigation                                    |

## Graph

```mermaid
flowchart TD
    subgraph Auth["Auth threshold (any route)"]
        A[Signed out / expired] --> LOGIN[OIDC login] --> RET[Return to original URL]
    end

    ROOT["/ — Opening your projects…"]
    PROJECTS["/workspaces/[slug]/projects — Projects"]
    LIBRARY["/workspaces/[slug]/library — Library"]
    WB_NEW["/workspaces/[slug]/projects/new — blank canvas"]
    WB_G["/workspaces/[slug]/projects/[projectId] — canvas"]

    ROOT -. replace .-> PROJECTS
    PROJECTS --> LIBRARY
    LIBRARY --> PROJECTS
    PROJECTS --> WB_NEW
    PROJECTS --> WB_G
    WB_G --> PROJECTS
    WB_NEW --> PROJECTS
    WB_G --> WB_G

    %% Draft autosave, delete of the open Project, revoked room
    WB_NEW -. replace .-> WB_G
    WB_G -. replace .-> PROJECTS
```

_Dashed edges are `router.replace` (history-replacing). Solid edges are normal
`<Link>` / `router.push`. Switching between the Graphs of one Project is not an
edge: it never changes the address (see below)._

## Edge detail

Each edge below names the file that owns it, the trigger, and the mechanism.
Dotted edges replace history; plain edges push.

### From the Workspace frame (Projects and Library pages)

| Trigger                                   | Destination                              | Mechanism        | Owner                                         |
| ----------------------------------------- | ---------------------------------------- | ---------------- | --------------------------------------------- |
| Click a Project row, Enter, row ⋯ › Open  | `/workspaces/[slug]/projects/[id]`       | `<Link>` / push  | `graphs/WorkspaceGraphBrowser.tsx`            |
| **New project**                           | `/workspaces/[slug]/projects/new`        | `router.push`    | `graphs/WorkspaceGraphBrowser.tsx`            |
| Duplicate / Copy to another workspace › Open | the copy's Project route              | `router.push`    | `workspaces/project-action-dialogs.tsx`       |
| Rail ◆ / Projects, tab bar Projects       | `/workspaces/[slug]/projects`            | `<Link>`         | `WorkspaceRail.tsx`, `AppTabBar.tsx`          |
| Rail Library, tab bar Library             | `/workspaces/[slug]/library`             | `<Link>`         | `WorkspaceRail.tsx`, `AppTabBar.tsx`          |
| Workspace switcher                        | `/workspaces/[other]/projects`           | `router.push`    | `WorkspaceSwitcher.tsx`                       |
| ⚙ Settings, ⌘,                            | same page + `?settings=general`          | history push     | `settings-overlay/use-settings-route.ts`      |

### In the workbench canvas

The workbench keeps one route family; Graph switching happens _within_ the same
route segment so the canvas can confirm unsaved changes before swapping.

| Trigger                                   | Destination                              | Mechanism        | Owner                                               |
| ----------------------------------------- | ---------------------------------------- | ---------------- | --------------------------------------------------- |
| ◆ All projects, ‹ (phone)                 | `/workspaces/[slug]/projects`            | push (leave guard) | `shell/project-bar/ProjectBar.tsx`                |
| Workspace crumb, project sheet rows       | another Project or Workspace             | push (leave guard) | `shell/project-bar/WorkspaceCrumbMenu.tsx`        |
| Draft autosave (first save)               | `…/projects/new` → `…/projects/[id]`     | `router.replace` | `workbench/collaboration/useGraphAutosave.ts`       |
| Name ▾ › Delete project… (the open one)   | `/workspaces/[slug]/projects`            | `router.replace` | `shell/Workbench.tsx` (R7: Back never returns to it) |
| Room terminal close: access revoked       | `/workspaces/[slug]/projects?notice=revoked` | `router.replace` | `shell/Workbench.tsx`                           |
| Version history › Restore                 | _(no nav)_ the room's epoch reset rehydrates every tab | —     | `shell/project-bar/VersionHistoryDialog.tsx`        |
| Settings (⚙, ⌘,, card key links)          | same Project + `?settings=…`             | history push     | `shell/canvas-host/CanvasHost.tsx`                  |

### Graphs inside a Project (no navigation)

A Project holds several Graphs, and the canvas shows one at a time. Choosing a
Graph, adding, renaming or deleting one, stepping into a call node's callee and
stepping back are all **in-page state**: the address stays
`/workspaces/[slug]/projects/[projectId]` and no history entry is written. The
open Graph is a projection of the Project head the room already holds, so
switching fetches nothing. See [Project Graphs on the canvas](project-graphs.md).

> **Important:** the workbench is keyed/kept alive across graph-id changes within
> `/workspaces/[slug]/projects/…` (`projects/layout.tsx` renders `<Workbench>` for
> any supported route id). Route changes are the _boundary_ that replaces the
> canvas draft, so unsaved-change confirmation is enforced before a `push`.

## Auth / SSO

`AuthSessionBoundary` wraps every route. On `signed-out` or `expired` it
renders a login threshold; "Continue with SSO" does
`window.location.assign(oidcLoginUrl(safeReturnPath(currentUrl)))`, so after a
successful login the browser returns to the _original_ URL that triggered the
login. Logout stays in-place (`signed-out` threshold), it does not navigate
away.

## Reasoning guide

- **"Where do I go to open a Project?"** → the Projects page rows `<Link>` into
  `/workspaces/[slug]/projects/[id]`; the crumb menu and the project sheet push
  to the same family through the leave guard.
- **"How does the canvas URL change when I save a new graph?"** → first save
  calls `router.replace` from `…/projects/new` to `…/projects/[id]` so the back
  button does not land on a blank-draft URL.
- **"Why is graph switching done in-canvas instead of full page?"** →
  `projects/layout.tsx` keeps `<Workbench>` alive across supported route ids, and
  `useSavedGraphLifecycle` confirms unsaved changes before a `push`.
