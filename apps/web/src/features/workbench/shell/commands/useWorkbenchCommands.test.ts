// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CellConfigBand } from "../../cell-canvas/cards/CellConfigFields";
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

describe("project.save (⌘S)", () => {
  const draft = { projectSaved: false, canManualSaveDraft: true };
  const roots: Root[] = [];

  afterEach(() => {
    React.act(() => {
      for (const root of roots.splice(0)) root.unmount();
    });
    document.body.replaceChildren();
  });

  async function renderCommands(
    context: Parameters<typeof testContext>[1] = draft,
  ) {
    const save = vi.fn();
    const duplicate = vi.fn();
    await renderHook(useWorkbenchCommands, {
      context: testContext([], context),
      selectedCardIds: ["step"],
      selectedPipeCount: 0,
      cards: [],
      surfaceById: { step: { kind: "operator", configFields: [] } },
      isEngine: () => false,
      handlers: { "project.save": save, "canvas.duplicate": duplicate },
    });
    return { save, duplicate };
  }

  /** A card's real config field: its band stops every key it sees. */
  function configInput(): HTMLInputElement {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    React.act(() => {
      root.render(
        React.createElement(CellConfigBand, {
          fields: [
            { id: "title", label: "Title", kind: "text", value: "Roads" },
          ],
          style: {},
          onChange: () => {},
        }),
      );
    });
    const input = container.querySelector("input");
    if (!input) throw new Error("The band drew no input");
    input.focus();
    return input;
  }

  function press(
    target: EventTarget,
    key: string,
    init: KeyboardEventInit = {},
  ): KeyboardEvent {
    const event = new KeyboardEvent("keydown", {
      key,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(event);
    return event;
  }

  it("saves once from the canvas body", async () => {
    const { save } = await renderCommands();

    const event = press(document.body, "s");

    expect(save).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
  });

  it("saves from a card field that stops its keys", async () => {
    const { save } = await renderCommands();
    const input = configInput();

    const event = press(input, "s");

    expect(save).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
  });

  it("leaves other shortcuts to the text field", async () => {
    const { duplicate } = await renderCommands();
    const input = document.createElement("input");
    document.body.append(input);

    press(input, "d");
    const callsFromInput = duplicate.mock.calls.length;
    press(document.body, "d");

    expect(callsFromInput).toBe(0);
    expect(duplicate).toHaveBeenCalledOnce();
  });

  it.each([
    ["a held key", draft, { repeat: true }],
    ["nothing to save", { ...draft, canManualSaveDraft: false }, {}],
  ])(
    "keeps the browser's Save Page shut for %s",
    async (_case, context, init) => {
      const { save } = await renderCommands(context);
      const input = configInput();

      const event = press(input, "s", init);

      expect(event.defaultPrevented).toBe(true);
      expect(save).not.toHaveBeenCalled();
    },
  );

  it("leaves the key to the browser on a saved Project", async () => {
    const { save } = await renderCommands({
      projectSaved: true,
      canManualSaveDraft: false,
    });
    const input = configInput();

    const event = press(input, "s");

    expect(event.defaultPrevented).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it.each([
    ["a dialog", '<div role="dialog"><input></div>'],
    [
      "Settings",
      '<div role="dialog"><div data-settings-overlay><input></div></div>',
    ],
    ["a Review editor", "<div data-review-editor><input></div>"],
  ])("leaves the key to %s", async (_case, markup) => {
    const { save } = await renderCommands();
    document.body.innerHTML = markup;

    const event = press(document.querySelector("input")!, "s");

    expect(event.defaultPrevented).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it("saves while a notice is showing", async () => {
    const { save } = await renderCommands();
    // A toast is a non-modal dialog.
    document.body.innerHTML = '<div role="dialog" aria-modal="false"></div>';

    press(document.body, "s");

    expect(save).toHaveBeenCalledOnce();
  });
});
