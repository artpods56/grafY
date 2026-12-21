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
  RotateCw,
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
import { phoneTouch } from "@/components/ui/touch-target";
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
  libraryFileKey,
  libraryFolderBranch,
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
import { ExplorerSearch } from "./ExplorerSearch";
import { LibraryArtifactTile } from "./LibraryArtifactTile";
import { LibraryTree, type LibraryTreeActions } from "./LibraryTree";
import { DelayedSpinner } from "@/components/ui/pending";
import { panelStyles } from "./panel-styles";
import { useCollapsedFolderKeys } from "./library-folder-state";

type DeleteRefusal = { artifactId: string; name: string; detail: string };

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
   * Inside the Files panel, folder and upload actions sit beside search.
   * The list's context menu also offers them.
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
  const [selecting, setSelecting] = React.useState(false);
  const [picked, setPicked] = React.useState<LibrarySelection>(
    emptyLibrarySelection,
  );
  const [rename, setRename] =
    React.useState<LibraryTreeActions["rename"]>(null);
  const [creatingFolder, setCreatingFolder] = React.useState(false);
  const nameNewFolder = React.useRef(false);
  const [moveTarget, setMoveTarget] = React.useState<
    (Exclude<LibraryDrop, { kind: "upload" }> & { name: string | null }) | null
  >(null);
  const [moving, setMoving] = React.useState(false);
  const [moved, setMoved] = React.useState("");
  const excludedFolders = React.useMemo(
    () =>
      moveTarget?.kind === "folder"
        ? libraryFolderBranch(folders, moveTarget.folderId)
        : NO_KEYS,
    [folders, moveTarget],
  );
  const regionRef = React.useRef<HTMLDivElement>(null);
  const focusKeys = React.useRef<string[]>([]);

  function rememberRow(key: string) {
    const keys = Array.from(
      regionRef.current?.querySelectorAll<HTMLElement>("[data-tree-key]") ?? [],
      (row) => row.dataset.treeKey!,
    );
    const index = keys.indexOf(key);
    focusKeys.current =
      index < 0
        ? keys
        : [...keys.slice(index), ...keys.slice(0, index).reverse()];
  }

  function restoreRow() {
    const region = regionRef.current;
    if (!region) return false;
    const rows = new Map(
      Array.from(
        region.querySelectorAll<HTMLElement>("[data-tree-key]"),
        (row) => [row.dataset.treeKey, row] as const,
      ),
    );
    for (const key of focusKeys.current) {
      const row = rows.get(key);
      if (row) return row;
    }
    return region;
  }

  // One refresh can remove both the folder and its intended neighbor.
  // Resolve the most recent row's fallback against the committed tree.
  const removedFolders = React.useRef(new Set<string>());
  React.useLayoutEffect(() => {
    for (const id of removedFolders.current) {
      if (folders.some((folder) => folder.folder_id === id)) continue;
      removedFolders.current.delete(id);
      if (document.activeElement !== document.body) continue;
      const row = restoreRow();
      if (row) row.focus();
    }
  }, [folders]);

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
  const [message, setMessage] = React.useState<
    string | { summary: string; refused: DeleteRefusal[] } | null
  >(null);
  // Keep the list and the warning tied to exactly the batch being confirmed.
  const [deleteTarget, setDeleteTarget] = React.useState<{
    artifacts: { artifactId: string; name: string; hidden: boolean }[];
    hiddenCount: number;
  } | null>(null);
  const deleteCount = deleteTarget?.artifacts.length ?? 0;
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
    !selecting && selection.ids.length === 1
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
    nameNewFolder.current = false;
    setQuery(next);
    setFilterCollapsed(NO_KEYS);
  }

  /** Runs one change, says why if it was refused, and rereads the tree. */
  async function run<T>(action: () => Promise<T>): Promise<T | undefined> {
    let result: T;
    try {
      result = await action();
      setMessage(null);
    } catch (refusal) {
      setMessage(operationErrorMessage(refusal, folders, items));
      void mutate();
      return;
    }
    await mutate();
    return result;
  }

  async function createFolder(parentId: string | null): Promise<void> {
    if (creatingFolder) return;
    const opener = document.activeElement;
    setCreatingFolder(true);
    nameNewFolder.current = rename === null;
    try {
      const folder = await run(() =>
        libraryFoldersApi.createFolder({
          workspaceId,
          name: uniqueLibraryFolderName(folders, parentId),
          parentId,
        }),
      );
      // Search or another rename can take over during creation or the reread.
      if (!folder || !nameNewFolder.current) return;
      const active = document.activeElement;
      if (
        active !== opener &&
        active?.matches("input, textarea, [contenteditable]")
      )
        return;
      changeQuery("");
      setTypeFilter("all");
      if (parentId !== null) {
        setSavedCollapsed(libraryFolderKey(parentId), false);
      }
      setRename({
        key: libraryFolderKey(folder.folder_id),
        draft: folder.name,
        phase: "editing",
      });
    } finally {
      setCreatingFolder(false);
    }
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

  async function move(
    target: Exclude<LibraryDrop, { kind: "upload" }>,
    folderId: string | null,
    destination?: string,
  ) {
    await run(async () => {
      if (target.kind === "folder") {
        await libraryFoldersApi.moveFolder({
          workspaceId,
          folderId: target.folderId,
          parentId: folderId,
        });
      } else {
        await libraryFoldersApi.moveItems({
          workspaceId,
          artifactIds: target.artifactIds,
          folderId,
        });
      }
      if (destination) {
        setMoved(t("files.move.done", { destination }));
        let parent = folderId;
        const seen = new Set<string>();
        while (parent && !seen.has(parent)) {
          seen.add(parent);
          actions.setFolderOpen(libraryFolderKey(parent), true);
          parent =
            folders.find((folder) => folder.folder_id === parent)?.parent_id ??
            null;
        }
      }
    });
  }

  function drop(dropped: LibraryDrop, folderId: string | null): void {
    if (dropped.kind === "upload") void uploadFiles(dropped.files, folderId);
    else void move(dropped, folderId);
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

  function selectVisible() {
    if (!visibleArtifactIds.length) return;
    setPicked({
      ids: visibleArtifactIds,
      anchor: visibleArtifactIds[0] ?? null,
    });
  }

  const actions: LibraryTreeActions = {
    selecting,
    selectVisible,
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
      if (artifactId === null) {
        setSelecting(false);
        setPicked(emptyLibrarySelection);
        return;
      }
      setPicked(
        applyLibrarySelection({
          selection,
          artifactId,
          gesture: selecting && gesture === "plain" ? "toggle" : gesture,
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
    creatingFolder,
    rename,
    startRename(row) {
      if (!canEdit || rename?.phase === "pending") return;
      nameNewFolder.current = false;
      const draft = row.kind === "folder" ? row.name : displayName(row.item);
      setRename({ key: row.key, draft, phase: "editing" });
    },
    editName(draft) {
      if (rename && rename.phase !== "pending")
        setRename({ key: rename.key, draft, phase: "editing" });
    },
    async finishRename(row, name) {
      if (!rename || rename.key !== row.key || rename.phase === "pending")
        return false;
      if (name === null) {
        setRename(null);
        return true;
      }
      const pending = {
        key: row.key,
        draft: rename.draft,
        phase: "pending" as const,
      };
      setRename(pending);
      try {
        if (row.kind === "folder") {
          await libraryFoldersApi.renameFolder({
            workspaceId,
            folderId: row.id,
            name,
          });
        } else {
          await renameLibraryArtifact(
            workspaceId,
            row.item.artifact.artifact_id,
            name,
          );
        }
      } catch (refusal) {
        const error = operationErrorMessage(refusal, folders, items);
        setRename((current) =>
          current === pending
            ? { ...pending, phase: "refused", error }
            : current,
        );
        void mutate();
        return false;
      }
      setRename((current) => (current === pending ? null : current));
      void mutate((tree) => {
        if (!tree) return tree;
        if (row.kind === "folder") {
          return {
            ...tree,
            folders: tree.folders.map((folder) =>
              folder.folder_id === row.id ? { ...folder, name } : folder,
            ),
          };
        }
        const id = row.item.artifact.artifact_id;
        return {
          ...tree,
          items: tree.items.map((item) =>
            item.artifact.artifact_id === id ? { ...item, name } : item,
          ),
        };
      });
      return true;
    },
    createSubfolder: (parentId) => void createFolder(parentId),
    requestMoveFolder(folderId, name) {
      rememberRow(libraryFolderKey(folderId));
      setMoveTarget({ kind: "folder", folderId, name });
    },
    deleteFolder(folderId) {
      rememberRow(libraryFolderKey(folderId));
      void run(async () => {
        await libraryFoldersApi.deleteFolder({ workspaceId, folderId });
        removedFolders.current.add(folderId);
      });
    },
    requestDeleteArtifact: (artifactId) => {
      const visible = new Set(visibleArtifactIds);
      const artifacts = itemsFor(targetIds(artifactId)).map((item) => ({
        artifactId: item.artifact.artifact_id,
        name: displayName(item),
        hidden: !visible.has(item.artifact.artifact_id),
      }));
      if (!artifacts.length) return;
      rememberRow(libraryFileKey(artifactId));
      setDeleteTarget({
        artifacts,
        hiddenCount: artifacts.filter((item) => item.hidden).length,
      });
    },
    drop,
    setDropTarget,
    requestMoveArtifact: (artifactId) => {
      const artifactIds = targetIds(artifactId);
      const only = artifactIds.length === 1 ? itemsById.get(artifactId) : null;
      rememberRow(libraryFileKey(artifactId));
      setMoveTarget({
        kind: "artifact",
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
    const { artifacts } = deleteTarget;
    setDeleting(true);
    const deleted: string[] = [];
    const refused: DeleteRefusal[] = [];
    for (const { artifactId, name } of artifacts) {
      try {
        await deleteLibraryArtifact(workspaceId, artifactId);
        deleted.push(artifactId);
      } catch (refusal) {
        refused.push({
          artifactId,
          name,
          detail: operationErrorMessage(refusal, folders, items),
        });
      }
    }
    const removed = new Set(deleted.map(libraryFileKey));
    focusKeys.current = [
      ...refused.map((item) => libraryFileKey(item.artifactId)),
      ...focusKeys.current.filter((key) => !removed.has(key)),
    ];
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
    const [only] = refused;
    if (artifacts.length === 1 && only) {
      setMessage(only.detail);
      return;
    }
    const summary = libraryBulkDeleteSummary(deleted.length, refused.length);
    setMessage(summary ? { summary, refused } : null);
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
        disabled={creatingFolder}
        size="sm"
        xstyle={[panelStyles.iconButton, phoneTouch.square]}
        onClick={() => void createFolder(null)}
      >
        <FolderPlus size={14} />
      </IconButton>
      <IconButton
        label="Upload files to the Library"
        size="sm"
        xstyle={[panelStyles.iconButton, phoneTouch.square]}
        disabled={upload !== null}
        aria-busy={upload !== null}
        onClick={() => fileInputRef.current?.click()}
      >
        <DelayedSpinner
          pending={upload !== null}
          size={14}
          idle={<Upload size={14} />}
        />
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

  const hiddenCount = React.useMemo(() => {
    if (!selection.ids.length) return 0;
    const visible = new Set(visibleArtifactIds);
    return selection.ids.filter((id) => !visible.has(id)).length;
  }, [selection.ids, visibleArtifactIds]);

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
      ref={regionRef}
      tabIndex={-1}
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
        <ScrollArea.Viewport
          data-library-viewport=""
          {...stylex.props(s.scrollViewport)}
        >
          <ScrollArea.Content {...stylex.props(s.scrollContent)}>
            {loading ? (
              <span role="status" {...stylex.props(s.notice, s.loading)}>
                <DelayedSpinner pending />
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
            {emptyLibrary ? (
              <p {...stylex.props(s.notice)}>
                {t("files.library.empty")}
                {canEdit ? ` ${t("files.library.emptyHint")}` : null}
              </p>
            ) : null}
            {data && filtering && tree.length === 0 && !emptyLibrary ? (
              <p {...stylex.props(s.notice)}>
                {query.trim() !== ""
                  ? `Nothing in the Library matches “${query.trim()}”.`
                  : "No files in this category."}{" "}
                <Button
                  variant="plain"
                  size="text"
                  xstyle={phoneTouch.on}
                  onClick={() => {
                    changeQuery("");
                    setTypeFilter("all");
                  }}
                >
                  {t("files.filter.reset")}
                </Button>
              </p>
            ) : null}
            <LibraryTree
              nodes={tree}
              workspaceId={workspaceId}
              canEdit={canEdit}
              collapsed={collapsed}
              filtering={filtering}
              selection={selection}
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
      {rename?.phase === "refused" && rename.error ? (
        <p role="alert" {...stylex.props(s.notice, s.error)}>
          <span {...stylex.props(s.messageText)}>{rename.error}</span>
          <IconButton
            label="Dismiss"
            size="xs"
            xstyle={[panelStyles.iconButton, s.dismiss]}
            onClick={() => setRename({ ...rename, error: null })}
          >
            <X size={12} />
          </IconButton>
        </p>
      ) : null}
      {message ? (
        <div role="alert" {...stylex.props(s.notice, s.error)}>
          <div {...stylex.props(s.messageText)}>
            {typeof message === "string" ? (
              message
            ) : (
              <>
                {message.summary}
                <details>
                  <summary>{t("files.library.delete.details")}</summary>
                  <ul {...stylex.props(s.deleteList)}>
                    {message.refused.map(({ artifactId, name, detail }) => (
                      <li key={artifactId}>
                        <strong>{name}</strong> {detail}
                      </li>
                    ))}
                  </ul>
                </details>
              </>
            )}
          </div>
          <IconButton
            label="Dismiss"
            size="xs"
            xstyle={[panelStyles.iconButton, s.dismiss]}
            onClick={() => setMessage(null)}
          >
            <X size={12} />
          </IconButton>
        </div>
      ) : null}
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

      <ExplorerSearch
        value={query}
        onChange={changeQuery}
        label={t("files.library.filter")}
        placeholder={t("files.library.placeholder")}
        clearLabel={t("files.library.clear")}
      >
        <IconButton
          label={
            sort === "name"
              ? "Sort artifacts by newest"
              : "Sort artifacts by name"
          }
          size="sm"
          xstyle={[panelStyles.iconButton, phoneTouch.square]}
          onClick={() => setSort(sort === "name" ? "recent" : "name")}
        >
          {sort === "name" ? <ArrowDownAZ size={15} /> : <Clock size={15} />}
        </IconButton>
        {embedded ? libraryActions : null}
      </ExplorerSearch>

      {availableCategories.length >= 2 ? (
        <div
          role="group"
          aria-label="Filter by file type"
          {...stylex.props(s.categories)}
        >
          {[
            { value: "all" as const, label: t("files.filter.all") },
            ...availableCategories,
          ].map((option) => (
            <Button
              key={option.value}
              variant="ghost"
              size="xs"
              aria-pressed={activeCategory === option.value}
              onClick={() => {
                setFilterCollapsed(NO_KEYS);
                setTypeFilter(option.value);
              }}
              xstyle={[
                s.category,
                activeCategory === option.value && s.activeCategory,
                phoneTouch.on,
              ]}
            >
              {option.label}
            </Button>
          ))}
        </div>
      ) : null}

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
            // Keep the list context menu alongside the toolbar for pointer users.
            <ContextMenu.Root>
              <ContextMenu.Trigger {...stylex.props(s.contextArea)}>
                {dropRegion}
              </ContextMenu.Trigger>
              <MenuContent>
                <MenuItem
                  icon={<FolderPlus size={13} />}
                  disabled={creatingFolder}
                  onClick={() => void createFolder(null)}
                >
                  New folder
                </MenuItem>
                <MenuItem
                  icon={<Upload size={13} />}
                  disabled={upload !== null}
                  aria-busy={upload !== null}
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
              variant="ghost"
              size="sm"
              xstyle={phoneTouch.on}
              onClick={() => onUseInStep(selectedItems)}
            >
              {t("files.action.useInStep")}
            </Button>
          ) : null}
          {onPlace ? (
            <Button
              variant="ghost"
              size="sm"
              xstyle={phoneTouch.on}
              onClick={() => onPlace(selectedItems)}
            >
              <SquarePlus size={12} aria-hidden="true" />
              {t("files.action.place")}
            </Button>
          ) : null}
        </div>
      ) : null}

      <footer {...stylex.props(s.statusBar)}>
        <span
          role="status"
          {...stylex.props(s.summary, hiddenCount > 0 && s.withHidden)}
        >
          {[
            selecting
              ? t("files.selected", { count: selection.ids.length })
              : librarySelectionSummary(selection),
            hiddenCount > 0
              ? t("files.library.hidden", { count: hiddenCount })
              : null,
            upload
              ? `Uploading ${Math.min(upload.done + 1, upload.total)} of ${upload.total}…`
              : selecting
                ? null
                : filtering
                  ? `${shownCount} of ${plural(items.length, "artifact")}`
                  : `${plural(items.length, "artifact")} · ${plural(folders.length, "folder")}`,
          ]
            .filter((part): part is string => part !== null)
            .join(" · ")}
        </span>
        {selecting ? (
          <Button
            size="xs"
            variant="ghost"
            xstyle={phoneTouch.on}
            disabled={!visibleArtifactIds.length}
            onClick={selectVisible}
          >
            {t("files.library.selectVisible")}
          </Button>
        ) : null}
        {selection.ids.length > 1 || (selecting && selection.ids.length > 0) ? (
          <IconButton
            label={t("files.library.clearSelection")}
            size="xs"
            xstyle={phoneTouch.square}
            onClick={() => setPicked(emptyLibrarySelection)}
          >
            <X size={12} />
          </IconButton>
        ) : null}
        {items.length > 1 || selecting ? (
          <Button
            size="xs"
            variant="ghost"
            xstyle={phoneTouch.on}
            onClick={() => setSelecting(!selecting)}
          >
            {selecting ? t("files.library.done") : t("files.action.select")}
          </Button>
        ) : null}
      </footer>

      <span role="status" {...stylex.props(s.announcement)}>
        {moved}
      </span>
      <Dialog
        open={moveTarget !== null}
        onOpenChange={(open) => {
          if (!open && !moving) setMoveTarget(null);
        }}
      >
        <DialogContent size="compact" finalFocus={restoreRow}>
          <DialogHeader>
            <DialogTitle>
              {t("files.move.title", {
                count:
                  moveTarget?.kind === "folder"
                    ? 1
                    : (moveTarget?.artifactIds.length ?? 0),
                file: moveTarget?.name ?? "",
              })}
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div role="list" {...stylex.props(s.moveList)}>
              {[
                { id: null, label: t("files.move.root") },
                ...folders
                  .filter((folder) => !excludedFolders.has(folder.folder_id))
                  .map((folder) => ({
                    id: folder.folder_id,
                    label: libraryFolderPath(folders, folder.folder_id).join(
                      " / ",
                    ),
                  }))
                  .sort((a, b) => a.label.localeCompare(b.label)),
              ].map((option) => (
                <div role="listitem" key={option.id ?? "root"}>
                  <Button
                    disabled={moving}
                    variant="ghost"
                    size="sm"
                    xstyle={s.moveOption}
                    onClick={() => {
                      if (!moveTarget || moving) return;
                      setMoving(true);
                      setMoved("");
                      void move(moveTarget, option.id, option.label).finally(
                        () => {
                          setMoving(false);
                          setMoveTarget(null);
                        },
                      );
                    }}
                  >
                    {option.label}
                  </Button>
                </div>
              ))}
            </div>
            <div {...stylex.props(s.dialogActions)}>
              <Button
                variant="secondary"
                size="lg"
                disabled={moving}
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
        <DialogContent size="compact" finalFocus={restoreRow}>
          <DialogHeader>
            <DialogTitle>
              {t("files.library.delete.title", { count: deleteCount })}
            </DialogTitle>
            <DialogDescription>
              {deleteTarget?.hiddenCount
                ? t("files.library.delete.hidden", {
                    count: deleteTarget.hiddenCount,
                  }) + " "
                : null}
              {t("files.library.delete.consequence")}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <ul {...stylex.props(s.deleteList)}>
              {deleteTarget?.artifacts.map(({ artifactId, name, hidden }) => (
                <li key={artifactId}>
                  {hidden
                    ? t("files.library.delete.hiddenName", { name })
                    : name}
                </li>
              ))}
            </ul>
            <div {...stylex.props(s.dialogActions)}>
              <Button
                variant="secondary"
                size="lg"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
              >
                {t("app.dialog.cancel")}
              </Button>
              <Button
                variant="danger"
                size="lg"
                disabled={deleting}
                onClick={() => void confirmDeleteArtifacts()}
              >
                {deleting
                  ? t("files.library.delete.pending")
                  : t("files.library.delete.confirm", { count: deleteCount })}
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
    minWidth: 0,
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
  categories: {
    display: "flex",
    flexShrink: 0,
    flexWrap: "wrap",
    alignItems: "center",
    gap: "2px",
    paddingInline: "6px",
    paddingBottom: tokens.space1,
  },
  category: {
    paddingInline: "6px",
    color: {
      default: tokens.colorMuted,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
  },
  activeCategory: {
    color: tokens.colorTextEmphasis,
    fontWeight: 600,
    borderRadius: 0,
    boxShadow: `inset 0 -1px 0 ${tokens.colorTextEmphasis}`,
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
    gridTemplateColumns: "minmax(0, 1fr)",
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
    overflowWrap: "anywhere",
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
  messageText: { minWidth: 0, flex: 1, overflowWrap: "anywhere" },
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
    display: "flex",
    minHeight: "28px",
    paddingInline: tokens.space3,
    alignItems: "center",
    gap: "2px",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorSubrailBorder,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
  },
  summary: {
    flex: 1,
    minWidth: 0,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  withHidden: {
    whiteSpace: "normal",
    lineHeight: 1.35,
    paddingBlock: tokens.space1,
  },
  deleteList: {
    maxHeight: "24vh",
    overflowY: "auto",
    overflowWrap: "anywhere",
    paddingInlineStart: tokens.space4,
    marginBlock: tokens.space2,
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
    justifyContent: "space-between",
    gap: "2px",
    padding: "4px 6px",
  },
  moveList: {
    display: "grid",
    gap: "2px",
    maxHeight: "50vh",
    overflowY: "auto",
    marginBottom: "12px",
  },
  announcement: {
    position: "absolute",
    width: 1,
    height: 1,
    overflow: "hidden",
    clipPath: "inset(50%)",
  },
  moveOption: { width: "100%", justifyContent: "flex-start" },
});
