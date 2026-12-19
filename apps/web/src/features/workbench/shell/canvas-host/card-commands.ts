"use client";

import * as React from "react";
import type { Toast } from "@base-ui/react/toast";
import type { useSWRConfig } from "swr";

import { saveArtifactToLibrary } from "@/lib/api";
import {
  artifactDownloadUrl,
  artifactInlineContentUrl,
} from "@/lib/api/artifacts";
import { formatDate, t } from "@/lib/i18n";

import { triggerArtifactDownload } from "../../artifacts/artifact-download";
import { cardArtifactRefs } from "../../artifacts/artifact-card";
import { artifactCardConnectionValue } from "../../artifacts/artifact-connections";
import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import type { ArtifactEditorSession } from "../../artifacts/editors/types";
import type { WorkflowNode } from "../../authoring/types";
import type { CellCanvasProps } from "../../cell-canvas/CellCanvas";
import type {
  ArtifactCardSurfaceData,
  CellCardSurfaceData,
} from "../../cell-canvas/cell-contracts";
import type { CellCardModel } from "../../cell-canvas/cell-model";
import { schemaInlineFits } from "../../cell-canvas/cell-card-geometry";
import { isInlineEditableSchemaArtifact } from "../../artifacts/artifact-renderers/inline-schema-edit-session";
import {
  isInlineJsonArtifact,
  isInlineScalarArtifact,
} from "../../artifacts/artifact-renderers/inline-scalar-edit-session";
import { isInlineEditableTextArtifact } from "../../artifacts/artifact-renderers/inline-text-edit-session";
import { isInlineEditableTableArtifact } from "../../artifacts/artifact-renderers/inline-table-edit-session";
import { isInlineEditableTiffRegions } from "./PresenceAwareCellCanvas";

/** The longest name the Library takes. */
const LIBRARY_NAME_MAX = 160;

export type LibraryNameInput = {
  /** The output card being saved. */
  readonly cardId: string;
  readonly surface: Pick<
    ArtifactCardSurfaceData,
    "customTitle" | "filename" | "typeLabel"
  >;
  readonly artifactId: string;
  /** The links feeding output cards, to find the card's step. */
  readonly viewerEdges: ArtifactViewerCanvasState["edges"];
  /** The canvas's cards: the step's title and its output's name. */
  readonly cards: readonly Pick<CellCardModel, "id" | "title" | "ports">[];
  readonly now: Date;
};

/**
 * The name Save to Library gives a card's output, with no prompt.
 *
 * An output card (fed by a step) is named "{step} – {output} – {date}", in
 * the words the canvas shows. A card no step feeds (one written by hand) keeps
 * its file name, else its type and the first characters of its id. Cut to
 * the Library's 160 characters.
 */
export function libraryNameForCard({
  cardId,
  surface,
  artifactId,
  viewerEdges,
  cards,
  now,
}: LibraryNameInput): string {
  const customTitle = surface.customTitle?.trim();
  const link = viewerEdges.find((edge) => edge.target === cardId);
  const step = link ? cards.find((card) => card.id === link.source) : null;
  let name: string;
  if (customTitle) {
    name = customTitle;
  } else if (link && step) {
    const portName = link.data?.sourcePortName ?? "";
    const port = step.ports.find(
      (candidate) =>
        candidate.direction === "output" && candidate.id === portName,
    );
    name = t("library.outputName", {
      step: step.title,
      output: port?.name ?? portName,
      date: formatDate(now),
    });
  } else {
    name =
      surface.filename?.trim() ||
      t("library.cardName", {
        type: surface.typeLabel,
        id: artifactId.slice(0, 8),
      });
  }
  return Array.from(name).slice(0, LIBRARY_NAME_MAX).join("");
}

/**
 * The step output an output card shows, and which item of it the card's
 * artifact is (0 when it cannot tell); null for a card no step feeds.
 */
export function outputCardReviewTarget(
  cardId: string,
  artifactId: string,
  viewerEdges: ArtifactViewerCanvasState["edges"],
  nodes: readonly Pick<WorkflowNode, "id" | "data">[],
): { nodeId: string; port: string; index: number } | null {
  const feed = viewerEdges.find((edge) => edge.target === cardId);
  const port = feed?.data?.sourcePortName;
  if (!feed || !port) return null;
  const run = nodes.find((node) => node.id === feed.source)?.data.run;
  const artifacts =
    run?.outputs?.find((output) => output.port === port)?.artifacts ?? [];
  const index = artifacts.findIndex(
    (artifact) => artifact.artifact_id === artifactId,
  );
  return { nodeId: feed.source, port, index: Math.max(0, index) };
}

/** The one artifact a single-item card shows; null for a sequence or nothing. */
function singleArtifact(
  surface: CellCardSurfaceData | undefined,
): (ArtifactCardSurfaceData & { artifactId: string }) | null {
  if (surface?.kind !== "artifact" || (surface.itemCount ?? 1) !== 1) {
    return null;
  }
  const artifactId = surface.artifact?.artifact_id;
  return artifactId ? { ...surface, artifactId } : null;
}

type ToastManager = ReturnType<typeof Toast.createToastManager>;
type MutateCache = ReturnType<typeof useSWRConfig>["mutate"];

export type CardCommandsDeps = {
  readonly workspaceId: string;
  /** Save to Library needs `edit_project`. */
  readonly canEditProject: boolean;
  /** Edit and Duplicate & Edit change the canvas. */
  readonly localAuthoringEnabled: boolean;
  /** The canvas's cards and surfaces; null before there is a scene. */
  readonly cellScene: {
    readonly graph: { readonly cards: readonly CellCardModel[] };
    readonly surfaceById: Readonly<Record<string, CellCardSurfaceData>>;
  } | null;
  readonly artifactViewers: ArtifactViewerCanvasState;
  readonly nodes: WorkflowNode[];
  readonly mutateCache: MutateCache;
  readonly toastManager: ToastManager;
  readonly setArtifactEditor: (session: ArtifactEditorSession) => void;
  readonly setInlineEditingCardId: (cardId: string) => void;
  /**
   * Opens Review in the editor at `index` of a step's output, when Review
   * reads that output (§8.1); whether it did.
   */
  readonly openReviewToEdit?: (
    nodeId: string,
    port: string,
    index: number,
  ) => boolean;
  /** Copies a card beside itself with `ref`; the new card's id. */
  readonly duplicateArtifactCard: (
    cardId: string,
    ref: NonNullable<ReturnType<typeof cardArtifactRefs>[number]>,
  ) => string | null | undefined;
};

export type CardCommandProps = Pick<
  CellCanvasProps,
  | "onArtifactDownload"
  | "onArtifactSaveToLibrary"
  | "onArtifactEdit"
  | "onArtifactDuplicateAndEdit"
>;

/**
 * What a card's ⋯ verbs do, as the canvas props that already carry them
 * (there is no core change for these): Download, Save to Library (auto-named,
 * never prompted), Edit (a standalone card) and Duplicate & Edit (an output
 * card). Edit opens today's editor for a standalone card, or edits TIFF
 * text regions in place. Duplicate & Edit on an output card Review reads
 * opens Review in the editor at that item (§8.1; the core label stays);
 * other output cards keep today's editor.
 */
export function useCardCommands({
  workspaceId,
  canEditProject,
  localAuthoringEnabled,
  cellScene,
  artifactViewers,
  nodes,
  mutateCache,
  toastManager,
  setArtifactEditor,
  setInlineEditingCardId,
  duplicateArtifactCard,
  openReviewToEdit,
}: CardCommandsDeps): CardCommandProps {
  const onArtifactDownload = React.useCallback(
    (cardId: string, format: string | null) => {
      const artifact = singleArtifact(cellScene?.surfaceById[cardId]);
      if (!artifact) return;
      triggerArtifactDownload(
        format
          ? artifactDownloadUrl(workspaceId, artifact.artifactId, format)
          : artifactInlineContentUrl(workspaceId, artifact.artifactId),
      );
    },
    [cellScene, workspaceId],
  );

  const onArtifactSaveToLibrary = React.useCallback(
    async (cardId: string) => {
      if (!canEditProject || !cellScene) return;
      const artifact = singleArtifact(cellScene.surfaceById[cardId]);
      if (!artifact || artifact.inLibrary) return;
      const name = libraryNameForCard({
        cardId,
        surface: artifact,
        artifactId: artifact.artifactId,
        viewerEdges: artifactViewers.edges,
        cards: cellScene.graph.cards,
        now: new Date(),
      });
      try {
        const item = await saveArtifactToLibrary(workspaceId, {
          artifact_id: artifact.artifactId,
          name,
        });
        void mutateCache(["library-tree", workspaceId]);
        toastManager.add({
          title: t("notice.savedToLibrary"),
          description: item.name,
          type: "success",
        });
      } catch (error) {
        toastManager.add({
          title: t("notice.saveToLibraryFailed"),
          description: error instanceof Error ? error.message : undefined,
          type: "error",
          priority: "high",
        });
      }
    },
    [
      artifactViewers.edges,
      canEditProject,
      cellScene,
      mutateCache,
      toastManager,
      workspaceId,
    ],
  );

  const onArtifactEdit = React.useCallback(
    (cardId: string, options?: { dialog?: boolean; focused?: boolean }) => {
      const card = artifactViewers.nodes.find((node) => node.id === cardId);
      const refs = cardArtifactRefs(card?.data.artifactRef);
      const sourceRef = refs.length === 1 ? refs[0] : undefined;
      if (!sourceRef) return;
      const cells = cellScene?.graph.cards.find(
        (candidate) => candidate.id === cardId,
      );
      if (
        !options?.dialog &&
        (isInlineEditableTiffRegions(sourceRef) ||
          isInlineEditableTextArtifact(sourceRef) ||
          isInlineScalarArtifact(sourceRef) ||
          isInlineJsonArtifact(sourceRef) ||
          isInlineEditableTableArtifact(sourceRef) ||
          (isInlineEditableSchemaArtifact(sourceRef) &&
            (options?.focused || (cells && schemaInlineFits(cells)))))
      ) {
        setInlineEditingCardId(cardId);
      } else {
        setArtifactEditor({ kind: "edit", cardId, sourceRef });
      }
    },
    [
      artifactViewers.nodes,
      cellScene,
      setArtifactEditor,
      setInlineEditingCardId,
    ],
  );

  const onArtifactDuplicateAndEdit = React.useCallback(
    (cardId: string) => {
      const card = artifactViewers.nodes.find((node) => node.id === cardId);
      if (!card) return;
      const value =
        artifactCardConnectionValue(card, artifactViewers.edges, nodes) ??
        card.data.artifactRef;
      const refs = cardArtifactRefs(value);
      const sourceRef = refs.length === 1 ? refs[0] : undefined;
      if (!sourceRef) return;
      const review = outputCardReviewTarget(
        cardId,
        sourceRef.artifact_id,
        artifactViewers.edges,
        nodes,
      );
      if (
        review &&
        openReviewToEdit?.(review.nodeId, review.port, review.index)
      ) {
        return;
      }
      const cells = cellScene?.graph.cards.find(
        (candidate) => candidate.id === cardId,
      );
      if (
        isInlineEditableTiffRegions(sourceRef) ||
        isInlineEditableTextArtifact(sourceRef) ||
        isInlineScalarArtifact(sourceRef) ||
        isInlineJsonArtifact(sourceRef) ||
        isInlineEditableTableArtifact(sourceRef) ||
        (isInlineEditableSchemaArtifact(sourceRef) &&
          cells &&
          schemaInlineFits(cells))
      ) {
        const newCardId = duplicateArtifactCard(cardId, sourceRef);
        if (newCardId) setInlineEditingCardId(newCardId);
      } else {
        setArtifactEditor({
          kind: "duplicate",
          sourceCardId: cardId,
          sourceRef,
        });
      }
    },
    [
      artifactViewers.edges,
      artifactViewers.nodes,
      cellScene,
      duplicateArtifactCard,
      nodes,
      openReviewToEdit,
      setArtifactEditor,
      setInlineEditingCardId,
    ],
  );

  return {
    onArtifactDownload,
    onArtifactSaveToLibrary: canEditProject
      ? onArtifactSaveToLibrary
      : undefined,
    onArtifactEdit: localAuthoringEnabled ? onArtifactEdit : undefined,
    onArtifactDuplicateAndEdit: localAuthoringEnabled
      ? onArtifactDuplicateAndEdit
      : undefined,
  };
}
