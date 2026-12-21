// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";
import type { CellCardModel } from "../cell-model";
import { CellArtifactCard } from "./CellArtifactCard";

const api = vi.hoisted(() => ({
  createArtifact: vi.fn(),
  fetchCardText: vi.fn(),
}));

vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  createArtifact: api.createArtifact,
}));
vi.mock(
  "../../artifacts/artifact-renderers/card-text",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../artifacts/artifact-renderers/card-text")
    >()),
    fetchCardText: api.fetchCardText,
  }),
);

const artifact: ArtifactRef = {
  artifact_id: "schema",
  artifact_type: "json.schema",
  schema_version: 1,
};
const card: CellCardModel = {
  id: "card",
  kind: "artifact",
  title: "Answer format",
  subtitle: "Answer format",
  col: 0,
  row: 0,
  widthCells: 10,
  heightCells: 7,
  ports: [],
};
const schema = {
  type: "object",
  title: "Invoice",
  properties: {
    code: { type: ["string", "null"] },
    approved: { type: "boolean" },
  },
};

describe("InlineSchemaArtifact", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    api.createArtifact.mockReset();
    api.fetchCardText.mockReset().mockResolvedValue({
      text: JSON.stringify({ value: JSON.stringify(schema) }),
      truncated: false,
    });
  });
  afterEach(async () => {
    await React.act(async () => root.unmount());
    host.remove();
  });

  async function mount({
    selected = true,
    widthCells = 10,
    initiallyEditing = false,
    focused = false,
  } = {}) {
    const onSave = vi.fn();
    const onEdit = vi.fn();
    let select: React.Dispatch<React.SetStateAction<boolean>> = () => {};
    function Card() {
      const [editing, setEditing] = React.useState<string | null>(
        initiallyEditing ? card.id : null,
      );
      const [held, setHeld] = React.useState(selected);
      select = setHeld;
      return (
        <CellArtifactCard
          card={{ ...card, widthCells }}
          selected={held}
          dragging={false}
          focused={focused}
          surface={{
            kind: "artifact",
            previewKind: "text",
            typeLabel: "Answer format",
            workspaceId: "ws",
            artifactTypeId: "json.schema",
            artifact,
            authorable: true,
          }}
          inlineEditingCardId={editing}
          onSetInlineEditingCardId={setEditing}
          onInlineArtifactSaved={(id, ref) => {
            onSave(id, ref);
            setEditing(null);
          }}
          onEdit={onEdit}
        />
      );
    }
    await React.act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <Card />
        </SWRConfig>,
      );
    });
    return { onSave, onEdit, deselect: () => React.act(() => select(false)) };
  }

  function preview(): HTMLElement {
    const element = host.querySelector<HTMLElement>(
      '[data-artifact-preview="text"] > [data-preview-content] > div',
    );
    if (!element) throw new Error("Missing schema preview");
    return element;
  }
  function editor(): HTMLElement | null {
    return host.querySelector("[data-inline-schema-editor]");
  }
  function button(label: string): HTMLButtonElement {
    const result = Array.from(editor()?.querySelectorAll("button") ?? []).find(
      (control) => control.textContent === label,
    );
    if (!result) throw new Error(`Missing ${label} button`);
    return result;
  }
  function rename(value: string) {
    const input = editor()?.querySelector<HTMLInputElement>(
      'input[aria-label="Name for field 1"]',
    );
    if (!input) throw new Error("Missing field input");
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return input;
  }

  it("shows a summary at rest and opens Fields on a selected click", async () => {
    await mount();
    expect(preview().textContent).toContain("Invoice");
    expect(preview().textContent).toContain("code");
    expect(preview().textContent).toContain("text or empty");
    expect(editor()).toBeNull();
    await React.act(async () => preview().click());
    await React.act(async () => vi.dynamicImportSettled());
    expect(
      editor()?.querySelector('input[aria-label="Name for field 1"]'),
    ).toHaveProperty("value", "code");
  });

  it("opens on double-click and keeps keys on kit controls inside the editor", async () => {
    await mount({ selected: false });
    await React.act(async () =>
      preview().dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
    );
    await React.act(async () => vi.dynamicImportSettled());
    const required = editor()?.querySelector<HTMLElement>('[role="checkbox"]');
    expect(required).not.toBeNull();
    const bubbled = vi.fn();
    window.addEventListener("keydown", bubbled);
    try {
      await React.act(async () => {
        required?.focus({ preventScroll: true });
        for (const key of ["Backspace", "Delete", "F", "ArrowDown", " ", "z"]) {
          required?.dispatchEvent(
            new KeyboardEvent("keydown", {
              key,
              bubbles: true,
              ctrlKey: key === "z",
            }),
          );
        }
      });
      expect(bubbled).not.toHaveBeenCalled();
      expect(editor()).not.toBeNull();
    } finally {
      window.removeEventListener("keydown", bubbled);
    }
  });

  it.each([
    {
      target: 'input[aria-label="Name for field 1"]',
      keys: { ctrlKey: true, isComposing: true },
    },
    {
      target: 'input[aria-label="Name for field 1"]',
      keys: { ctrlKey: true, keyCode: 229 },
    },
    { target: '[role="combobox"]', keys: { metaKey: true } },
  ])(
    "keeps a schema draft open on $keys + Enter in $target",
    async ({ target, keys }) => {
      api.createArtifact.mockResolvedValue({
        ...artifact,
        artifact_id: "saved",
      });
      await mount({ initiallyEditing: true });
      await React.act(async () => vi.dynamicImportSettled());
      await React.act(async () => {
        rename("invoiceId");
      });
      const field = editor()!.querySelector(target)!;

      await React.act(async () => {
        field.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            ...keys,
            bubbles: true,
          }),
        );
      });

      expect(api.createArtifact).not.toHaveBeenCalled();
      expect(field.isConnected).toBe(true);

      const name = editor()!.querySelector(
        'input[aria-label="Name for field 1"]',
      )!;
      await React.act(async () => {
        name.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            ctrlKey: true,
            bubbles: true,
          }),
        );
      });

      expect(api.createArtifact).toHaveBeenCalledOnce();
      expect(editor()).toBeNull();
    },
  );

  it("saves only on request, and keeps a dirty draft when deselected", async () => {
    api.createArtifact.mockResolvedValue({ ...artifact, artifact_id: "saved" });
    const { onSave, deselect } = await mount();
    await React.act(async () => preview().click());
    await React.act(async () => vi.dynamicImportSettled());
    await React.act(async () => rename("invoiceId").blur());
    deselect();
    expect(editor()?.textContent).toContain("Unsaved");
    expect(api.createArtifact).not.toHaveBeenCalled();
    await React.act(async () => button("Save").click());
    expect(api.createArtifact).toHaveBeenCalledExactlyOnceWith("ws", {
      artifact_type: "json.schema",
      schema_version: 1,
      payload: {
        value:
          '{"title":"Invoice","type":"object","properties":{"invoiceId":{"type":["string","null"]},"approved":{"type":"boolean"}}}',
      },
      derived_from_artifact_id: "schema",
    });
    expect(onSave).toHaveBeenCalledWith(
      "card",
      expect.objectContaining({ artifact_id: "saved" }),
    );
    expect(editor()).toBeNull();
  });

  it("cancels a draft and closes a clean editor on deselection", async () => {
    const { deselect } = await mount();
    await React.act(async () => preview().click());
    await React.act(async () => vi.dynamicImportSettled());
    await React.act(async () => rename("discard"));
    await React.act(async () => button("Cancel").click());
    expect(preview().textContent).toContain("code");
    await React.act(async () => preview().click());
    await React.act(async () => vi.dynamicImportSettled());
    deselect();
    expect(editor()).toBeNull();
    expect(api.createArtifact).not.toHaveBeenCalled();
  });

  it("routes truncated schemas into the dialog even when the head parses", async () => {
    api.fetchCardText.mockResolvedValue({
      text: JSON.stringify({ value: JSON.stringify(schema) }),
      truncated: true,
    });
    const { onEdit } = await mount({ initiallyEditing: true });
    expect(preview().textContent).toContain("Too large to edit here");
    await React.act(async () => preview().click());
    await React.act(async () => vi.dynamicImportSettled());
    expect(editor()).toBeNull();
    expect(onEdit).toHaveBeenCalledExactlyOnceWith("card", { dialog: true });
  });

  it("opens small cards in the dialog and lets focused copies edit inline", async () => {
    const { onEdit } = await mount({ widthCells: 7 });
    await React.act(async () =>
      preview().dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
    );
    await React.act(async () => vi.dynamicImportSettled());
    expect(onEdit).toHaveBeenCalledExactlyOnceWith("card", { dialog: true });
    expect(editor()).toBeNull();
  });

  it("ignores canvas size thresholds for a focused copy", async () => {
    await mount({ focused: true, widthCells: 7 });
    await React.act(async () => preview().click());
    await React.act(async () => vi.dynamicImportSettled());
    expect(editor()).not.toBeNull();
  });
});
