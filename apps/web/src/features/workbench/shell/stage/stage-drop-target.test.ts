import { describe, expect, it } from "vitest";

import {
  IDLE_PANE_DRAG,
  reducePaneDrag,
  resolveStageDropTarget,
  type PaneDragAction,
  type PaneDragEffect,
  type PaneDragState,
  type StageDropInput,
} from "./stage-drop-target";

/** `r(a, c(b, c))` on a 1000 × 600 Stage. */
const THREE: StageDropInput["panes"] = [
  { paneId: "a", rect: { x: 0, y: 0, w: 0.5, h: 1 } },
  { paneId: "b", rect: { x: 0.5, y: 0, w: 0.5, h: 0.5 } },
  { paneId: "c", rect: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 } },
];

function at(
  pointerX: number,
  pointerY: number,
  overrides: Partial<StageDropInput> = {},
) {
  return resolveStageDropTarget({
    containerWidth: 1000,
    containerHeight: 600,
    panes: THREE,
    draggedPaneId: "c",
    pointerX,
    pointerY,
    ...overrides,
  });
}

describe("resolveStageDropTarget", () => {
  it("docks across a whole Stage edge inside the outer band", () => {
    expect(at(500, 590)).toEqual({
      target: { kind: "root", side: "bottom" },
      previewRect: { x: 0, y: 0.65, w: 1, h: 0.35 },
      label: "Dock across bottom",
    });
    expect(at(500, 10)?.target).toEqual({ kind: "root", side: "top" });
    expect(at(5, 300)).toMatchObject({
      target: { kind: "root", side: "left" },
      label: "Dock full left",
    });
    expect(at(990, 300)?.label).toBe("Dock full right");
    // The dragged pane's own edge still docks along the Stage.
    expect(at(800, 595)?.target).toEqual({ kind: "root", side: "bottom" });
  });

  it("takes half the Stage when docking one of two panes", () => {
    const two = [
      { paneId: "a", rect: { x: 0, y: 0, w: 0.5, h: 1 } },
      { paneId: "b", rect: { x: 0.5, y: 0, w: 0.5, h: 1 } },
    ];
    expect(
      at(500, 595, { panes: two, draggedPaneId: "a" })?.previewRect,
    ).toEqual({ x: 0, y: 0.5, w: 1, h: 0.5 });
  });

  it("narrows the outer band on a small Stage", () => {
    // 8% of 200 is 16px, so 20px from the edge is already inside a pane.
    const small = { containerWidth: 400, containerHeight: 200 };
    expect(at(200, 180, small)?.target.kind).toBe("pane");
    expect(at(200, 190, small)?.target).toEqual({
      kind: "root",
      side: "bottom",
    });
  });

  it("docks beside a pane near its edge", () => {
    // 10% into pane a from its right edge, well away from the Stage edge.
    expect(at(450, 300)).toEqual({
      target: { kind: "pane", paneId: "a", zone: "right" },
      previewRect: { x: 0.25, y: 0, w: 0.25, h: 1 },
      label: "Move right",
    });
    expect(at(750, 40, { draggedPaneId: "a" })).toEqual({
      target: { kind: "pane", paneId: "b", zone: "top" },
      previewRect: { x: 0.5, y: 0, w: 0.5, h: 0.25 },
      label: "Move above",
    });
    expect(at(750, 280, { draggedPaneId: "a" })?.label).toBe("Move below");
    expect(at(60, 300)?.label).toBe("Move left");
  });

  it("swaps in a pane's centre", () => {
    expect(at(250, 300)).toEqual({
      target: { kind: "pane", paneId: "a", zone: "center" },
      previewRect: THREE[0]?.rect,
      label: "Swap panes",
    });
  });

  it("finds nothing on the dragged pane, outside the Stage, or in a lone pane's edge", () => {
    expect(at(750, 450)).toBeNull();
    expect(at(-5, 300)).toBeNull();
    expect(at(500, 300, { containerWidth: 0 })).toBeNull();
    const lone = [{ paneId: "a", rect: { x: 0, y: 0, w: 1, h: 1 } }];
    expect(at(500, 595, { panes: lone, draggedPaneId: "a" })).toBeNull();
  });
});

describe("reducePaneDrag", () => {
  const preview = at(250, 300);
  function drive(...actions: PaneDragAction[]) {
    const effects: PaneDragEffect[] = [];
    let state: PaneDragState = IDLE_PANE_DRAG;
    for (const action of actions) {
      state = reducePaneDrag(state, action, (effect) => effects.push(effect));
    }
    return { state, effects };
  }
  const press: PaneDragAction = {
    kind: "press",
    paneId: "c",
    pointerId: 1,
    x: 100,
    y: 100,
  };

  it("stays a press until the pointer travels the threshold", () => {
    const short = drive(press, {
      kind: "move",
      pointerId: 1,
      x: 104,
      y: 103,
      preview,
    });
    expect(short.state.kind).toBe("pressed");
    // A release before the drag starts moves nothing: it was a click.
    expect(drive(press, { kind: "release", pointerId: 1 }).effects).toEqual([]);
  });

  it("drags, follows the drop under the pointer, and moves on release", () => {
    const dragged = drive(
      press,
      { kind: "move", pointerId: 1, x: 110, y: 100, preview: null },
      { kind: "move", pointerId: 1, x: 250, y: 300, preview },
    );
    expect(dragged.state).toEqual({
      kind: "dragging",
      paneId: "c",
      pointerId: 1,
      preview,
    });
    const dropped = drive(
      press,
      { kind: "move", pointerId: 1, x: 250, y: 300, preview },
      { kind: "move", pointerId: 2, x: 0, y: 0, preview: null },
      { kind: "release", pointerId: 1 },
    );
    expect(dropped.state).toBe(IDLE_PANE_DRAG);
    expect(dropped.effects).toEqual([
      { kind: "move_pane", paneId: "c", target: preview?.target },
    ]);
  });

  it("drops nothing over no target, or after Escape", () => {
    expect(
      drive(
        press,
        { kind: "move", pointerId: 1, x: 300, y: 300, preview: null },
        { kind: "release", pointerId: 1 },
      ).effects,
    ).toEqual([]);
    const cancelled = drive(
      press,
      { kind: "move", pointerId: 1, x: 250, y: 300, preview },
      { kind: "cancel" },
      { kind: "release", pointerId: 1 },
    );
    expect(cancelled.state).toBe(IDLE_PANE_DRAG);
    expect(cancelled.effects).toEqual([]);
  });

  it("keeps the same state while the drop under the pointer is unchanged", () => {
    const first = drive(press, {
      kind: "move",
      pointerId: 1,
      x: 250,
      y: 300,
      preview,
    }).state;
    const again = reducePaneDrag(
      first,
      { kind: "move", pointerId: 1, x: 251, y: 301, preview: at(251, 301) },
      () => {},
    );
    expect(again).toBe(first);
  });
});
