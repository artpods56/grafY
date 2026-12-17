// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { CommitOnBlur } from "./CommitOnBlur";
import { SchemaBuilderFields } from "./SchemaBuilderFields";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

/** The fields in their real wrapper, which keeps typing until the box is left. */
function mount(
  stored: unknown,
  {
    dense = true,
    disabled = false,
  }: { dense?: boolean; disabled?: boolean } = {},
) {
  const saved: unknown[] = [];
  function Host() {
    const [value, setValue] = React.useState(stored);
    const [open, setOpen] = React.useState<readonly string[]>([]);
    return (
      <CommitOnBlur
        value={value}
        onChange={(next) => {
          saved.push(next);
          setValue(next);
        }}
      >
        {(shown, change) => (
          <SchemaBuilderFields
            title="Fields"
            value={shown}
            dense={dense}
            disabled={disabled}
            isNoteOpen={(id) => open.includes(id)}
            onNoteOpenChange={(id, next) => setOpen(next ? [id] : [])}
            onChange={change}
          />
        )}
      </CommitOnBlur>
    );
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(<Host />));
  unmounts.push(() => {
    act(() => root.unmount());
    host.remove();
  });
  const find = <T extends HTMLElement>(selector: string) => {
    const element = host.querySelector<T>(selector);
    if (!element) throw new Error(`missing ${selector}`);
    return element;
  };
  return {
    host,
    saved,
    name: (index: number) =>
      find<HTMLInputElement>(`[aria-label="Name for field ${index}"]`),
    labelled: (label: string) =>
      find<HTMLButtonElement>(`[aria-label="${label}"]`),
    addField: () =>
      act(() => {
        (document.activeElement as HTMLElement | null)?.blur();
        [...host.querySelectorAll("button")]
          .find((button) => button.textContent === "Add field")
          ?.click();
      }),
  };
}

function type(input: HTMLInputElement | HTMLTextAreaElement, text: string) {
  act(() => {
    input.focus();
    const prototype = Object.getPrototypeOf(input) as object;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const year = {
  id: "a",
  name: "year",
  kind: "integer",
  required: false,
  description: "",
};

describe("SchemaBuilderFields", () => {
  it("adds a field, takes its name and saves it once the box is left", () => {
    const view = mount([year]);
    view.addField();
    const name = view.name(2);
    expect(document.activeElement).toBe(name);
    // A field just added is not called wrong for having no name.
    expect(view.host.textContent).not.toContain("Give this field a name.");

    type(name, "city");
    expect(view.saved).toHaveLength(1);
    act(() => name.blur());
    expect(view.saved).toHaveLength(2);
    expect(view.saved[1]).toEqual([
      year,
      expect.objectContaining({ name: "city", kind: "string" }),
    ]);
  });

  it("keeps a typed name when the next press is on another control", () => {
    const view = mount([year]);
    type(view.name(1), "decade");
    act(() => view.name(1).blur());
    act(() => view.labelled("Required for decade").click());
    expect(view.saved.at(-1)).toEqual([
      { ...year, name: "decade", required: true },
    ]);
  });

  it("opens a note under its line and saves what is written there", () => {
    const view = mount([year]);
    act(() => view.labelled("Add note to year").click());
    const note = view.host.querySelector("textarea");
    if (!note) throw new Error("no note box");
    type(note, "As printed");
    act(() => note.blur());
    expect(view.saved).toEqual([[{ ...year, description: "As printed" }]]);
    expect(view.labelled("Note for year")).toBeTruthy();
  });

  it("says what is wrong: at the foot on a card, under the line in the View", () => {
    const twice = [year, { ...year, id: "b" }];
    for (const dense of [true, false]) {
      const view = mount(twice, { dense });
      expect(view.host.textContent).toContain("Another field has this name.");
      expect(view.name(1).getAttribute("aria-invalid")).not.toBe("true");
      expect(view.name(2).getAttribute("aria-invalid")).toBe("true");
    }
  });

  it("shows the fields without a way to change them when read only", () => {
    const view = mount([year], { disabled: true });
    expect(view.name(1).disabled).toBe(true);
    expect(view.labelled("Actions for year").disabled).toBe(true);
    view.addField();
    expect(view.saved).toEqual([]);
  });
});
