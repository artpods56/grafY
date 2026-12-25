// @vitest-environment jsdom

import { act } from "react";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";

import {
  ARTIFACT_CARD_NODE_TYPE,
  type ArtifactCardCanvasState,
  type ArtifactCardNode,
} from "../artifacts/card-presentation";
import { createNoteNode, type NoteNode } from "./annotations";
import {
  useCanvasSelection,
  withoutPresentationSelection,
  type CanvasSelection,
  type CanvasSelectionCommands,
} from "./workbench-canvas-selection";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Held = Required<CanvasSelection>;

const EVERYTHING: Held = {
  nodeIds: ["node-1"],
  edgeIds: ["edge-1"],
  cardIds: ["card-1"],
  noteIds: ["note-1"],
  graphIds: ["graph-1"],
};
const NOTHING: Held = {
  nodeIds: [],
  edgeIds: [],
  cardIds: [],
  noteIds: [],
  graphIds: [],
};

/** Mounts the hook over the id sets the canvas reads its selection from. */
async function mount(start: Held) {
  let latest: { held: Held; commands: CanvasSelectionCommands } | null = null;

  function HarnessComponent() {
    const useIds = (ids: readonly string[]) =>
      React.useState<ReadonlySet<string>>(new Set(ids));
    const [nodeIds, setSelectedNodeIdSet] = useIds(start.nodeIds);
    const [edgeIds, setSelectedEdgeIdSet] = useIds(start.edgeIds);
    const [cardIds, setSelectedCardIdSet] = useIds(start.cardIds);
    const [noteIds, setSelectedNoteIdSet] = useIds(start.noteIds);
    const [graphIds, setSelectedGraphIdSet] = useIds(start.graphIds);
    const commands = useCanvasSelection({
      setSelectedNodeIdSet,
      setSelectedEdgeIdSet,
      setSelectedCardIdSet,
      setSelectedNoteIdSet,
      setSelectedGraphIdSet,
    });
    latest = {
      held: {
        nodeIds: [...nodeIds],
        edgeIds: [...edgeIds],
        cardIds: [...cardIds],
        noteIds: [...noteIds],
        graphIds: [...graphIds],
      },
      commands,
    };
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(React.createElement(HarnessComponent));
  });
  const read = () => {
    if (!latest) throw new Error("harness did not render");
    return latest;
  };
  return {
    held: () => read().held,
    commands: () => read().commands,
    unmount: () => act(async () => root.unmount()),
  };
}

describe("useCanvasSelection", () => {
  it.each([
    { nodeIds: ["node-2"] },
    { edgeIds: ["edge-2"] },
    { cardIds: ["card-2", "card-3"] },
    { noteIds: ["note-2"] },
    { graphIds: ["graph-2"] },
    {},
  ] satisfies CanvasSelection[])(
    "holds what it is given and nothing else: %o",
    async (selection) => {
      const view = await mount(EVERYTHING);

      await act(async () => view.commands().selectOnly(selection));

      expect(view.held()).toEqual({ ...NOTHING, ...selection });
      await view.unmount();
    },
  );

  it("lets go of steps, wires and frames and leaves cards and notes held", async () => {
    const view = await mount(EVERYTHING);

    await act(async () => view.commands().clearWorkflowSelection());

    expect(view.held()).toEqual({
      ...NOTHING,
      cardIds: ["card-1"],
      noteIds: ["note-1"],
    });
    await view.unmount();
  });

  it("hands back the same commands on every render", async () => {
    const view = await mount(EVERYTHING);
    const before = view.commands();

    await act(async () => before.selectOnly({}));

    expect(view.commands()).toBe(before);
    await view.unmount();
  });
});

describe("withoutPresentationSelection", () => {
  const card = (id: string, selected: boolean): ArtifactCardNode => ({
    id,
    type: ARTIFACT_CARD_NODE_TYPE,
    position: { x: 0, y: 0 },
    selected,
    data: { layout: null, mode: null, artifactRef: null },
  });
  const note = (id: string, selected: boolean): NoteNode => ({
    ...createNoteNode({ x: 0, y: 0 }, null, id),
    selected,
  });
  const layer = (
    nodes: ArtifactCardNode[],
    notes: NoteNode[],
  ): ArtifactCardCanvasState => ({
    nodes,
    edges: [],
    bindings: [],
    notes,
    views: [],
  });

  it("lets go of cards and notes and leaves one that held nothing alone", () => {
    const untouched = card("card-2", false);
    const state = layer([card("card-1", true), untouched], [note("n", true)]);

    const cleared = withoutPresentationSelection(state);

    expect(cleared.nodes.map((node) => node.selected)).toEqual([false, false]);
    expect(cleared.notes.map((node) => node.selected)).toEqual([false]);
    // The same object, so a selection does not re-render every card.
    expect(cleared.nodes[1]).toBe(untouched);
  });

  it("returns the same layer when nothing was held", () => {
    const state = layer([card("card-1", false)], [note("n", false)]);

    const cleared = withoutPresentationSelection(state);

    expect(cleared).toBe(state);
  });
});
