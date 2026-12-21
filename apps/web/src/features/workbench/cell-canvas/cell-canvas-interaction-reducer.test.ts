// @vitest-environment node

import { describe, expect, it, vi } from "vitest";

import {
  runEffectReducer,
  runEffectSequence,
} from "@/lib/state/effect-reducer";

import type { CellCardSurfaceData } from "./cell-contracts";
import { detectCellDockedJoins } from "./cell-docking";
import { DEFAULT_CELL_ROUTING } from "./cell-look";
import {
  CELL_SIZE,
  portAnchorCenter,
  type CellCardModel,
  type CellGraph,
  type CellPort,
} from "./cell-model";
import { routeCellGraph } from "./cell-router";
import {
  DRAG_THRESHOLD_PX,
  TOUCH_LONG_PRESS_MS,
  TOUCH_SLOP_PX,
  WIRE_SNAP_RADIUS,
  cellCanvasInteractionReducer,
  createInitialCellCanvasInteractionState,
  indexGraph,
  type CellCanvasInteractionAction,
  type CellCanvasInteractionEffect,
  type CellCanvasInteractionState,
  type CellCanvasPressAction,
  type CellTouchDownAction,
  type OpenSpreadSnapshot,
} from "./cell-canvas-interaction-reducer";
import { isAnnotationCard } from "./section-containment";

const initial = createInitialCellCanvasInteractionState();

function card(
  id: string,
  col: number,
  row: number,
  patch: Partial<CellCardModel> = {},
): CellCardModel {
  return {
    id,
    title: id,
    subtitle: "",
    kind: "artifact",
    col,
    row,
    widthCells: 10,
    heightCells: 8,
    ports: [],
    ...patch,
  };
}

function port(
  id: string,
  direction: CellPort["direction"],
  rowOffset = 2,
): CellPort {
  return {
    id,
    name: id,
    direction,
    rowOffset,
    artifactTypeId: "scalar.text",
    shape: "one",
  };
}

function artifact(itemCount = 1): CellCardSurfaceData {
  return {
    kind: "artifact",
    previewKind: "image",
    artifactTypeId: "file.png",
    typeLabel: "PNG",
    ...(itemCount > 1 ? { itemCount } : {}),
  };
}

interface Scene {
  graph: CellGraph;
  surfaces: Readonly<Record<string, CellCardSurfaceData>>;
  index: ReturnType<typeof indexGraph>;
  docking: ReturnType<typeof detectCellDockedJoins>;
  layout: ReturnType<typeof routeCellGraph>;
}

function sceneOf(
  cards: readonly CellCardModel[],
  surfaces: Readonly<Record<string, CellCardSurfaceData>> = {},
  pipes: CellGraph["pipes"] = [],
): Scene {
  const graph: CellGraph = { cards: [...cards], pipes };
  const index = indexGraph(graph, surfaces);
  const foreground = cards.filter(
    (item) => !isAnnotationCard(item.id, surfaces),
  );
  const docking = detectCellDockedJoins(
    { cards: [...foreground], pipes },
    () => "#000",
  );
  const layout = routeCellGraph(
    { cards: [...foreground], pipes: docking.routablePipes },
    DEFAULT_CELL_ROUTING,
  );
  return { graph, surfaces, index, docking, layout };
}

function act(
  state: CellCanvasInteractionState,
  action: CellCanvasInteractionAction,
) {
  return runEffectReducer(cellCanvasInteractionReducer, state, action);
}

function kinds(effects: readonly CellCanvasInteractionEffect[]): string[] {
  return effects.map((effect) => effect.kind);
}

function press(
  scene: Scene,
  cardId: string,
  patch: Partial<
    Extract<CellCanvasInteractionAction, { kind: "cardPointerDown" }>
  > = {},
): Extract<CellCanvasInteractionAction, { kind: "cardPointerDown" }> {
  return {
    kind: "cardPointerDown",
    cardId,
    pointerId: 1,
    clientPoint: { x: 0, y: 0 },
    worldPoint: { x: cardId.length, y: 0 },
    shiftKey: false,
    wasSelectedBefore: false,
    selectedCardIds: new Set<string>(),
    editable: true,
    graph: scene.graph,
    surfaces: scene.surfaces,
    index: scene.index,
    routing: DEFAULT_CELL_ROUTING,
    docking: scene.docking,
    layout: scene.layout,
    punched: false,
    openSpread: null,
    canMergeArtifactCards: null,
    hasMergeCallback: false,
    hasInsertCallback: false,
    ...patch,
  };
}

function dragPhase(state: CellCanvasInteractionState) {
  if (state.phase.kind !== "draggingCards") {
    throw new Error(`expected draggingCards, got ${state.phase.kind}`);
  }
  return state.phase;
}

/** A mouse press on the canvas root; the middle button pans. */
function canvasPress(
  patch: Partial<CellCanvasPressAction> = {},
): CellCanvasPressAction {
  return {
    kind: "canvasPress",
    pointerId: 1,
    button: 0,
    shiftKey: false,
    handTool: false,
    clientPoint: { x: 0, y: 0 },
    worldPoint: { x: 0, y: 0 },
    held: { cardIds: [], pipeIds: [] },
    toggleKey: false,
    ...patch,
  };
}

const middlePress = (pointerId: number, x = 0, y = 0) =>
  canvasPress({ pointerId, button: 1, clientPoint: { x, y } });

describe("pan", () => {
  it("attaches, accumulates client deltas, and detaches", () => {
    const started = act(initial, middlePress(7));
    expect(started.state.phase).toEqual({
      kind: "panning",
      pointerId: 7,
      lastClient: { x: 0, y: 0 },
      touch: false,
    });
    // A pan moves the camera only: the selection stays held.
    expect(started.effects).toEqual([
      { kind: "attachWindowGesture", gesture: "pan", pointerId: 7 },
    ]);

    const moved = runEffectSequence(
      cellCanvasInteractionReducer,
      started.state,
      [
        { kind: "panMove", pointerId: 7, clientPoint: { x: 10, y: 5 } },
        { kind: "panMove", pointerId: 7, clientPoint: { x: 20, y: 10 } },
        { kind: "panMove", pointerId: 7, clientPoint: { x: 20, y: 10 } },
        { kind: "panMove", pointerId: 4, clientPoint: { x: 80, y: 80 } },
      ],
    );
    expect(moved.effects).toEqual([
      { kind: "panViewportBy", dx: 10, dy: 5 },
      { kind: "panViewportBy", dx: 10, dy: 5 },
    ]);
    expect(moved.state.phase).toMatchObject({
      kind: "panning",
      lastClient: { x: 20, y: 10 },
      touch: false,
    });

    const ended = act(moved.state, { kind: "panEnd", pointerId: 7 });
    expect(ended.state.phase).toEqual({ kind: "idle" });
    expect(kinds(ended.effects)).toEqual(["detachWindowGesture"]);
    expect(act(ended.state, { kind: "panEnd", pointerId: 7 }).state).toBe(
      ended.state,
    );
  });

  it("cancels an in-flight pan before a new one", () => {
    const started = act(initial, middlePress(1, 3, 4));
    const again = act(started.state, middlePress(2, 8, 9));
    expect(kinds(again.effects)).toEqual([
      "detachWindowGesture",
      "attachWindowGesture",
    ]);
    expect(again.state.phase).toMatchObject({ pointerId: 2 });
  });

  it("pans from a primary press with the Hand tool", () => {
    const started = act(
      initial,
      canvasPress({ handTool: true, shiftKey: true }),
    );
    expect(started.state.phase).toMatchObject({ kind: "panning" });
    expect(kinds(started.effects)).toEqual(["attachWindowGesture"]);
  });

  it("pans from a primary press while Space is held, and keeps panning after it is let go", () => {
    const held = act(initial, { kind: "spaceDown" }).state;
    expect(held.spaceHeld).toBe(true);
    expect(act(held, { kind: "spaceDown" }).state).toBe(held);

    const started = act(held, canvasPress({ pointerId: 4 }));
    expect(started.state.phase).toMatchObject({ kind: "panning" });
    const released = act(started.state, { kind: "spaceUp" });
    expect(released.effects).toEqual([]);
    expect(released.state).toMatchObject({
      spaceHeld: false,
      phase: { kind: "panning", pointerId: 4 },
    });
    const moved = act(released.state, {
      kind: "panMove",
      pointerId: 4,
      clientPoint: { x: 6, y: 2 },
    });
    expect(moved.effects).toEqual([{ kind: "panViewportBy", dx: 6, dy: 2 }]);

    const next = act(initial, canvasPress()).state;
    expect(next.phase.kind).toBe("backgroundPress");
  });

  it("pans from a right press, from anywhere and with Shift, keeping the selection", () => {
    const started = act(
      initial,
      canvasPress({
        pointerId: 8,
        button: 2,
        shiftKey: true,
        clientPoint: { x: 4, y: 4 },
        held: { cardIds: ["source"], pipeIds: [] },
      }),
    );
    expect(started.state.phase).toEqual({
      kind: "panning",
      pointerId: 8,
      lastClient: { x: 4, y: 4 },
      touch: false,
    });
    expect(started.effects).toEqual([
      { kind: "attachWindowGesture", gesture: "pan", pointerId: 8 },
    ]);
    const moved = act(started.state, {
      kind: "panMove",
      pointerId: 8,
      clientPoint: { x: 34, y: 14 },
    });
    expect(moved.effects).toEqual([{ kind: "panViewportBy", dx: 30, dy: 10 }]);
    // A right click that does not move pans nothing: the menu answers it.
    const clicked = act(started.state, { kind: "panEnd", pointerId: 8 });
    expect(clicked.effects).toEqual([{ kind: "detachWindowGesture" }]);
  });

  it("ignores the other buttons", () => {
    const pressed = act(initial, canvasPress({ button: 3 }));
    expect(pressed.state).toBe(initial);
    expect(pressed.effects).toEqual([]);
  });
});

describe("marquee", () => {
  const lone = sceneOf([card("source", 0, 0)]);
  const pair = sceneOf([card("source", 0, 0), card("far", 40, 0)]);

  it("previews cards the rect hits and commits only on release", () => {
    const started = act(
      initial,
      canvasPress({
        pointerId: 3,
        worldPoint: { x: -1, y: -1 },
        held: { cardIds: ["far"], pipeIds: [] },
      }),
    );
    expect(kinds(started.effects)).toEqual([
      "invokePaneClick",
      "attachWindowGesture",
    ]);
    expect(started.state.phase.kind).toBe("backgroundPress");

    const moved = act(started.state, {
      kind: "marqueeMove",
      pointerId: 3,
      worldPoint: { x: 100, y: 100 },
      clientPoint: { x: 10, y: 10 },
      shiftKey: false,
      toggleKey: false,
      altKey: false,
      cards: lone.graph.cards,
      routedPipes: lone.layout.pipes,
    });
    expect(kinds(moved.effects)).toEqual([
      "setStoreMarquee",
      "previewSelection",
    ]);
    expect(moved.effects[1]).toMatchObject({
      selection: { cardIds: ["source"], pipeIds: [] },
    });

    const ended = act(moved.state, { kind: "marqueeEnd", pointerId: 3 });
    expect(ended.state.phase).toEqual({ kind: "idle" });
    expect(ended.effects[1]).toEqual({
      kind: "finishMarquee",
      selection: { cardIds: ["source"], pipeIds: [] },
    });
    expect(
      act(ended.state, {
        kind: "marqueeMove",
        pointerId: 3,
        worldPoint: { x: 1, y: 1 },
        clientPoint: { x: 10, y: 10 },
        shiftKey: false,
        toggleKey: false,
        altKey: false,
        cards: lone.graph.cards,
        routedPipes: lone.layout.pipes,
      }).state,
    ).toBe(ended.state);
  });

  it("is a deselecting click when the pointer does not move", () => {
    const started = act(
      initial,
      canvasPress({ held: { cardIds: ["source"], pipeIds: ["p"] } }),
    );
    const ended = act(started.state, { kind: "marqueeEnd", pointerId: 1 });
    expect(kinds([...started.effects, ...ended.effects])).toEqual([
      "invokePaneClick",
      "attachWindowGesture",
      "detachWindowGesture",
      "finishMarquee",
    ]);
  });

  it("ignores sub-threshold screen movement even at distant zoom", () => {
    const down = act(initial, canvasPress());

    const moved = act(down.state, {
      kind: "marqueeMove",
      pointerId: 1,
      clientPoint: { x: 2, y: 1 },
      worldPoint: { x: 12, y: 6 },
      cards: lone.graph.cards,
      routedPipes: lone.layout.pipes,
      shiftKey: false,
      altKey: false,
      toggleKey: false,
    });

    expect(moved.effects).toEqual([]);
    expect(moved.state.phase.kind).toBe("backgroundPress");
  });

  it("recomputes toggle and containment from the original selection", () => {
    const down = act(
      initial,
      canvasPress({ held: { cardIds: ["source", "far"], pipeIds: [] } }),
    );
    const move = {
      kind: "marqueeMove",
      pointerId: 1,
      clientPoint: { x: 100, y: 100 },
      worldPoint: { x: 100, y: 100 },
      cards: pair.graph.cards,
      routedPipes: pair.layout.pipes,
      shiftKey: false,
      altKey: false,
      toggleKey: true,
    } as const;

    const toggled = act(down.state, move);

    expect(toggled.state.phase).toMatchObject({
      preview: { cardIds: ["far"] },
    });

    const contained = act(toggled.state, { ...move, altKey: true });

    expect(contained.state.phase).toMatchObject({
      preview: { cardIds: ["source", "far"] },
    });
  });

  it("adds to what was held with Shift", () => {
    const started = act(
      initial,
      canvasPress({
        shiftKey: true,
        worldPoint: { x: -1, y: -1 },
        held: { cardIds: ["far"], pipeIds: ["kept"] },
      }),
    );
    expect(kinds(started.effects)).toEqual([
      "invokePaneClick",
      "attachWindowGesture",
    ]);
    const moved = act(started.state, {
      kind: "marqueeMove",
      pointerId: 1,
      worldPoint: { x: 100, y: 100 },
      clientPoint: { x: 10, y: 10 },
      shiftKey: true,
      toggleKey: false,
      altKey: false,
      cards: pair.graph.cards,
      routedPipes: pair.layout.pipes,
    });
    expect(moved.effects[1]).toEqual({
      kind: "previewSelection",
      selection: { cardIds: ["far", "source"], pipeIds: ["kept"] },
    });
  });
});

describe("card press and drag", () => {
  it("does not rebuild the card array for drag samples inside one cell", () => {
    const scene = sceneOf(
      Array.from({ length: 100 }, (_, i) => card(String(i), i * 12, 0)),
    );
    const down = act(initial, press(scene, "0"));
    const move = {
      kind: "dragMove",
      pointerId: 1,
      now: 1,
      openSpread: null,
      worldPoint: { x: 8, y: 0 },
      clientPoint: { x: 7, y: 0 },
    } as const;
    let { state } = act(down.state, move);
    const rebuild = vi.spyOn(scene.graph.cards, "map");

    for (let i = 0; i < 60; i++) {
      const x = 8 + (i % 5);
      state = act(state, {
        ...move,
        worldPoint: { x, y: 0 },
        now: i + 2,
      }).state;
    }

    expect(rebuild).not.toHaveBeenCalled();
    expect(dragPhase(state).session.currentDelta).toEqual({ col: 0, row: 0 });
  });

  const board = sceneOf(
    [card("loose", 40, 2), card("stack", 12, 2), card("frame", 0, 20)],
    {
      loose: artifact(1),
      stack: artifact(3),
      frame: {
        kind: "annotation",
        variant: "section",
        color: "slate",
        title: "",
        bodyText: "",
        layer: "under-cards",
      },
    },
  );

  it("selects on press and stays idle when the canvas is read-only", () => {
    const pressed = act(initial, press(board, "loose", { editable: false }));
    expect(pressed.state.phase).toEqual({ kind: "idle" });
    expect(kinds(pressed.effects)).toEqual(["commitSelection"]);
    expect(pressed.effects[0]).toMatchObject({
      selection: { cardIds: ["loose"], pipeIds: [] },
    });
  });

  it("toggles selection on shift and still arms a drag", () => {
    const pressed = act(
      initial,
      press(board, "loose", {
        shiftKey: true,
        wasSelectedBefore: true,
        selectedCardIds: new Set(["loose", "stack"]),
      }),
    );
    expect(kinds(pressed.effects)).toEqual([
      "toggleCardSelection",
      "attachWindowGesture",
    ]);
    expect([...dragPhase(pressed.state).session.movingCardIds].sort()).toEqual([
      "loose",
      "stack",
    ]);
  });

  it("does not select a missing card, and cancels the gesture already running", () => {
    const panning = act(initial, middlePress(1));
    const missing = act(
      panning.state,
      press(board, "missing", {
        index: indexGraph({ cards: [], pipes: [] }, {}),
      }),
    );
    expect(missing.state.phase).toEqual({ kind: "idle" });
    expect(kinds(missing.effects)).toEqual(["detachWindowGesture"]);
  });

  it("ignores motion inside the click threshold and narrows a selected card on release", () => {
    const pressed = act(
      initial,
      press(board, "loose", {
        wasSelectedBefore: true,
        selectedCardIds: new Set(["loose", "stack"]),
      }),
    );
    const nudged = act(pressed.state, {
      kind: "dragMove",
      pointerId: 1,
      clientPoint: { x: DRAG_THRESHOLD_PX - 1, y: 0 },
      worldPoint: { x: 0, y: 0 },
      now: 10,
      openSpread: null,
    });
    expect(nudged.state).toBe(pressed.state);
    expect(nudged.effects).toEqual([]);

    const released = act(nudged.state, {
      kind: "dragUp",
      foreground: board.graph.cards,
      pointerId: 1,
      now: 20,
    });
    expect(released.state.phase).toEqual({ kind: "idle" });
    expect(kinds(released.effects)).toEqual([
      "detachWindowGesture",
      "cancelDragFrame",
      "commitSelection",
    ]);
    expect(released.effects[2]).toMatchObject({
      selection: { cardIds: ["loose"], pipeIds: [] },
    });
  });

  it.each([
    { shiftKey: true, wasSelectedBefore: true },
    { shiftKey: false, wasSelectedBefore: false },
  ])("does not narrow selection on release with %o", (modifiers) => {
    const down = act(initial, press(board, "loose", modifiers));

    const released = act(down.state, {
      kind: "dragUp",
      foreground: board.graph.cards,
      pointerId: 1,
      now: 1,
    });

    expect(kinds(released.effects)).toEqual([
      "detachWindowGesture",
      "cancelDragFrame",
    ]);
  });

  it("drags an empty section by itself, with nothing to collide with", () => {
    const pressed = act(initial, press(board, "frame"));
    expect([...dragPhase(pressed.state).session.movingCardIds]).toEqual([
      "frame",
    ]);
    expect(dragPhase(pressed.state).annotationsOnly).toBe(true);
  });

  describe("sections", () => {
    const section: CellCardSurfaceData = {
      kind: "annotation",
      variant: "section",
      color: "slate",
      title: "Ingest",
      bodyText: "",
      layer: "under-cards",
    };
    const land = (scene: Scene, cardId: string, cells: number) => {
      const pressed = act(
        initial,
        press(scene, cardId, { worldPoint: { x: 0, y: 0 } }),
      );
      const moved = act(pressed.state, {
        kind: "dragMove",
        pointerId: 1,
        clientPoint: { x: DRAG_THRESHOLD_PX + 1, y: 0 },
        worldPoint: { x: cells * CELL_SIZE, y: 0 },
        now: 100,
        openSpread: null,
      });
      return dragPhase(moved.state);
    };
    const scene = sceneOf(
      [
        card("section", 0, 20, {
          widthCells: 30,
          heightCells: 20,
          kind: "annotation",
        }),
        card("held", 3, 23),
        card("away", 40, 22),
      ],
      { section, held: artifact(1), away: artifact(1) },
    );

    it("carries the cards whose centre is inside it", () => {
      const phase = dragPhase(act(initial, press(scene, "section")).state);
      expect([...phase.session.movingCardIds].sort()).toEqual([
        "held",
        "section",
      ]);
      expect(phase.annotationsOnly).toBe(false);
    });

    it("carries a card by itself when the card is pressed, not the section", () => {
      const phase = dragPhase(act(initial, press(scene, "held")).state);
      expect([...phase.session.movingCardIds]).toEqual(["held"]);
    });

    it("moves a selected note along with the cards selected beside it", () => {
      const withNote = sceneOf(
        [card("held", 3, 23), card("note", 0, 0, { kind: "annotation" })],
        {
          held: artifact(1),
          note: { ...section, variant: "note" },
        },
      );
      const phase = dragPhase(
        act(
          initial,
          press(withNote, "held", {
            wasSelectedBefore: true,
            selectedCardIds: new Set(["held", "note"]),
          }),
        ).state,
      );
      expect([...phase.session.movingCardIds].sort()).toEqual(["held", "note"]);
    });

    it("lets a note keep straddling a section edge when it travels with a node", () => {
      const mixed = sceneOf(
        [
          card("stat", 0, 0, {
            widthCells: 20,
            heightCells: 16,
            kind: "annotation",
          }),
          card("mov", 40, 0, {
            widthCells: 20,
            heightCells: 16,
            kind: "annotation",
          }),
          card("n", 42, 2, { widthCells: 6, heightCells: 4 }),
          card("note", 36, 4, {
            widthCells: 10,
            heightCells: 2,
            kind: "annotation",
          }),
        ],
        {
          stat: section,
          mov: section,
          n: artifact(1),
          note: { ...section, variant: "note" },
        },
      );
      const phase = land(mixed, "mov", -20);
      // The note lands across the stationary edge and nothing shoves the group.
      expect([...phase.session.movingCardIds].sort()).toEqual([
        "mov",
        "n",
        "note",
      ]);
      expect(phase.landingDelta).toEqual({ col: -20, row: 0 });
    });

    it("lands a card that would straddle a section's edge clear of it", () => {
      // `away` spans cols 40..50. Twelve cells left puts it on cols 28..38: it
      // overlaps the section (cols 0..30) with its centre outside.
      const phase = land(scene, "away", -12);
      expect(phase.landingDelta).toEqual({ col: -10, row: 0 });
    });

    it("lets a card land with its centre inside, for the section to grow around", () => {
      // Twenty cells left puts it on cols 20..30: wholly inside.
      expect(land(scene, "away", -20).landingDelta).toEqual({
        col: -20,
        row: 0,
      });
      // Sixteen cells left puts it on cols 24..34 with its centre at 29: the
      // section grows to take it in.
      expect(land(scene, "away", -16).landingDelta).toEqual({
        col: -16,
        row: 0,
      });
    });
  });

  it("keeps a punched pipe on the seam while staggered cards settle", () => {
    const scene = sceneOf(
      [
        card("source", 0, 0, { ports: [port("out", "output")] }),
        card("sink", 11, 1, { ports: [port("in", "input")] }),
      ],
      {},
      [
        {
          id: "p1",
          sourceCardId: "source",
          sourcePortId: "out",
          targetCardId: "sink",
          targetPortId: "in",
        },
      ],
    );
    const pressed = act(
      initial,
      press(scene, "sink", { punched: true, worldPoint: { x: 0, y: 0 } }),
    );
    const moved = act(pressed.state, {
      kind: "dragMove",
      pointerId: 1,
      clientPoint: { x: -25, y: 0 },
      worldPoint: { x: -25, y: 0 },
      now: 100,
      openSpread: null,
    });
    expect(moved.state.dragFrame?.movingPipes[0]?.points).toEqual([
      { x: 228, y: 62.5 },
      { x: 262.5, y: 62.5 },
      { x: 262.5, y: 87.5 },
      { x: 297, y: 87.5 },
    ]);
    const settled = act(moved.state, {
      kind: "dragTick",
      now: 1000,
      index: scene.index,
    });
    expect(settled.state.dragFrame?.movingPipes[0]?.points).toEqual([
      { x: 228, y: 62.5 },
      { x: 250, y: 62.5 },
      { x: 250, y: 87.5 },
      { x: 272, y: 87.5 },
    ]);
    const separating = act(settled.state, {
      kind: "dragMove",
      pointerId: 1,
      clientPoint: { x: 0, y: 0 },
      worldPoint: { x: 0, y: 0 },
      now: 1100,
      openSpread: null,
    });
    const frame = act(separating.state, {
      kind: "dragTick",
      now: 1110,
      index: scene.index,
    }).state.dragFrame;
    const sinkX = 297 + (frame?.visualOffset.x ?? NaN);
    expect(sinkX).toBeGreaterThan(272);
    expect(sinkX).toBeLessThan(297);
    const seamX = (228 + sinkX) / 2;
    expect(frame?.movingPipes[0]?.points).toEqual([
      { x: 228, y: 62.5 },
      { x: seamX, y: 62.5 },
      { x: seamX, y: 87.5 },
      { x: sinkX, y: 87.5 },
    ]);
  });

  it("drops merge attraction as soon as precision mode is held", () => {
    const start = act(
      initial,
      press(board, "loose", {
        worldPoint: { x: 1000, y: 60 },
        canMergeArtifactCards: () => true,
        hasMergeCallback: true,
      }),
    );
    const move = {
      kind: "dragMove",
      pointerId: 1,
      clientPoint: { x: 12, y: 0 },
      worldPoint: { x: 400, y: 120 },
      now: 1,
      openSpread: null,
    } as const;
    const attracted = act(start.state, move);
    expect(dragPhase(attracted.state).mergeTargetId).toBe("stack");

    const precise = act(attracted.state, { ...move, precision: true });

    expect(dragPhase(precise.state).mergeTargetId).toBeNull();
    expect(precise.effects).toContainEqual({
      kind: "setMergeTarget",
      target: null,
    });
  });

  it("draws the new cell and pipe directly and commits without a spring under reduced motion", () => {
    const scene = sceneOf(
      [
        card("from", 0, 0, { ports: [port("out", "output")] }),
        card("to", 20, 0, { ports: [port("in", "input")] }),
      ],
      {},
      [
        {
          id: "p",
          sourceCardId: "from",
          sourcePortId: "out",
          targetCardId: "to",
          targetPortId: "in",
          enabled: true,
        },
      ],
    );
    let { state } = act(
      initial,
      press(scene, "from", { animate: false, worldPoint: { x: 0, y: 0 } }),
    );

    for (const x of [25, 50]) {
      const moved = act(state, {
        kind: "dragMove",
        pointerId: 1,
        now: x,
        openSpread: null,
        clientPoint: { x, y: 0 },
        worldPoint: { x, y: 0 },
      });

      expect(moved.state.dragFrame?.visualOffset).toEqual({ x, y: 0 });
      expect(dragPhase(moved.state).pipes[0]?.morphing).toBe(false);
      expect(kinds(moved.effects)).not.toContain("scheduleDragFrame");
      state = moved.state;
    }

    const release = act(state, {
      kind: "dragUp",
      foreground: scene.graph.cards,
      pointerId: 1,
      now: 55,
    });

    expect(release.state.phase.kind).toBe("idle");
    expect(kinds(release.effects)).toContain("commitMoveCards");
    expect(kinds(release.effects)).not.toContain("scheduleDragFrame");
  });

  it("arms pipes, reroutes on a cell change, and commits the landing before settle", () => {
    const pressed = act(
      initial,
      press(board, "loose", { worldPoint: { x: 0, y: 0 } }),
    );
    const moved = act(pressed.state, {
      kind: "dragMove",
      pointerId: 1,
      clientPoint: { x: DRAG_THRESHOLD_PX, y: 0 },
      worldPoint: { x: CELL_SIZE, y: 0 },
      now: 100,
      openSpread: null,
    });
    const phase = dragPhase(moved.state);
    expect(phase.movedBeyondClick).toBe(true);
    expect(phase.landingDelta).toEqual({ col: 1, row: 0 });
    expect(moved.state.rerouteCount).toBe(1);
    expect(moved.state.dragFrame?.showGhostCells).toBe(true);
    expect(kinds(moved.effects)).toEqual([
      "notifyDragProgress",
      "notifyDragProgress",
      "setStoreDraggingCards",
      "scheduleDragFrame",
    ]);

    const released = act(moved.state, {
      kind: "dragUp",
      foreground: board.graph.cards,
      pointerId: 1,
      now: 120,
    });
    expect(dragPhase(released.state).pointerReleased).toBe(true);
    expect(kinds(released.effects)).toEqual([
      "detachWindowGesture",
      "notifyDragProgress",
      "commitMoveCards",
      "scheduleDragFrame",
    ]);
    expect(released.effects[2]).toMatchObject({
      moves: [{ cardId: "loose", col: 41, row: 2 }],
    });

    const settled = act(released.state, {
      kind: "dragTick",
      now: 20_000,
      index: board.index,
    });
    expect(settled.state.phase).toEqual({ kind: "idle" });
    expect(settled.state.dragFrame).toBeNull();
    expect(kinds(settled.effects)).toEqual([
      "cancelDragFrame",
      "setStoreDraggingCards",
    ]);
  });

  it.each(["pan", "marquee", "pickup", "Escape"] as const)(
    "commits exactly once when %s interrupts the settle",
    (gesture) => {
      const pressed = act(
        initial,
        press(board, "loose", { worldPoint: { x: 0, y: 0 } }),
      );
      const moved = act(pressed.state, {
        kind: "dragMove",
        pointerId: 1,
        clientPoint: { x: 50, y: 0 },
        worldPoint: { x: CELL_SIZE * 2, y: 0 },
        now: 10,
        openSpread: null,
      });
      const interrupt = {
        pan: middlePress(2, 8, 9),
        marquee: canvasPress({ pointerId: 2 }),
        pickup: press(board, "stack"),
        Escape: { kind: "cancelGesture" } as const,
      }[gesture];

      const released = act(moved.state, {
        kind: "dragUp",
        foreground: board.graph.cards,
        pointerId: 1,
        now: 11,
      });
      const interrupted = act(released.state, interrupt);
      const lateFrame = act(interrupted.state, {
        kind: "dragTick",
        now: 2000,
        index: board.index,
      });

      const effects = [
        ...released.effects,
        ...interrupted.effects,
        ...lateFrame.effects,
      ];
      expect(
        effects.filter((effect) => effect.kind === "commitMoveCards"),
      ).toEqual([
        {
          kind: "commitMoveCards",
          moves: [{ cardId: "loose", col: 42, row: 2 }],
        },
      ]);
    },
  );

  it.each([
    card("peer", 40, 0),
    card("peer", 16, -22, { widthCells: 48, heightCells: 52 }),
  ])(
    "cancels when a $widthCells by $heightCells peer takes the previewed landing",
    (peer) => {
      const moving = card("moving", 0, 0);
      const scene = sceneOf([moving, { ...peer, col: 80 }]);
      const pressed = act(
        initial,
        press(scene, moving.id, { worldPoint: { x: 0, y: 0 } }),
      );
      const point = { x: 40 * CELL_SIZE, y: 0 };
      const moved = act(pressed.state, {
        kind: "dragMove",
        pointerId: 1,
        clientPoint: point,
        worldPoint: point,
        now: 10,
        openSpread: null,
      });
      expect(dragPhase(moved.state).landingDelta).toEqual({ col: 40, row: 0 });

      const released = act(moved.state, {
        kind: "dragUp",
        pointerId: 1,
        now: 20,
        foreground: [moving, peer],
      });

      expect(kinds(released.effects)).not.toContain("commitMoveCards");
      expect(released.effects).toContainEqual({
        kind: "notifyDragProgress",
        moves: null,
      });
      expect(released.state.phase.kind).toBe("idle");
      expect(released.state.dragFrame).toBeNull();
    },
  );

  it("cancels a drag when a peer has moved the same card", () => {
    const moving = card("moving", 0, 0);
    const scene = sceneOf([moving]);
    const pressed = act(initial, press(scene, moving.id));
    const point = { x: 2 * CELL_SIZE, y: 0 };
    const moved = act(pressed.state, {
      kind: "dragMove",
      pointerId: 1,
      clientPoint: point,
      worldPoint: point,
      now: 10,
      openSpread: null,
    });

    const released = act(moved.state, {
      kind: "dragUp",
      pointerId: 1,
      now: 20,
      foreground: [{ ...moving, col: 3 }],
    });

    expect(kinds(released.effects)).not.toContain("commitMoveCards");
    expect(released.state.phase.kind).toBe("idle");
    expect(released.state.dragFrame).toBeNull();
  });

  it("does not commit a move when the card lands on its own cell", () => {
    const pressed = act(initial, press(board, "loose"));
    const moved = act(pressed.state, {
      kind: "dragMove",
      pointerId: 1,
      clientPoint: { x: 4, y: 0 },
      worldPoint: press(board, "loose").worldPoint,
      now: 50,
      openSpread: null,
    });
    expect(dragPhase(moved.state).landingDelta).toEqual({ col: 0, row: 0 });
    const released = act(moved.state, {
      kind: "dragUp",
      foreground: board.graph.cards,
      pointerId: 1,
      now: 60,
    });
    const settled = act(released.state, {
      kind: "dragTick",
      now: 20_000,
      index: board.index,
    });
    expect(kinds(settled.effects)).not.toContain("commitMoveCards");
    expect(settled.state.phase.kind).toBe("idle");
  });

  it("keeps ticking while a released drag is still morphing or settling", () => {
    const pressed = act(
      initial,
      press(board, "loose", { worldPoint: { x: 0, y: 0 } }),
    );
    const moved = act(pressed.state, {
      kind: "dragMove",
      pointerId: 1,
      clientPoint: { x: 8, y: 0 },
      worldPoint: { x: CELL_SIZE, y: 0 },
      now: 100,
      openSpread: null,
    });
    const released = act(moved.state, {
      kind: "dragUp",
      foreground: board.graph.cards,
      pointerId: 1,
      now: 100,
    });
    const early = act(released.state, {
      kind: "dragTick",
      now: 110,
      index: board.index,
    });
    expect(early.state.phase.kind).toBe("draggingCards");
    expect(kinds(early.effects)).toContain("scheduleDragFrame");
  });

  it("merges onto the card under the pointer instead of landing", () => {
    const pressed = act(
      initial,
      press(board, "loose", {
        canMergeArtifactCards: (source, target) =>
          source === "loose" && target === "stack",
        hasMergeCallback: true,
        worldPoint: { x: 1000, y: 60 },
      }),
    );
    const moved = act(pressed.state, {
      kind: "dragMove",
      pointerId: 1,
      clientPoint: { x: 12, y: 0 },
      worldPoint: { x: 400, y: 120 },
      now: 200,
      openSpread: null,
    });
    expect(dragPhase(moved.state).mergeTargetId).toBe("stack");
    expect(dragPhase(moved.state).mergeItemCount).toBe(4);
    expect(moved.effects).toContainEqual({
      kind: "setMergeTarget",
      target: { cardId: "stack", itemCount: 4 },
    });

    const dropped = act(moved.state, {
      kind: "dragUp",
      foreground: board.graph.cards,
      pointerId: 1,
      now: 220,
    });
    expect(dropped.state.phase).toEqual({ kind: "idle" });
    expect(dropped.state.dragFrame).toBeNull();
    expect(kinds(dropped.effects)).toEqual([
      "startStackTucks",
      "detachWindowGesture",
      "cancelDragFrame",
      "setMergeTarget",
      "notifyDragProgress",
      "setStoreDraggingCards",
      "commitMergeArtifactCards",
    ]);
    expect(dropped.effects[0]).toMatchObject({
      joins: [{ card: { id: "loose" }, target: { id: "stack" }, slot: 0 }],
    });
    expect(dropped.effects.at(-1)).toEqual({
      kind: "commitMergeArtifactCards",
      cardId: "loose",
      targetCardId: "stack",
    });
    expect(kinds(dropped.effects)).not.toContain("commitMoveCards");
  });

  it("inserts into the live spread window and does not move the card", () => {
    const stackCard = board.graph.cards[1]!;
    const spread: OpenSpreadSnapshot = {
      card: stackCard,
      layout: {
        canExpand: true,
        windowed: true,
        startCol: 12,
        row: 2,
        totalCols: 30,
        heightCells: 8,
        visibleCount: 3,
        minVisibleCount: 3,
        maxVisibleCount: 3,
      },
      windowStart: 0,
      itemCount: 3,
    };
    const pressed = act(
      initial,
      press(board, "loose", {
        openSpread: spread,
        canMergeArtifactCards: () => true,
        hasInsertCallback: true,
        hasMergeCallback: true,
        worldPoint: { x: 1000, y: 400 },
      }),
    );
    const paged: OpenSpreadSnapshot = {
      ...spread,
      windowStart: 1,
      itemCount: 4,
    };
    const moved = act(pressed.state, {
      kind: "dragMove",
      pointerId: 1,
      clientPoint: { x: 9, y: 0 },
      worldPoint: { x: 22 * CELL_SIZE, y: 6 * CELL_SIZE },
      now: 300,
      openSpread: paged,
    });
    const insert = dragPhase(moved.state).spreadInsert;
    expect(insert).not.toBeNull();
    expect(insert?.insertIndex).toBe(1 + 1);
    expect(moved.effects).toContainEqual({
      kind: "setSpreadInsertTarget",
      target: insert,
    });

    const dropped = act(moved.state, {
      kind: "dragUp",
      foreground: board.graph.cards,
      pointerId: 1,
      now: 320,
    });
    expect(dropped.state.phase.kind).toBe("idle");
    expect(dropped.effects.at(-1)).toEqual({
      kind: "commitInsertArtifactCardIntoSequence",
      cardId: "loose",
      spreadCardId: "stack",
      insertIndex: insert?.insertIndex,
    });
    expect(kinds(dropped.effects)).not.toContain("commitMoveCards");
    expect(kinds(dropped.effects)).not.toContain("commitMergeArtifactCards");
  });

  it("cancels a drag without committing when another gesture starts", () => {
    const pressed = act(
      initial,
      press(board, "loose", { worldPoint: { x: 0, y: 0 } }),
    );
    const moved = act(pressed.state, {
      kind: "dragMove",
      pointerId: 1,
      clientPoint: { x: 6, y: 0 },
      worldPoint: { x: 4, y: 0 },
      now: 10,
      openSpread: null,
    });
    const cancelled = act(moved.state, { kind: "cancelGesture" });
    expect(cancelled.state.phase).toEqual({ kind: "idle" });
    expect(cancelled.state.dragFrame).toBeNull();
    expect(kinds(cancelled.effects)).toEqual([
      "detachWindowGesture",
      "cancelDragFrame",
      "notifyDragProgress",
      "setStoreDraggingCards",
    ]);
    expect(kinds(cancelled.effects)).not.toContain("commitMoveCards");
  });
});

describe("resize", () => {
  const plate = card("plate", 0, 0, {
    kind: "operator",
    widthCells: 12,
    heightCells: 6,
    resizable: true,
  });

  function begin() {
    return act(initial, {
      kind: "startResize",
      card: plate,
      edge: "e",
      startWorld: { x: 0, y: 0 },
      editable: true,
    });
  }

  it("starts only when editable and ignores a matching move", () => {
    expect(
      act(initial, {
        kind: "startResize",
        card: plate,
        edge: "e",
        startWorld: { x: 0, y: 0 },
        editable: false,
      }).state,
    ).toBe(initial);

    const started = begin();
    expect(started.state.phase).toMatchObject({
      kind: "resizingCard",
      preview: { cardId: "plate", widthCells: 12, heightCells: 6 },
    });
    expect(started.effects).toEqual([
      { kind: "setStoreResizingCard", cardId: "plate" },
    ]);

    const same = act(started.state, {
      kind: "resizeMove",
      cardId: "plate",
      edge: "e",
      worldPoint: { x: 4, y: 0 },
    });
    expect(same.state).toBe(started.state);

    const wrong = act(started.state, {
      kind: "resizeMove",
      cardId: "other",
      edge: "e",
      worldPoint: { x: CELL_SIZE * 3, y: 0 },
    });
    expect(wrong.state).toBe(started.state);
  });

  it.each([
    [card("east", 14, 0), 14, 12, "e"],
    [card("south", 0, 8), 18, 8, "s"],
    [card("corner", 14, 8), 18, 8, "s"],
  ] as const)(
    "clamps preview and release at $0.id",
    (other, widthCells, heightCells, blocked) => {
      const down = begin();
      const sample = {
        cardId: "plate",
        edge: "se",
        worldPoint: { x: 150, y: 150 },
        obstacles: [plate, other],
      } as const;

      const moved = act(down.state, { kind: "resizeMove", ...sample });

      expect(moved.state.phase).toMatchObject({
        preview: { widthCells, heightCells },
        blocked,
      });

      const released = act(moved.state, { kind: "resizeEnd", ...sample });

      expect(released.effects).toContainEqual({
        kind: "commitResizeCard",
        commit: { cardId: "plate", widthCells, heightCells },
      });
    },
  );

  it("clamps growth from the current origin when a peer moves the resizing card", () => {
    const down = begin();
    const east = card("east", 16, 0);
    const sample = {
      cardId: plate.id,
      edge: "e",
      worldPoint: { x: 4 * CELL_SIZE, y: 0 },
    } as const;
    const moved = act(down.state, {
      kind: "resizeMove",
      ...sample,
      obstacles: [plate, east],
    });
    expect(moved.state.phase).toMatchObject({ preview: { widthCells: 16 } });

    const released = act(moved.state, {
      kind: "resizeEnd",
      ...sample,
      obstacles: [{ ...plate, col: 2, widthCells: 16 }, east],
    });

    expect(released.effects).toContainEqual({
      kind: "commitResizeCard",
      commit: { cardId: plate.id, widthCells: 14, heightCells: 6 },
    });
  });

  it("counts a real size change and commits it on release", () => {
    const started = begin();
    const grown = act(started.state, {
      kind: "resizeMove",
      cardId: "plate",
      edge: "e",
      worldPoint: { x: CELL_SIZE * 2, y: 0 },
    });
    expect(grown.state.rerouteCount).toBe(1);
    expect(grown.state.phase).toMatchObject({
      preview: { widthCells: 14, heightCells: 6 },
    });

    const ended = act(grown.state, {
      kind: "resizeEnd",
      cardId: "plate",
      edge: "e",
      worldPoint: { x: CELL_SIZE * 2, y: 0 },
    });
    expect(ended.state.phase).toEqual({ kind: "idle" });
    expect(ended.state.rerouteCount).toBe(2);
    expect(kinds(ended.effects)).toEqual([
      "setStoreResizingCard",
      "commitResizeCard",
    ]);
  });

  it("drops a resize that did not change size, and cancel never commits", () => {
    const started = begin();
    const ended = act(started.state, {
      kind: "resizeEnd",
      cardId: "plate",
      edge: "e",
      worldPoint: { x: 2, y: 0 },
    });
    expect(ended.state.phase).toEqual({ kind: "idle" });
    expect(ended.state.rerouteCount).toBe(0);
    expect(kinds(ended.effects)).toEqual(["setStoreResizingCard"]);

    const again = begin();
    const moved = act(again.state, {
      kind: "resizeMove",
      cardId: "plate",
      edge: "se",
      worldPoint: { x: CELL_SIZE, y: CELL_SIZE },
    });
    const cancelled = act(moved.state, { kind: "cancelGesture" });
    expect(cancelled.state.phase).toEqual({ kind: "idle" });
    expect(kinds(cancelled.effects)).toEqual(["setStoreResizingCard"]);
    expect(cancelled.state.rerouteCount).toBe(moved.state.rerouteCount);
  });
});

describe("connect", () => {
  const source = card("source", 2, 2, {
    kind: "operator",
    widthCells: 12,
    heightCells: 6,
    ports: [port("out", "output")],
  });
  const sink = card("sink", 18, 2, {
    kind: "operator",
    widthCells: 12,
    heightCells: 6,
    ports: [port("in", "input")],
  });
  const cards = [source, sink];
  const fromPort = source.ports[0]!;
  const sinkCentre = portAnchorCenter(sink, sink.ports[0]!, false);

  function begin(cursor = { x: 0, y: 0 }) {
    return act(initial, {
      kind: "startConnect",
      clientPoint: cursor,
      pointerId: 5,
      fromCardId: "source",
      fromPort,
      cursor,
      cards,
      surfaces: {},
      punched: false,
    });
  }

  it.each([
    { travel: 0, connects: false },
    { travel: DRAG_THRESHOLD_PX - 1, connects: false },
    { travel: DRAG_THRESHOLD_PX, connects: true },
  ])(
    "gates magnetic wiring at minimum zoom after $travel CSS pixels of travel",
    ({ travel, connects }) => {
      const zoom = 0.15;
      const nearby = { ...sink, col: 16 };
      const cursor = portAnchorCenter(source, fromPort, true);
      const clientPoint = { x: 100, y: 100 };
      const wire = {
        pointerId: 5,
        cards: [source, nearby],
        surfaces: {},
        punched: true,
      };
      const down = act(initial, {
        kind: "startConnect",
        ...wire,
        fromCardId: source.id,
        fromPort,
        clientPoint,
        cursor,
      });
      const end = { ...clientPoint, x: clientPoint.x + travel };

      const moved = act(down.state, {
        kind: "connectMove",
        ...wire,
        zoom,
        clientPoint: end,
        cursor: { ...cursor, x: cursor.x + travel / zoom },
        now: 1,
      });
      const up = act(moved.state, {
        kind: "connectEnd",
        ...wire,
        clientPoint: end,
        isCancel: false,
      });

      expect(down.state.phase).toMatchObject({ target: null });
      expect(moved.state.phase).toMatchObject({
        target: connects ? { cardId: nearby.id } : null,
      });
      expect(kinds(up.effects).includes("commitConnect")).toBe(connects);
    },
  );

  it.each([
    { travel: TOUCH_SLOP_PX - 1, connects: false },
    { travel: TOUCH_SLOP_PX, connects: true },
    { travel: 20, connects: true },
  ])(
    "remembers $travel px of touch travel on return to an adjacent punched port",
    ({ travel, connects }) => {
      const zoom = 0.15;
      const adjacent = { ...sink, col: source.col + source.widthCells };
      const cursor = portAnchorCenter(source, fromPort, true);
      const target = portAnchorCenter(adjacent, adjacent.ports[0]!, true);
      const wire = {
        pointerId: 5,
        cards: [source, adjacent],
        surfaces: {},
        punched: true,
      };
      const down = act(initial, {
        kind: "startConnect",
        ...wire,
        fromCardId: source.id,
        fromPort,
        clientPoint: { x: 100, y: 100 },
        cursor,
        asSecondFinger: finger(5, 100, 100, { cardId: source.id }),
      });
      const away = act(down.state, {
        kind: "connectMove",
        ...wire,
        zoom,
        clientPoint: { x: 100, y: 100 + travel },
        cursor: { x: cursor.x, y: cursor.y + travel / zoom },
        now: 1,
      });
      // The target is only 6.6 CSS pixels from the press at minimum zoom.
      const end = { x: 100 + (target.x - cursor.x) * zoom, y: 100 };

      const back = act(away.state, {
        kind: "connectMove",
        ...wire,
        zoom,
        clientPoint: end,
        cursor: target,
        now: 2,
      });
      const lifted = act(back.state, {
        kind: "connectEnd",
        ...wire,
        clientPoint: end,
        isCancel: false,
      });

      expect(back.state.phase).toMatchObject({
        target: { cardId: adjacent.id },
      });
      expect(lifted.state.phase.kind).toBe("idle");
      expect(kinds(lifted.effects)).not.toContain("notifyConnectDropEmpty");
      if (connects) {
        expect(kinds(lifted.effects)).toContain("commitConnect");
        expect(kinds(lifted.effects)).not.toContain("openPortChooser");
      } else {
        expect(lifted.effects).toContainEqual({
          kind: "openPortChooser",
          cardId: source.id,
          portKey: "output:out",
        });
        expect(kinds(lifted.effects)).not.toContain("commitConnect");
      }
    },
  );

  it("never opens the chooser for a mouse click on a port", () => {
    const lifted = act(begin().state, {
      kind: "connectEnd",
      cards,
      surfaces: {},
      punched: false,
      pointerId: 5,
      clientPoint: { x: 0, y: 0 },
      isCancel: false,
    });
    expect(kinds(lifted.effects)).not.toContain("openPortChooser");
  });

  it.each([0.15, 0.5, 1, 2])(
    "captures and retains a wire target in screen pixels at zoom %f",
    (zoom) => {
      const move = (offset: number) =>
        ({
          kind: "connectMove",
          clientPoint: {
            x: sinkCentre.x * zoom + offset,
            y: sinkCentre.y * zoom,
          },
          now: 0,
          pointerId: 5,
          zoom,
          cards,
          surfaces: {},
          punched: false,
          cursor: { x: sinkCentre.x + offset / zoom, y: sinkCentre.y },
        }) as const;
      const start = begin();

      const outside = act(start.state, move(22.5));

      expect(outside.state.phase).toMatchObject({ target: null });

      const inside = act(outside.state, move(21));

      expect(inside.state.phase).toMatchObject({ target: { cardId: "sink" } });

      const held = act(inside.state, move(22.5));

      expect(held.state.phase).toMatchObject({ target: { cardId: "sink" } });

      const released = act(held.state, move(26));

      expect(released.state.phase).toMatchObject({ target: null });
    },
  );

  it("snaps to a port inside the radius and commits that connection", () => {
    expect(WIRE_SNAP_RADIUS).toBe(22);
    const far = begin();
    expect(far.state.phase).toMatchObject({
      kind: "connectingPipe",
      target: null,
    });
    expect(far.effects[0]).toEqual({
      kind: "setStoreActivePortKey",
      key: null,
    });
    expect(far.effects[1]).toMatchObject({ gesture: "connect", pointerId: 5 });

    const near = act(far.state, {
      kind: "connectMove",
      clientPoint: sinkCentre,
      now: 0,
      pointerId: 5,
      cursor: { x: sinkCentre.x + 4, y: sinkCentre.y },
      cards,
      surfaces: {},
      punched: false,
    });
    expect(near.state.phase).toMatchObject({
      target: { cardId: "sink", port: { id: "in" } },
    });
    expect(kinds(near.effects)).toEqual(["setStoreActivePortKey"]);

    const held = act(near.state, {
      kind: "connectMove",
      clientPoint: { x: 0, y: 0 },
      now: 0,
      pointerId: 9,
      cursor: { x: 0, y: 0 },
      cards,
      surfaces: {},
      punched: false,
    });
    expect(held.state).toBe(near.state);

    const committed = act(near.state, {
      kind: "connectEnd",
      cards,
      surfaces: {},
      punched: false,
      pointerId: 5,
      clientPoint: { x: 12, y: 14 },
      isCancel: false,
    });
    expect(committed.state.phase).toEqual({ kind: "idle" });
    expect(committed.effects[2]).toEqual({
      kind: "commitConnect",
      ends: {
        sourceCardId: "source",
        sourcePortId: "out",
        targetCardId: "sink",
        targetPortId: "in",
      },
    });
    expect(committed.state.lastConnectDropEmpty).toBeNull();
  });

  it("records an empty drop and ignores a cancelled release", () => {
    const started = begin({ x: 1040, y: 1080 });
    const dropped = act(started.state, {
      kind: "connectEnd",
      cards,
      surfaces: {},
      punched: false,
      pointerId: 5,
      clientPoint: { x: 3, y: 4 },
      isCancel: false,
    });
    expect(dropped.state.lastConnectDropEmpty).toEqual({
      sourceCardId: "source",
      sourcePortId: "out",
      direction: "downstream",
      worldPoint: { x: 1040, y: 1080 },
      targetCell: { col: 41, row: 43 },
      slot: { col: 42, row: 42, widthCells: 12, heightCells: 6 },
      ghostOrigin: { x: 42 * CELL_SIZE, y: 42 * CELL_SIZE },
      clientPoint: { x: 3, y: 4 },
    });
    expect(kinds(dropped.effects)).toEqual([
      "detachWindowGesture",
      "setStoreActivePortKey",
      "notifyConnectDropEmpty",
    ]);

    const again = begin();
    const cancelled = act(again.state, {
      kind: "connectEnd",
      cards,
      surfaces: {},
      punched: false,
      pointerId: 5,
      clientPoint: { x: 1, y: 1 },
      isCancel: true,
    });
    expect(cancelled.state.phase).toEqual({ kind: "idle" });
    expect(cancelled.state.lastConnectDropEmpty).toBeNull();
    expect(kinds(cancelled.effects)).toEqual([
      "detachWindowGesture",
      "setStoreActivePortKey",
    ]);
  });

  it("drops a wire over a section, which takes the card the ghost showed", () => {
    // A section spanning cols 20..50, rows 20..44, and the release aimed at
    // its middle. The ghost lands there because annotations are not
    // obstacles; the release must not then collide with the section card.
    const section = card("section", 20, 20, {
      kind: "annotation",
      widthCells: 30,
      heightCells: 24,
    });
    const surfaces: Record<string, CellCardSurfaceData> = {
      section: {
        kind: "annotation",
        variant: "section",
        color: "slate",
        title: "Ingest",
        bodyText: "",
        layer: "under-cards",
      },
    };
    const overSection = { x: 35 * CELL_SIZE, y: 30 * CELL_SIZE };
    const started = act(initial, {
      kind: "startConnect",
      clientPoint: overSection,
      pointerId: 5,
      fromCardId: "source",
      fromPort,
      cursor: overSection,
      cards: [...cards, section],
      surfaces,
      punched: false,
    });
    const dropped = act(started.state, {
      kind: "connectEnd",
      cards: [...cards, section],
      surfaces,
      punched: false,
      pointerId: 5,
      clientPoint: { x: 3, y: 4 },
      isCancel: false,
    });
    const slot = dropped.state.lastConnectDropEmpty?.slot;
    expect(slot).toMatchObject({ widthCells: 12, heightCells: 6 });
    // Inside the section, where the landing outline was shown.
    expect(slot!.col).toBeGreaterThanOrEqual(20);
    expect(slot!.col + 12).toBeLessThanOrEqual(50);
    expect(slot!.row).toBeGreaterThanOrEqual(20);
    expect(slot!.row + 6).toBeLessThanOrEqual(44);
    expect(kinds(dropped.effects)).toContain("notifyConnectDropEmpty");
  });

  it("moves the drop card cell by cell like a dragged card and drops it where it was shown", () => {
    // Empty canvas below both cards; the footprint's socket is 37.5 below its
    // top-left, so this cursor puts the card exactly on col 20, row 24.
    const y = 24 * CELL_SIZE + 37.5;
    const at = (cells: number) => ({ x: (20 + cells) * CELL_SIZE, y });
    const move = (
      state: CellCanvasInteractionState,
      cells: number,
      now: number,
    ) =>
      act(state, {
        kind: "connectMove",
        clientPoint: at(cells),
        now,
        pointerId: 5,
        cursor: at(cells),
        cards,
        surfaces: {},
        punched: false,
      });
    const ghostOf = (state: CellCanvasInteractionState) =>
      state.phase.kind === "connectingPipe" ? state.phase.ghost : undefined;

    const start = begin(at(0));
    expect(ghostOf(start.state)?.slot).toMatchObject({ col: 20, row: 24 });

    // Past the half-way line but inside the hysteresis: the card stays put.
    const nudged = move(start.state, 0.6, 100);
    expect(ghostOf(nudged.state)?.slot.col).toBe(20);
    expect(kinds(nudged.effects)).not.toContain("scheduleDragFrame");

    // Past the hysteresis it takes the next cell and glides there.
    const hopped = move(nudged.state, 0.8, 200);
    const hop = ghostOf(hopped.state);
    expect(hop?.slot.col).toBe(21);
    expect(hop?.settle).toMatchObject({
      active: true,
      current: { x: 20 * CELL_SIZE },
      to: { x: 21 * CELL_SIZE },
    });
    expect(kinds(hopped.effects)).toContain("scheduleDragFrame");
    const index = indexGraph({ cards, pipes: [] }, {});
    const midway = act(hopped.state, { kind: "dragTick", now: 260, index });
    const glide = ghostOf(midway.state)?.settle.current.x ?? NaN;
    expect(glide).toBeGreaterThan(20 * CELL_SIZE);
    expect(glide).toBeLessThan(21 * CELL_SIZE);
    const landed = act(midway.state, { kind: "dragTick", now: 5000, index });
    expect(ghostOf(landed.state)?.settle).toMatchObject({
      active: false,
      current: { x: 21 * CELL_SIZE },
    });

    // Nearer col 20 than 21, but still inside 21's hysteresis: the release
    // places the card in the cell it was shown in, not the cursor's nearest.
    const back = move(landed.state, 0.3, 5100);
    const dropped = act(back.state, {
      kind: "connectEnd",
      cards,
      surfaces: {},
      punched: false,
      pointerId: 5,
      clientPoint: { x: 0, y: 0 },
      isCancel: false,
    });
    expect(dropped.state.lastConnectDropEmpty?.slot).toMatchObject({
      col: 21,
      row: 24,
    });
  });

  it("skips a port the caller rejects", () => {
    const started = begin();

    const rejected = act(started.state, {
      kind: "connectMove",
      pointerId: 5,
      now: 1,
      clientPoint: sinkCentre,
      cursor: sinkCentre,
      cards,
      surfaces: {},
      punched: false,
      canConnect: () => false,
    });

    expect(rejected.state.phase).toMatchObject({ target: null });
  });
});

describe("exclusive gestures", () => {
  it("cancels a resize without committing when a connection starts", () => {
    const plate = card("plate", 0, 0, { widthCells: 12, heightCells: 6 });
    const resizing = act(initial, {
      kind: "startResize",
      card: plate,
      edge: "s",
      startWorld: { x: 0, y: 0 },
      editable: true,
    });
    const connecting = act(resizing.state, {
      kind: "startConnect",
      clientPoint: { x: 10, y: 10 },
      pointerId: 2,
      fromCardId: "plate",
      fromPort: port("out", "output"),
      cursor: { x: 10, y: 10 },
      cards: [plate],
      surfaces: {},
      punched: false,
    });
    expect(kinds(connecting.effects).slice(0, 2)).toEqual([
      "setStoreResizingCard",
      "setStoreActivePortKey",
    ]);
    expect(connecting.effects[0]).toEqual({
      kind: "setStoreResizingCard",
      cardId: null,
    });
    expect(kinds(connecting.effects)).not.toContain("commitResizeCard");
    expect(connecting.state.phase.kind).toBe("connectingPipe");
  });

  it("leaves idle state untouched", () => {
    expect(act(initial, { kind: "cancelGesture" }).state).toBe(initial);
    expect(
      act(initial, {
        kind: "dragTick",
        now: 1,
        index: indexGraph({ cards: [], pipes: [] }, {}),
      }).state,
    ).toBe(initial);
  });

  it("ignores dragTick before pointer movement crosses the drag threshold", () => {
    const solo = sceneOf([card("loose", 4, 2)]);
    const pressed = act(initial, press(solo, "loose"));
    expect(pressed.state.phase).toMatchObject({
      kind: "draggingCards",
      movedBeyondClick: false,
    });
    const ticked = act(pressed.state, {
      kind: "dragTick",
      now: 16,
      index: solo.index,
    });
    expect(ticked.state).toBe(pressed.state);
    expect(ticked.state.dragFrame).toBeNull();
    expect(ticked.effects).toEqual([]);
  });
});

function finger(
  pointerId: number,
  x: number,
  y: number,
  patch: Partial<CellTouchDownAction> = {},
): CellTouchDownAction {
  return {
    kind: "touchDown",
    pointerId,
    isPrimary: true,
    clientPoint: { x, y },
    cardId: null,
    now: 0,
    viewport: { x: 0, y: 0, zoom: 1 },
    origin: { x: 0, y: 0 },
    minZoom: 0.15,
    maxZoom: 2,
    ...patch,
  };
}

describe("touch", () => {
  it("clears the selection only when a background tap lifts", () => {
    const down = act(initial, finger(3, 50, 50));
    expect(down.state.phase).toMatchObject({
      kind: "touchPress",
      cardId: null,
    });
    expect(kinds(down.effects)).toEqual(["attachWindowGesture"]);
    expect(down.effects[0]).toMatchObject({ gesture: "touchPress" });

    const wobble = act(down.state, {
      kind: "touchPressMove",
      pointerId: 3,
      clientPoint: { x: 50 + TOUCH_SLOP_PX - 1, y: 50 },
    });
    expect(wobble.effects).toEqual([]);

    const lifted = act(wobble.state, {
      kind: "touchPressEnd",
      pointerId: 3,
      isCancel: false,
      now: 120,
    });
    expect(lifted.state.phase).toEqual({ kind: "idle" });
    expect(kinds(lifted.effects)).toEqual([
      "detachWindowGesture",
      "clearSelection",
      "invokePaneClick",
    ]);
  });

  it("selects a card whose plate is tapped", () => {
    const down = act(initial, finger(3, 50, 50, { cardId: "loose" }));
    const lifted = act(down.state, {
      kind: "touchPressEnd",
      pointerId: 3,
      isCancel: false,
      now: 120,
    });
    expect(lifted.effects).toEqual([
      { kind: "detachWindowGesture" },
      {
        kind: "commitSelection",
        selection: { cardIds: ["loose"], pipeIds: [] },
      },
    ]);
  });

  it("pans past the slop without touching the selection or jumping", () => {
    const down = act(initial, finger(3, 50, 50, { cardId: "loose" }));
    const panned = runEffectSequence(cellCanvasInteractionReducer, down.state, [
      { kind: "touchPressMove", pointerId: 3, clientPoint: { x: 62, y: 55 } },
      { kind: "panMove", pointerId: 3, clientPoint: { x: 70, y: 55 } },
      { kind: "panEnd", pointerId: 3 },
    ]);
    expect(panned.effects).toEqual([
      { kind: "detachWindowGesture" },
      { kind: "panViewportBy", dx: 12, dy: 5 },
      { kind: "attachWindowGesture", gesture: "pan", pointerId: 3 },
      { kind: "panViewportBy", dx: 8, dy: 0 },
      { kind: "detachWindowGesture" },
    ]);
    expect(panned.state.phase).toEqual({ kind: "idle" });
  });

  it("leaves a long press's lift to the canvas menu", () => {
    for (const cardId of [null, "loose"]) {
      const down = act(initial, finger(3, 50, 50, { cardId, now: 1000 }));
      const lifted = act(down.state, {
        kind: "touchPressEnd",
        pointerId: 3,
        isCancel: false,
        now: 1000 + TOUCH_LONG_PRESS_MS,
      });
      expect(lifted.state.phase).toEqual({ kind: "idle" });
      expect(kinds(lifted.effects)).toEqual(["detachWindowGesture"]);
    }
  });

  it("keeps a multi-selection under a long press on a header", () => {
    const solo = sceneOf([card("loose", 4, 2), card("stack", 20, 2)]);
    const action = press(solo, "loose", {
      touch: true,
      now: 1000,
      wasSelectedBefore: true,
      selectedCardIds: new Set(["loose", "stack"]),
    });
    const held = act(act(initial, action).state, {
      kind: "dragUp",
      foreground: solo.graph.cards,
      pointerId: 1,
      now: 1000 + TOUCH_LONG_PRESS_MS,
    });
    expect(kinds(held.effects)).not.toContain("commitSelection");
    const tapped = act(act(initial, action).state, {
      kind: "dragUp",
      foreground: solo.graph.cards,
      pointerId: 1,
      now: 1100,
    });
    expect(kinds(tapped.effects)).toContain("commitSelection");
  });

  it("recovers from a cancelled press without a tap", () => {
    const down = act(initial, finger(3, 50, 50));
    const cancelled = act(down.state, {
      kind: "touchPressEnd",
      pointerId: 3,
      isCancel: true,
      now: 120,
    });
    expect(cancelled.state.phase).toEqual({ kind: "idle" });
    expect(kinds(cancelled.effects)).toEqual(["detachWindowGesture"]);
  });

  it("pinches about the first midpoint and hands the pan to the finger left down", () => {
    const view = { x: 100, y: 40, zoom: 1 };
    const one = act(initial, finger(1, 100, 100, { viewport: view }));
    const two = act(
      one.state,
      finger(2, 200, 100, { viewport: view, origin: { x: 0, y: 0 } }),
    );
    expect(two.state.phase).toMatchObject({
      kind: "pinching",
      startDistance: 100,
      anchorWorld: { x: 50, y: 60 },
    });
    expect(kinds(two.effects)).toEqual([
      "detachWindowGesture",
      "attachWindowGesture",
    ]);
    expect(two.effects[1]).toMatchObject({
      gesture: "pinch",
      pointerIds: [1, 2],
    });

    // Spread to twice the distance: zoom doubles about the midpoint (150, 100),
    // which still shows world (50, 60).
    const spread = act(two.state, {
      kind: "pinchMove",
      pointerId: 2,
      clientPoint: { x: 250, y: 100 },
    });
    const wide = act(spread.state, {
      kind: "pinchMove",
      pointerId: 1,
      clientPoint: { x: 50, y: 100 },
    });
    expect(wide.effects).toEqual([
      { kind: "setViewport", viewport: { x: 50, y: -20, zoom: 2 } },
    ]);

    // Spreading further holds at the zoom ceiling and keeps the anchor.
    const beyond = act(wide.state, {
      kind: "pinchMove",
      pointerId: 2,
      clientPoint: { x: 450, y: 100 },
    });
    expect(beyond.effects[0]).toMatchObject({
      viewport: { zoom: 2 },
    });

    const lifted = act(beyond.state, {
      kind: "pinchEnd",
      pointerId: 1,
      isCancel: false,
    });
    expect(lifted.state.phase).toEqual({
      kind: "panning",
      pointerId: 2,
      lastClient: { x: 450, y: 100 },
      touch: true,
    });
    expect(kinds(lifted.effects)).not.toContain("clearSelection");
    const continued = act(lifted.state, {
      kind: "panMove",
      pointerId: 2,
      clientPoint: { x: 455, y: 101 },
    });
    expect(continued.effects).toEqual([
      { kind: "panViewportBy", dx: 5, dy: 1 },
    ]);
  });

  it("starts a pinch from a finger pan, and ends it whole on pointercancel", () => {
    const panning = runEffectSequence(cellCanvasInteractionReducer, initial, [
      finger(1, 0, 0),
      { kind: "touchPressMove", pointerId: 1, clientPoint: { x: 20, y: 0 } },
    ]).state;
    expect(panning.phase).toMatchObject({ kind: "panning", touch: true });
    const pinching = act(panning, finger(2, 120, 0));
    expect(pinching.state.phase).toMatchObject({
      kind: "pinching",
      a: { pointerId: 1, client: { x: 20, y: 0 } },
    });
    expect(act(pinching.state, finger(5, 300, 300)).state).toBe(pinching.state);
    const cancelled = act(pinching.state, {
      kind: "pinchEnd",
      pointerId: 2,
      isCancel: true,
    });
    expect(cancelled.state.phase).toEqual({ kind: "idle" });
    expect(kinds(cancelled.effects)).toEqual(["detachWindowGesture"]);
  });

  it("does not pinch from a mouse pan", () => {
    const mousePan = act(initial, middlePress(1)).state;
    expect(act(mousePan, finger(2, 10, 10)).state).toBe(mousePan);
  });

  it("puts a header drag back when a second finger pinches", () => {
    const solo = sceneOf([card("loose", 4, 2)]);
    const pressed = act(initial, press(solo, "loose", { touch: true }));
    const dragged = act(pressed.state, {
      kind: "dragMove",
      pointerId: 1,
      clientPoint: { x: 40, y: 0 },
      worldPoint: { x: 40, y: 0 },
      now: 10,
      openSpread: null,
    });
    expect(dragPhase(dragged.state).movedBeyondClick).toBe(true);
    const pinch = act(
      dragged.state,
      press(solo, "loose", {
        pointerId: 2,
        touch: true,
        asSecondFinger: finger(2, 140, 0, { cardId: "loose" }),
      }),
    );
    expect(pinch.state.phase).toMatchObject({
      kind: "pinching",
      a: { pointerId: 1, client: { x: 40, y: 0 } },
      b: { pointerId: 2 },
    });
    expect(pinch.state.dragFrame).toBeNull();
    expect(kinds(pinch.effects)).toEqual(
      expect.arrayContaining([
        "setStoreDraggingCards",
        "notifyDragProgress",
        "attachWindowGesture",
      ]),
    );
    expect(kinds(pinch.effects)).not.toContain("commitMoveCards");
  });

  it("lets a first finger on a header press start an ordinary drag", () => {
    const solo = sceneOf([card("loose", 4, 2)]);
    const pressed = act(
      initial,
      press(solo, "loose", {
        touch: true,
        asSecondFinger: finger(1, 0, 0, { cardId: "loose" }),
      }),
    );
    expect(dragPhase(pressed.state)).toMatchObject({ touch: true });
  });
});
