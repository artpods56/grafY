// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { schemaFields } from "../../config-ui/config-schema";
import { buildSchemaConfigEntries } from "../cell-config-plan";
import { CellConfigBand } from "./CellConfigFields";

/**
 * The schema builder's config: one `fields` list whose items carry an `id`
 * the person edits inside the item's own body. An item group keyed by that
 * `id` remounts on every keystroke in it, which drops the focus out of the
 * input after a single character.
 */
const builderFields = schemaFields({
  type: "object",
  properties: {
    fields: {
      type: "array",
      title: "Fields",
      items: {
        type: "object",
        title: "Field",
        properties: {
          id: { type: "string", title: "Id" },
          name: { type: "string", title: "Name" },
          kind: {
            type: "string",
            title: "kind",
            enum: ["string", "integer", "schema", "sequence"],
          },
          required: { type: "boolean", title: "Required" },
          description: { type: "string", title: "Description" },
        },
        required: ["id", "name", "kind"],
      },
    },
  },
});

const ITEM = {
  id: "titl",
  name: "field_1",
  kind: "string",
  required: false,
  description: "",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

function mount(items: Record<string, unknown>[]) {
  const onChange = vi.fn();
  const entries = buildSchemaConfigEntries({
    fields: builderFields,
    config: { fields: items },
  });
  act(() => {
    root.render(
      <CellConfigBand
        fields={entries}
        style={{}}
        onChange={onChange}
        onToggleSection={() => {}}
      />,
    );
  });
  return onChange;
}

function idInput(): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>(
    '[data-config-field="fields.0.id"] input',
  );
  if (!input) throw new Error("no id input for the first field");
  return input;
}

function typeInto(input: HTMLInputElement, value: string): void {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  setValue?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("an object list whose items expose an editable id", () => {
  it("keeps the focus in the id input across keystrokes", () => {
    mount([{ ...ITEM }]);
    const input = idInput();
    act(() => {
      input.focus();
    });

    for (const typed of ["title", "titles", "title_2"]) {
      act(() => {
        typeInto(input, typed);
      });
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe(typed);
    }
  });

  it("commits the edited item to the list on blur", () => {
    const onChange = mount([{ ...ITEM }]);
    const input = idInput();
    act(() => {
      input.focus();
      typeInto(input, "title_2");
    });
    expect(onChange).not.toHaveBeenCalled();

    act(() => {
      input.blur();
    });
    expect(onChange).toHaveBeenCalledWith("fields", [
      { ...ITEM, id: "title_2" },
    ]);
  });
});
