"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { IconButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { TextInput } from "@/components/ui/field";
import { phoneTouch } from "@/components/ui/touch-target";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import {
  ChevronRight,
  Crosshair,
  Download,
  ExternalLink,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Link2,
  MoreHorizontal,
  Pencil,
  SquarePlus,
  Trash2,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";

import { type PlacedLibraryItem } from "@/lib/api";
import { artifactContentUrl, artifactDownloadUrl } from "@/lib/api/artifacts";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { FileThumbnail } from "./FileThumbnail";
import { triggerArtifactDownload } from "../artifact-download";
import { BLOB_ARTIFACT_NOTICE, isBlobArtifact } from "../blob-notice";
import {
  dropEffectFor,
  libraryDragKind,
  readLibraryDrop,
  writeLibraryArtifactDrag,
  writeLibraryFolderDrag,
  type LibraryDrop,
  type LibraryDropTarget,
} from "./library-drag";
import {
  libraryClickGesture,
  type LibrarySelection,
  type LibrarySelectionGesture,
} from "./library-selection";
import {
  flattenLibraryRows,
  libraryFileDisplayName,
  libraryFileRowMeta,
  libraryFolderKey,
  type LibraryFileNode,
  type LibraryFolderNode,
  type LibraryTreeNode,
} from "./library-tree";

/** What the tree asks of the panel. Every change goes through the server. */
export interface LibraryTreeActions {
  setFolderOpen: (key: string, open: boolean) => void;
  selecting: boolean;
  selectVisible: () => void;
  /**
   * Selects one artifact (`plain`), adds or removes one (`toggle`), takes the
   * range from the anchor (`range`), or clears the selection (null id).
   */
  select: (
    artifactId: string | null,
    gesture?: LibrarySelectionGesture,
  ) => void;
  /**
   * The rows a drag starting on this row carries: the whole selection when the
   * row is part of a multi-selection, otherwise this row alone, which then
   * becomes the selection. Tree order, because that is the order the canvas
   * lays the cards out in.
   */
  beginArtifactDrag: (artifactId: string) => readonly PlacedLibraryItem[];
  creatingFolder: boolean;
  rename:
    | ({ key: string; draft: string } & (
        | { phase: "editing" | "pending" }
        | { phase: "refused"; error: string | null }
      ))
    | null;
  startRename: (row: LibraryTreeNode) => void;
  editName: (draft: string) => void;
  /** Null cancels. A refusal keeps the editor and draft available for retry. */
  finishRename: (row: LibraryTreeNode, name: string | null) => Promise<boolean>;
  createSubfolder: (parentId: string) => void;
  requestMoveFolder: (folderId: string, name: string) => void;
  deleteFolder: (folderId: string) => void;
  /** Asks the panel to confirm taking this artifact out of the Library. */
  requestDeleteArtifact: (artifactId: string) => void;
  drop: (drop: LibraryDrop, folderId: string | null) => void;
  setDropTarget: (target: LibraryDropTarget | null) => void;
  /** Asks the panel which folder this artifact (or the selection) goes to. */
  requestMoveArtifact: (artifactId: string) => void;
  /**
   * Place on canvas: Enter, double-click and the row button (§9.1). Absent
   * where nothing can be placed, and a double-click opens the original then.
   */
  place?: (artifactId: string) => void;
  /** Show where it's used: absent where the shell offers no canvas. */
  showUses?: (artifactId: string) => void;
  /** Use in a step… (slice 12b); not rendered while absent. */
  useInStep?: (artifactId: string) => void;
}

interface LibraryTreeContextValue extends LibraryTreeActions {
  workspaceId: string;
  /** Whether this member may change the Library at all. */
  canEdit: boolean;
  collapsed: ReadonlySet<string>;
  filtering: boolean;
  /** Every selected artifact id; a row highlights when it is one of them. */
  selectedIds: ReadonlySet<string>;
  dropTarget: LibraryDropTarget | null;
  /** A file's name as rows show it (a rename beats an upload's filename). */
  displayName: (item: PlacedLibraryItem) => string;
  /** Artifacts used in the open Project ("In this project"). */
  usedIds: ReadonlySet<string>;
  tabbableKey: string | null;
  registerRow: (key: string) => (element: HTMLElement | null) => void;
  focusRow: (key: string | null, options?: FocusOptions) => void;
  onRowFocus: (key: string) => void;
}

const LibraryTreeContext = React.createContext<LibraryTreeContextValue | null>(
  null,
);

function useLibraryTree(): LibraryTreeContextValue {
  const context = React.useContext(LibraryTreeContext);
  if (!context) throw new Error("Library rows render inside a LibraryTree");
  return context;
}

export function LibraryTree({
  nodes,
  workspaceId,
  canEdit,
  collapsed,
  filtering,
  selection,
  dropTarget,
  actions,
  displayName = libraryFileDisplayName,
  usedIds = NO_IDS,
}: {
  nodes: readonly LibraryTreeNode[];
  workspaceId: string;
  /** Read-only members are offered nothing that the server would refuse. */
  canEdit?: boolean;
  collapsed: ReadonlySet<string>;
  filtering: boolean;
  /** What is selected right now: any number of artifacts and a range anchor. */
  selection: LibrarySelection;
  dropTarget: LibraryDropTarget | null;
  actions: LibraryTreeActions;
  displayName?: (item: PlacedLibraryItem) => string;
  usedIds?: ReadonlySet<string>;
}) {
  const [focusKey, setFocusKey] = React.useState<string | null>(null);
  const rowElements = React.useRef(new Map<string, HTMLElement>());
  const renameKey = actions.rename?.key;

  // Only opening an editor should focus it. Filtering can remount the same draft.
  React.useEffect(() => {
    if (!renameKey) return;
    const input = rowElements.current
      .get(renameKey)
      ?.querySelector<HTMLInputElement>("[data-library-rename]");
    if (!input || input.readOnly) return;
    input.focus();
    input.select();
  }, [renameKey]);

  const visibleRows = React.useMemo(
    () => flattenLibraryRows(nodes, { collapsed }),
    [nodes, collapsed],
  );
  const selectedIds = React.useMemo(
    () => new Set(selection.ids),
    [selection.ids],
  );

  // Roving tabindex: exactly one row is reachable by Tab. It falls back to the
  // first row when the remembered one has been filtered or folded away.
  const tabbableKey =
    focusKey !== null && visibleRows.some((row) => row.key === focusKey)
      ? focusKey
      : (visibleRows[0]?.key ?? null);

  const registerRow = React.useCallback(
    (key: string) => (element: HTMLElement | null) => {
      if (element) rowElements.current.set(key, element);
      else rowElements.current.delete(key);
    },
    [],
  );

  const focusRow = React.useCallback(
    (key: string | null, options?: FocusOptions) => {
      if (key === null) return;
      setFocusKey(key);
      rowElements.current.get(key)?.focus(options);
    },
    [],
  );

  /**
   * The row the keyboard is on. Read from the live element rather than the
   * roving-tabindex state, which is one render behind a fast key sequence.
   */
  function activeIndex(): number {
    const active = document.activeElement;
    const key =
      active instanceof HTMLElement
        ? (active.closest<HTMLElement>("[data-tree-key]")?.dataset.treeKey ??
          focusKey)
        : focusKey;
    return visibleRows.findIndex((row) => row.key === key);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.target instanceof HTMLInputElement) return;
    if (visibleRows.length === 0) return;
    // Keep tree navigation and type-ahead out of the canvas shortcut handler.
    if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation();
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      actions.selectVisible();
      return;
    }
    const index = activeIndex();
    const row = visibleRows[index];
    if (
      row &&
      (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
    ) {
      const trigger = rowElements.current
        .get(row.key)
        ?.querySelector<HTMLButtonElement>("[data-library-menu]");
      if (trigger) {
        event.preventDefault();
        trigger.click();
      }
      return;
    }
    // `⌘`/`Ctrl` and `Shift` turn an arrow into the same gesture as the click of
    // the same name, so a keyboard can build a selection rather than only a mouse.
    // The arrow still moves first; the gesture then names the row it landed on.
    const moveGesture = libraryClickGesture(event);
    const focusAt = (next: number) => {
      event.preventDefault();
      const clamped = Math.min(visibleRows.length - 1, Math.max(0, next));
      const target = visibleRows[clamped];
      if (!target) return;
      focusRow(target.key);
      if (moveGesture === "plain") return;
      if (target.kind === "file") {
        actions.select(target.item.artifact.artifact_id, moveGesture);
      }
    };

    switch (event.key) {
      case "ArrowDown":
        return focusAt(index + 1);
      case "ArrowUp":
        return focusAt(index - 1);
      case "Home":
        return focusAt(0);
      case "End":
        return focusAt(visibleRows.length - 1);
      case "Escape":
        if (selection.ids.length > 0 || actions.selecting) {
          event.stopPropagation();
          event.preventDefault();
          actions.select(null);
        }
        return;
    }
    if (!row) return;

    const open = row.kind === "folder" && !collapsed.has(row.key);
    const parentKey =
      row.parentId === null ? null : libraryFolderKey(row.parentId);
    switch (event.key) {
      case "ArrowRight":
        if (row.kind !== "folder") return;
        event.preventDefault();
        if (!open) actions.setFolderOpen(row.key, true);
        else if (row.nodes.length > 0) focusAt(index + 1);
        return;
      case "ArrowLeft":
        // A folder closes before the keyboard walks out of it, as in a file tree.
        if (open) {
          event.preventDefault();
          actions.setFolderOpen(row.key, false);
        } else if (parentKey !== null) {
          event.preventDefault();
          focusRow(parentKey);
        }
        return;
      case "Enter":
      case " ":
        event.preventDefault();
        if (row.kind === "folder") actions.setFolderOpen(row.key, !open);
        else if (event.key === "Enter" && actions.place && !actions.selecting)
          actions.place(row.item.artifact.artifact_id);
        else actions.select(row.item.artifact.artifact_id, moveGesture);
        return;
      case "Delete":
      case "Backspace":
        // Deleting a row means deleting the selection when the row is part of one
        // and one row otherwise; the panel owns that choice because it owns the
        // confirmation. A viewer is offered nothing, as the server would refuse.
        if (row.kind !== "file" || !canEdit) return;
        event.preventDefault();
        actions.requestDeleteArtifact(row.item.artifact.artifact_id);
        return;
      case "F2":
        if (!canEdit) return;
        event.preventDefault();
        actions.startRename(row);
        return;
    }
    focusByTyping(event, index);
  }

  /** Filesystem type-ahead: a letter jumps to the next row that starts with it. */
  function focusByTyping(
    event: React.KeyboardEvent<HTMLDivElement>,
    index: number,
  ): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key.length !== 1 || !/\S/.test(event.key)) return;
    const needle = event.key.toLowerCase();
    for (let offset = 1; offset <= visibleRows.length; offset += 1) {
      const candidate =
        visibleRows[
          (index + offset + visibleRows.length) % visibleRows.length
        ]!;
      if (rowLabel(candidate).toLowerCase().startsWith(needle)) {
        event.preventDefault();
        focusRow(candidate.key);
        return;
      }
    }
  }

  const context: LibraryTreeContextValue = {
    ...actions,
    workspaceId,
    canEdit: canEdit ?? true,
    collapsed,
    filtering,
    selectedIds,
    dropTarget,
    displayName,
    usedIds,
    tabbableKey,
    registerRow,
    focusRow,
    onRowFocus: setFocusKey,
  };

  return (
    <LibraryTreeContext.Provider value={context}>
      <div
        role="tree"
        aria-label="Workspace Library"
        aria-multiselectable
        aria-keyshortcuts="Control+A Meta+A ContextMenu Shift+F10"
        onKeyDown={onKeyDown}
        {...stylex.props(s.tree)}
      >
        <LibraryRows nodes={nodes} />
      </div>
    </LibraryTreeContext.Provider>
  );
}

const NO_IDS: ReadonlySet<string> = new Set();

function rowLabel(node: LibraryTreeNode): string {
  return node.kind === "folder" ? node.name : libraryFileDisplayName(node.item);
}

function LibraryRows({ nodes }: { nodes: readonly LibraryTreeNode[] }) {
  return nodes.map((node) =>
    node.kind === "folder" ? (
      <FolderRow key={node.key} folder={node} />
    ) : (
      <FileRow key={node.key} file={node} />
    ),
  );
}

/** Accepts drags into one folder, or into the root when `folderId` is null. */
function useDropInto(
  folderId: string | null,
  rejects?: (drop: LibraryDrop) => boolean,
) {
  const tree = useLibraryTree();
  // Filing is a change to the Library: a viewer's drag goes nowhere here.
  if (!tree.canEdit) return {};
  return {
    onDragOver(event: React.DragEvent<HTMLElement>) {
      const kind = libraryDragKind(event.dataTransfer);
      if (kind === null) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = dropEffectFor(kind);
      tree.setDropTarget({ folderId, kind });
    },
    onDrop(event: React.DragEvent<HTMLElement>) {
      const drop = readLibraryDrop(event.dataTransfer);
      if (libraryDragKind(event.dataTransfer) === null) return;
      event.preventDefault();
      event.stopPropagation();
      tree.setDropTarget(null);
      if (drop && !rejects?.(drop)) tree.drop(drop, folderId);
    },
  };
}

/** A folder row, plus the rows it holds while it is open. */
function FolderRow({ folder }: { folder: LibraryFolderNode }) {
  const tree = useLibraryTree();
  const open = !tree.collapsed.has(folder.key);
  const contentsId = React.useId();
  const renaming = tree.rename?.key === folder.key;
  const dropTarget = tree.dropTarget?.folderId === folder.id;
  const canDelete = folder.total === 0;
  // A folder never lands inside itself; the server would refuse it anyway.
  const drop = useDropInto(
    folder.id,
    (dropped) => dropped.kind === "folder" && dropped.folderId === folder.id,
  );

  return (
    <>
      <div
        ref={tree.registerRow(folder.key)}
        role="treeitem"
        aria-expanded={open}
        aria-owns={open && folder.nodes.length ? contentsId : undefined}
        aria-selected={false}
        aria-level={folder.depth + 1}
        data-tree-key={folder.key}
        data-tree-label={folder.name}
        data-drop-target={dropTarget ? "true" : undefined}
        tabIndex={tree.tabbableKey === folder.key ? 0 : -1}
        title={folder.name}
        draggable={!renaming && tree.canEdit}
        onFocus={() => tree.onRowFocus(folder.key)}
        onClick={() => tree.setFolderOpen(folder.key, !open)}
        onDragStart={(event) =>
          writeLibraryFolderDrag(event.dataTransfer, folder)
        }
        onDragEnd={() => tree.setDropTarget(null)}
        {...drop}
        {...stylex.props(
          s.row,
          s.folderRow,
          dropTarget ? s.rowDropTarget : null,
          stylex.defaultMarker(),
        )}
      >
        <ChevronRight
          size={12}
          aria-hidden="true"
          {...stylex.props(s.chevron, open ? s.chevronOpen : null)}
        />
        {open ? (
          <FolderOpen
            size={14}
            aria-hidden="true"
            {...stylex.props(s.folderIcon)}
          />
        ) : (
          <Folder
            size={14}
            aria-hidden="true"
            {...stylex.props(s.folderIcon)}
          />
        )}
        {renaming ? (
          <LibraryNameInput row={folder} initialName={folder.name} />
        ) : (
          <span {...stylex.props(s.folderName)}>{folder.name}</span>
        )}
        <span {...stylex.props(s.count)}>
          {tree.filtering ? folder.matched : folder.total}
        </span>
        {renaming || !tree.canEdit ? null : (
          <RowMenu label={`Actions for ${folder.name}`}>
            <RowMenuItem
              icon={FolderPlus}
              label="New subfolder"
              disabled={tree.creatingFolder}
              onSelect={() => tree.createSubfolder(folder.id)}
            />
            <RowMenuItem
              icon={Pencil}
              label="Rename"
              onSelect={() => tree.startRename(folder)}
            />
            <RowMenuItem
              icon={FolderInput}
              label={t("files.action.moveToFolder")}
              onSelect={() => tree.requestMoveFolder(folder.id, folder.name)}
            />
            <RowMenuItem
              icon={Trash2}
              label={
                canDelete ? "Delete folder" : "Delete folder — empty it first"
              }
              disabled={!canDelete}
              onSelect={() => tree.deleteFolder(folder.id)}
            />
          </RowMenu>
        )}
      </div>
      {open && folder.nodes.length > 0 ? (
        <div
          role="group"
          id={contentsId}
          aria-label={`${folder.name} contents`}
          {...stylex.props(s.group, folder.depth >= 3 && s.deepGroup)}
        >
          <LibraryRows nodes={folder.nodes} />
        </div>
      ) : null}
    </>
  );
}

/** The draft belongs to the panel so a refetch can even move the row. */
function LibraryNameInput({
  row,
  initialName,
}: {
  row: LibraryTreeNode;
  initialName: string;
}) {
  const tree = useLibraryTree();
  const rename = tree.rename!;
  const inputRef = React.useRef<HTMLInputElement>(null);

  function settle(value: string | null, refocus: boolean): void {
    if (rename.phase === "pending") return;
    if (!refocus && rename.phase === "refused") return;
    const name = value?.trim() ?? "";
    const editor = inputRef.current;
    void tree
      .finishRename(row, name === "" || name === initialName ? null : name)
      .then((done) => {
        if (!done || !refocus) return;
        // A delayed response must not pull the user back from another control.
        if (
          document.activeElement === editor ||
          document.activeElement === document.body
        ) {
          tree.focusRow(row.key, { preventScroll: true });
        }
      });
  }

  return (
    <TextInput
      ref={inputRef}
      data-library-rename=""
      aria-label={
        row.kind === "folder" ? "Folder name" : t("files.rename.field")
      }
      aria-invalid={rename.phase === "refused"}
      readOnly={rename.phase === "pending"}
      value={rename.draft}
      onChange={(event) => tree.editName(event.currentTarget.value)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") {
          event.preventDefault();
          settle(event.currentTarget.value, true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          settle(null, true);
        }
      }}
      onBlur={(event) => settle(event.currentTarget.value, false)}
      xstyle={[s.renameInput, phoneTouch.on]}
    />
  );
}

function FileRow({ file }: { file: LibraryFileNode }) {
  const tree = useLibraryTree();
  const { item } = file;
  const artifactId = item.artifact.artifact_id;
  const formats = new Set(
    item.artifact.download_formats?.map(({ format }) => format),
  );
  const displayName = tree.displayName(item);
  const renaming = tree.rename?.key === file.key;
  const used = tree.usedIds.has(artifactId);
  const contentUrl = artifactContentUrl(
    tree.workspaceId,
    item.artifact.content_url,
  );
  const selected = tree.selectedIds.has(artifactId);
  const shiftClick = React.useRef(false);
  const blob = isBlobArtifact(item.artifact);
  // A drop on an artifact files into the folder the artifact sits in. At the
  // root the drag falls through to the panel background, which is the root. A
  // row never accepts itself; a drag of several artifacts is a move of that set
  // into this row's folder, which is a thing the user can mean.
  const drop = useDropInto(
    file.parentId,
    (dropped) =>
      dropped.kind === "artifact" &&
      dropped.artifactIds.length === 1 &&
      dropped.artifactIds[0] === artifactId,
  );

  return (
    <div
      ref={tree.registerRow(file.key)}
      role="treeitem"
      aria-level={file.depth + 1}
      aria-selected={selected}
      draggable={!renaming}
      data-tree-key={file.key}
      data-tree-label={displayName}
      data-artifact-id={artifactId}
      tabIndex={tree.tabbableKey === file.key ? 0 : -1}
      title={displayName}
      onFocus={() => tree.onRowFocus(file.key)}
      onClick={(event) => tree.select(artifactId, libraryClickGesture(event))}
      onDoubleClick={() => {
        if (tree.selecting || renaming) return;
        if (tree.place) tree.place(artifactId);
        else openInNewTab(contentUrl);
      }}
      onDragStart={(event) =>
        writeLibraryArtifactDrag(
          event.dataTransfer,
          tree.beginArtifactDrag(artifactId),
        )
      }
      onDragEnd={() => tree.setDropTarget(null)}
      {...(file.parentId === null ? {} : drop)}
      {...stylex.props(
        s.row,
        s.fileRow,
        selected ? s.rowSelected : null,
        stylex.defaultMarker(),
      )}
    >
      {tree.selecting ? (
        <span
          onClickCapture={(event) => {
            shiftClick.current = event.shiftKey;
          }}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          {...stylex.props(s.selector)}
        >
          <Checkbox
            checked={selected}
            tabIndex={-1}
            aria-label={t("files.library.toggle", { file: displayName })}
            onCheckedChange={() =>
              tree.select(artifactId, shiftClick.current ? "range" : "toggle")
            }
          />
        </span>
      ) : (
        <FileThumbnail item={item} workspaceId={tree.workspaceId} />
      )}
      <span {...stylex.props(s.fileCopy)}>
        {renaming ? (
          <LibraryNameInput row={file} initialName={displayName} />
        ) : (
          <span
            {...stylex.props(s.fileName, selected ? s.fileNameSelected : null)}
          >
            {displayName}
          </span>
        )}
        <span {...stylex.props(s.fileMeta)}>
          {libraryFileRowMeta(item).map((fact) => (
            <span key={fact}>{fact}</span>
          ))}
          {used ? (
            <span data-in-project="" {...stylex.props(s.inProject)}>
              {t("files.tag.inProject")}
            </span>
          ) : null}
        </span>
        {blob ? (
          <span role="status" {...stylex.props(s.fileMeta, s.fileWarning)}>
            <TriangleAlert size={10} aria-hidden="true" />
            {BLOB_ARTIFACT_NOTICE}
          </span>
        ) : null}
      </span>
      {tree.place && !renaming && !tree.selecting ? (
        <RowButton
          label={t("files.row.place", { file: displayName })}
          onClick={() => tree.place?.(artifactId)}
        >
          <SquarePlus size={13} />
        </RowButton>
      ) : null}
      <RowMenu
        label={t("files.row.menu", { file: displayName })}
        pinned={selected}
      >
        {used && tree.showUses ? (
          <RowMenuItem
            icon={Crosshair}
            label={t("files.action.showUses")}
            onSelect={() => tree.showUses?.(artifactId)}
          />
        ) : null}
        {tree.place ? (
          <RowMenuItem
            icon={SquarePlus}
            label={t("files.action.place")}
            onSelect={() => tree.place?.(artifactId)}
          />
        ) : null}
        {tree.useInStep ? (
          <RowMenuItem
            icon={SquarePlus}
            label={t("files.action.useInStep")}
            onSelect={() => tree.useInStep?.(artifactId)}
          />
        ) : null}
        <RowMenuItem
          icon={ExternalLink}
          label={t("files.action.openOriginal")}
          disabled={contentUrl === null}
          onSelect={() => openInNewTab(contentUrl)}
        />
        {Array.from(formats, (format) => (
          <RowMenuItem
            key={format}
            icon={Download}
            label={`Download ${format.toUpperCase()}`}
            onSelect={() =>
              triggerArtifactDownload(
                artifactDownloadUrl(tree.workspaceId, artifactId, format),
              )
            }
          />
        ))}
        <RowMenuItem
          icon={Link2}
          label="Copy link"
          disabled={contentUrl === null}
          onSelect={() => copyLink(contentUrl)}
        />
        {tree.canEdit ? (
          <>
            <RowMenuItem
              icon={Pencil}
              label={t("files.action.rename")}
              onSelect={() => tree.startRename(file)}
            />
            <RowMenuItem
              icon={FolderInput}
              label={t("files.action.moveToFolder")}
              onSelect={() => tree.requestMoveArtifact(artifactId)}
            />
          </>
        ) : null}
        <RowMenuItem
          icon={Trash2}
          label={
            !tree.canEdit
              ? "Delete — it needs edit access"
              : selected && tree.selectedIds.size >= 2
                ? // The row is one of several, and this menu would delete them all;
                  // a plain "Delete" would not say so.
                  `Delete ${tree.selectedIds.size} artifacts…`
                : t("files.action.delete")
          }
          disabled={!tree.canEdit}
          onSelect={() => tree.requestDeleteArtifact(artifactId)}
        />
      </RowMenu>
    </div>
  );
}

export function openInNewTab(url: string | null): void {
  if (url) window.open(url, "_blank", "noopener");
}

/** Content URLs are same-origin paths; a link someone pastes needs the origin. */
function copyLink(url: string | null): void {
  if (!url) return;
  void navigator.clipboard?.writeText(new URL(url, window.location.href).href);
}

/**
 * The trailing ⋯ of a row. The menu renders in a portal but React still bubbles
 * its events through the row, so the wrapper keeps clicks, keys and drags on
 * the menu from also folding the folder, selecting the artifact, or moving the
 * tree's focus.
 */
function RowMenu({
  label,
  pinned = false,
  children,
}: {
  label: string;
  /** Shown even while the row is not hovered. */
  pinned?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();

  return (
    <span
      onClick={stop}
      onDoubleClick={stop}
      onKeyDown={stop}
      onDragStart={stop}
      {...stylex.props(s.rowMenu)}
    >
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger
          ref={triggerRef}
          tabIndex={-1}
          data-library-menu=""
          render={
            <IconButton
              label={label}
              size="xs"
              xstyle={[
                s.rowMenuTrigger,
                (open || pinned) && s.rowMenuTriggerShown,
                phoneTouch.square,
              ]}
            />
          }
        >
          <MoreHorizontal size={13} />
        </MenuTrigger>
        <MenuContent
          finalFocus={() => {
            // The rename editor or a dialog can take focus before the menu exits.
            if (
              document.activeElement?.closest(
                '[role="dialog"], [data-tree-key] input',
              )
            )
              return false;
            return (
              triggerRef.current?.closest<HTMLElement>("[data-tree-key]") ??
              false
            );
          }}
          side="bottom"
          align="end"
          sideOffset={4}
          positionerXstyle={s.menuLayer}
        >
          {children}
        </MenuContent>
      </Menu>
    </span>
  );
}

/** A row's own button beside its ⋯, kept off the row's click and drag. */
function RowButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();
  return (
    <span
      onDoubleClick={stop}
      onKeyDown={stop}
      onDragStart={stop}
      {...stylex.props(s.rowMenu)}
    >
      <IconButton
        label={label}
        size="xs"
        tabIndex={-1}
        onClick={(event) => {
          event.stopPropagation();
          onClick();
        }}
        xstyle={[s.rowMenuTrigger, phoneTouch.square]}
      >
        {children}
      </IconButton>
    </span>
  );
}

function RowMenuItem({
  icon: Icon,
  label,
  disabled,
  onSelect,
}: {
  icon: LucideIcon;
  label: string;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <MenuItem
      disabled={disabled}
      onClick={onSelect}
      icon={<Icon size={12} aria-hidden="true" />}
    >
      {label}
    </MenuItem>
  );
}

const s = stylex.create({
  tree: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    alignContent: "start",
    minWidth: 0,
  },
  row: {
    minWidth: 0,
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorSubrailHover,
    },
    outlineWidth: 0,
    ":focus-visible": {
      outline: `2px solid ${tokens.colorAccentBorder}`,
      outlineOffset: "-2px",
    },
  },
  folderRow: {
    gap: "6px",
    minHeight: { default: "32px", "@media (max-width: 620px)": "44px" },
    paddingInline: "6px",
    cursor: "pointer",
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
  },
  fileRow: {
    gap: tokens.space2,
    paddingInline: "6px",
    paddingBlock: tokens.space1,
    minHeight: "44px",
    color: tokens.colorText,
    cursor: "grab",
    userSelect: "none",
  },
  rowSelected: {
    backgroundColor: {
      default: tokens.colorAccentSoft,
      ":hover": tokens.colorAccentSoft,
    },
  },
  /** A row a drag is over: the folder the drop will file into. */
  rowDropTarget: {
    backgroundColor: {
      default: tokens.colorAccentSoft,
      ":hover": tokens.colorAccentSoft,
    },
    boxShadow: `inset 0 0 0 1px ${tokens.colorAccentBorder}`,
  },
  chevron: {
    flexShrink: 0,
    color: tokens.colorSubtle,
    transition: "transform 140ms ease",
  },
  chevronOpen: { transform: "rotate(90deg)" },
  folderIcon: {
    flexShrink: 0,
    color: tokens.colorMuted,
  },
  folderName: {
    minWidth: 0,
    overflow: "hidden",
    color: tokens.colorTextEmphasis,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  count: {
    marginInlineStart: "auto",
    flexShrink: 0,
    paddingInline: "4px",
    fontWeight: 400,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
  },
  // Keep the guide under the disclosure. Deep trees spend less width on each level.
  group: {
    minWidth: 0,
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    marginInlineStart: "12px",
    paddingInlineStart: "5px",
    borderInlineStartWidth: 1,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: tokens.colorDivider,
  },
  deepGroup: {
    marginInlineStart: "6px",
    paddingInlineStart: "2px",
  },
  selector: {
    width: "32px",
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
  },
  fileCopy: {
    minWidth: 0,
    flex: 1,
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: "2px",
  },
  fileName: {
    overflow: "hidden",
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    lineHeight: 1.3,
    overflowWrap: "anywhere",
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
  },
  fileNameSelected: { color: tokens.colorTextEmphasis },
  fileMeta: {
    display: "flex",
    gap: "8px",
    overflow: "hidden",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.25,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  fileWarning: {
    display: "flex",
    alignItems: "center",
    gap: "3px",
    color: tokens.colorWarning,
    whiteSpace: "normal",
    overflowWrap: "anywhere",
  },
  renameInput: {
    minWidth: 0,
    flex: 1,
    paddingInline: "4px",
    backgroundColor: tokens.colorSurface,
    color: tokens.colorTextEmphasis,
  },
  rowMenu: { display: "flex", flexShrink: 0 },
  inProject: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    color: tokens.colorText,
    fontWeight: 500,
  },
  /**
   * The row's ⋯. With a mouse it stays out of the way until its row is
   * hovered or keyboard-focused; on touch there is no hover, so it stays.
   */
  rowMenuTrigger: {
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorSubrailHover,
    },
    color: {
      default: tokens.colorSubtle,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
    opacity: {
      default: 1,
      "@media (hover: hover) and (pointer: fine)": {
        default: 0,
        ":focus-visible": 1,
        [stylex.when.ancestor(":hover")]: 1,
        [stylex.when.ancestor(":focus-visible")]: 1,
      },
    },
  },
  rowMenuTriggerShown: {
    opacity: 1,
  },
  /** Above the phone drawer (90) and the docked pane, so a row menu is never under them. */
  menuLayer: { zIndex: 100 },
});
