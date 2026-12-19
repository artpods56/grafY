# Workbench side panel: the double sidebar

Status: implementation handoff for #79 and the drawer area that follows it.
Audience: whoever builds the next panel view.
Update (2026-09-30): the Templates tab is gone; the panel hosts the Artifacts
view. §3–§5 describe the panel as it is. Templates were later withdrawn from the
product (ADR 0016), so that tab has no successor.
Update (2026-10-05): the panel also hosts Generated, this canvas's Run
artifacts. The rail picks the view; there is still no tab strip (see §4).
Update (2026-11-23): the rail and the panel titles say Library and Results.
The view ids stay `artifacts` and `generated`.

## 1. The problem

The Workspace rail (`grafy-workspace-rail`) is a real column: fixed, flush to the
window edge, full height, `#FFF`/`#111` surface, 1px divider, 8×10px rows at 13px
type, uppercase 11px section labels.

The first Artifacts drawer was a Base UI `Drawer` popup portalled on top of the
canvas. It had its own surface, its own shadow, its own header height, a rounded
card edge, and it covered part of the canvas instead of taking space from it.
Next to the rail it looked like furniture from another house — the same widget
twice, agreeing about nothing.

Two things were missing at once:

1. **The pair.** A drawer that behaves like the second pane of one sidebar
   instead of an overlay parked in front of the canvas.
2. **The area.** `#79` asks for one Artifact Library tree today, and the same
   surface will carry the next library and whatever comes after. Building a
   one-off drawer per feature reproduces problem 1 forever.

## 2. The shape

```
window ────────────────────────────────────────────────────────────────────
┌──────────────┬───────────────────┬──────────────────────────────────────┐
│ Workspace    │  Workbench        │                                      │
│ rail         │  side panel       │   Canvas (gets the rest)             │
│ (app nav)    │  (work surface)   │                                      │
│              │                   │                                      │
│ fixed 200px  │  fixed 240–420px  │   shell = 100% − rail − panel        │
│ #FFF / #111  │  #FFF / #111      │   #FFF / #111 grid                   │
│ 1px divider  │  1px divider      │                                      │
└──────────────┴───────────────────┴──────────────────────────────────────┘
        └──────────── one continuous sidebar unit ────────────┘
```

The two columns are siblings that share a contract: same surface token, same
hairline divider, same row metrics, same hover and selection treatment. The
panel alone carries a shadow at its end edge, because it floats over the
canvas (§5).

On the wide tier the panel is **docked over the canvas edge**: it stays open
until hidden, but the canvas keeps its full width under it, and a fit keeps
clear of it. Closed means not rendered. Inside a Project the panel sits
beside the 64px activity bar, which replaces the Workspace rail there
(ADR 0026).

```
   --grafy-rail-width        --grafy-side-panel-width
   ┌──────────┐              ┌─────────────┐
   │ activity │              │   panel     │
───┴──────────┴──────────────┴─────────────┴──────────────────────────────
                                       ▲
               resizer (240…420px, persisted; 320 below 1280, 360 at or above)
```

```
:root                         --grafy-side-panel-width: 0px
:root[data-side-panel=open]   --grafy-side-panel-width: var(--grafy-side-panel-expanded-width)
:root[data-side-panel=closed] --grafy-side-panel-width: 0px
```

There is no first-visit rule: the panel starts closed at every width. From
861px it docks over the canvas edge; at 861–1023 it narrows toward 240 so at
least 480 of the canvas shows beside it (`shell/layout/frame-layout.ts`). At 721–860 it is a non-modal overlay over
the canvas edge, with no scrim, and Escape closes it. On the compact tier it is
a full-width overlay until the compact frame's sheets replace it. The views are
Data, Nodes, Graphs and Runs, one module each under `shell/panels/`. Data
separates Project sources and named results from the Workspace Library.
Graphs groups steps by explicit membership or connected component (see the
[canvas decision](adr-domain-simplification.md)). Nodes is
the catalog by Area and Task (ADR 0029): a row opens in place to say what the
node takes, gives and runs on, Add places it where new nodes go, and a drag
places it under the pointer (`authoring/node-drag.ts`).

## 3. Anatomy

```
┌────────────────────────────────────┐
│ In this project 2  Library   ⇪ ⇡📁 ⇤│  the view's row (tabs, Add files, Add a folder) · Hide
├────────────────────────────────────┤
│ ⌕ Filter files…                A–Z │  filter · sort
│ ▾ 📂 Fieldwork                   2 ⋯│  the user's folders, plain muted counts
│ │ ▾ 📂 September                 1 ⋯│
│ │ │ ▣  core.png                      │  artifact row: thumbnail, format, size,
│ │ │    PNG  2.6 MB  ✓ In project     │  set apart by space; ✓ when the Project uses it
│ ▣  field-notes.txt                 │  an unfiled artifact sits at the root
│                                    │  the empty space below is the root: a drop
│                                    │  target, and right-click for New folder / Upload
├────────────────────────────────────┤
│ ▣ core.png                       × │  the preview dock: the panel's own surface
│ ┌────────────────────────────────┐ │
│ │  the image, or the head of the  │ │  image inline, text read from its URL
│ │  text file                      │ │
│ └────────────────────────────────┘ │
│ Folder  Library / Fieldwork        │  a labelled facts list, not a joined line
│ Type    Image, 2.6 MB              │
│ From    Uploaded as core.png       │
│ Saved   7 Dec 2026, 19:59          │
│ [Show where it's used] [Open original]  equal-width actions
├────────────────────────────────────┤
│ 5 artifacts · 3 folders            │  or "2 of 5 artifacts" under a filter
└────────────────────────────────────┘
```

There is no title: the activity bar already names the view. Docked and
overlaid, the host draws one 40px top row with Hide at its end, and the view
fills the rest of it through `PanelHeader` (`shell/panels/panel-header.tsx`),
which portals into that row. In the compact sheet there is no host row, so the
view's row stays at the top of its body. The Data view's row is its scope tabs
and its two add actions; a side rail was tried and dropped, as it cost 44px of
width for three buttons. The Library's own New folder and Upload are in its
list's right-click menu, so the panel offers one way to add files. `⋯` on a
folder is new subfolder · rename · delete; on an artifact it is open original ·
copy link · delete. With a mouse the `⋯` stays hidden until its row is hovered
or keyboard-focused; on touch it is always there. The row's own click still
means fold or unfold.

## 4. The seam

The panel is one shell and one view. `WorkbenchSidePanel` owns where the panel
is (docked column or slide-over drawer), its width and the resizer, and hands
the view one control for its header:

```tsx
<LibraryPanel workspaceId={…} onOpenRun={…} headerEnd={<CollapseButton />} />
<GeneratedDrawer workspaceId={…} graphId={…} … headerEnd={<CollapseButton />} />
```

The shell shows one of the two, whichever `view` (`"artifacts" | "generated"`)
the rail last asked for. The rail's Library and Results items are the
panel's only openers: each opens its view, or closes the panel when that view is
already showing; see §5. The shell used to host a tab strip with a second
library view beside Artifacts; that tab is gone and its feature was withdrawn
altogether (ADR 0016). A third view brings back a switcher in the header, not a
registry — see [R41].

The Library view keeps its own data seam one level down:

```
libraryFoldersApi.listTree(workspaceId)
   → { folders: LibraryFolder[], items: PlacedLibraryItem[] }   folder_id null = root
              │
              ▼
  buildLibraryTree({folders, items, query, sort}) ──► LibraryTreeNode[]   (recursive, each node knows its parentId)
              │
              ▼
  flattenLibraryRows(roots, {collapsed})  ──► the order the keyboard walks, which is the order the tree paints
              │
              ▼
  LibraryTree (role=tree) → FolderRow / FileRow (treeitem)
```

| File | Holds |
| --- | --- |
| `LibraryPanel.tsx` | the data, every server call, the header, filter, drop region, notices and status line |
| `LibraryTree.tsx` | rows, row menus, rename, keyboard walking; rows read the tree's state from one context |
| `LibraryArtifactTile.tsx` | the tile, and the text preview that reads only the head of the bytes |
| `library-tree.ts` | the projection and the text helpers; pure |
| `library-selection.ts` | the selection rule: plain, toggle, range, prune, and what a batch delete says; pure |
| `library-drag.ts` | what a drag carries, read into one `LibraryDrop` the root and every row share |

`libraryFoldersApi` (`src/lib/api/library-folders.ts`) is the whole contract:
`listTree`, `createFolder`, `renameFolder`, `deleteFolder`, `moveFolder`,
`moveItems`, plus `LibraryFolderNotEmptyError`, `LibraryFolderCycleError` and
`LibraryFolderNameTakenError` for the rules a type cannot express.

| Path under `/v1/workspaces/{workspace_id}` | Method | Says |
| --- | --- | --- |
| `/library/folders` | `GET` | every folder in this workspace |
| `/library/folders` | `POST` | make one under `parent_id`; null means root |
| `/library/folders/{folder_id}` | `PATCH` | rename |
| `/library/folders/{folder_id}` | `DELETE` | delete it, if it holds nothing |
| `/library/folders/{folder_id}/parent` | `PUT` | move it; a null parent means root |
| `/library/placements` | `PUT` | file these artifacts here, or unfile them |
| `/library/artifacts/{artifact_id}` | `DELETE` | take it out of the Library, if nothing references it |

`GET /library/artifacts` stamps every item with the `folder_id` it sits in, so
`listTree` is two requests — the folders, and the artifacts already filed. The
rows are `library_folders` (a `name_key` column keeps sibling names unique
whatever their case) and `library_artifact_placements`.

The three rules a signature cannot carry are refusals in the envelope every
failure in this API already returns, `{detail, code, error_id}`:
`library.folder_name_conflict` (409), `library.folder_not_empty` (409),
`library.folder_cycle` (422). `library-folders.ts` maps each code to the error
class the panel knows how to phrase and passes anything else through untouched.
The envelope carries no counts, so `LibraryFolderNotEmptyError` carries the
`folder_id` and the panel says what its own tree still holds.

**Selecting several artifacts.** A row click selects it alone; `⌘`/`Ctrl`-click adds
or removes one row; `Shift`-click takes the run of rows from the row the last
plain or `⌘`-click landed on, in the order the tree shows them — hidden by a
folded folder or a search are not in that run, because they are not rows. The
selection is a set with an anchor behind it (`library-selection.ts` holds the
rule, the panel holds the state), and `aria-multiselectable` on the tree says so:
`aria-selected` is true on every row in the set, which is why rows read
`aria-selected="false"` rather than nothing at all. The preview tile is the story
of one artifact, so it shows for a selection of exactly one and hides for two or
more; the footer counts what is picked up ("2 selected") beside what the Library
holds. Escape puts the selection down.

**Deleting an artifact.** Deleting an artifact is the one Library action that
cannot be undone, so the row menu only asks for it: `Delete`
opens a confirmation that names the artifact, and Cancel sends nothing. A delete
that lands rereads the tree the way every other Library change does, and closes
the preview tile if that artifact was in it. A delete that does not — `409`
`library.artifact_in_use`, which `deleteLibraryArtifact` raises as
`LibraryArtifactInUseError` — leaves the row where it is and puts the
server's own sentence in the notice above the tree. The panel passes that
sentence through because the references live in saved revisions and run history,
neither of which the panel holds: it could not name the graphs itself, and "this
could not be deleted" would be a worse answer than the one that says which graphs
to go and detach. Read-only members see the menu item disabled and say so, the
capability the Results view already uses to gate saving.

**Deleting several.** With two or more selected, `Delete` (or `Backspace`) on a
selected row, and `Delete` in any selected row's menu, ask about the whole
selection: `Delete 5 artifacts?`. A row outside the selection is still asked
about alone. The panel then sends one delete per artifact, in tree order, and
does not stop when the server refuses one — the user asked to delete five and
some of the rest may well go. One notice answers the batch: the single server
sentence when only one was asked for, otherwise `Deleted 4. 1 still used by:
Field study.` What refused stays selected, so the next thing the user does is
aimed at what is left; what went away leaves the selection, and the reread prunes
anything else the Library lost while the dialog was open.

```mermaid
graph LR
    A[LibraryPanel] -->|one seam| B[libraryFoldersApi]
    B -->|HTTP| C["/library/folders · /library/placements"]
    C --> D[("library_folders · library_artifact_placements")]
```

## 5. Decisions

- **Over the canvas, not beside it.** The docked panel slides over the
  canvas's start edge instead of taking layout space. Pushing the canvas made
  every open and close reflow it, and the panel and the canvas edge never
  quite moved as one. The canvas now keeps its size, only the panel moves,
  and Fit and Show on canvas keep clear of the open panel (`fitObstacles`
  counts it on every tier). The panel stays open until hidden, so the Library
  is still a standing work surface. Review, the room banner and toasts still
  clear it through `--grafy-side-panel-width`.
- **Switch views in the panel header, not a third column.** An activity-bar
  strip would push the canvas past 400px of chrome before the first node. With
  one view there is no switcher at all; a tab strip of one tab is chrome that
  says nothing.
- **Folders belong to the user, not to the artifact types.** This reverses the
  acceptance line in `#79` that had the tree derived from
  `images/tables/text/models/other`: five folders the user never made are not a
  filing system, they are a file format leaking into the interface. Folders are
  created, renamed, moved and deleted in the panel, nest to any depth, and an
  artifact with no folder sits at the root. Artifact type now picks only the row
  icon.
- **A folder deletes only when empty.** Emptying a folder is a visible, reversible
  act; deleting a subtree that holds someone's work is not. The API says so with
  `LibraryFolderNotEmptyError` and the row menu says "empty it first".
- **An artifact asks instead of being counted.** A folder can check its own
  contents; an artifact cannot see the graphs and runs that reference it, so the
  server is the only honest judge and the panel's job is to make the question
  explicit before asking it. Hence the confirmation dialog on artifacts and the
  emptiness rule on folders, which look like an inconsistency and are not one.
- **Moving a folder cannot make a cycle.** `moveFolder` rejects a parent that is
  the folder itself or one of its descendants.
- **The tree folds on its own state.** Each row renders its children with a plain
  conditional. Base UI's `Collapsible` reported a folder as *closing* at the
  moment it gained its first child, which hid the subfolder the user had just
  made; a tree this recursive is not worth an animation primitive.
- **A row click means the row, a control click means the control.** The `⋯` menu
  renders in a portal, but React bubbles its events through the row anyway. The
  menu's wrapper stops clicks, keys and drags at the menu, so the row never
  sees them.
- **Every drop target accepts what it says it accepts.** The panel background is
  the root of the tree, so its `dragover` accepts uploads, artifacts and folders.
  `dragover` that never calls `preventDefault` means the `drop` never fires — an
  artifact could be dragged into a folder but never back out. A drop on an
  artifact row files into the folder that row sits in, and that folder lights up
  while the drag is over it.
- **A filter opens every folder.** A match folded away is a match hidden. While
  a filter is on, folds are its own and are forgotten with it; the remembered
  folds come back when it clears.
- **The tile under the browser previews the artifact.** An image renders inline,
  a text-ish artifact has only its head read from the content URL (an error
  response is never shown as the artifact's text), and the tile states where it
  is filed (`Folder  Library / Fieldwork / September`) so location survives a
  deep tree. × or Escape closes it; it never takes more than a little over half
  the column, and only its middle scrolls.
- **The tools belong to the view, the edge to the host.** The view renders its
  own top row and decides its actions; the host decides where the row goes (its
  header, or in place on the phone) and adds only Hide.
- **Drag stays the contract.** Rows carry `application/x-grafy-artifact` through
  `writeArtifactDrop`; the drop still resolves the port row under the cursor with
  `document.elementsFromPoint`, skipping portals. A drag out of a selection carries
  the selection: `application/x-grafy-library-move` names every row it picked up,
  and the cards those rows make — one per kind, in tree order — go on the type
  every drop target already reads, with the rest of the cards behind it on
  `application/x-grafy-artifact-groups`. A reader that knows only the first type
  lands the first card, which is what a drag of one artifact always was.
- **Keyboard first-class.** `role=tree` with `treeitem`, `aria-level`,
  `aria-expanded`; Arrow keys move, ArrowRight/Left expand and collapse, Home/End
  jump, Enter selects or folds, F2 renames, Escape closes the tile, and a letter
  jumps to the next row that starts with it. `⌘`/`Ctrl`-click and `Shift`-click
  have key equivalents: `⌘`-Arrow selects the row the arrow lands on, `Shift`-Arrow
  takes the run to it, and `Delete`/`Backspace` deletes what is selected. A file
  browser you cannot walk with the keyboard is a demo.
- **Upload by click too.** Drag-and-drop alone excludes keyboard users; the
  header's Add files and the list's right-click Upload post the same two calls.
- **Collapse is total.** Closed means the contents are unmounted and the column
  is parked behind the rail, hidden and inert. A 40px sliver that is neither
  open nor closed is the worst of both.
- **It moves; it never blinks.** Docked, the column slides out from behind the
  activity bar (which sits a layer above it, `layers.dockedPanel` under
  `layers.frame`) over a canvas that does not move
  (`--grafy-side-panel-duration`, 200ms, and `--grafy-side-panel-ease`), and
  slides back when closed. The column's box stays mounted so it starts moving
  on the first frame; its contents stay for the exit and then unmount. Review's
  edge follows the panel on the same clock. The drawer slides in over a fading
  backdrop and follows a swipe. Motion is off on first paint, during a resize
  drag, and under `prefers-reduced-motion`.

## 6. Verification

- `bun run --cwd apps/web --bun test` — the refusal codes mapped to the panel's errors,
  the recursive projection and filter, the panel (create, rename, fold, move,
  preview, and a delete the server refuses), the shell, and the Results view
  keeping its last good read through a refresh that fails.
- `bun run --cwd apps/web --bun typecheck`, `bun run --cwd apps/web --bun lint`.
- Visual check at 1600px, 1280px, and 720px: the two columns must read as one
  surface at a glance; the canvas must not sit under the panel. StyleX errors and
  popup stacking only ever show up in a browser, so the browser is part of the
  check, not an optional extra.
