import * as React from "react";

import type { ArtifactCardCanvasState } from "../artifacts/card-presentation";

/**
 * What is held on the canvas, in the ids of the things a person can select.
 *
 * The canvas draws nodes, cards, notes and Graph frames, and a rubber-band takes
 * any mix of them into one selection. Each kind has its own id set.
 */
export type CanvasSelection = {
  readonly nodeIds?: readonly string[];
  readonly edgeIds?: readonly string[];
  readonly cardIds?: readonly string[];
  readonly noteIds?: readonly string[];
  readonly graphIds?: readonly string[];
};

type SetIds = React.Dispatch<React.SetStateAction<ReadonlySet<string>>>;

export type CanvasSelectionDeps = {
  readonly setSelectedNodeIdSet: SetIds;
  readonly setSelectedEdgeIdSet: SetIds;
  readonly setSelectedCardIdSet: SetIds;
  readonly setSelectedNoteIdSet: SetIds;
  readonly setSelectedGraphIdSet: SetIds;
};

const EMPTY_SELECTION: ReadonlySet<string> = new Set();

function deselect<T extends { selected?: boolean }>(nodes: T[]): T[] {
  if (!nodes.some((node) => node.selected)) return nodes;
  return nodes.map((node) =>
    node.selected ? { ...node, selected: false } : node,
  );
}

/**
 * Cards and notes that hold nothing.
 *
 * A commit that places a card or a note writes its own selection, so the
 * deselection travels with the thing placed rather than as a second write
 * behind it.
 */
export function withoutPresentationSelection(
  state: ArtifactCardCanvasState,
): ArtifactCardCanvasState {
  const nodes = deselect(state.nodes);
  const notes = deselect(state.notes);
  if (nodes === state.nodes && notes === state.notes) return state;
  return { ...state, notes, nodes };
}

/**
 * The one place the canvas is told what a person holds.
 *
 * A gesture that only writes its own layer leaves the others holding what they held
 * before, and a person who then drags the new thing drags the old one with it.
 */
export function useCanvasSelection(deps: CanvasSelectionDeps) {
  const {
    setSelectedNodeIdSet,
    setSelectedEdgeIdSet,
    setSelectedCardIdSet,
    setSelectedNoteIdSet,
    setSelectedGraphIdSet,
  } = deps;

  /**
   * Let go of every node, edge and Graph frame.
   *
   * For a gesture that commits cards or notes itself: the commit already leaves
   * no other card or note held, and a refusal there must not move a selection,
   * so the caller clears this layer only when its commit landed.
   */
  const clearWorkflowSelection = React.useCallback(() => {
    setSelectedNodeIdSet(EMPTY_SELECTION);
    setSelectedEdgeIdSet(EMPTY_SELECTION);
    setSelectedGraphIdSet(EMPTY_SELECTION);
  }, [setSelectedEdgeIdSet, setSelectedGraphIdSet, setSelectedNodeIdSet]);

  /** Hold nothing but `selection`, in every layer the canvas draws from. */
  const selectOnly = React.useCallback(
    (selection: CanvasSelection) => {
      const held = (ids: readonly string[] | undefined) =>
        ids ? new Set(ids) : EMPTY_SELECTION;
      setSelectedNodeIdSet(held(selection.nodeIds));
      setSelectedEdgeIdSet(held(selection.edgeIds));
      setSelectedCardIdSet(held(selection.cardIds));
      setSelectedNoteIdSet(held(selection.noteIds));
      setSelectedGraphIdSet(held(selection.graphIds));
    },
    [
      setSelectedCardIdSet,
      setSelectedEdgeIdSet,
      setSelectedGraphIdSet,
      setSelectedNodeIdSet,
      setSelectedNoteIdSet,
    ],
  );

  // Held as one value so a command that depends on this bundle is not rebuilt on
  // every render. A plain object literal here gave every consumer — the card
  // commands, the output-card placement, and through them the canvas nodes — a
  // dependency that moved each frame of a pointer drag, which rebuilt every node's
  // data sixty times a second.
  return React.useMemo(
    () => ({ clearWorkflowSelection, selectOnly }),
    [clearWorkflowSelection, selectOnly],
  );
}

/** What a gesture can do to what the canvas holds. */
export type CanvasSelectionCommands = ReturnType<typeof useCanvasSelection>;
