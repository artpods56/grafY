// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  BASE_UI_PORTAL_ATTR,
  CANVAS_FIT_CLEARANCE_ATTR,
  CELL_CANVAS_ATTR,
  CELL_CANVAS_CHROME_ATTR,
  CELL_CANVAS_CHROME_SELECTOR,
  CELL_CANVAS_SELECTOR,
  CELL_CARD_ATTR,
  CELL_CARD_ID_ATTR,
  CELL_CARD_SELECTOR,
  CELL_NOWHEEL_ATTR,
  CELL_TOUCH_PAN_ATTR,
  DOCKED_JOIN_ATTR,
  EDGE_SELECTOR_PILL_ATTR,
  INPUT_NODE_ID_ATTR,
  PIPE_HIT_ATTR,
  canvasChromeProps,
  fitClearanceProps,
  isOnCanvasPane,
} from "./canvas-dom-contract";

function source(relative: string): string {
  return readFileSync(
    fileURLToPath(new URL(relative, import.meta.url)),
    "utf8",
  );
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("canvas DOM contract", () => {
  it("spells every attribute the way the canvas renders it", () => {
    // The canvas owns these names; a rename there must fail here, not in a
    // right-click or a drop that silently stops finding its target.
    const canvas = source("../../cell-canvas/CellCanvas.tsx");
    expect(canvas).toContain(`${CELL_CANVAS_ATTR}="true"`);
    expect(canvas).toContain(CELL_TOUCH_PAN_ATTR);
    expect(source("../../cell-canvas/CellPipeInspector.tsx")).toContain(
      `${CELL_CANVAS_CHROME_ATTR}="true"`,
    );
    const operatorCard = source("../../cell-canvas/cards/CellOperatorCard.tsx");
    expect(
      source("../../cell-canvas/cards/CellExecutionAppendix.tsx"),
    ).toContain(`${CELL_TOUCH_PAN_ATTR}="true"`);
    const allCanvasSource = [
      canvas,
      source("../../cell-canvas/CellGlassOverlays.tsx"),
      source("../../cell-canvas/cell-glass-stage.tsx"),
      operatorCard,
    ].join("\n");
    for (const attribute of [
      CELL_CARD_ATTR,
      CELL_CARD_ID_ATTR,
      EDGE_SELECTOR_PILL_ATTR,
      DOCKED_JOIN_ATTR,
      PIPE_HIT_ATTR,
      INPUT_NODE_ID_ATTR,
    ]) {
      expect(allCanvasSource, attribute).toContain(attribute);
    }
    expect(source("../../cell-canvas/use-cell-viewport.ts")).toContain(
      `[${CELL_NOWHEEL_ATTR}]`,
    );
    expect(CANVAS_FIT_CLEARANCE_ATTR).toBe("data-canvas-fit-clearance");
    expect(BASE_UI_PORTAL_ATTR).toBe("data-base-ui-portal");
  });

  it("matches the Library drop hit-test, which may not import the shell", () => {
    const hitTest = source("../../artifacts/artifact-drop-hit-test.ts");
    expect(hitTest).toContain(`"[${INPUT_NODE_ID_ATTR}]"`);
    expect(hitTest).toContain(`"[${BASE_UI_PORTAL_ATTR}]"`);
    expect(hitTest).toContain(`'${CELL_CANVAS_SELECTOR}'`);
  });

  it("builds selectors that match the flag value", () => {
    document.body.innerHTML = `
      <div data-cell-canvas="true">
        <div data-cell-card="true" data-card-id="a"><span class="t"></span></div>
      </div>`;
    const title = document.querySelector(".t")!;
    expect(
      title.closest(CELL_CARD_SELECTOR)?.getAttribute(CELL_CARD_ID_ATTR),
    ).toBe("a");
    expect(title.closest(CELL_CANVAS_SELECTOR)).not.toBeNull();
    expect(title.closest(CELL_CANVAS_CHROME_SELECTOR)).toBeNull();
  });

  it("offers the chrome and clearance flags as spreadable props", () => {
    expect(canvasChromeProps).toEqual({ "data-cell-canvas-chrome": "true" });
    expect(fitClearanceProps).toEqual({ "data-canvas-fit-clearance": "true" });
  });

  it("tells the pane apart from chrome over it and from the page outside", () => {
    document.body.innerHTML = `
      <div data-cell-canvas="true">
        <div class="pane"></div>
        <div data-cell-canvas-chrome="true"><button class="chrome"></button></div>
      </div>
      <div class="outside"></div>`;
    expect(isOnCanvasPane(document.querySelector(".pane"))).toBe(true);
    expect(isOnCanvasPane(document.querySelector(".chrome"))).toBe(false);
    expect(isOnCanvasPane(document.querySelector(".outside"))).toBe(false);
    expect(isOnCanvasPane(null)).toBe(false);
  });
});
