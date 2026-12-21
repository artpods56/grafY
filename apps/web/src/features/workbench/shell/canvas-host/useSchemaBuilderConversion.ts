"use client";

import * as React from "react";
import type { Toast } from "@base-ui/react/toast";
import useSWR from "swr";

import { type NodeSpec } from "@/lib/api";
import { fetchArtifactJsonPayload } from "@/lib/api/artifacts";
import { t } from "@/lib/i18n";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";

import { cardArtifactRefs } from "../../artifacts/artifact-card";
import { isInlineEditableSchemaArtifact } from "../../artifacts/artifact-renderers/inline-schema-edit-session";
import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import { useCanvasCallback } from "../../authoring/useCanvasCallback";
import { createUuid } from "../../authoring/uuid";
import {
  withoutPresentationSelection,
  type CanvasSelection,
} from "../../authoring/workbench-canvas-selection";
import type { ConvertSchemaBuilderDialogProps } from "../dialogs/ConvertSchemaBuilderDialog";
import {
  mayPlaceOnInitiatingCanvas,
  type CanvasPlacementTarget,
} from "../initiatingGraphPlacement";
import {
  canUndoSchemaBuilderConversion,
  prepareSchemaBuilderCommands,
  schemaBuilderState,
  schemaCardOrigins,
} from "./schema-builder-conversion-commands";
import {
  INITIAL_CONVERSION_SESSION,
  reduceConversionSession,
} from "./schema-builder-conversion-session";

function standaloneCard(viewers: ArtifactViewerCanvasState, cardId: string) {
  if (viewers.edges.some((edge) => edge.target === cardId)) return null;
  return viewers.nodes.find((card) => card.id === cardId) ?? null;
}

function sourceArtifact(viewers: ArtifactViewerCanvasState, cardId: string) {
  const card = standaloneCard(viewers, cardId);
  const refs = cardArtifactRefs(card?.data.artifactRef);
  const ref = refs.length === 1 ? refs[0] : undefined;
  return ref && isInlineEditableSchemaArtifact(ref) ? ref : null;
}

function message(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function useSchemaBuilderConversion({
  workspaceId,
  spec,
  document,
  authoredDocumentRef,
  artifactViewers,
  artifactViewersRef,
  canvasTargetRef,
  localAuthoringEnabled,
  localAuthoringEnabledRef,
  applyAuthoringCommands,
  commitArtifactViewers,
  selectOnly,
  onConverted,
  toastManager,
}: {
  workspaceId: string;
  spec: NodeSpec | undefined;
  document: AuthoredGraphDocument;
  authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  artifactViewers: ArtifactViewerCanvasState;
  artifactViewersRef: React.RefObject<ArtifactViewerCanvasState>;
  canvasTargetRef: React.RefObject<CanvasPlacementTarget | null>;
  localAuthoringEnabled: boolean;
  localAuthoringEnabledRef: React.RefObject<boolean>;
  applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  commitArtifactViewers: (
    update: (state: ArtifactViewerCanvasState) => ArtifactViewerCanvasState,
  ) => boolean;
  selectOnly: (selection: CanvasSelection) => void;
  onConverted: (cardId: string) => void;
  toastManager: ReturnType<typeof Toast.createToastManager>;
}) {
  const [session, dispatch] = useEffectReducer(
    reduceConversionSession,
    INITIAL_CONVERSION_SESSION,
    ({ request, plan, origins }, send) => {
      const currentCanvas = () =>
        mayPlaceOnInitiatingCanvas({
          authoringEnabled: localAuthoringEnabledRef.current,
          active: canvasTargetRef.current,
          initiating: request.target,
        });
      const source = () => {
        const viewers = artifactViewersRef.current;
        const card = standaloneCard(viewers, request.cardId);
        if (
          !currentCanvas() ||
          !card ||
          sourceArtifact(viewers, card.id)?.artifact_id !==
            request.artifact.artifact_id
        ) {
          throw new Error(t("canvas.convertSchema.canvasChanged"));
        }
        if (
          JSON.stringify(
            schemaCardOrigins(authoredDocumentRef.current, card),
          ) !== JSON.stringify(origins)
        ) {
          throw new Error(t("canvas.convertSchema.connectionsChanged"));
        }
        return card;
      };
      const convert = () => {
        if (!spec) throw new Error(t("canvas.convertSchema.unavailable"));
        const card = source();
        const nodeId = `node-${createUuid()}`;
        const { commands, undo } = prepareSchemaBuilderCommands({
          nodeId,
          spec,
          card,
          plan,
          origins,
          idFor: createUuid,
        });
        applyAuthoringCommands(commands);
        const converted = schemaBuilderState(
          authoredDocumentRef.current,
          nodeId,
        );
        if (!converted) throw new Error(t("canvas.convertSchema.rejected"));
        commitArtifactViewers((current) => {
          const cleared = withoutPresentationSelection(current);
          return {
            ...cleared,
            nodes: cleared.nodes.filter((viewer) => viewer.id !== card.id),
          };
        });
        selectOnly({ nodeIds: [nodeId] });
        onConverted(card.id);
        const toastId = toastManager.add({
          id: `schema-conversion:${nodeId}`,
          title: t("canvas.convertSchema.converted"),
          type: "undo",
          actionProps: {
            children: t("notice.undo"),
            onClick: () => {
              const viewers = artifactViewersRef.current;
              const onCanvas = currentCanvas();
              if (
                !onCanvas ||
                viewers.nodes.some((viewer) => viewer.id === card.id) ||
                viewers.edges.some((edge) => edge.source === nodeId) ||
                !canUndoSchemaBuilderConversion(
                  authoredDocumentRef.current,
                  converted,
                  origins,
                )
              ) {
                toastManager.add({
                  title: t("canvas.convertSchema.undoFailed"),
                  description: onCanvas
                    ? t("canvas.convertSchema.builderChanged")
                    : t("canvas.convertSchema.canvasUnavailable"),
                  type: "error",
                });
                return;
              }
              applyAuthoringCommands(undo);
              if (
                authoredDocumentRef.current.nodes.some(
                  (node) => node.id === nodeId,
                )
              )
                return;
              commitArtifactViewers((viewers) => {
                const cleared = withoutPresentationSelection(viewers);
                return {
                  ...cleared,
                  nodes: [...cleared.nodes, { ...card, selected: true }],
                };
              });
              selectOnly({ viewerIds: [card.id] });
              toastManager.close(toastId);
            },
          },
        });
        send({ type: "converted", requestId: request.id });
      };
      try {
        convert();
      } catch (error) {
        send({
          type: "failed",
          requestId: request.id,
          error: message(error, t("canvas.convertSchema.failed")),
        });
      }
    },
  );

  const request = session.kind === "idle" ? null : session.request;
  const card = request ? standaloneCard(artifactViewers, request.cardId) : null;
  const { data: plan = null, error: loadError } = useSWR(
    request
      ? ([
          "schema-builder-conversion",
          request.workspaceId,
          request.artifact.artifact_id,
        ] as const)
      : null,
    async ([, workspace, artifactId]) => {
      const [payload, { planSchemaBuilderConversion }] = await Promise.all([
        fetchArtifactJsonPayload(workspace, artifactId),
        import("../../authoring/schema-builder-conversion"),
      ]);
      return planSchemaBuilderConversion(
        typeof payload.value === "string" ? payload.value : "",
        createUuid,
      );
    },
  );
  const origins = card ? schemaCardOrigins(document, card) : [];
  const blockers: string[] = [];
  if (!spec) blockers.push(t("canvas.convertSchema.unavailable"));
  if (!localAuthoringEnabled)
    blockers.push(t("canvas.convertSchema.editingPaused"));
  if (
    request &&
    sourceArtifact(artifactViewers, request.cardId)?.artifact_id !==
      request.artifact.artifact_id
  ) {
    blockers.push(t("canvas.convertSchema.sourceChanged"));
  }
  if (
    origins.some(
      (origin) =>
        cardArtifactRefs(origin.value).length !== 1 ||
        origin.collection_mode === "map",
    )
  ) {
    blockers.push(t("canvas.convertSchema.sequence"));
  }
  const dialog: ConvertSchemaBuilderDialogProps = {
    open: request !== null,
    plan,
    outgoing: origins.map((origin) => {
      const node = document.nodes.find(
        (candidate) => candidate.id === origin.to_node,
      );
      return `${node?.operator_id ?? origin.to_node} → ${origin.to_port}`;
    }),
    blockers,
    error: loadError
      ? message(loadError, t("canvas.convertSchema.loadFailed"))
      : session.kind === "review"
        ? session.error
        : null,
    converting: session.kind === "converting",
    onClose: () => dispatch({ type: "close" }),
    onConvert: () => {
      if (plan && !blockers.length)
        dispatch({ type: "convert", plan, origins });
    },
  };
  const open = useCanvasCallback((cardId: string) => {
    const artifact = sourceArtifact(artifactViewersRef.current, cardId);
    const target = canvasTargetRef.current;
    if (
      !artifact ||
      !target ||
      !localAuthoringEnabledRef.current ||
      session.kind === "converting"
    )
      return;
    dispatch({
      type: "open",
      request: { id: createUuid(), cardId, artifact, workspaceId, target },
    });
  });
  return { dialog, open };
}
