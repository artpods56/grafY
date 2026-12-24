import * as React from "react";
import { changeOriginCardReferences } from "../artifacts/origin-card-commands";

import { originBelongsToCard } from "../artifacts/artifact-card";
import type {
  AnnotationColor,
  AnnotationLayout,
} from "../authoring/annotations";
import {
  withAnnotationColor,
  withAnnotationLayout,
  withAnnotationText,
  withAnnotationTitle,
  withoutAnnotation,
  withCardBindingSaved,
  withCardEdge,
  withCardEdgeRoute,
  withCardLayout,
  withCardMode,
  withCardTitle,
  withoutCard,
  withoutCardBinding,
} from "../artifacts/card-edits";
import type {
  ArtifactCardCanvasState,
  ArtifactCardEdgeUpdate,
  ArtifactCardNode,
} from "../artifacts/card-presentation";
import type {
  ArtifactCardActivity,
  ArtifactCardBinding,
} from "../artifacts/artifact-interactions";
import type { WorkflowEdgeRouteOffset } from "../authoring/types";
import type {
  AuthoredGraphOrigin,
  GraphCommand,
} from "../authoring/graph-document";

/**
 * The room side of the card layer. The workbench owns the socket and hands
 * this ref to the hook; the hook never learns how a command reaches the server.
 */
export type CardLayerRoomSync = {
  submitReplace: (state: ArtifactCardCanvasState) => void;
};

// A selection write shallow-copies an item. Every other field is significant,
// including the new data object of a section whose memberIds changed.
function sameSceneItem<T extends { selected?: boolean }>(item: T, prior: T) {
  if (item === prior) return true;
  for (const key in item) {
    if (key === "selected") continue;
    if (!(key in prior) || item[key] !== prior[key]) return false;
  }
  for (const key in prior) {
    if (key !== "selected" && !(key in item)) return false;
  }
  return true;
}

function sceneItems<T extends { selected?: boolean }>(
  items: T[],
  previous: T[],
): T[] {
  if (items === previous) return previous;
  let changed = items.length !== previous.length;
  const next = items.map((item, index) => {
    const prior = previous[index];
    if (prior && sameSceneItem(item, prior)) return prior;
    changed = true;
    return item.selected ? { ...item, selected: false } : item;
  });
  return changed ? next : previous;
}

function sceneCards(
  state: ArtifactCardCanvasState,
  previous?: ArtifactCardCanvasState,
): ArtifactCardCanvasState {
  const nodes = sceneItems(state.nodes, previous?.nodes ?? []);
  const annotations = sceneItems(
    state.annotations,
    previous?.annotations ?? [],
  );
  if (
    previous &&
    nodes === previous.nodes &&
    annotations === previous.annotations &&
    state.edges === previous.edges &&
    state.bindings === previous.bindings &&
    state.views === previous.views
  )
    return previous;
  return { ...state, nodes, annotations };
}

/** Keep queued canvas edits visible to the next gesture in the same event. */
export function useCardLayerState(
  initial: ArtifactCardCanvasState | (() => ArtifactCardCanvasState),
) {
  const [{ state, scene }, setState] = React.useState(() => {
    const state = typeof initial === "function" ? initial() : initial;
    return { state, scene: sceneCards(state) };
  });
  const stateRef = React.useRef(state);
  const setCardLayer = React.useCallback<
    React.Dispatch<React.SetStateAction<ArtifactCardCanvasState>>
  >((action) => {
    const next =
      typeof action === "function" ? action(stateRef.current) : action;
    if (Object.is(next, stateRef.current)) return;
    stateRef.current = next;
    setState(({ scene }) => ({
      state: next,
      scene: sceneCards(next, scene),
    }));
  }, []);
  return [state, setCardLayer, stateRef, scene] as const;
}

export type CardLayerCommandDeps = {
  cardLayer: ArtifactCardCanvasState;
  cardLayerRef: React.RefObject<ArtifactCardCanvasState>;
  /** Only `origins` is read: a removed card takes the constants it fed with it. */
  authoredDocumentRef: React.RefObject<{
    readonly origins: readonly AuthoredGraphOrigin[];
  }>;
  applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  localAuthoringEnabledRef: React.RefObject<boolean>;
  localAuthoringBlockedMessageRef: React.RefObject<string>;
  presentationRoomSyncRef: React.RefObject<CardLayerRoomSync>;
  artifactCardActivityRevisionRef: React.RefObject<number>;
  setRunError: React.Dispatch<React.SetStateAction<string | null>>;
  setCardLayer: React.Dispatch<React.SetStateAction<ArtifactCardCanvasState>>;
  setArtifactCardActivities: React.Dispatch<
    React.SetStateAction<
      Record<string, { activity: ArtifactCardActivity; revision: number }>
    >
  >;
};

/**
 * Edits to the card layer: the mapping from a user gesture to a committed
 * `ArtifactCardCanvasState`, plus the per-node interaction state that travels with it.
 *
 * Every committed edit takes the same path: refuse while local authoring is blocked, then
 * publish the whole state to the room on a microtask.
 * The state itself stays in the workbench, because room synchronisation, deletion and
 * selection write to it directly; what lives here is the commit rule, not the storage.
 *
 * A commit answers whether it landed. Selection lives partly outside this state, so a
 * gesture that moves it after placing something needs to know that a refusal left the
 * canvas as it was — otherwise a drop the server refused would quietly take the
 * selection away from whatever the person already held.
 */
export function useCardLayerCommands(deps: CardLayerCommandDeps) {
  const {
    cardLayer,
    cardLayerRef,
    artifactCardActivityRevisionRef,
    applyAuthoringCommands,
    authoredDocumentRef,
    localAuthoringBlockedMessageRef,
    localAuthoringEnabledRef,
    presentationRoomSyncRef,
    setArtifactCardActivities,
    setCardLayer,
    setRunError,
  } = deps;

  const commitCardLayer = React.useCallback(
    (
      updater: (current: ArtifactCardCanvasState) => ArtifactCardCanvasState,
    ) => {
      if (!localAuthoringEnabledRef.current) {
        setRunError(localAuthoringBlockedMessageRef.current);
        return false;
      }
      const next = updater(cardLayerRef.current);
      setCardLayer(next);
      queueMicrotask(() => {
        presentationRoomSyncRef.current.submitReplace(next);
      });
      return true;
    },
    [
      cardLayerRef,
      localAuthoringBlockedMessageRef,
      localAuthoringEnabledRef,
      presentationRoomSyncRef,
      setCardLayer,
      setRunError,
    ],
  );

  const updateArtifactCardLayout = React.useCallback(
    (nodeId: string, layout: ArtifactCardNode["data"]["layout"]) => {
      commitCardLayer((current) => withCardLayout(current, nodeId, layout));
    },
    [commitCardLayer],
  );

  const updateArtifactCardEdge = React.useCallback(
    (edgeId: string, update: ArtifactCardEdgeUpdate) => {
      commitCardLayer((current) => withCardEdge(current, edgeId, update));
    },
    [commitCardLayer],
  );

  const updateArtifactCardEdgeRoute = React.useCallback(
    (edgeId: string, routeOffset: WorkflowEdgeRouteOffset) => {
      commitCardLayer((current) =>
        withCardEdgeRoute(current, edgeId, routeOffset),
      );
    },
    [commitCardLayer],
  );

  const updateArtifactCardMode = React.useCallback(
    (nodeId: string, mode: string) => {
      commitCardLayer((current) => withCardMode(current, nodeId, mode));
    },
    [commitCardLayer],
  );

  const updateArtifactCardTitle = React.useCallback(
    (nodeId: string, title: string | null) => {
      commitCardLayer((current) => withCardTitle(current, nodeId, title));
    },
    [commitCardLayer],
  );

  const updateArtifactCardActivity = React.useCallback(
    (nodeId: string, activity: ArtifactCardActivity | null) => {
      if (!activity) {
        setArtifactCardActivities((current) => {
          if (!current[nodeId]) return current;
          const next = { ...current };
          delete next[nodeId];
          return next;
        });
        return;
      }
      const revision = artifactCardActivityRevisionRef.current + 1;
      artifactCardActivityRevisionRef.current = revision;
      setArtifactCardActivities((current) => {
        return {
          ...current,
          [nodeId]: {
            activity,
            revision,
          },
        };
      });
    },
    [artifactCardActivityRevisionRef, setArtifactCardActivities],
  );

  const saveArtifactCardBinding = React.useCallback(
    (binding: ArtifactCardBinding) => {
      commitCardLayer((current) => withCardBindingSaved(current, binding));
    },
    [commitCardLayer],
  );

  const removeArtifactCardBinding = React.useCallback(
    (bindingId: string) => {
      commitCardLayer((current) => withoutCardBinding(current, bindingId));
    },
    [commitCardLayer],
  );

  /**
   * A card is the only visible handle on the inputs it fed, so removing the card
   * removes what it passed in. An origin left behind is a constant on a node
   * input with nothing on the canvas that says where it came from.
   */
  const dropOriginsCarriedByCards = React.useCallback(
    (cards: readonly (ArtifactCardNode | undefined)[]) => {
      const cardIds = new Set(cards.flatMap((card) => (card ? [card.id] : [])));
      const commands = authoredDocumentRef.current.origins
        .filter((origin) =>
          cards.some((card) =>
            card
              ? originBelongsToCard(origin, card.id, card.data.artifactRef)
              : false,
          ),
        )
        .flatMap((origin) => changeOriginCardReferences(origin, cardIds));
      if (commands.length) applyAuthoringCommands(commands);
    },
    [applyAuthoringCommands, authoredDocumentRef],
  );

  const removeArtifactCard = React.useCallback(
    (nodeId: string) => {
      dropOriginsCarriedByCards([
        cardLayer.nodes.find((node) => node.id === nodeId),
      ]);
      commitCardLayer((current) => withoutCard(current, nodeId));
      setArtifactCardActivities((current) => {
        if (!current[nodeId]) return current;
        const next = { ...current };
        delete next[nodeId];
        return next;
      });
    },
    [
      cardLayer.nodes,
      commitCardLayer,
      dropOriginsCarriedByCards,
      setArtifactCardActivities,
    ],
  );

  const updateAnnotationLayout = React.useCallback(
    (nodeId: string, layout: AnnotationLayout) => {
      commitCardLayer((current) =>
        withAnnotationLayout(current, nodeId, layout),
      );
    },
    [commitCardLayer],
  );

  const updateAnnotationText = React.useCallback(
    (nodeId: string, text: string) => {
      commitCardLayer((current) => withAnnotationText(current, nodeId, text));
    },
    [commitCardLayer],
  );

  const updateAnnotationTitle = React.useCallback(
    (nodeId: string, title: string) => {
      commitCardLayer((current) => withAnnotationTitle(current, nodeId, title));
    },
    [commitCardLayer],
  );

  const updateAnnotationColor = React.useCallback(
    (nodeId: string, color: AnnotationColor) => {
      commitCardLayer((current) => withAnnotationColor(current, nodeId, color));
    },
    [commitCardLayer],
  );

  const removeAnnotation = React.useCallback(
    (nodeId: string) => {
      commitCardLayer((current) => withoutAnnotation(current, nodeId));
    },
    [commitCardLayer],
  );

  return {
    commitCardLayer,
    dropOriginsCarriedByCards,
    removeAnnotation,
    removeArtifactCard,
    updateAnnotationColor,
    updateAnnotationLayout,
    updateAnnotationText,
    updateAnnotationTitle,
    removeArtifactCardBinding,
    saveArtifactCardBinding,
    updateArtifactCardActivity,
    updateArtifactCardEdge,
    updateArtifactCardEdgeRoute,
    updateArtifactCardLayout,
    updateArtifactCardMode,
    updateArtifactCardTitle,
  };
}
