// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TableArtifactEditor } from "./TableArtifactEditor";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function mountCell(valueType: string, value: unknown) {
  const onSave = vi.fn();
  const onDraftChange = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);

  function Parent() {
    const [payload, setPayload] = React.useState<Record<string, unknown>>({
      columns: [{ id: "field", title: "Field", value_type: valueType }],
      rows: [{ field: value }],
    });
    return (
      <TableArtifactEditor
        workspaceId="ws"
        artifactType="table.data"
        schemaVersion={1}
        initialPayload={payload}
        onDraftChange={(next) => {
          onDraftChange(next);
          setPayload(next);
        }}
        onSave={onSave}
        onCancel={() => {}}
      />
    );
  }

  await act(async () =>
    root.render(
      <React.StrictMode>
        <Parent />
      </React.StrictMode>,
    ),
  );
  const cell = container.querySelector<HTMLInputElement>(
    'input[aria-label="Field, row 1"]',
  )!;
  const buttons = [...container.querySelectorAll("button")];
  const undo = buttons.find((button) => button.textContent === "Undo")!;
  const save = buttons.find((button) => button.textContent === "Save")!;
  await act(async () => cell.focus());
  const type = async (text: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(cell, text);
      cell.setSelectionRange(1, 1);
      cell.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  return { cell, undo, save, type, onSave, onDraftChange };
}

describe("TableArtifactEditor", () => {
  it("saves the active cell in the table.data@1 payload", async () => {
    const { type, save, onSave } = await mountCell("text", "Ada");
    await type("Grace");

    await act(async () => save.click());

    expect(onSave).toHaveBeenCalledWith({
      columns: [{ id: "field", title: "Field", value_type: "text" }],
      rows: [{ field: "Grace" }],
    });
  });

  it.each([
    { valueType: "number", initial: 2, text: "1.", expected: 1 },
    { valueType: "number", initial: 2, text: "-0.25", expected: -0.25 },
    { valueType: "text", initial: "old", text: "   ", expected: null },
    {
      valueType: "json",
      initial: {},
      text: '{"key":"value"}',
      expected: { key: "value" },
    },
  ])(
    "holds $text until Enter and undoes the entire edit once",
    async ({ valueType, initial, text, expected }) => {
      const { cell, type, undo, onDraftChange } = await mountCell(
        valueType,
        initial,
      );
      const original = cell.value;
      const errors = vi.spyOn(console, "error");

      for (let i = 1; i <= text.length; i++) await type(text.slice(0, i));

      expect(cell.value).toBe(text);
      expect(cell.selectionStart).toBe(1);
      expect(document.activeElement).toBe(cell);
      expect(undo.disabled).toBe(false);
      expect(onDraftChange).not.toHaveBeenCalled();

      await act(async () => {
        cell.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
      });

      expect(onDraftChange).toHaveBeenCalledOnce();
      expect(onDraftChange).toHaveBeenCalledWith(
        expect.objectContaining({ rows: [{ field: expected }] }),
      );
      expect(undo.disabled).toBe(false);

      await act(async () => undo.click());

      expect(cell.value).toBe(original);
      expect(undo.disabled).toBe(true);
      expect(errors).not.toHaveBeenCalled();
    },
  );

  it("undoes the first invalid draft with no committed history", async () => {
    const { cell, type, save, undo, onDraftChange } = await mountCell(
      "integer",
      1,
    );
    await type("1.5");
    await act(async () => save.click());
    expect(cell.getAttribute("aria-invalid")).toBe("true");

    await act(async () => undo.click());

    expect(cell.value).toBe("1");
    expect(cell.hasAttribute("aria-invalid")).toBe(false);
    expect(undo.disabled).toBe(true);
    expect(onDraftChange).not.toHaveBeenCalled();
  });

  it("keeps a JSON string literal quoted and blocks Save until the container is valid", async () => {
    const { cell, type, save, onDraftChange, onSave } = await mountCell(
      "json",
      {},
    );
    await type('"literal"');
    expect(cell.value).toBe('"literal"');

    await act(async () => save.click());

    expect(cell.value).toBe('"literal"');
    expect(cell.getAttribute("aria-invalid")).toBe("true");
    expect(onSave).not.toHaveBeenCalled();
    expect(onDraftChange).not.toHaveBeenCalled();

    await type('["literal"]');
    await act(async () => save.click());

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [{ field: ["literal"] }] }),
    );
    expect(onDraftChange).toHaveBeenCalledOnce();
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])(
    "keeps the active cell draft on IME Enter %o",
    async (ime) => {
      const { cell, type, onDraftChange } = await mountCell("text", "Ada");
      await type("東京");
      const enter = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
        ...ime,
      });

      await act(async () => {
        cell.dispatchEvent(enter);
      });

      expect(onDraftChange).not.toHaveBeenCalled();
      expect(enter.defaultPrevented).toBe(false);
      expect(cell.value).toBe("東京");
    },
  );

  it("publishes the parsed value on blur", async () => {
    const { cell, type, onDraftChange } = await mountCell("number", 0);
    await type("1.");

    await act(async () => cell.blur());

    expect(cell.value).toBe("1");
    expect(onDraftChange).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [{ field: 1 }] }),
    );
  });

  it("handles a review save request event by validating and saving the active draft", async () => {
    const { cell, type, onSave } = await mountCell("integer", 1);
    const rootEl = cell.closest("[data-review-save-target]")!;
    await type("1.5");

    const invalidRequest = new CustomEvent("grafy:review-save-request", {
      cancelable: true,
    });
    let prevented = false;
    await act(async () => {
      prevented = !rootEl.dispatchEvent(invalidRequest);
    });
    expect(prevented).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
    expect(cell.getAttribute("aria-invalid")).toBe("true");

    await type("7");
    const validRequest = new CustomEvent("grafy:review-save-request", {
      cancelable: true,
    });
    await act(async () => {
      prevented = !rootEl.dispatchEvent(validRequest);
    });
    expect(prevented).toBe(true);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [{ field: 7 }] }),
    );
  });
});
