// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { configPatchCommands } from "../authoring/config-commands";
import {
  applyGraphCommand,
  authoredGraphDocument,
  createCanvasDraft,
} from "../authoring/graph-document";
import { SchemaBuilderFields } from "./SchemaBuilderFields";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

/** Mounts SchemaBuilderFields directly, as CellConfigFields and NodeConfigPane do. */
function mount(
  stored: unknown,
  {
    dense = true,
    disabled = false,
  }: { dense?: boolean; disabled?: boolean } = {},
) {
  const saved: unknown[] = [];
  let setExternalValue: ((next: unknown) => void) | null = null;
  function Host() {
    const [value, setValue] = React.useState(stored);
    const [open, setOpen] = React.useState<readonly string[]>([]);
    setExternalValue = setValue;
    return (
      <SchemaBuilderFields
        title="Fields"
        value={value}
        dense={dense}
        disabled={disabled}
        isNoteOpen={(id) => open.includes(id)}
        onNoteOpenChange={(id, next) => setOpen(next ? [id] : [])}
        onChange={(next) => {
          saved.push(next);
          setValue(next);
        }}
      />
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
    setValue: (next: unknown) =>
      act(() => {
        setExternalValue?.(next);
      }),
    name: (index: number) =>
      find<HTMLInputElement>(`[aria-label="Name for field ${index}"]`),
    labelled: (label: string) =>
      find<HTMLButtonElement>(`[aria-label="${label}"]`),
    buttonNamed: (text: string) => {
      const button = [...host.querySelectorAll("button")].find(
        (candidate) => candidate.textContent === text,
      );
      if (!button) throw new Error(`missing button ${text}`);
      return button;
    },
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

  it.each([{ isComposing: true }, { keyCode: 229 }])(
    "keeps a field rename in draft on IME Enter %o",
    (ime) => {
      const view = mount([year]);
      const input = view.name(1);
      type(input, "年代");

      act(() => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...ime }),
        );
      });

      expect(view.saved).toEqual([]);
      expect(input.value).toBe("年代");
    },
  );

  it("commits a rename on Enter inside the name input", () => {
    const view = mount([year]);
    const input = view.name(1);
    type(input, "decade");
    expect(view.saved).toEqual([]);
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(view.saved).toEqual([[{ ...year, name: "decade" }]]);
    // A subsequent blur does not emit a duplicate save.
    act(() => input.blur());
    expect(view.saved).toHaveLength(1);
  });

  it("keeps a typed name when the next press is on another control", () => {
    const view = mount([year]);
    type(view.name(1), "decade");
    act(() => view.name(1).blur());
    act(() => view.labelled("Required for decade").click());
    expect(view.saved.at(-1)).toEqual([
      { ...year, name: "decade", required: true, nullable: false },
    ]);
  });

  it("keeps a typed name when blur and Required click land in the same frame", () => {
    const view = mount([year]);
    type(view.name(1), "decade");
    const required = view.labelled("Required for decade");
    act(() => {
      view.name(1).blur();
      required.click();
    });
    expect(view.saved.at(-1)).toEqual([
      { ...year, name: "decade", required: true, nullable: false },
    ]);
  });

  it("preserves a collaborator's newly added and wired field when a pending rename commits", () => {
    const fieldA = {
      id: "a",
      name: "customer",
      kind: "schema",
      required: false,
      description: "",
    };
    const fieldB = {
      id: "b",
      name: "items",
      kind: "sequence",
      item_kind: "schema",
      required: false,
      description: "",
    };
    const view = mount([fieldA]);
    type(view.name(1), "client");
    expect(view.saved).toEqual([]);

    // Collaborator adds and connects field B while A's rename is still pending.
    view.setValue([fieldA, fieldB]);
    expect(view.name(1).value).toBe("client");
    expect(view.name(2).value).toBe("items");

    // Committing A's rename applies against the latest list, keeping B intact.
    act(() => view.name(1).blur());
    const committed = view.saved.at(-1);
    expect(committed).toEqual([{ ...fieldA, name: "client" }, fieldB]);

    // And building the room command against the collaborator's latest document
    // preserves B's plug and wire.
    const latestDoc = authoredGraphDocument(
      createCanvasDraft({
        name: "Formats",
        nodes: [
          {
            id: "builder",
            kind: "builtin",
            operator_id: "schema.builder",
            operator_version: 1,
            config: { fields: [fieldA, fieldB] },
            position: { x: 0, y: 0 },
            input_plugs: [
              { id: "a", port: "schemas" },
              { id: "b", port: "schemas" },
            ],
            artifact_type_bindings: [],
            refresh_generation: 0,
          },
          {
            id: "child",
            kind: "builtin",
            operator_id: "schema.builder",
            operator_version: 1,
            config: {},
            position: { x: 0, y: 0 },
            input_plugs: [],
            artifact_type_bindings: [],
            refresh_generation: 0,
          },
        ],
        edges: [
          {
            id: "wire-b",
            from_node: "child",
            from_port: "json_schema",
            to_node: "builder",
            to_port: "schemas",
            to_plug: "b",
            collection_mode: "direct",
            conversion_path: [],
            enabled: true,
          },
        ],
        origins: [],
        graphs: [],
        cards: [],
        bindings: [],
        notes: [],
        views: [],
      }),
    );
    const commands = configPatchCommands(latestDoc, "builder", {
      fields: committed,
    });
    const nextDoc = commands.reduce(applyGraphCommand, latestDoc);
    const nextBuilder = nextDoc.nodes.find((node) => node.id === "builder");
    expect(nextBuilder?.input_plugs.map((plug) => plug.id)).toEqual(["a", "b"]);
    expect(nextDoc.edges.map((edge) => edge.to_plug)).toEqual(["b"]);
  });

  it("stops Delete and Backspace on controls and open type menu from reaching window", async () => {
    const view = mount([year]);
    const leaked: string[] = [];
    const onWindowKeyDown = (event: KeyboardEvent) => leaked.push(event.key);
    window.addEventListener("keydown", onWindowKeyDown);
    try {
      const targets: HTMLElement[] = [
        view.labelled("Required for year"),
        view.labelled("Add note to year"),
        view.labelled("Actions for year"),
        view.buttonNamed("Add field"),
      ];
      for (const control of targets) {
        act(() => {
          control.focus();
          control.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Delete", bubbles: true }),
          );
          control.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }),
          );
        });
      }

      // Open the portalled Type Select popup and press Delete/Backspace on an option.
      await act(async () => {
        view
          .labelled("Type for year")
          .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const option =
        document.body.querySelector<HTMLElement>('[role="option"]');
      if (!option) throw new Error("missing select option");
      await act(async () => {
        option.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Delete", bubbles: true }),
        );
        option.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }),
        );
      });
    } finally {
      window.removeEventListener("keydown", onWindowKeyDown);
    }
    expect(leaked).toEqual([]);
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

  it("shows an explicit recovery action for a malformed non-list fields value", () => {
    for (const dense of [true, false]) {
      const view = mount({ bad: true }, { dense });
      expect(view.host.textContent).toContain(
        "Saved fields are malformed and could not be read.",
      );
      expect(view.host.textContent).not.toContain("Add field");
      act(() => view.buttonNamed("Reset fields").click());
      expect(view.saved).toEqual([[]]);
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
