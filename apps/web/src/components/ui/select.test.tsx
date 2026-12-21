// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Field } from "./field";
import type { SelectOption } from "./select";
import { Select } from "./select";

const OPTIONS: ReadonlyArray<SelectOption> = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "image", label: "Image", disabled: true },
];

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

function mount(props: {
  value: string | null;
  onValueChange?: (value: string) => void;
  placeholder?: React.ReactNode;
}): void {
  const onValueChange = props.onValueChange ?? vi.fn();
  act(() => {
    root.render(
      <Select
        aria-label="Value type"
        value={props.value}
        options={OPTIONS}
        placeholder={props.placeholder}
        onValueChange={onValueChange}
      />,
    );
  });
}

function trigger(): HTMLButtonElement {
  const element = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Value type"]',
  );
  if (!element) throw new Error("no select trigger");
  return element;
}

function options(): HTMLElement[] {
  return Array.from(
    document.body.querySelectorAll<HTMLElement>('[role="option"]'),
  );
}

describe("Select", () => {
  it("announces a server error on the field's trigger", async () => {
    const field = (
      <Field label="Value type" error="Type unavailable">
        <Select value="text" options={OPTIONS} onValueChange={vi.fn()} />
      </Field>
    );

    await act(async () => root.render(field));

    const button = container.querySelector("button")!;
    const error = container.querySelector('[role="alert"]')!;
    expect(button.getAttribute("aria-invalid")).toBe("true");
    expect(error.id).not.toBe("");
    expect(button.getAttribute("aria-describedby")?.split(" ")).toContain(
      error.id,
    );
  });

  it("keeps an explicit description on a standalone invalid trigger", () => {
    const select = (
      <Select
        aria-label="Value type"
        aria-describedby="hint"
        invalid
        value="text"
        options={OPTIONS}
        onValueChange={vi.fn()}
      />
    );

    act(() => root.render(select));

    expect(trigger().getAttribute("aria-invalid")).toBe("true");
    expect(trigger().getAttribute("aria-describedby")).toBe("hint");
  });

  it("draws the chosen option's label, and a placeholder when nothing is chosen", () => {
    mount({ value: "number" });
    expect(trigger().textContent).toContain("Number");

    mount({ value: null, placeholder: "Choose a type…" });
    expect(trigger().textContent).toContain("Choose a type…");
  });

  it("opens the list, marks the chosen option, and picks through onValueChange", async () => {
    const onValueChange = vi.fn();
    mount({ value: "number", onValueChange });

    await act(async () => {
      trigger().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    const rows = options();
    expect(rows.map((row) => row.textContent)).toEqual([
      "Text",
      "Number",
      "Image",
    ]);
    expect(
      rows
        .find((row) => row.textContent === "Number")
        ?.hasAttribute("data-selected"),
    ).toBe(true);

    await act(async () => {
      const pick = rows.find((row) => row.textContent === "Text");
      if (!pick) throw new Error("no Text option");
      // Base UI commits the pick on a full press-release, not a bare click.
      pick.dispatchEvent(
        new PointerEvent("pointerdown", { pointerId: 1, bubbles: true }),
      );
      pick.dispatchEvent(
        new PointerEvent("pointerup", { pointerId: 1, bubbles: true }),
      );
      pick.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("text");
    expect(options()).toHaveLength(0);
  });

  it("keeps the open list while the feedback picker holds the page", async () => {
    mount({ value: "number" });
    await act(async () => {
      trigger().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(options()).toHaveLength(3);

    // The picker marks <html> as frozen and grabs focus for its toolbar: the
    // list it may be about stays open, and closes normally once it is gone.
    document.documentElement.setAttribute("data-feedback-frozen", "");
    await act(async () => {
      trigger().dispatchEvent(
        new FocusEvent("focusout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    expect(options()).toHaveLength(3);
    expect(trigger().getAttribute("aria-expanded")).toBe("true");

    document.documentElement.removeAttribute("data-feedback-frozen");
    await act(async () => {
      document.body.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true }),
      );
    });
    expect(options()).toHaveLength(0);
  });

  it("stops Delete and Backspace inside an open popup from reaching window", async () => {
    const reachedWindow = vi.fn();
    window.addEventListener("keydown", reachedWindow);
    try {
      mount({ value: "number" });
      await act(async () => {
        trigger().dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const first = options()[0];
      expect(first).toBeDefined();
      await act(async () => {
        first!.focus();
        first!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Delete", bubbles: true }),
        );
        first!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }),
        );
      });
      expect(reachedWindow).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", reachedWindow);
    }
  });
});
