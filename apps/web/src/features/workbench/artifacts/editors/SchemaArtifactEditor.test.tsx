// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SchemaArtifactEditor } from "./SchemaArtifactEditor";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const baseline = JSON.stringify({
  type: "object",
  properties: { city: { type: "string" } },
  required: ["city"],
});

async function mountSchema(text = baseline) {
  const onSave = vi.fn();
  const onDraftChange = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  let saving = false;

  // The parent echoes drafts back as initialPayload, like the dialog does.
  function Parent() {
    const [payload, setPayload] = React.useState<Record<string, unknown>>({
      value: text,
    });
    return (
      <SchemaArtifactEditor
        workspaceId="ws"
        artifactType="json.schema"
        schemaVersion={1}
        initialPayload={payload}
        saving={saving}
        onDraftChange={(next) => {
          onDraftChange(next);
          setPayload(next);
        }}
        onSave={onSave}
        onCancel={() => {}}
      />
    );
  }

  const render = async () => {
    await act(async () => {
      root.render(<Parent />);
    });
  };
  await render();
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const name = container.querySelector<HTMLInputElement>(
    'input[aria-label="Name for field 1"]',
  )!;
  const type = async (value: string) => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set;
    await act(async () => {
      setter!.call(name, value);
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  return {
    container,
    name,
    type,
    onSave,
    onDraftChange,
    setSaving: async (next: boolean) => {
      saving = next;
      await render();
    },
  };
}

function pressSaveShortcut(target: HTMLElement, keys: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    ...keys,
    bubbles: true,
    cancelable: true,
  });
  let defaultPrevented = false;
  act(() => {
    target.dispatchEvent(event);
    defaultPrevented = event.defaultPrevented;
  });
  return defaultPrevented;
}

describe("SchemaArtifactEditor", () => {
  it("publishes every valid edit to onDraftChange", async () => {
    const { type, onDraftChange, onSave } = await mountSchema();

    await type("town");

    expect(onSave).not.toHaveBeenCalled();
    expect(onDraftChange).toHaveBeenCalled();
    const published = onDraftChange.mock.lastCall?.[0];
    expect(JSON.parse(published.value).properties).toEqual({
      town: { type: "string" },
    });
  });

  it("reset restores the mount baseline and publishes it, even after the echo", async () => {
    const { container, name, type, onDraftChange } = await mountSchema();
    await type("town");
    // The echo has replaced initialPayload with the edited draft by now.
    expect(
      JSON.parse(onDraftChange.mock.lastCall?.[0].value).properties,
    ).toEqual({ town: { type: "string" } });

    const reset = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Reset",
    )!;
    await act(async () => reset.click());

    expect(onDraftChange).toHaveBeenLastCalledWith({ value: baseline });
    expect(name.value).toBe("city");
  });

  it("saves the edited payload from the Save button", async () => {
    const { container, type, onSave } = await mountSchema();
    await type("town");
    const save = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Save",
    )!;

    await act(async () => save.click());

    expect(onSave).toHaveBeenCalledOnce();
    const saved = onSave.mock.calls[0]![0];
    expect(JSON.parse(saved.value).properties).toEqual({
      town: { type: "string" },
    });
  });

  it("saves the edited payload on grafy:review-save-request", async () => {
    const { container, type, onSave } = await mountSchema();
    await type("town");
    const root = container.querySelector("[data-review-save-target]")!;
    const request = new CustomEvent("grafy:review-save-request", {
      cancelable: true,
    });
    let prevented = false;

    await act(async () => {
      prevented = !root.dispatchEvent(request);
    });

    expect(prevented).toBe(true);
    expect(onSave).toHaveBeenCalledOnce();
    const saved = onSave.mock.calls[0]![0];
    expect(JSON.parse(saved.value).properties).toEqual({
      town: { type: "string" },
    });
  });

  it("saves once on Ctrl+Enter from a field input", async () => {
    const { name, type, onSave } = await mountSchema();
    await type("town");

    const prevented = pressSaveShortcut(name, { ctrlKey: true });

    expect(prevented).toBe(true);
    expect(onSave).toHaveBeenCalledOnce();
  });

  it("prevents the save request while saving and does not save twice", async () => {
    const { container, name, type, onSave, setSaving } = await mountSchema();
    await type("town");
    await setSaving(true);
    const root = container.querySelector("[data-review-save-target]")!;
    const request = new CustomEvent("grafy:review-save-request", {
      cancelable: true,
    });
    let prevented = false;

    await act(async () => {
      prevented = !root.dispatchEvent(request);
    });

    expect(prevented).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
    // The local shortcut is inert while saving, too.
    expect(pressSaveShortcut(name, { ctrlKey: true })).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("emits grafy:review-save-rejected for an invalid schema and does not call onSave", async () => {
    const { container, name, type, onSave, onDraftChange } =
      await mountSchema();
    const rejected = vi.fn();
    const root = container.querySelector("[data-review-save-target]")!;
    root.addEventListener("grafy:review-save-rejected", rejected);
    await type("");
    // An invalid draft publishes nothing.
    expect(onDraftChange).not.toHaveBeenCalled();
    expect(name.getAttribute("aria-invalid")).toBe("true");
    const request = new CustomEvent("grafy:review-save-request", {
      cancelable: true,
    });

    let prevented = false;
    await act(async () => {
      prevented = !root.dispatchEvent(request);
    });

    expect(prevented).toBe(true);
    expect(rejected).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
    // The field error stays visible.
    expect(name.getAttribute("aria-invalid")).toBe("true");

    // A corrected edit saves cleanly afterwards.
    await type("town");
    const corrected = new CustomEvent("grafy:review-save-request", {
      cancelable: true,
    });
    await act(async () => {
      root.dispatchEvent(corrected);
    });

    expect(onSave).toHaveBeenCalledOnce();
    const saved = onSave.mock.calls[0]![0];
    expect(JSON.parse(saved.value).properties).toEqual({
      town: { type: "string" },
    });
  });
});
