// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ColumnPickerField,
  resolveColumnId,
  type ColumnPickerColumn,
  type ColumnPickerFieldProps,
  type ColumnPickerState,
} from "./ColumnPickerField";
import { CommitOnBlur } from "./CommitOnBlur";

const COLUMNS: readonly ColumnPickerColumn[] = [
  { id: "name", title: "name", value_type: "text" },
  { id: "amount_usd", title: "Amount", value_type: "number" },
  { id: "notes", title: "Notes", value_type: "text" },
  { id: "qty", title: "Quantity", value_type: "integer" },
];

const READY: ColumnPickerState = {
  status: "ready",
  columns: COLUMNS,
  sourceLabel: "Load invoices",
};

const DUPLICATE_TITLES: ColumnPickerState = {
  ...READY,
  columns: [
    ...COLUMNS,
    { id: "amount_eur", title: "Amount", value_type: "number" },
  ],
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

function mount(props: Partial<ColumnPickerFieldProps> = {}) {
  const onChange = props.onChange ?? vi.fn();
  act(() => {
    root.render(
      <ColumnPickerField
        size="dense"
        title="Amount column"
        label="Amount column"
        value=""
        state={READY}
        {...props}
        onChange={onChange}
      />,
    );
  });
  return onChange as ReturnType<typeof vi.fn>;
}

function ConfigPicker({
  initial = "",
  size = "dense",
  state = READY,
  onCommit,
}: {
  initial?: string;
  size?: "dense" | "md";
  state?: ColumnPickerState;
  onCommit: (next: unknown) => void;
}) {
  const [saved, setSaved] = React.useState<unknown>(initial);
  return (
    <CommitOnBlur
      value={saved}
      onChange={(next) => {
        setSaved(next);
        onCommit(next);
      }}
    >
      {(value, change) => (
        <ColumnPickerField
          title="Amount column"
          size={size}
          value={value}
          state={state}
          onChange={change}
        />
      )}
    </CommitOnBlur>
  );
}

function input(): HTMLInputElement {
  const element = container.querySelector<HTMLInputElement>(
    'input[role="combobox"]',
  );
  if (!element) throw new Error("no combobox input");
  return element;
}

async function openPicker() {
  const trigger = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Choose Amount column"]',
  );
  if (!trigger) throw new Error("no picker trigger");
  await act(async () => trigger.click());
}

function optionRows(): HTMLButtonElement[] {
  return Array.from(
    document.body.querySelectorAll<HTMLButtonElement>('[role="option"]'),
  );
}

function optionIds(): (string | undefined)[] {
  return optionRows().map((row) => row.dataset.columnId);
}

function filterInput(): HTMLInputElement {
  const element = document.body.querySelector<HTMLInputElement>(
    'input[aria-label="Filter Amount column columns"]',
  );
  if (!element) throw new Error("no filter input");
  return element;
}

async function type(target: HTMLInputElement, value: string) {
  const writeValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  await act(async () => {
    writeValue?.call(target, value);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(target: HTMLElement, key: string) {
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

describe("ColumnPickerField", () => {
  it.each(["dense", "md"] as const)(
    "keeps typing past a complete title and commits the longer title's ID on %s blur",
    async (size) => {
      const onCommit = vi.fn();
      const state: ColumnPickerState = {
        ...READY,
        columns: [
          ...COLUMNS,
          { id: "gross", title: "Amount due", value_type: "number" },
        ],
      };
      act(() =>
        root.render(
          <ConfigPicker size={size} state={state} onCommit={onCommit} />,
        ),
      );
      await act(async () => input().focus());

      for (const character of "Amount due") {
        await type(input(), input().value + character);
      }

      expect(input().value).toBe("Amount due");
      expect(onCommit).not.toHaveBeenCalled();

      await act(async () => input().blur());

      expect(onCommit).toHaveBeenCalledExactlyOnceWith("gross");
      expect(input().value).toBe("gross");
    },
  );

  it("uses the schema available at Enter, with no second write on blur", async () => {
    const onCommit = vi.fn();
    const loading: ColumnPickerState = {
      status: "loading",
      sourceLabel: "Load invoices",
    };
    act(() =>
      root.render(<ConfigPicker state={loading} onCommit={onCommit} />),
    );
    await act(async () => input().focus());
    await type(input(), "Amount");
    act(() => root.render(<ConfigPicker state={READY} onCommit={onCommit} />));

    await press(input(), "Enter");

    expect(onCommit).toHaveBeenCalledExactlyOnceWith("amount_usd");
    expect(input().value).toBe("amount_usd");

    await act(async () => input().blur());

    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it.each(["field", "filter"])(
    "prefers an exact ID over earlier title matches in the %s",
    async (target) => {
      const state: ColumnPickerState = {
        ...DUPLICATE_TITLES,
        columns: [
          ...DUPLICATE_TITLES.columns,
          { id: "Amount", title: "Total", value_type: "number" },
        ],
      };
      const onChange = mount({ state });
      if (target === "filter") await openPicker();
      else await act(async () => input().focus());
      const field = target === "filter" ? filterInput() : input();

      await type(field, "Amount");
      await press(field, "Enter");

      expect(onChange).toHaveBeenCalledExactlyOnceWith("Amount");
    },
  );

  it.each(["dense", "md"] as const)(
    "shows the IDs for a duplicate title and waits for an explicit choice on %s",
    async (size) => {
      const onCommit = vi.fn();
      act(() =>
        root.render(
          <ConfigPicker
            size={size}
            state={DUPLICATE_TITLES}
            onCommit={onCommit}
          />,
        ),
      );
      await act(async () => input().focus());
      await type(input(), "Amount");

      await press(input(), "Enter");

      expect(onCommit).not.toHaveBeenCalled();
      expect(input().title).toContain("amount_usd, amount_eur");
      expect(input().hasAttribute("aria-activedescendant")).toBe(false);
      expect(optionIds()).toEqual(["amount_usd", "amount_eur"]);

      await press(input(), "ArrowUp");
      await press(input(), "Enter");

      expect(onCommit).toHaveBeenCalledExactlyOnceWith("amount_eur");
    },
  );

  it("keeps an unresolved title visible with candidate IDs after blur", async () => {
    const onCommit = vi.fn();
    act(() =>
      root.render(
        <ConfigPicker size="md" state={DUPLICATE_TITLES} onCommit={onCommit} />,
      ),
    );
    await act(async () => input().focus());
    await type(input(), "Amount");

    await act(async () => input().blur());

    expect(onCommit).toHaveBeenCalledExactlyOnceWith("Amount");
    expect(input().value).toBe("Amount");
    expect(container.textContent).toContain("amount_usd, amount_eur");
  });

  it("does not accept an ambiguous title from the popover filter", async () => {
    const onChange = mount({ state: DUPLICATE_TITLES });
    await openPicker();
    await type(filterInput(), "Amount");

    await press(filterInput(), "Enter");

    expect(onChange).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("amount_usd, amount_eur");
    expect(optionIds()).toEqual(["amount_usd", "amount_eur"]);
  });

  it("restores the saved ID on Escape without a pending graph change", async () => {
    const onCommit = vi.fn();
    act(() => root.render(<ConfigPicker initial="qty" onCommit={onCommit} />));
    await act(async () => input().focus());
    await type(input(), "Amount");

    await press(input(), "Escape");
    await act(async () => input().blur());

    expect(onCommit).not.toHaveBeenCalled();
    expect(input().value).toBe("qty");
  });

  it("skips a write when the typed title resolves back to the saved ID", async () => {
    const onCommit = vi.fn();
    act(() =>
      root.render(<ConfigPicker initial="amount_usd" onCommit={onCommit} />),
    );
    await act(async () => input().focus());
    await type(input(), "Am");
    await type(input(), "Amount");

    await press(input(), "Enter");
    await act(async () => input().blur());

    expect(onCommit).not.toHaveBeenCalled();
    expect(input().value).toBe("amount_usd");
  });

  it("does not rewrite an untouched title on focus and blur", async () => {
    const onChange = mount({ value: "Amount" });

    await act(async () => input().focus());
    await act(async () => input().blur());

    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([
    { nullable: true, expected: null },
    { nullable: false, expected: "" },
  ])(
    "keeps the field empty on Enter with nullable=$nullable",
    async ({ nullable, expected }) => {
      const onChange = mount({ value: "qty", nullable });
      await act(async () => input().focus());
      await type(input(), "");

      await press(input(), "Enter");
      await act(async () => input().blur());

      expect(onChange).toHaveBeenCalledExactlyOnceWith(expected);
    },
  );

  it("keeps a name typed before a table has run", async () => {
    const onCommit = vi.fn();
    const state: ColumnPickerState = {
      status: "not_run",
      sourceLabel: "Load invoices",
    };
    act(() => root.render(<ConfigPicker state={state} onCommit={onCommit} />));
    await act(async () => input().focus());
    await type(input(), "Amount");

    await press(input(), "Enter");

    expect(onCommit).toHaveBeenCalledExactlyOnceWith("Amount");
  });

  it("saves the resolved ID if the pane closes during editing", async () => {
    const onCommit = vi.fn();
    act(() => root.render(<ConfigPicker onCommit={onCommit} />));
    await act(async () => input().focus());
    await type(input(), "Amount");

    act(() => root.render(null));

    expect(onCommit).toHaveBeenCalledExactlyOnceWith("amount_usd");
  });

  it.each(["dense", "md"] as const)(
    "shows titles and types at %s size and stores the column id",
    async (size) => {
      const onChange = mount({ size });
      expect(input().getAttribute("role")).toBe("combobox");

      await openPicker();
      const amount = optionRows().find(
        (row) => row.dataset.columnId === "amount_usd",
      )!;
      // The title is what a person reads; the id and type sit beside it.
      expect(amount.textContent).toContain("Amount");
      expect(amount.textContent).toContain("amount_usd");
      expect(amount.textContent).toContain("number");
      // A column whose id is its title shows it once.
      const name = optionRows().find((row) => row.dataset.columnId === "name")!;
      expect(name.textContent).toBe("nametext");

      await act(async () => amount.click());
      expect(onChange).toHaveBeenCalledWith("amount_usd");
    },
  );

  it("marks the saved column by id or by its unique title", async () => {
    mount({ value: "Amount" });
    await openPicker();
    const selected = optionRows().filter(
      (row) => row.getAttribute("aria-selected") === "true",
    );
    expect(selected.map((row) => row.dataset.columnId)).toEqual(["amount_usd"]);
    expect(resolveColumnId(COLUMNS, "qty")).toBe("qty");
    expect(
      resolveColumnId(
        [
          ...COLUMNS,
          { id: "amount_eur", title: "Amount", value_type: "number" },
        ],
        "Amount",
      ),
    ).toBeNull();
  });

  it("floats columns of the expected types above the other columns", async () => {
    const onChange = mount({ valueTypes: ["number", "integer", "decimal"] });
    await openPicker();

    expect(optionIds()).toEqual(["amount_usd", "qty", "name", "notes"]);
    const divider = document.body.querySelector("[data-column-divider]");
    expect(divider?.textContent).toBe("Other columns");
    // The divider sits between the typed columns and the rest.
    const notes = optionRows()[3]!;
    expect(
      divider!.compareDocumentPosition(optionRows()[1]!) &
        Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
    expect(
      divider!.compareDocumentPosition(notes) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await act(async () => notes.click());
    expect(onChange).toHaveBeenCalledWith("notes");
  });

  it("filters by title, id and type, and picks with the keyboard", async () => {
    const onChange = mount({ valueTypes: ["number"] });
    await openPicker();

    await type(filterInput(), "quan");
    expect(optionIds()).toEqual(["qty"]);
    await type(filterInput(), "amount_");
    expect(optionIds()).toEqual(["amount_usd"]);
    await type(filterInput(), "TEXT");
    expect(optionIds()).toEqual(["name", "notes"]);

    await press(filterInput(), "ArrowDown");
    expect(optionRows()[1]!.id).toBe(
      filterInput().getAttribute("aria-activedescendant"),
    );
    await press(filterInput(), "Enter");
    expect(onChange).toHaveBeenCalledWith("notes");
    expect(optionRows()).toHaveLength(0);
  });

  it.each([
    { field: input, isComposing: true },
    { field: filterInput, keyCode: 229 },
  ])(
    "keeps the picker open on IME Enter in $field",
    async ({ field, ...ime }) => {
      const onChange = mount();
      await openPicker();
      const target = field();
      const enter = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
        ...ime,
      });

      await act(async () => {
        target.dispatchEvent(enter);
      });

      expect(onChange).not.toHaveBeenCalled();
      expect(enter.defaultPrevented).toBe(false);
      expect(optionIds()).toContain("name");
    },
  );

  it("walks the keyboard across both sections as one list", async () => {
    const onChange = mount({ valueTypes: ["number", "integer"] });
    await openPicker();
    for (let step = 0; step < 2; step += 1) {
      await press(filterInput(), "ArrowDown");
    }
    await press(filterInput(), "Enter");
    expect(onChange).toHaveBeenCalledWith("name");
  });

  it("takes the filter as a name when no column matches it", async () => {
    const onChange = mount();
    await openPicker();
    await type(filterInput(), "total_due");
    expect(document.body.textContent).toContain(
      "No matching column — press Enter or type any name",
    );
    await press(filterInput(), "Enter");
    expect(onChange).toHaveBeenCalledWith("total_due");
  });

  it("asks for a run before it can list columns, and still takes a name", async () => {
    const onChange = mount({
      state: { status: "not_run", sourceLabel: "Load invoices" },
    });
    await openPicker();
    expect(document.body.textContent).toContain(
      "Run Load invoices to load columns — or type a name",
    );
    expect(optionRows()).toHaveLength(0);

    await type(input(), "amount");
    expect(onChange).toHaveBeenCalledWith("amount");
  });

  it("asks for a connection before it can list columns, and still takes a name", async () => {
    const onChange = mount({
      size: "md",
      state: { status: "unconnected", portLabel: "Table" },
    });
    await openPicker();
    expect(document.body.textContent).toContain(
      "Connect Table to load columns — or type a name",
    );

    await type(input(), "amount");
    expect(onChange).toHaveBeenCalledWith("amount");
  });

  it("says while columns load, when they fail, and when there are none", async () => {
    mount({ state: { status: "loading", sourceLabel: "Load invoices" } });
    await openPicker();
    expect(document.body.textContent).toContain("Loading columns…");

    mount({
      state: {
        status: "error",
        message: "Could not read the table.",
        sourceLabel: "Load invoices",
      },
    });
    expect(document.body.textContent).toContain("Could not read the table.");
    expect(document.body.textContent).toContain("or type a name");

    mount({
      state: { status: "ready", columns: [], sourceLabel: "Load invoices" },
    });
    expect(document.body.textContent).toContain(
      "This table has no columns yet — or type a name",
    );
  });

  it("warns under the comfortable field when the saved column is gone", () => {
    mount({ size: "md", value: "total" });
    const warning = container.querySelector('[data-column-missing="true"]');
    expect(warning?.textContent).toBe('"total" is not in the current table');

    mount({ size: "md", value: "amount_usd" });
    expect(container.querySelector("[data-column-missing]")).toBeNull();
  });

  it("marks the dense input and explains in the popup when the column is gone", async () => {
    mount({ size: "dense", value: "total" });
    const mark = container.querySelector<HTMLElement>(
      '[data-column-missing="true"]',
    );
    expect(mark?.title).toBe('"total" is not in the current table');
    // The canvas card has no row to spare: nothing is drawn under the input.
    expect(container.textContent).not.toContain("is not in the current table");

    await openPicker();
    expect(
      document.body.querySelector("[data-column-missing-banner]")?.textContent,
    ).toBe('"total" is not in the current table');
  });

  it("does not warn before the table's columns are known", () => {
    mount({
      size: "md",
      value: "total",
      state: { status: "not_run", sourceLabel: "Load invoices" },
    });
    expect(container.querySelector("[data-column-missing]")).toBeNull();
  });

  it("clears a nullable field to null", async () => {
    const onChange = mount({ value: "amount_usd", nullable: true });
    await type(input(), "");
    expect(onChange).toHaveBeenLastCalledWith(null);

    const clear = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Clear Amount column"]',
    );
    expect(clear).not.toBeNull();
    onChange.mockClear();
    await act(async () => clear!.click());
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("clears a required field to an empty name", async () => {
    const onChange = mount({ value: "amount_usd" });
    expect(
      container.querySelector('button[aria-label="Clear Amount column"]'),
    ).toBeNull();
    await type(input(), "");
    expect(onChange).toHaveBeenLastCalledWith("");
  });

  it("offers auto-fill once the table lists columns", async () => {
    const onAutoFill = vi.fn();
    mount({ onAutoFill });
    await openPicker();
    const button = document.body.querySelector<HTMLButtonElement>(
      "[data-column-autofill]",
    );
    expect(button?.textContent).toBe("Auto-fill columns");
    await act(async () => button!.click());
    expect(onAutoFill).toHaveBeenCalledTimes(1);

    mount({
      onAutoFill,
      state: { status: "not_run", sourceLabel: "Load invoices" },
    });
    await openPicker();
    expect(document.body.querySelector("[data-column-autofill]")).toBeNull();
  });
});

it.each(["Escape", "Enter"])(
  "returns from the portalled filter to its chooser on %s",
  async (key) => {
    mount();
    const chooser = container.querySelector(
      '[aria-label="Choose Amount column"]',
    )!;
    await openPicker();
    const filter = filterInput();
    expect(document.activeElement).toBe(filter);

    await press(filter, key);

    expect(document.activeElement).toBe(chooser);
    expect(input().getAttribute("aria-expanded")).toBe("false");
  },
);

it("leaves focus with an outside target", async () => {
  mount();
  const outside = document.createElement("button");
  document.body.append(outside);
  await openPicker();

  await act(async () => {
    outside.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    outside.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    outside.focus();
    outside.click();
  });

  expect(document.activeElement).toBe(outside);
  expect(input().getAttribute("aria-expanded")).toBe("false");
  outside.remove();
});
