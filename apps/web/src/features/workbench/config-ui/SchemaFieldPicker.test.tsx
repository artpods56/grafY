// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SchemaArrayPickerField,
  SchemaRepeatablePickerField,
} from "./SchemaFieldPicker";
import type { PortSchemaFieldState } from "./schema-fields";

const READY: PortSchemaFieldState = {
  status: "ready",
  sourceLabel: "Extract structured",
  fields: {
    arrays: ["entities", "events"],
    repeatables: ["title", "place", "signature"],
  },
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

function trigger(label: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(
    `[aria-label="${label}"]`,
  );
  if (!element) throw new Error(`no control labelled ${label}`);
  return element;
}

function optionRows(): HTMLElement[] {
  return Array.from(
    document.body.querySelectorAll<HTMLElement>('[role="option"]'),
  );
}

/** Type the way a person does: the framework's value setter, then `input`. */
function typeInto(input: HTMLInputElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function openTrigger(label: string): Promise<void> {
  await act(async () => {
    trigger(label).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function pickOption(label: string): Promise<void> {
  const row = optionRows().find((candidate) =>
    candidate.textContent?.includes(label),
  );
  if (!row) throw new Error(`no option ${label}`);
  await act(async () => {
    // Base UI commits the pick on a full press-release, not a bare click.
    row.dispatchEvent(
      new PointerEvent("pointerdown", { pointerId: 1, bubbles: true }),
    );
    row.dispatchEvent(
      new PointerEvent("pointerup", { pointerId: 1, bubbles: true }),
    );
    row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

describe("SchemaArrayPickerField", () => {
  function mountArray(props: {
    value: unknown;
    state: PortSchemaFieldState;
    noneLabel?: string;
    onChange?: (value: string) => void;
  }): void {
    act(() => {
      root.render(
        <SchemaArrayPickerField
          size="md"
          title="One row for each"
          value={props.value}
          noneLabel={props.noneLabel}
          state={props.state}
          onChange={props.onChange ?? vi.fn()}
        />,
      );
    });
  }

  it("offers the none label beside the format's lists and writes it as empty", async () => {
    const onChange = vi.fn();
    mountArray({ value: "", state: READY, noneLabel: "Document", onChange });
    await openTrigger("One row for each");
    expect(optionRows().map((row) => row.textContent)).toEqual([
      "Document",
      "entities",
      "events",
    ]);
    await pickOption("entities");
    expect(onChange).toHaveBeenLastCalledWith("entities");
    await openTrigger("One row for each");
    await pickOption("Document");
    expect(onChange).toHaveBeenLastCalledWith("");
  });

  it("keeps a saved name the format no longer lists, marked and chosen", async () => {
    mountArray({ value: "signers", state: READY, noneLabel: "Document" });
    expect(trigger("One row for each").textContent).toContain("signers");
    await openTrigger("One row for each");
    expect(optionRows().map((row) => row.textContent)).toEqual([
      "Document",
      "signers (not in format)",
      "entities",
      "events",
    ]);
  });

  it("falls back to a text field that keeps the saved name when the list is unavailable", () => {
    for (const state of [
      { status: "unconnected", portLabel: "Answer format" },
      { status: "not_run", sourceLabel: "Extract structured" },
      { status: "loading", sourceLabel: "Extract structured" },
      {
        status: "error",
        message: "Could not read fields from this answer format.",
        sourceLabel: "Extract structured",
      },
    ] as const) {
      const onChange = vi.fn();
      mountArray({
        value: "entities",
        state: state as PortSchemaFieldState,
        noneLabel: "Document",
        onChange,
      });
      const input = trigger("One row for each");
      expect(input.tagName).toBe("INPUT");
      expect((input as HTMLInputElement).value).toBe("entities");
      expect(
        (container.textContent ?? "").includes(
          "Could not read fields from this answer format.",
        ),
      ).toBe(state.status === "error");
      typeInto(input as HTMLInputElement, "records");
      expect(onChange).toHaveBeenLastCalledWith("records");
    }
  });
});

describe("SchemaRepeatablePickerField", () => {
  function mountRepeatable(props: {
    value: unknown;
    state: PortSchemaFieldState;
    onChange?: (value: string[]) => void;
  }): void {
    act(() => {
      root.render(
        <SchemaRepeatablePickerField
          size="md"
          title="Repeat on every row"
          value={props.value}
          state={props.state}
          onChange={props.onChange ?? vi.fn()}
        />,
      );
    });
  }

  it("checks several format fields and shows the chosen names on the trigger", async () => {
    const seen: (readonly string[])[] = [];
    // The host owns the value, as a card does: each pick lands and re-renders.
    function Host() {
      const [value, setValue] = React.useState<readonly string[]>([]);
      seen.push(value);
      return (
        <SchemaRepeatablePickerField
          size="md"
          title="Repeat on every row"
          value={value}
          state={READY}
          onChange={(next) => setValue(next)}
        />
      );
    }
    act(() => {
      root.render(<Host />);
    });
    await openTrigger("Repeat on every row");
    expect(optionRows().map((row) => row.textContent)).toEqual([
      "title",
      "place",
      "signature",
    ]);
    await pickOption("signature");
    expect(seen.at(-1)).toEqual(["signature"]);
    await pickOption("title");
    expect(seen.at(-1)).toEqual(["signature", "title"]);
    // Chosen names read on the closed trigger, and the check marks stay.
    expect(trigger("Repeat on every row").textContent).toContain("signature");
    expect(
      optionRows().filter((row) => row.hasAttribute("data-selected")).length,
    ).toBe(2);
  });

  it("shows saved values in the trigger and lets one be unchecked", async () => {
    const onChange = vi.fn();
    mountRepeatable({
      value: ["signature", "title"],
      state: READY,
      onChange,
    });
    expect(trigger("Repeat on every row").textContent).toContain("signature");
    expect(trigger("Repeat on every row").textContent).toContain("title");
    await openTrigger("Repeat on every row");
    await pickOption("title");
    expect(onChange).toHaveBeenLastCalledWith(["signature"]);
  });

  it("keeps a saved name the format no longer lists, marked and still checked", async () => {
    const onChange = vi.fn();
    mountRepeatable({
      value: ["signers", "title"],
      state: READY,
      onChange,
    });
    await openTrigger("Repeat on every row");
    expect(optionRows().map((row) => row.textContent)).toEqual([
      "title",
      "place",
      "signature",
      "signers (not in format)",
    ]);
    await pickOption("signers (not in format)");
    expect(onChange).toHaveBeenLastCalledWith(["title"]);
  });

  it("falls back to one comma-separated row that commits trimmed unique names", () => {
    const onChange = vi.fn();
    mountRepeatable({
      value: ["title", 7, "place"],
      state: { status: "not_run", sourceLabel: "Extract structured" },
      onChange,
    });
    const input = trigger("Repeat on every row") as HTMLInputElement;
    expect(input.tagName).toBe("INPUT");
    expect(input.value).toBe("title, place");
    typeInto(input, " signature , title,, signature ");
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onChange).toHaveBeenLastCalledWith(["signature", "title"]);
  });
});
