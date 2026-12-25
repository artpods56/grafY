import * as React from "react";
import { changeOriginCardReferences } from "../artifacts/origin-card-commands";

import { originBelongsToCard } from "../artifacts/artifact-card";
import type { CanvasColor, NoteLayout } from "../authoring/annotations";
import {
  withCardBindingSaved,
  withCardEdge,
  withCardEdgeRoute,
  withCardLayout,
  withCardMode,
  withCardTitle,
  withNoteColor,
  withNoteLayout,
  withNoteText,
  withoutCard,
  withoutCardBinding,
  withoutNote,
} from "../artifacts/card-edits";
import {
  cardLayerCommands,
  cardLayerFromCanvas,
  type ArtifactCardCanvasState,
  type ArtifactCardEdgeUpdate,
  type ArtifactCardNode,
  type CardLayerCanvas,
} from "../artifacts/card-presentation";
import type {
  ArtifactCardActivity,
  ArtifactCardBinding,
} from "../artifacts/artifact-interactions";
import type { WorkflowEdgeRouteOffset } from "../authoring/types";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../authoring/graph-document";
import type { WorkbenchAuthoringState } from "../authoring/workbench-authoring-reducer";

/** What the authoring state holds of the card layer. */
type CardLayerSource = Pick<
  WorkbenchAuthoringState,
  "document" | "selectedCardIds" | "selectedNoteIds"
>;

/** The projection of each document item, so an edit elsewhere keeps its identity. */
const projectedCards = new WeakMap<
  object,
  Pick<ArtifactCardCanvasState, "nodes" | "edges" | "notes">
>();
const NOTHING = { cards: [], bindings: [], notes: [], views: [] };

function projected(item: object, canvas: Partial<CardLayerCanvas>) {
  const known = projectedCards.get(item);
  if (known) return known;
  const drawn = cardLayerFromCanvas({ ...NOTHING, ...canvas });
  projectedCards.set(item, drawn);
  return drawn;
}

/** The layer as the document has it, with nothing held. */
function sceneCardLayer(document: CardLayerCanvas): ArtifactCardCanvasState {
  const cards = document.cards.map((card) =>
    projected(card, { cards: [card] }),
  );
  return {
    ...cardLayerFromCanvas({
      ...NOTHING,
      bindings: document.bindings,
      views: document.views,
    }),
    nodes: cards.flatMap((card) => card.nodes),
    edges: cards.flatMap((card) => card.edges),
    notes: document.notes.flatMap(
      (note) => projected(note, { notes: [note] }).notes,
    ),
  };
}

function held<T extends { id: string; selected?: boolean }>(
  items: T[],
  ids: ReadonlySet<string>,
): T[] {
  if (ids.size === 0) return items;
  return items.map((item) =>
    ids.has(item.id) ? { ...item, selected: true } : item,
  );
}

function heldCardLayer(
  scene: ArtifactCardCanvasState,
  selectedCardIds: ReadonlySet<string>,
  selectedNoteIds: ReadonlySet<string>,
): ArtifactCardCanvasState {
  return {
    ...scene,
    nodes: held(scene.nodes, selectedCardIds),
    notes: held(scene.notes, selectedNoteIds),
  };
}

/**
 * The card layer of the open canvas, read out of the authoring state.
 *
 * `scene` leaves the selection out, so a press does not rebuild what the canvas
 * draws. The ref reads the latest state: a gesture that commits twice in one
 * event sees its first commit.
 */
export function useCardLayer(
  state: CardLayerSource,
  stateRef: React.RefObject<CardLayerSource>,
) {
  const { document, selectedCardIds, selectedNoteIds } = state;
  const { cards, bindings, notes, views } = document;
  const scene = React.useMemo(
    () => sceneCardLayer({ cards, bindings, notes, views }),
    [bindings, cards, notes, views],
  );
  const cardLayer = React.useMemo(
    () => heldCardLayer(scene, selectedCardIds, selectedNoteIds),
    [scene, selectedCardIds, selectedNoteIds],
  );
  const [cardLayerRef] = React.useState<
    React.RefObject<ArtifactCardCanvasState>
  >(() => ({
    get current() {
      const latest = stateRef.current;
      return heldCardLayer(
        sceneCardLayer(latest.document),
        latest.selectedCardIds,
        latest.selectedNoteIds,
      );
    },
  }));
  return { cardLayer, scene, cardLayerRef };
}

type SetIds = React.Dispatch<React.SetStateAction<ReadonlySet<string>>>;

function heldIds(
  items: readonly { readonly id: string; readonly selected?: boolean }[],
): ReadonlySet<string> {
  return new Set(items.filter((item) => item.selected).map((item) => item.id));
}

export type CardLayerCommandDeps = {
  cardLayer: ArtifactCardCanvasState;
  cardLayerRef: React.RefObject<ArtifactCardCanvasState>;
  authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  localAuthoringEnabledRef: React.RefObject<boolean>;
  localAuthoringBlockedMessageRef: React.RefObject<string>;
  artifactCardActivityRevisionRef: React.RefObject<number>;
  setRunError: React.Dispatch<React.SetStateAction<string | null>>;
  setSelectedCardIdSet: SetIds;
  setSelectedNoteIdSet: SetIds;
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
 * apply the commands that name what the edit changed, and hold what it holds.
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
    setArtifactCardActivities,
    setRunError,
    setSelectedCardIdSet,
    setSelectedNoteIdSet,
  } = deps;

  const commitCardLayer = React.useCallback(
    (
      updater: (current: ArtifactCardCanvasState) => ArtifactCardCanvasState,
    ) => {
      if (!localAuthoringEnabledRef.current) {
        setRunError(localAuthoringBlockedMessageRef.current);
        return false;
      }
      const document = authoredDocumentRef.current;
      const next = updater(cardLayerRef.current);
      const commands = cardLayerCommands(document, next);
      if (commands.length > 0) {
        applyAuthoringCommands(commands);
        // The document refused the batch and reported why.
        if (authoredDocumentRef.current === document) return false;
      }
      setSelectedCardIdSet(heldIds(next.nodes));
      setSelectedNoteIdSet(heldIds(next.notes));
      return true;
    },
    [
      applyAuthoringCommands,
      authoredDocumentRef,
      cardLayerRef,
      localAuthoringBlockedMessageRef,
      localAuthoringEnabledRef,
      setRunError,
      setSelectedCardIdSet,
      setSelectedNoteIdSet,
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

  const updateNoteLayout = React.useCallback(
    (nodeId: string, layout: NoteLayout) => {
      commitCardLayer((current) => withNoteLayout(current, nodeId, layout));
    },
    [commitCardLayer],
  );

  const updateNoteText = React.useCallback(
    (nodeId: string, text: string) => {
      commitCardLayer((current) => withNoteText(current, nodeId, text));
    },
    [commitCardLayer],
  );

  const updateNoteColor = React.useCallback(
    (nodeId: string, color: CanvasColor) => {
      commitCardLayer((current) => withNoteColor(current, nodeId, color));
    },
    [commitCardLayer],
  );

  const removeNote = React.useCallback(
    (nodeId: string) => {
      commitCardLayer((current) => withoutNote(current, nodeId));
    },
    [commitCardLayer],
  );

  return {
    commitCardLayer,
    dropOriginsCarriedByCards,
    removeNote,
    removeArtifactCard,
    updateNoteColor,
    updateNoteLayout,
    updateNoteText,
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
