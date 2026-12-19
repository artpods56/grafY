"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ContextMenu } from "@base-ui/react/context-menu";
import { ScrollArea } from "@base-ui/react/scroll-area";
import useSWR from "swr";
import {
  ArrowDownAZ,
  Clock,
  FolderPlus,
  LoaderCircle,
  RotateCw,
  Search,
  SquarePlus,
  Upload,
  X,
} from "lucide-react";

import {
  deleteLibraryArtifact,
  libraryFoldersApi,
  LibraryArtifactInUseError,
  LibraryFolderCycleError,
  LibraryFolderNameTakenError,
  LibraryFolderNotEmptyError,
  renameLibraryArtifact,
  saveUploadedArtifactToLibrary,
  type LibraryFolder,
  type PlacedLibraryItem,
} from "@/lib/api";
import { uploadFile } from "@/lib/api/uploads";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button, IconButton } from "@/components/ui/button";
import { MenuContent, MenuItem } from "@/components/ui/menu";
import { Sheet } from "@/components/ui/sheet";
import { useMediaQuery } from "@/hooks/use-media-query";
import { COMPACT_QUERY } from "@/lib/breakpoints";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { useArtifactTypeCatalog } from "../use-artifact-type-catalog";
import {
  dropEffectFor,
  libraryDragKind,
  readLibraryDrop,
  type LibraryDrop,
  type LibraryDropTarget,
} from "./library-drag";
import {
  buildLibraryTree,
  countLibraryArtifacts,
  flattenLibraryRows,
  libraryArtifactCategory,
  libraryFileDisplayName,
  libraryFolderKey,
  libraryFolderPath,
  libraryTypeTitles,
  uniqueLibraryFolderName,
  type LibraryArtifactCategory,
  type LibrarySort,
} from "./library-tree";
import {
  applyLibrarySelection,
  emptyLibrarySelection,
  libraryBulkDeleteSummary,
  librarySelectionSummary,
  orderedLibrarySelection,
  pruneLibrarySelection,
  removeFromLibrarySelection,
  type LibrarySelection,
} from "./library-selection";
import { LibraryArtifactTile } from "./LibraryArtifactTile";
import { LibraryTree, type LibraryTreeActions } from "./LibraryTree";
import { panelStyles } from "./panel-styles";
import { useCollapsedFolderKeys } from "./library-folder-state";

const NO_KEYS: ReadonlySet<string> = new Set();

const CATEGORY_OPTIONS: readonly {
  value: LibraryArtifactCategory;
  label: string;
}[] = [
  { value: "image", label: "Images" },
  { value: "table", label: "Tables" },
  { value: "doc", label: "Docs" },
  { value: "other", label: "Other" },
];

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * The sentence the panel shows when the server refused.
 *
 * A refusal carries a code, never counts, so the contents come from the rows the
 * panel already renders. A folder whose badge reads 0 while it holds an empty
 * subfolder still offers Delete and is still refused — that count comes from
 * here, not from the error body.
 */
function operationErrorMessage(
  error: unknown,
  folders: readonly LibraryFolder[],
  items: readonly PlacedLibraryItem[],
): string {
  if (error instanceof LibraryFolderNotEmptyError) {
    const artifactCount = items.filter(
      (item) => item.folder_id === error.folderId,
    ).length;
    const childCount = folders.filter(
      (folder) => folder.parent_id === error.folderId,
    ).length;
    const parts = [
      artifactCount > 0 ? plural(artifactCount, "artifact") : null,
      childCount > 0 ? plural(childCount, "folder") : null,
    ].filter((part): part is string => part !== null);
    if (parts.length === 0) {
      // The server counted something this listing never received — another
      // browser filed it. The refusal stands; only the number is unknown.
      return "Move them out first — this folder is not empty.";
    }
    return `Move them out first — this folder still holds ${parts.join(" and ")}.`;
  }
  if (error instanceof LibraryFolderCycleError) {
    return "A folder cannot be moved inside itself.";
  }
  if (error instanceof LibraryFolderNameTakenError) {
    return `There is already a folder called ${error.folderName} here.`;
  }
  if (error instanceof LibraryArtifactInUseError) {
    // The references live in saved revisions and run history, neither of which
    // this panel holds, so the server's own sentence — the one naming the
    // graphs — is the only true thing that can be said here.
    return error.detail;
  }
  if (error instanceof Error && error.message) return error.message;
  return "That could not be done.";
}

/**
 * The Workspace Library as a folder tree: the Artifacts view of the side panel.
 * `headerStart` and `headerEnd` are the shell's own controls (view switcher
 * and collapse button), placed at the start and end of the header row.
 */
export function LibraryPanel({
  workspaceId,
  canEdit = true,
  headerStart,
  headerEnd,
  embedded = false,
  onPlace,
  onShowUses,
  onUseInStep,
  usedArtifactIds,
  layout = "panel",
}: {
  workspaceId: string;
  /**
   * "page" (the Library page, W5): the selected file's tile sits beside the
   * list on wide screens and in a sheet on compact.
   */
  layout?: "panel" | "page";
  /** The capability behind every Library change. Read-only members are told, not refused later. */
  canEdit?: boolean;
  headerStart?: React.ReactNode;
  headerEnd?: React.ReactNode;
  /**
   * Inside the Files panel: no header row of its own, and New folder and
   * Upload are in the list's right-click menu.
   */
  embedded?: boolean;
  /**
   * Place on canvas (Enter, double-click, the row button), supplied by the
   * shell. Absent where nothing can be placed.
   */
  onPlace?: (items: readonly PlacedLibraryItem[]) => void;
  /** Show where it's used, for artifacts in `usedArtifactIds`. */
  onShowUses?: (artifactId: string) => void;
  /** Use in a step… for one or many files (slice 12b); not rendered while absent. */
  onUseInStep?: (items: readonly PlacedLibraryItem[]) => void;
  /** Artifacts used in the open Project: tagged "In this project". */
  usedArtifactIds?: ReadonlySet<string>;
}) {
  // The canvas reads the same key, so a change here reaches its cards too.
  const { data, error, mutate } = useSWR(["library-tree", workspaceId], () =>
    libraryFoldersApi.listTree(workspaceId),
  );
  const folders = React.useMemo(() => data?.folders ?? [], [data]);
  const compactPage = useMediaQuery(COMPACT_QUERY) && layout === "page";
  const items = React.useMemo(() => data?.items ?? [], [data]);

  const [query, setQuery] = React.useState("");
  const [sort, setSort] = React.useState<LibrarySort>("name");
  const [typeFilter, setTypeFilter] = React.useState<
    LibraryArtifactCategory | "all"
  >("all");
  // Several artifacts are selected at once, with the row a shift range measures
  // from kept beside them. What the Library holds changes under it, so the
  // selection is pruned where it is read rather than corrected after a render.
  const [picked, setPicked] = React.useState<LibrarySelection>(
    emptyLibrarySelection,
  );
  const [renamingFolderId, setRenamingFolderId] = React.useState<string | null>(
    null,
  );
  const [renamingArtifactId, setRenamingArtifactId] = React.useState<
    string | null
  >(null);
  // The artifacts Move to folder… is choosing a folder for.
  const [moveTarget, setMoveTarget] = React.useState<{
    artifactIds: string[];
    name: string | null;
  } | null>(null);
  const artifactTypes = useArtifactTypeCatalog();
  const displayName = React.useMemo(() => {
    const titles = libraryTypeTitles(artifactTypes);
    return (item: PlacedLibraryItem) => libraryFileDisplayName(item, titles);
  }, [artifactTypes]);
  const [dropTarget, setDropTargetState] =
    React.useState<LibraryDropTarget | null>(null);
  const [upload, setUpload] = React.useState<{
    done: number;
    total: number;
  } | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  // The artifacts a delete is waiting to be confirmed. Several at once when the
  // user asked for a selection; the name is held for the one case, where the
  // confirmation can say what is about to go away.
  const [deleteTarget, setDeleteTarget] = React.useState<{
    artifactIds: string[];
    name: string | null;
  } | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const uploadingRef = React.useRef(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const availableCategories = React.useMemo(() => {
    const present = new Set<LibraryArtifactCategory>();
    for (const item of items) present.add(libraryArtifactCategory(item));
    return CATEGORY_OPTIONS.filter((option) => present.has(option.value));
  }, [items]);

  const activeCategory: LibraryArtifactCategory | "all" =
    availableCategories.length >= 2 &&
    availableCategories.some((option) => option.value === typeFilter)
      ? typeFilter
      : "all";

  // Folds are remembered. A filter opens every folder instead, and the folds
  // made while it is on are forgotten with it.
  const [savedCollapsed, setSavedCollapsed] = useCollapsedFolderKeys();
  const [filterCollapsed, setFilterCollapsed] = React.useState(NO_KEYS);
  const filtering = query.trim() !== "" || activeCategory !== "all";
  const collapsed = filtering ? filterCollapsed : savedCollapsed;

  const tree = React.useMemo(
    () =>
      buildLibraryTree({
        folders,
        items,
        query,
        sort,
        category: activeCategory,
      }),
    [folders, items, query, sort, activeCategory],
  );
  /**
   * The rows the tree renders, top to bottom — a filter and the open folders
   * have already been applied to it.
   *
   * A shift range, a bulk delete and a drag of several artifacts all run in this
   * order, because this is the order the user is looking at.
   */
  const visibleArtifacts = React.useMemo(
    () =>
      flattenLibraryRows(tree, { collapsed })
        .filter((row) => row.kind === "file")
        .map((row) => row.item),
    [tree, collapsed],
  );
  const visibleArtifactIds = React.useMemo(
    () => visibleArtifacts.map((item) => item.artifact.artifact_id),
    [visibleArtifacts],
  );
  const itemsById = React.useMemo(
    () =>
      new Map(items.map((item) => [item.artifact.artifact_id, item] as const)),
    [items],
  );

  // A refresh that took an artifact away takes it out of the selection too, so a
  // bulk delete can never aim at a row the Library no longer has.
  const existingIds = React.useMemo(
    () => new Set(items.map((item) => item.artifact.artifact_id)),
    [items],
  );
  const selection = React.useMemo(
    () => pruneLibrarySelection(picked, existingIds),
    [picked, existingIds],
  );

  // The preview tile shows one artifact or none: several selected artifacts have
  // no single preview, and its folder picker would claim to move what it shows.
  const selected =
    selection.ids.length === 1
      ? itemsById.get(selection.ids[0] ?? "")
      : undefined;

  // `dragover` fires every few milliseconds; only a new target re-renders.
  const setDropTarget = React.useCallback(
    (next: LibraryDropTarget | null) =>
      setDropTargetState((current) =>
        current?.folderId === next?.folderId && current?.kind === next?.kind
          ? current
          : next,
      ),
    [],
  );

  function changeQuery(next: string): void {
    setQuery(next);
    setFilterCollapsed(NO_KEYS);
  }

  /** Runs one change, says why if it was refused, and rereads the tree. */
  async function run(action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
      setMessage(null);
    } catch (refusal) {
      setMessage(operationErrorMessage(refusal, folders, items));
    }
    await mutate();
  }

  async function createFolder(parentId: string | null): Promise<void> {
    // The new folder is named in place, so nothing may filter it out of view.
    changeQuery("");
    setTypeFilter("all");
    await run(async () => {
      const folder = await libraryFoldersApi.createFolder({
        workspaceId,
        name: uniqueLibraryFolderName(folders, parentId),
        parentId,
      });
      if (parentId !== null) {
        setSavedCollapsed(libraryFolderKey(parentId), false);
      }
      setRenamingFolderId(folder.folder_id);
    });
  }

  async function uploadFiles(
    files: readonly File[],
    folderId: string | null,
  ): Promise<void> {
    if (files.length === 0 || uploadingRef.current) return;
    uploadingRef.current = true;
    setMessage(null);
    setUpload({ done: 0, total: files.length });
    try {
      for (const [index, file] of files.entries()) {
        const uploaded = await uploadFile(workspaceId, file);
        if (uploaded.artifact_id == null) {
          throw new Error(
            `Upload of ${file.name} completed without an artifact.`,
          );
        }
        await saveUploadedArtifactToLibrary(workspaceId, {
          artifact_id: uploaded.artifact_id,
          original_filename: uploaded.filename || file.name,
        });
        if (folderId !== null) {
          await libraryFoldersApi.moveItems({
            workspaceId,
            artifactIds: [uploaded.artifact_id],
            folderId,
          });
        }
        setUpload({ done: index + 1, total: files.length });
        // Each file shows up as it lands rather than all of them at the end.
        void mutate();
      }
    } catch (refusal) {
      setMessage(operationErrorMessage(refusal, folders, items));
    } finally {
      uploadingRef.current = false;
      setUpload(null);
      await mutate();
    }
  }

  function drop(dropped: LibraryDrop, folderId: string | null): void {
    switch (dropped.kind) {
      case "upload":
        void uploadFiles(dropped.files, folderId);
        return;
      case "artifact":
        void run(() =>
          libraryFoldersApi.moveItems({
            workspaceId,
            artifactIds: dropped.artifactIds,
            folderId,
          }),
        );
        return;
      case "folder":
        void run(() =>
          libraryFoldersApi.moveFolder({
            workspaceId,
            folderId: dropped.folderId,
            parentId: folderId,
          }),
        );
    }
  }

  /** The row asked about, or the whole selection when it is part of one. */
  function targetIds(artifactId: string): string[] {
    return selection.ids.length >= 2 && selection.ids.includes(artifactId)
      ? orderedLibrarySelection(selection, visibleArtifactIds)
      : [artifactId];
  }

  function itemsFor(ids: readonly string[]): PlacedLibraryItem[] {
    return ids
      .map((id) => itemsById.get(id))
      .filter((item): item is PlacedLibraryItem => item !== undefined);
  }

  const actions: LibraryTreeActions = {
    setFolderOpen(key, open) {
      if (!filtering) {
        setSavedCollapsed(key, !open);
        return;
      }
      setFilterCollapsed((current) => {
        const next = new Set(current);
        if (open) next.delete(key);
        else next.add(key);
        return next;
      });
    },
    select: (artifactId, gesture = "plain") => {
      setPicked(
        artifactId === null
          ? emptyLibrarySelection
          : applyLibrarySelection({
              selection,
              artifactId,
              gesture,
              visible: visibleArtifactIds,
            }),
      );
    },
    beginArtifactDrag: (artifactId) => {
      // A row in a multi-selection drags the selection; any other row is picked
      // up on its own and the selection follows it, so what the panel has
      // selected is always what a drag moved.
      const ids =
        selection.ids.length >= 2 && selection.ids.includes(artifactId)
          ? orderedLibrarySelection(selection, visibleArtifactIds)
          : [artifactId];
      const dragged = ids
        .map((id) => itemsById.get(id))
        .filter((item): item is PlacedLibraryItem => item !== undefined);
      setPicked({
        ids: dragged.map((item) => item.artifact.artifact_id),
        anchor: artifactId,
      });
      return dragged;
    },
    startRename: setRenamingFolderId,
    async renameFolder(folderId, name) {
      if (name !== null) {
        await run(() =>
          libraryFoldersApi.renameFolder({ workspaceId, folderId, name }),
        );
      }
      setRenamingFolderId(null);
    },
    createSubfolder: (parentId) => void createFolder(parentId),
    deleteFolder: (folderId) =>
      void run(() => libraryFoldersApi.deleteFolder({ workspaceId, folderId })),
    requestDeleteArtifact: (artifactId) => {
      // A row inside a multi-selection means the whole selection; a row outside
      // it means only itself, even when a dozen other rows are highlighted.
      const artifactIds =
        selection.ids.length >= 2 && selection.ids.includes(artifactId)
          ? orderedLibrarySelection(selection, visibleArtifactIds)
          : [artifactId];
      const only = artifactIds.length === 1 ? itemsById.get(artifactId) : null;
      if (artifactIds.length === 1 && !only) return;
      setDeleteTarget({
        artifactIds,
        name: only ? displayName(only) : null,
      });
    },
    drop,
    setDropTarget,
    startRenameArtifact: (artifactId) => {
      if (canEdit) setRenamingArtifactId(artifactId);
    },
    async renameArtifact(artifactId, name) {
      if (name !== null) {
        await run(() => renameLibraryArtifact(workspaceId, artifactId, name));
      }
      setRenamingArtifactId(null);
    },
    requestMoveArtifact: (artifactId) => {
      const artifactIds = targetIds(artifactId);
      const only = artifactIds.length === 1 ? itemsById.get(artifactId) : null;
      setMoveTarget({
        artifactIds,
        name: only ? displayName(only) : null,
      });
    },
    ...(onPlace
      ? {
          place: (artifactId: string) =>
            onPlace(itemsFor(targetIds(artifactId))),
        }
      : {}),
    ...(onShowUses ? { showUses: onShowUses } : {}),
    ...(onUseInStep
      ? {
          useInStep: (artifactId: string) =>
            onUseInStep(itemsFor(targetIds(artifactId))),
        }
      : {}),
  };

  /**
   * Takes the confirmed artifacts out of the Library.
   *
   * Each artifact is asked for on its own, in tree order, and a refusal never
   * stops the ones behind it: the server decides per artifact, and stopping at
   * the first artifact still in use would leave the rest of a deliberate
   * selection behind without saying so. The tree is reread once the batch is
   * answered, and one sentence covers it — the server's own for a single
   * artifact, a count and a list of what refused for several.
   *
   * What refused stays selected, so the user can see what is left and act on it
   * again; what went away leaves the selection with it.
   */
  async function confirmDeleteArtifacts(): Promise<void> {
    if (!deleteTarget) return;
    const { artifactIds } = deleteTarget;
    setDeleting(true);
    const deleted: string[] = [];
    const refused: { artifactId: string; name: string; detail: string }[] = [];
    for (const artifactId of artifactIds) {
      const item = itemsById.get(artifactId);
      try {
        await deleteLibraryArtifact(workspaceId, artifactId);
        deleted.push(artifactId);
      } catch (refusal) {
        refused.push({
          artifactId,
          name: item ? displayName(item) : "That artifact",
          detail: operationErrorMessage(refusal, folders, items),
        });
      }
    }
    try {
      await mutate();
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
    // The reread above prunes the selection too, for anything the Library lost
    // while the dialog was open. What the server kept stays selected so the user
    // can see what is left and act on it again; what went away leaves the
    // selection with it, and a delete asked for outside a selection leaves that
    // selection alone.
    setPicked((current) => removeFromLibrarySelection(current, deleted));
    if (refused.length === 0) {
      setMessage(null);
      return;
    }
    const [only] = refused;
    // One artifact asked for, one refusal: the server's own sentence is the whole
    // story and needs no count in front of it. Several asked for: one sentence
    // for the batch, naming what refused.
    setMessage(
      artifactIds.length === 1 && only
        ? only.detail
        : (libraryBulkDeleteSummary(deleted.length, refused) ?? null),
    );
  }

  const loading = data === undefined && error === undefined;
  const emptyLibrary =
    data !== undefined && folders.length === 0 && items.length === 0;
  const shownCount = countLibraryArtifacts(tree);
  const rootDrag = dropTarget?.folderId === null ? dropTarget : null;

  // Folder and upload actions change the Library: a viewer browses (D2).
  const libraryActions = canEdit ? (
    <>
      <IconButton
        label="New folder"
        size="sm"
        xstyle={panelStyles.iconButton}
        onClick={() => void createFolder(null)}
      >
        <FolderPlus size={14} />
      </IconButton>
      <IconButton
        label="Upload files to the Library"
        size="sm"
        xstyle={panelStyles.iconButton}
        disabled={upload !== null}
        onClick={() => fileInputRef.current?.click()}
      >
        {upload ? (
          <LoaderCircle size={14} {...stylex.props(panelStyles.spinner)} />
        ) : (
          <Upload size={14} />
        )}
      </IconButton>
    </>
  ) : null;
  const fileInput = canEdit ? (
    <input
      ref={fileInputRef}
      type="file"
      multiple
      hidden
      tabIndex={-1}
      onChange={(event) => {
        const picked = Array.from(event.target.files ?? []);
        event.target.value = "";
        void uploadFiles(picked, null);
      }}
    />
  ) : null;
  const selectedItems = itemsFor(
    orderedLibrarySelection(selection, visibleArtifactIds),
  );

  const tileElement = selected ? (
    <LibraryArtifactTile
      key={selected.artifact.artifact_id}
      workspaceId={workspaceId}
      item={selected}
      folders={folders}
      name={displayName(selected)}
      {...(onShowUses && usedArtifactIds?.has(selected.artifact.artifact_id)
        ? { onShowUses }
        : {})}
      onClose={() => setPicked(emptyLibrarySelection)}
    />
  ) : null;

  const dropRegion = (
    <div
      role="region"
      aria-label="Workspace Library files"
      // The background is the root of the tree: it takes uploads, artifacts
      // and folders, and a drop over a row never reaches it.
      onDragOver={(event) => {
        const kind = libraryDragKind(event.dataTransfer);
        if (kind === null || !canEdit) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = dropEffectFor(kind);
        setDropTarget({ folderId: null, kind });
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node)) return;
        setDropTarget(null);
      }}
      onDrop={(event) => {
        const dropped = readLibraryDrop(event.dataTransfer);
        if (libraryDragKind(event.dataTransfer) === null || !canEdit) return;
        event.preventDefault();
        setDropTarget(null);
        if (dropped) drop(dropped, null);
      }}
      {...stylex.props(s.dropRegion, rootDrag ? s.dropRegionActive : null)}
    >
      <ScrollArea.Root {...stylex.props(s.scrollRoot)}>
        <ScrollArea.Viewport {...stylex.props(s.scrollViewport)}>
          <ScrollArea.Content {...stylex.props(s.scrollContent)}>
            {loading ? (
              <span role="status" {...stylex.props(s.notice, s.loading)}>
                <LoaderCircle
                  size={12}
                  aria-hidden="true"
                  {...stylex.props(panelStyles.spinner)}
                />
                Loading the Library…
              </span>
            ) : null}
            {error && data === undefined ? (
              <p role="alert" {...stylex.props(s.notice, s.error)}>
                The Library could not be loaded.
                <button
                  type="button"
                  onClick={() => void mutate()}
                  {...stylex.props(s.inlineAction)}
                >
                  <RotateCw size={11} aria-hidden="true" />
                  Try again
                </button>
              </p>
            ) : null}
            {message ? (
              <p role="alert" {...stylex.props(s.notice, s.error)}>
                <span {...stylex.props(s.messageText)}>{message}</span>
                <IconButton
                  label="Dismiss"
                  size="xs"
                  xstyle={[panelStyles.iconButton, s.dismiss]}
                  onClick={() => setMessage(null)}
                >
                  <X size={12} />
                </IconButton>
              </p>
            ) : null}
            {emptyLibrary ? (
              <p {...stylex.props(s.notice)}>
                {layout === "page" ? (
                  t("library.empty")
                ) : (
                  <>
                    The Library is empty. Drop a file anywhere in this panel, or
                    right-click it for a new folder.
                  </>
                )}
              </p>
            ) : null}
            {data && filtering && tree.length === 0 && !emptyLibrary ? (
              <p {...stylex.props(s.notice)}>
                {query.trim() !== "" ? (
                  `Nothing in the Library matches “${query.trim()}”.`
                ) : (
                  <>
                    No files in this category.{" "}
                    <button
                      type="button"
                      onClick={() => setTypeFilter("all")}
                      {...stylex.props(s.inlineAction)}
                    >
                      Show all
                    </button>
                  </>
                )}
              </p>
            ) : null}
            <LibraryTree
              nodes={tree}
              workspaceId={workspaceId}
              canEdit={canEdit}
              collapsed={collapsed}
              filtering={filtering}
              selection={selection}
              renamingFolderId={renamingFolderId}
              renamingArtifactId={renamingArtifactId}
              dropTarget={dropTarget}
              actions={actions}
              displayName={displayName}
              {...(usedArtifactIds ? { usedIds: usedArtifactIds } : {})}
            />
          </ScrollArea.Content>
        </ScrollArea.Viewport>
        <ScrollArea.Scrollbar {...stylex.props(s.scrollbar)}>
          <ScrollArea.Thumb {...stylex.props(s.thumb)} />
        </ScrollArea.Scrollbar>
      </ScrollArea.Root>
      {rootDrag?.kind === "upload" ? (
        <span {...stylex.props(s.dropHint)}>
          Drop to add to the Workspace Library
        </span>
      ) : null}
    </div>
  );

  return (
    <div {...stylex.props(s.view)}>
      {embedded ? null : (
        <header {...stylex.props(s.header)}>
          <div {...stylex.props(s.headerStart)}>
            {headerStart ?? <h2 {...stylex.props(s.title)}>Library</h2>}
          </div>
          <div {...stylex.props(s.headerActions)}>
            {libraryActions}
            {fileInput}
            {headerEnd ? (
              <>
                <span aria-hidden="true" {...stylex.props(s.headerDivider)} />
                {headerEnd}
              </>
            ) : null}
          </div>
        </header>
      )}

      <div {...stylex.props(s.toolbar)}>
        <div {...stylex.props(s.searchRow)}>
          <label {...stylex.props(s.search)}>
            <Search size={12} aria-hidden="true" />
            <input
              type="search"
              value={query}
              placeholder="Filter files…"
              aria-label="Filter the Library"
              onChange={(event) => changeQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query !== "") {
                  event.preventDefault();
                  event.stopPropagation();
                  changeQuery("");
                }
              }}
              {...stylex.props(s.searchInput)}
            />
            {query ? (
              <IconButton
                label="Clear Library filter"
                size="xs"
                xstyle={panelStyles.iconButton}
                onClick={() => changeQuery("")}
              >
                <X size={12} />
              </IconButton>
            ) : null}
          </label>
          <button
            type="button"
            aria-label={
              sort === "name"
                ? "Sort artifacts by newest"
                : "Sort artifacts by name"
            }
            title={sort === "name" ? "Sorted A–Z" : "Sorted by most recent"}
            onClick={() => setSort(sort === "name" ? "recent" : "name")}
            {...stylex.props(s.sortButton)}
          >
            {sort === "name" ? (
              <>
                <ArrowDownAZ size={13} aria-hidden="true" />
                <span>A–Z</span>
              </>
            ) : (
              <>
                <Clock size={13} aria-hidden="true" />
                <span>Recent</span>
              </>
            )}
          </button>
        </div>

        {availableCategories.length >= 2 ? (
          <div
            role="group"
            aria-label="Filter by file type"
            {...stylex.props(s.chipRow)}
          >
            <button
              type="button"
              aria-pressed={activeCategory === "all"}
              onClick={() => setTypeFilter("all")}
              {...stylex.props(
                s.chip,
                activeCategory === "all" ? s.chipActive : null,
              )}
            >
              All
            </button>
            {availableCategories.map((option) => {
              const active = activeCategory === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTypeFilter(option.value)}
                  {...stylex.props(s.chip, active ? s.chipActive : null)}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {layout === "page" ? (
        <div {...stylex.props(s.pageBody)}>
          {dropRegion}
          {compactPage ? (
            <Sheet
              open={selected !== undefined && selected !== null}
              onOpenChange={(open) => {
                if (!open) setPicked(emptyLibrarySelection);
              }}
              title={selected ? displayName(selected) : ""}
              closeLabel={t("app.dialog.close")}
            >
              {tileElement}
            </Sheet>
          ) : tileElement ? (
            <div {...stylex.props(s.pageTile)}>{tileElement}</div>
          ) : null}
        </div>
      ) : (
        <>
          {embedded && canEdit ? (
            // Embedded, the Library's own New folder and Upload live in its
            // right-click menu: the Files panel's rail already adds files.
            <ContextMenu.Root>
              <ContextMenu.Trigger {...stylex.props(s.contextArea)}>
                {dropRegion}
              </ContextMenu.Trigger>
              <MenuContent>
                <MenuItem
                  icon={<FolderPlus size={13} />}
                  onClick={() => void createFolder(null)}
                >
                  New folder
                </MenuItem>
                <MenuItem
                  icon={<Upload size={13} />}
                  disabled={upload !== null}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Upload files to the Library
                </MenuItem>
              </MenuContent>
            </ContextMenu.Root>
          ) : (
            dropRegion
          )}
          {embedded ? fileInput : null}
          {tileElement}
        </>
      )}

      {selectedItems.length > 0 && (onPlace || onUseInStep) ? (
        <div {...stylex.props(s.selectionBar)}>
          {onUseInStep ? (
            <Button
              variant="secondary"
              size="xs"
              onClick={() => onUseInStep(selectedItems)}
            >
              {t("files.action.useInStep")}
            </Button>
          ) : null}
          {onPlace ? (
            <Button
              variant="secondary"
              size="xs"
              onClick={() => onPlace(selectedItems)}
            >
              <SquarePlus size={12} aria-hidden="true" />
              {t("files.action.place")}
            </Button>
          ) : null}
        </div>
      ) : null}

      <footer role="status" {...stylex.props(s.statusBar)}>
        {[
          librarySelectionSummary(selection),
          upload
            ? `Uploading ${Math.min(upload.done + 1, upload.total)} of ${upload.total}…`
            : filtering
              ? `${shownCount} of ${plural(items.length, "artifact")}`
              : `${plural(items.length, "artifact")} · ${plural(folders.length, "folder")}`,
        ]
          .filter((part): part is string => part !== null)
          .join(" · ")}
      </footer>

      <Dialog
        open={moveTarget !== null}
        onOpenChange={(open) => {
          if (!open) setMoveTarget(null);
        }}
      >
        <DialogContent size="compact">
          <DialogHeader>
            <DialogTitle>
              {t("files.move.title", {
                count: moveTarget?.artifactIds.length ?? 0,
                file: moveTarget?.name ?? "",
              })}
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div role="list" {...stylex.props(s.moveList)}>
              {[
                { id: null, label: t("files.move.root") },
                ...folders
                  .map((folder) => ({
                    id: folder.folder_id,
                    label: libraryFolderPath(folders, folder.folder_id).join(
                      " / ",
                    ),
                  }))
                  .sort((a, b) => a.label.localeCompare(b.label)),
              ].map((option) => (
                <Button
                  key={option.id ?? "root"}
                  role="listitem"
                  variant="ghost"
                  size="sm"
                  xstyle={s.moveOption}
                  onClick={() => {
                    const target = moveTarget;
                    setMoveTarget(null);
                    if (!target) return;
                    void run(() =>
                      libraryFoldersApi.moveItems({
                        workspaceId,
                        artifactIds: target.artifactIds,
                        folderId: option.id,
                      }),
                    );
                  }}
                >
                  {option.label}
                </Button>
              ))}
            </div>
            <div {...stylex.props(s.dialogActions)}>
              <Button
                variant="secondary"
                size="lg"
                onClick={() => setMoveTarget(null)}
              >
                {t("files.move.cancel")}
              </Button>
            </div>
          </DialogBody>
        </DialogContent>
      </Dialog>

      {/* Deleting an artifact is not a click's worth of consequence, so the row
          menu only asks for it and this dialog decides it. */}
      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <DialogContent size="compact">
          <DialogHeader>
            <DialogTitle>
              {deleteTarget?.name
                ? `Delete ${deleteTarget.name}?`
                : `Delete ${deleteTarget?.artifactIds.length ?? 0} artifacts?`}
            </DialogTitle>
            <DialogDescription>This can&apos;t be undone.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div {...stylex.props(s.dialogActions)}>
              <Button
                variant="secondary"
                size="lg"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="lg"
                disabled={deleting}
                onClick={() => void confirmDeleteArtifacts()}
              >
                {deleting ? "Deleting…" : "Delete"}
              </Button>
            </div>
          </DialogBody>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const s = stylex.create({
  pageBody: {
    minHeight: 0,
    flex: 1,
    display: "flex",
  },
  pageTile: {
    flexShrink: 0,
    width: "320px",
    display: "flex",
    flexDirection: "column",
    overflowY: "auto",
    borderLeftWidth: 1,
    borderLeftStyle: "solid",
    borderLeftColor: tokens.colorDivider,
  },
  view: {
    minHeight: 0,
    flex: 1,
    display: "flex",
    flexDirection: "column",
  },
  header: {
    flexShrink: 0,
    height: "52px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "6px",
    padding: "0 8px 0 10px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorSubrailBorder,
  },
  headerStart: {
    minWidth: 0,
    flex: 1,
    display: "flex",
    alignItems: "center",
  },
  headerActions: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: "2px",
  },
  title: {
    minWidth: 0,
    flex: 1,
    margin: 0,
    paddingInlineStart: "4px",
    overflow: "hidden",
    color: tokens.colorTextEmphasis,
    fontSize: "13px",
    fontWeight: 620,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  headerDivider: {
    width: "1px",
    height: "16px",
    marginInline: "3px",
    backgroundColor: tokens.colorSubrailBorder,
  },
  toolbar: {
    flexShrink: 0,
    display: "grid",
    gap: "6px",
    padding: "8px 8px 6px",
  },
  searchRow: {
    display: "flex",
    alignItems: "center",
    gap: "5px",
  },
  search: {
    minWidth: 0,
    flex: 1,
    height: "28px",
    display: "flex",
    alignItems: "center",
    gap: "6px",
    paddingInline: "8px 3px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: tokens.colorSubrailBorder,
      ":focus-within": tokens.colorAccentBorder,
    },
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSubrailActive,
    color: tokens.colorMuted,
    boxShadow: {
      default: "none",
      ":focus-within": `0 0 0 1px ${tokens.colorAccentBorder}`,
    },
  },
  searchInput: {
    minWidth: 0,
    flex: 1,
    height: "100%",
    borderWidth: 0,
    borderStyle: "none",
    padding: 0,
    backgroundColor: "transparent",
    color: tokens.colorText,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeSm,
    outline: "none",
    "::placeholder": { color: tokens.colorSubtle },
    // The field has its own clear button; the browser's would be a second one.
    "::-webkit-search-cancel-button": { appearance: "none" },
  },
  sortButton: {
    flexShrink: 0,
    height: "28px",
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    paddingInline: "8px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorSubrailBorder,
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: tokens.colorSubrailActive,
      ":hover:not(:disabled)": tokens.colorSubrailHover,
    },
    color: {
      default: tokens.colorMuted,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: tokens.fontSizeXs,
    fontWeight: 560,
    whiteSpace: "nowrap",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-1px",
  },
  chipRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "4px",
  },
  chip: {
    height: "20px",
    display: "inline-flex",
    alignItems: "center",
    paddingInline: "8px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: "9999px",
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorSubrailHover,
    },
    color: {
      default: tokens.colorMuted,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "10.5px",
    fontWeight: 500,
    lineHeight: 1,
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },
  chipActive: {
    borderColor: tokens.colorSubrailBorder,
    backgroundColor: {
      default: tokens.colorSubrailActive,
      ":hover:not(:disabled)": tokens.colorSubrailActive,
    },
    color: {
      default: tokens.colorTextEmphasis,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
    fontWeight: 600,
    boxShadow: `0 1px 2px light-dark(rgba(15, 23, 42, 0.04), rgba(0, 0, 0, 0.25))`,
  },
  /** The drop area: the positioned parent of the drop hint. */
  contextArea: {
    minHeight: 0,
    flex: 1,
    display: "flex",
    flexDirection: "column",
  },
  dropRegion: {
    position: "relative",
    minHeight: 0,
    flex: 1,
    display: "flex",
    flexDirection: "column",
  },
  dropRegionActive: {
    backgroundColor: tokens.colorAccentSoft,
    boxShadow: `inset 0 0 0 1px ${tokens.colorAccentBorder}`,
  },
  dropHint: {
    position: "absolute",
    inset: "6px",
    display: "grid",
    placeItems: "center",
    pointerEvents: "none",
    borderRadius: tokens.radiusMd,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: tokens.colorAccentBorder,
    backgroundColor: tokens.colorAccentSoft,
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
  },
  scrollRoot: {
    minHeight: 0,
    flex: 1,
    display: "flex",
    flexDirection: "column",
  },
  scrollViewport: { height: "100%", overscrollBehavior: "contain" },
  scrollContent: {
    display: "grid",
    alignContent: "start",
    gap: "4px",
    padding: "4px 6px 12px",
  },
  scrollbar: {
    display: "flex",
    justifyContent: "center",
    width: "8px",
    padding: "2px",
  },
  thumb: {
    width: "4px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorBorderStrong,
  },
  notice: {
    margin: 0,
    padding: "8px 8px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.45,
  },
  loading: { display: "flex", alignItems: "center", gap: "6px" },
  error: {
    display: "flex",
    alignItems: "flex-start",
    flexWrap: "wrap",
    gap: "4px 8px",
    color: tokens.colorDanger,
  },
  messageText: { minWidth: 0, flex: 1 },
  dismiss: {
    marginBlock: "-1px",
    color: tokens.colorDanger,
  },
  inlineAction: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    padding: 0,
    borderWidth: 0,
    borderStyle: "none",
    backgroundColor: "transparent",
    color: {
      default: tokens.colorMuted,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: tokens.fontSizeSm,
    fontWeight: 560,
  },
  statusBar: {
    flexShrink: 0,
    padding: "6px 10px",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorSubrailBorder,
    color: tokens.colorMuted,
    fontSize: "10.5px",
    letterSpacing: "0.02em",
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  dialogActions: {
    display: "flex",
    justifyContent: "flex-end",
    gap: "8px",
  },
  selectionBar: {
    flexShrink: 0,
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
    padding: "6px 8px",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorSubrailBorder,
  },
  moveList: {
    display: "grid",
    gap: "2px",
    maxHeight: "50vh",
    overflowY: "auto",
    marginBottom: "12px",
  },
  moveOption: { justifyContent: "flex-start" },
});
