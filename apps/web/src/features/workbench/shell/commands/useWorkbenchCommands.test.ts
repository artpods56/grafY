// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { renderHook } from "../../test/renderHook";
import { testContext } from "./command-test-context";
import { useWorkbenchCommands } from "./useWorkbenchCommands";

describe("Workbench commands during a marquee", () => {
  it.each([
    ["canvas.group", { key: "g" }],
    ["canvas.ungroup", { key: "G", shiftKey: true }],
    ["step.copySettings", { code: "KeyC", ctrlKey: true, altKey: true }],
    ["step.pasteSettings", { code: "KeyV", ctrlKey: true, altKey: true }],
    ["canvas.duplicate", { key: "d", ctrlKey: true }],
    ["canvas.selectAll", { key: "a", ctrlKey: true }],
    ["canvas.show", { code: "Digit2", shiftKey: true }],
    ["canvas.addStep", { key: "a" }],
    ["canvas.addNextStep", { key: "A", shiftKey: true }],
    ["canvas.tidyUp", { key: "T", shiftKey: true }],
    ["canvas.review", { key: "r" }],
    ["canvas.connect", { key: "c" }],
    ["run.outOfDate", { key: "Enter", ctrlKey: true }],
    ["run.selected", { key: "Enter", ctrlKey: true, shiftKey: true }],
  ] as const)("suspends %s until the marquee ends", async (id, chord) => {
    let active = true;
    const handler = vi.fn();
    const multiple = id === "canvas.group" || id === "canvas.tidyUp";
    await renderHook(useWorkbenchCommands, {
      context: testContext([], {
        group: { disabled: false },
        settings: { canCopy: true, canPaste: true, pasteTitle: "" },
        canTidySelection: true,
        review: { open: false, selection: true },
      }),
      selectedCardIds: multiple
        ? ["step", "list"]
        : [id === "canvas.ungroup" ? "list" : "step"],
      selectedPipeCount: 0,
      cards: [
        {
          id: "step",
          title: "Step",
          subtitle: "",
          col: 0,
          row: 0,
          widthCells: 12,
          heightCells: 6,
          ports: [
            {
              id: "out",
              name: "Out",
              direction: "output",
              rowOffset: 2,
              artifactTypeId: "scalar.text",
              shape: "one",
            },
          ],
        },
      ],
      surfaceById: {
        step: { kind: "operator", configFields: [] },
        list: {
          kind: "artifact",
          previewKind: "image",
          artifactTypeId: "file.png",
          typeLabel: "PNG",
          itemCount: 3,
        },
      },
      isEngine: () => false,
      isMarqueeActive: () => active,
      handlers: { [id]: handler },
    });

    window.dispatchEvent(new KeyboardEvent("keydown", chord));

    expect(handler).not.toHaveBeenCalled();

    active = false;
    window.dispatchEvent(new KeyboardEvent("keydown", chord));

    expect(handler).toHaveBeenCalledOnce();
  });

  it("keeps zoom available while the marquee is active", async () => {
    const zoom = vi.fn();
    await renderHook(useWorkbenchCommands, {
      context: testContext(),
      selectedCardIds: [],
      selectedPipeCount: 0,
      cards: [],
      surfaceById: {},
      isEngine: () => false,
      isMarqueeActive: () => true,
      handlers: { "canvas.zoomIn": zoom },
    });

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "+" }));

    expect(zoom).toHaveBeenCalledOnce();
  });
});
