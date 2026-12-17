// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  initialSchemaEditorState,
  isSchemaEditorDirty,
  reduceSchemaEditor,
  type SchemaEditorState,
} from "./schema-editor-reducer";
import { SchemaFieldEditor } from "./SchemaFieldEditor";

const FORMAT = {
  title: "Parish chronicle",
  type: "object",
  properties: {
    entities: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "As written in the source." },
          kind: { type: "string", enum: ["person", "place"] },
        },
        required: ["name"],
      },
    },
  },
};

let host: HTMLDivElement;
let root: Root;
let latest: SchemaEditorState;

function Editor({ format }: { format: unknown }) {
  const [state, setState] = React.useState(() =>
    initialSchemaEditorState(JSON.stringify(format), true),
  );
  React.useEffect(() => {
    latest = state;
  }, [state]);
  return (
    <SchemaFieldEditor
      density="card"
      state={state}
      dispatch={(action) =>
        setState((current) => reduceSchemaEditor(current, action))
      }
    />
  );
}

async function mount(format: unknown = FORMAT) {
  await React.act(async () => root.render(<Editor format={format} />));
}

function labelled<T extends HTMLElement>(label: string): T {
  const element = host.querySelector<T>(`[aria-label="${label}"]`);
  if (!element) throw new Error(`Nothing is labelled ${label}`);
  return element;
}

function textButton(text: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === text,
  );
  if (!found) throw new Error(`No button reads ${text}`);
  return found;
}

async function click(element: HTMLElement) {
  await React.act(async () => element.click());
}

/** What a click outside the focused box does: press, blur, then the click. */
async function clickAway(element: HTMLElement) {
  await React.act(async () => {
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    (document.activeElement as HTMLElement).blur();
  });
  await click(element);
}

async function type(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      element,
      value,
    );
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function savedSchema() {
  return JSON.parse(latest.json) as typeof FORMAT;
}

describe("SchemaFieldEditor", () => {
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await React.act(async () => root.unmount());
    host.remove();
  });

  it("keeps notes closed, shows which field has one, and keeps its text when closed again", async () => {
    await mount();
    expect(host.querySelector('[aria-label="Note text for name"]')).toBeNull();
    const note = labelled("Note for name");
    expect(note.title).toBe("As written in the source.");
    expect(labelled("Add note to kind").title).toBe("Add a note");

    await click(note);
    const text = labelled<HTMLTextAreaElement>("Note text for name");
    expect(document.activeElement).toBe(text);
    await click(labelled("Note for name"));
    expect(host.querySelector('[aria-label="Note text for name"]')).toBeNull();
    expect(isSchemaEditorDirty(latest)).toBe(false);
    expect(savedSchema()).toEqual(FORMAT);
  });

  it("edits choices one per line and reads them as one line at rest", async () => {
    await mount();
    const atRest = labelled("Edit choices for kind");
    expect(atRest.textContent).toBe("person, place");

    await click(atRest);
    const lines = labelled<HTMLTextAreaElement>("Choices for kind");
    expect(lines.value).toBe("person\nplace");
    expect(document.activeElement).toBe(lines);
    await type(lines, "person\nplace\nriver, or stream\n");
    // The empty line being typed stays until the person leaves the box.
    expect(lines.value).toBe("person\nplace\nriver, or stream\n");
    await React.act(async () => lines.blur());
    // Not on blur: the lines would move under the press that caused it.
    expect(host.contains(lines)).toBe(true);
    await clickAway(labelled("Format name"));

    expect(labelled("Edit choices for kind").textContent).toBe(
      "person, place, river, or stream",
    );
    expect(
      savedSchema().properties.entities.items.properties.kind.enum,
    ).toEqual(["person", "place", "river, or stream"]);
  });

  it("folds a list of records to one line that counts its fields", async () => {
    await mount();
    await click(labelled("Fold entities"));
    expect(
      host.querySelectorAll('input[placeholder="Field name"]'),
    ).toHaveLength(1);
    expect(host.textContent).toContain("2 fields");
    expect(isSchemaEditorDirty(latest)).toBe(false);
    await click(labelled("Unfold entities"));
    expect(
      host.querySelectorAll('input[placeholder="Field name"]'),
    ).toHaveLength(3);
  });

  it("says when a problem is hidden inside a folded record", async () => {
    await mount();
    const nested = host.querySelectorAll<HTMLInputElement>(
      'input[placeholder="Field name"]',
    )[1]!;
    await type(nested, "");
    expect(host.textContent).toContain("Name needed");
    await click(labelled("Fold entities"));
    expect(host.textContent).not.toContain("Name needed");
    expect(host.textContent).toContain("1 field inside needs attention");
  });

  it("puts the cursor in a new field and does not call it wrong until it is left", async () => {
    await mount({ type: "object", properties: {} });
    await click(textButton("Add field"));
    const name = labelled<HTMLInputElement>("Name for field 1");
    expect(document.activeElement).toBe(name);
    expect(host.textContent).not.toContain("Name needed");
    await React.act(async () => name.blur());
    expect(host.textContent).not.toContain("Name needed");
    const next = textButton("Add field");
    await React.act(async () => {
      next.focus();
      next.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
    });
    expect(host.textContent).toContain("Name needed");
  });

  it("adds a field inside the record whose button was pressed", async () => {
    await mount();
    await click(textButton("Add field to entities"));
    await type(document.activeElement as HTMLInputElement, "quote");
    expect(
      Object.keys(savedSchema().properties.entities.items.properties),
    ).toEqual(["name", "kind", "quote"]);
  });

  it("renames the format from the top line", async () => {
    await mount();
    await type(labelled<HTMLInputElement>("Format name"), "Town register");
    expect(savedSchema().title).toBe("Town register");
  });
});
