// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { redrawRoot, screenshotCrop } from "./capture-screenshot";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("screenshotCrop", () => {
  it("pads the element and stays inside the viewport", () => {
    expect(
      screenshotCrop(
        { x: 10, y: 300, width: 100, height: 40 },
        { width: 800, height: 600 },
      ),
    ).toEqual({ x: 0, y: 252, width: 158, height: 136 });
  });

  it("keeps a box for an element outside the viewport", () => {
    const crop = screenshotCrop(
      { x: 2000, y: 2000, width: 10, height: 10 },
      { width: 800, height: 600 },
    );
    expect(crop.width).toBe(1);
    expect(crop.height).toBe(1);
  });
});

describe("redrawRoot", () => {
  function setupTarget(parentStyle: { overflow: string; transform?: string }) {
    const parent = document.createElement("div");
    parent.style.overflow = parentStyle.overflow;
    if (parentStyle.transform) parent.style.transform = parentStyle.transform;
    const target = document.createElement("button");
    parent.append(target);
    document.body.append(parent);

    parent.getBoundingClientRect = () => new DOMRect(100, 100, 500, 400);
    target.getBoundingClientRect = () => new DOMRect(150, 150, 100, 40);
    document.elementsFromPoint = vi.fn(() => [target, parent, document.body]);

    const element = {
      tag: "button",
      selector: "div > button",
      label: "Save",
      role: "button",
      test_id: null,
      canvas_item_id: null,
      text: "Save",
      rect: { x: 150, y: 150, width: 100, height: 40 },
    };
    const crop = { x: 102, y: 102, width: 196, height: 136 };
    return { parent, element, crop };
  }

  it("uses an untransformed clipping ancestor when it holds the crop", () => {
    const { parent, element, crop } = setupTarget({ overflow: "hidden" });
    expect(redrawRoot(element, crop)).toBe(parent);
  });

  it("skips a transformed clipping ancestor such as a centered dialog", () => {
    const { element, crop } = setupTarget({
      overflow: "hidden",
      transform: "translate(-50%, -50%)",
    });
    expect(redrawRoot(element, crop)).toBe(document.body);
  });
});
