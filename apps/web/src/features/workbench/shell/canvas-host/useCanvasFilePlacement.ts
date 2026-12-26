"use client";

import {
  PYTHON_OPERATOR,
  type AddPythonInput,
} from "../../authoring/python-editor/python-input";
import * as React from "react";
import type { useSWRConfig } from "swr";

import {
  libraryFoldersApi,
  saveUploadedArtifactToLibrary,
  type NodeRegistry,
  type PlacedLibraryItem,
} from "@/lib/api";
import { uploadFile } from "@/lib/api/uploads";
import { t } from "@/lib/i18n";

import {
  artifactTypeFor,
  artifactCardContract,
  cardArtifactRefs,
  isGeoMapArtifact,
  isTableArtifact,
} from "../../artifacts/artifact-card";
import {
  artifactDropCommands,
  pythonOriginInput,
  artifactDropPayload,
  artifactDropTargetFromRow,
  isArtifactDrop,
  readArtifactDrop,
  readArtifactDropFolder,
  readArtifactDropGroups,
  type ArtifactDropPayload,
  type ArtifactDropTarget,
} from "../../artifacts/artifact-drop";
import {
  artifactDropRowAt,
  artifactDropTargetFitsNode,
  canvasAtPoint,
} from "../../artifacts/artifact-drop-hit-test";
import { libraryDragKind } from "../../artifacts/side-panel/library-drag";
import { findInputPort } from "../../authoring/config-input-ports";
import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import {
  workflowNodeIsSupported,
  type WorkflowEdge,
  type XYPosition,
} from "../../authoring/types";
import type { useWorkbenchAuthoringReducer } from "../../authoring/useWorkbenchAuthoringReducer";
import { CELL_SIZE, type WorldPoint } from "../../cell-canvas/cell-model";
import type { WorkflowNode } from "../../execution/execution-plan";
import {
  mayPlaceOnInitiatingCanvas,
  type CanvasPlacementTarget,
} from "../initiatingGraphPlacement";
import {
  addFilesPlacement,
  entriesFolderName,
  needsAddFilesDialog,
  resolveAddFilesFolder,
  type AddFilesEntry,
  type AddFilesFolder,
  type AddFilesLayout,
} from "../dialogs/add-files-reducer";
import { readDroppedFiles, type FileSource } from "../dialogs/dropped-files";
import type { PendingFolderDropState } from "../session/shell-ui-reducer";
import {
  artifactCardDropPositions,
  type useArtifactCardCommands,
} from "../workbench-artifact-cards";
import { fitObstacles } from "./fit-obstacles";
import { obstaclesInGraph } from "./graph-placement";
import {
  artifactFootprint,
  shiftOntoFreeCells,
  visibleCentre,
} from "./placement";
import type { CanvasScene } from "./useCanvasScene";

type MutateCache = ReturnType<typeof useSWRConfig>["mutate"];
type ApplyAuthoringCommands = ReturnType<
  typeof useWorkbenchAuthoringReducer
>["applyAuthoringCommands"];
type AddArtifactCards = ReturnType<
  typeof useArtifactCardCommands
>["addArtifactCards"];

/** Files that ask how to be added: the Add files dialog's request. */
export interface CanvasAddFilesRequest {
  readonly entries: readonly AddFilesEntry[];
  readonly folderName: string | null;
  readonly point: XYPosition | null;
}

/** Everything the file-placement owner reads from the controller's state. */
export type UseCanvasFilePlacementInput = {
  addPythonInput?: AddPythonInput;
  workspaceId: string;
  /** Names the Library folder uploads are filed in. */
  projectName: string;
  /** Open the Add files dialog for several files or a folder. */
  requestAddFiles: (request: CanvasAddFilesRequest) => void;
  registry: NodeRegistry | undefined;
  mutateCache: MutateCache;
  localAuthoringEnabled: boolean;
  localAuthoringEnabledRef: React.RefObject<boolean>;
  canvasTargetRef: React.RefObject<CanvasPlacementTarget | null>;
  canEditProject: boolean;
  setRunError: React.Dispatch<React.SetStateAction<string | null>>;
  setCanvasUpload: (status: string | null) => void;
  applyAuthoringCommands: ApplyAuthoringCommands;
  nodesRef: React.RefObject<WorkflowNode[]>;
  edgesRef: React.RefObject<WorkflowEdge[]>;
  authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  /** The canvas's cards, for free-cell placement; null before there is a scene. */
  cellScene: CanvasScene["cellScene"];
  /** The Graph whose frame is under a point, or null outside every frame. */
  graphAtPoint: (point: XYPosition) => string | null;
  /** Places one card per group in one commit. */
  addArtifactCards: AddArtifactCards;
  canvasSectionRef: React.RefObject<HTMLElement | null>;
  screenToCanvasPoint: (point: XYPosition) => WorldPoint | undefined;
  pendingFolderDrop: PendingFolderDropState | null;
  setPendingFolderDrop: (drop: PendingFolderDropState | null) => void;
  /** One upload started or settled: holds the draft autosave while in flight. */
  onUploadActiveChange?: (uploadId: string, active: boolean) => void;
};

/**
 * Getting files and artifacts onto the canvas: Library drops (one card per
 * group, folder dialogs aside), operating-system uploads through the Library,
 * input-row drops with the reason an input refuses a type, and the document
 * `dragover`/`drop` listeners that route a drag to whichever of those owns the
 * point under the pointer.
 */
export function useCanvasFilePlacement({
  addPythonInput,
  workspaceId,
  projectName,
  requestAddFiles,
  registry,
  mutateCache,
  localAuthoringEnabled,
  localAuthoringEnabledRef,
  canvasTargetRef,
  canEditProject,
  setRunError,
  setCanvasUpload,
  applyAuthoringCommands,
  nodesRef,
  edgesRef,
  authoredDocumentRef,
  cellScene,
  graphAtPoint,
  addArtifactCards,
  canvasSectionRef,
  screenToCanvasPoint,
  pendingFolderDrop,
  setPendingFolderDrop,
  onUploadActiveChange,
}: UseCanvasFilePlacementInput) {
  const onUploadActiveChangeRef = React.useRef(onUploadActiveChange);
  React.useLayoutEffect(() => {
    onUploadActiveChangeRef.current = onUploadActiveChange;
  });
  const uploadCountRef = React.useRef(0);
  const activeUploadsRef = React.useRef(new Set<string>());
  // Always release the upload holds on unmount, even mid-flight.
  React.useEffect(() => {
    const activeUploads = activeUploadsRef.current;
    return () => {
      for (const uploadId of activeUploads) {
        onUploadActiveChangeRef.current?.(uploadId, false);
      }
      activeUploads.clear();
    };
  }, []);

  /**
   * A single file follows the pointer. A row is wider than its drag image,
   * so nudge the entire row together if a neighbor would be covered.
   */
  const placeArtifactGroups = React.useCallback(
    (
      groups: readonly ArtifactDropPayload[],
      point: XYPosition,
      onFreeCells = false,
    ) => {
      const sizes = groups.map(({ value }) => {
        const kind = artifactTypeFor(
          value,
          registry?.artifact_types ?? [],
        )?.preview_kind;
        const footprint = artifactFootprint(
          kind ??
            (isTableArtifact(value)
              ? "table"
              : isGeoMapArtifact(value)
                ? "map"
                : "file"),
        );
        return {
          artifactCount: cardArtifactRefs(value).length,
          width: footprint.widthCells * CELL_SIZE,
          height: footprint.heightCells * CELL_SIZE,
        };
      });
      const graphId = graphAtPoint(point);
      const dropped = artifactCardDropPositions(point, sizes);
      const positions =
        onFreeCells || groups.length > 1
          ? shiftOntoFreeCells(
              dropped.map((position, index) => ({
                ...position,
                ...sizes[index]!,
              })),
              obstaclesInGraph(cellScene?.graph.cards ?? [], graphId),
            )
          : dropped;
      addArtifactCards(
        groups.map((group, index) => ({
          value: group.value,
          position: positions[index] ?? point,
          graphId,
        })),
      );
    },
    [addArtifactCards, cellScene, graphAtPoint, registry?.artifact_types],
  );

  /** The middle of the part of the canvas a person can see, in world space. */
  const visibleCanvasPoint = React.useCallback((): XYPosition => {
    const box = canvasSectionRef.current?.getBoundingClientRect();
    const screen =
      box && box.width > 0
        ? visibleCentre(
            {
              left: box.left,
              top: box.top,
              right: box.right,
              bottom: box.bottom,
            },
            fitObstacles(),
          )
        : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    return screenToCanvasPoint(screen) ?? { x: 600, y: 280 };
  }, [canvasSectionRef, screenToCanvasPoint]);

  /**
   * Upload files through the Library (§9.3), file them in a Library folder
   * (the Project's by default, created when missing), then lay them on the
   * canvas as one drop, at `point` or the visible centre, selected.
   */
  const uploadFilesOntoCanvas = React.useCallback(
    async (
      files: readonly File[],
      point?: XYPosition | null,
      options?: {
        readonly layout?: AddFilesLayout;
        readonly folder?: AddFilesFolder;
      },
    ) => {
      if (files.length === 0 || !localAuthoringEnabledRef.current) return;
      const initiating = canvasTargetRef.current;
      const items: PlacedLibraryItem[] = [];
      const failed: string[] = [];
      let reason = "";
      uploadCountRef.current += 1;
      const uploadId = `canvas-upload-${uploadCountRef.current}`;
      activeUploadsRef.current.add(uploadId);
      onUploadActiveChangeRef.current?.(uploadId, true);
      try {
        for (const [index, file] of files.entries()) {
          setCanvasUpload(
            t("upload.progress", { done: index + 1, count: files.length }),
          );
          try {
            const uploaded = await uploadFile(workspaceId, file);
            if (!uploaded.artifact_id) {
              throw new Error(
                `Upload of ${file.name} completed without an artifact.`,
              );
            }
            const item = await saveUploadedArtifactToLibrary(workspaceId, {
              artifact_id: uploaded.artifact_id,
              original_filename: uploaded.filename || file.name,
            });
            items.push({ ...item, folder_id: null });
          } catch (error) {
            failed.push(file.name);
            if (!reason)
              reason = error instanceof Error ? error.message : "failed";
          }
        }
        const folder = options?.folder ?? {
          kind: "named" as const,
          name: projectName,
        };
        if (items.length > 0) {
          try {
            const tree = await libraryFoldersApi.listTree(workspaceId);
            const target = resolveAddFilesFolder(folder, tree.folders);
            const folderId =
              target?.kind === "id"
                ? target.id
                : target?.kind === "create"
                  ? (
                      await libraryFoldersApi.createFolder({
                        workspaceId,
                        name: target.name,
                        parentId: null,
                      })
                    ).folder_id
                  : null;
            if (folderId) {
              await libraryFoldersApi.moveItems({
                workspaceId,
                artifactIds: items.map((item) => item.artifact.artifact_id),
                folderId,
              });
            }
          } catch {
            // Filing is a convenience: the files are in the Library already.
          }
          void mutateCache(["library-tree", workspaceId]);
        }
      } finally {
        if (
          items.length &&
          mayPlaceOnInitiatingCanvas({
            authoringEnabled: localAuthoringEnabledRef.current,
            active: canvasTargetRef.current,
            initiating,
          })
        ) {
          placeArtifactGroups(
            addFilesPlacement(options?.layout ?? "perKind", items).map(
              artifactDropPayload,
            ),
            point ?? visibleCanvasPoint(),
            !point,
          );
        }
        // Released once the cards are placed, so a save that waited for this
        // upload includes them.
        if (activeUploadsRef.current.delete(uploadId)) {
          onUploadActiveChangeRef.current?.(uploadId, false);
        }
        setCanvasUpload(null);
        if (failed.length > 0) {
          setRunError(
            failed
              .map((file) => t("upload.failed", { file, reason }))
              .join(" "),
          );
        }
      }
    },
    [
      canvasTargetRef,
      localAuthoringEnabledRef,
      mutateCache,
      placeArtifactGroups,
      projectName,
      setCanvasUpload,
      setRunError,
      visibleCanvasPoint,
      workspaceId,
    ],
  );

  /**
   * Files from the operating system: one goes straight on the canvas, several
   * or a folder ask how first (the Add files dialog).
   */
  const addFilesFrom = React.useCallback(
    (source: FileSource, point?: XYPosition | null) => {
      if (needsAddFilesDialog(source.entries, source.fromFolder)) {
        requestAddFiles({
          entries: source.entries,
          folderName: source.fromFolder
            ? entriesFolderName(source.entries)
            : null,
          point: point ?? null,
        });
        return;
      }
      void uploadFilesOntoCanvas(
        source.entries.map((entry) => entry.file),
        point,
      );
    },
    [requestAddFiles, uploadFilesOntoCanvas],
  );

  /**
   * Drop the carried artifacts on empty canvas: one card per group they form.
   *
   * A Library drag of several artifacts arrives as one group per artifact type,
   * so a same-type selection lands as one sequence card and a mixed selection as
   * several cards laid side by side. A drop that asks for more than one card and
   * lands on empty canvas is still one drop: one commit places all of them. A
   * whole folder holding several types is the exception: it asks first, because
   * the user dragged one thing and may want only one of its groups.
   */
  const dropArtifactOnCanvas = React.useCallback(
    (event: DragEvent | React.DragEvent<HTMLElement>) => {
      if (!event.dataTransfer || !canvasAtPoint(event.clientX, event.clientY)) {
        return;
      }
      const groups = readArtifactDropGroups(event.dataTransfer);
      if (groups.length === 0) return;
      event.preventDefault();
      const point = screenToCanvasPoint({
        x: event.clientX,
        y: event.clientY,
      }) ?? { x: 0, y: 0 };
      const folder = readArtifactDropFolder(event.dataTransfer);
      if (folder && groups.length > 1) {
        setPendingFolderDrop({
          drop: { folderName: folder.name, groups, canPlaceAll: true },
          destination: { kind: "canvas", point },
        });
        return;
      }
      placeArtifactGroups(groups, point);
    },
    [screenToCanvasPoint, placeArtifactGroups, setPendingFolderDrop],
  );

  /**
   * The card owns the order its artifacts are passed in, and an origin carries
   * what it was handed, so a reorder rewrites the origin beside the card.
   */
  const dragOverArtifactDrop = React.useCallback(
    (event: DragEvent | React.DragEvent<HTMLElement>) => {
      if (!event.dataTransfer) return;
      if (libraryDragKind(event.dataTransfer) === "upload") {
        if (
          canEditProject &&
          localAuthoringEnabled &&
          canvasAtPoint(event.clientX, event.clientY)
        ) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }
        return;
      }
      if (!isArtifactDrop(event.dataTransfer)) return;
      if (artifactDropRowAt(event.clientX, event.clientY)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        return;
      }
      if (!canvasAtPoint(event.clientX, event.clientY)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    [canEditProject, localAuthoringEnabled],
  );

  /** Put one artifact value on an input row, or say why the input refuses it. */
  const placeArtifactOnInput = React.useCallback(
    (payload: ArtifactDropPayload, target: ArtifactDropTarget) => {
      // Read the graph at drop time: a drag captures its state when it starts,
      // so acting on that snapshot would miss an earlier drop.
      const node = nodesRef.current.find(
        (candidate) => candidate.id === target.nodeId,
      );
      if (!node || !workflowNodeIsSupported(node.data)) return;
      if (target.addPythonInput) {
        if (
          node.data.spec.operator_id !== PYTHON_OPERATOR ||
          !canEditProject ||
          !localAuthoringEnabledRef.current
        )
          return;
        const input = pythonOriginInput(payload);
        if (!input) setRunError("Python does not support this artifact type.");
        else if (!addPythonInput)
          setRunError(
            "Save the Project and wait for it to sync before adding a Python input.",
          );
        else addPythonInput(node.id, input);
        return;
      }
      const port = findInputPort(node.data.spec, target.portName);
      if (!port || !artifactDropTargetFitsNode(target, node.data, port)) return;
      const commands = artifactDropCommands(
        payload,
        target,
        port,
        node.data.artifactTypeBindings,
        {
          targetSpec: node.data.spec,
          edges: edgesRef.current,
          origins: authoredDocumentRef.current.origins,
          conversions: registry?.artifact_conversions ?? [],
        },
      );
      if (commands?.length) {
        applyAuthoringCommands(commands);
        return;
      }
      setRunError(
        `That input will not take ${artifactCardContract(payload.value, registry?.artifact_types ?? null)}: the port refuses the type, or two conversions tie.`,
      );
    },
    [
      addPythonInput,
      canEditProject,
      localAuthoringEnabledRef,
      applyAuthoringCommands,
      authoredDocumentRef,
      edgesRef,
      nodesRef,
      registry?.artifact_conversions,
      registry?.artifact_types,
      setRunError,
    ],
  );

  const dropArtifact = React.useCallback(
    (event: DragEvent | React.DragEvent<HTMLElement>) => {
      // Something above the canvas, such as a dialog, already took this drop.
      if (event.defaultPrevented) return;
      if (!event.dataTransfer) return;
      if (libraryDragKind(event.dataTransfer) === "upload") {
        if (
          !canEditProject ||
          !localAuthoringEnabled ||
          !canvasAtPoint(event.clientX, event.clientY)
        )
          return;
        const point = screenToCanvasPoint({
          x: event.clientX,
          y: event.clientY,
        });
        if (!point) return;
        event.preventDefault();
        void readDroppedFiles(event.dataTransfer).then((source) =>
          addFilesFrom(source, point),
        );
        return;
      }
      if (!isArtifactDrop(event.dataTransfer)) return;
      const row = artifactDropRowAt(event.clientX, event.clientY);
      if (!row) {
        dropArtifactOnCanvas(event);
        return;
      }
      event.preventDefault();
      const groups = readArtifactDropGroups(event.dataTransfer);
      const target = artifactDropTargetFromRow(row);
      // One input row takes one artifact value. A whole folder of several types
      // asks which group to place; any other drag of several types has no
      // honest reading here — filling the row with the first group and silently
      // dropping the rest would lose what the user picked up — so it is refused
      // and said.
      if (groups.length > 1) {
        const folder = readArtifactDropFolder(event.dataTransfer);
        if (folder && target) {
          setPendingFolderDrop({
            drop: { folderName: folder.name, groups, canPlaceAll: false },
            destination: { kind: "input", target },
          });
          return;
        }
        setRunError(
          `Drop one artifact type at a time onto an input: this drag carries ${groups.length} kinds of artifact.`,
        );
        return;
      }
      const payload = readArtifactDrop(event.dataTransfer);
      if (!payload || !target) return;
      placeArtifactOnInput(payload, target);
    },
    [
      canEditProject,
      localAuthoringEnabled,
      dropArtifactOnCanvas,
      placeArtifactOnInput,
      screenToCanvasPoint,
      setPendingFolderDrop,
      setRunError,
      addFilesFrom,
    ],
  );

  const placeFolderDropGroups = React.useCallback(
    (groups: readonly ArtifactDropPayload[]) => {
      const pending = pendingFolderDrop;
      setPendingFolderDrop(null);
      if (!pending) return;
      if (pending.destination.kind === "canvas") {
        placeArtifactGroups(groups, pending.destination.point);
        return;
      }
      if (groups.length === 1) {
        const [only] = groups;
        if (only) placeArtifactOnInput(only, pending.destination.target);
      }
    },
    [
      pendingFolderDrop,
      placeArtifactGroups,
      placeArtifactOnInput,
      setPendingFolderDrop,
    ],
  );

  React.useEffect(() => {
    const onDragOver = (event: DragEvent) => dragOverArtifactDrop(event);
    const onDrop = (event: DragEvent) => dropArtifact(event);
    document.addEventListener("dragover", onDragOver);
    document.addEventListener("drop", onDrop);
    return () => {
      document.removeEventListener("dragover", onDragOver);
      document.removeEventListener("drop", onDrop);
    };
  }, [dragOverArtifactDrop, dropArtifact]);

  return {
    placeArtifactGroups,
    visibleCanvasPoint,
    uploadFilesOntoCanvas,
    addFilesFrom,
    dropArtifactOnCanvas,
    dragOverArtifactDrop,
    placeArtifactOnInput,
    dropArtifact,
    placeFolderDropGroups,
  };
}

export type CanvasFilePlacement = ReturnType<typeof useCanvasFilePlacement>;
