// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NodeFieldOptions } from "@/lib/api/contract";

import type { ScalarSchemaField } from "../../config-ui/config-schema";
import { clearFieldOptionCache } from "../../config-ui/field-option-cache";
import { DynamicOptionsField } from "./DynamicOptionsField";

const MODEL_FIELD: ScalarSchemaField = {
  name: "model",
  title: "Model",
  type: "string",
  dynamicOptions: true,
  defaultValue: "gpt-4.1-mini",
  required: true,
  nullable: false,
};

const LISTING: NodeFieldOptions = {
  curated: false,
  status: "ok",
  options: [{ value: "model-alpha" }, { value: "model-beta", label: "Beta" }],
  total_count: 2,
  truncated: false,
  message: null,
};

const KEY_BOUND = "node-1{api_key=configured:main:[]:cred-1}:model";

function optionRows(): HTMLButtonElement[] {
  return Array.from(
    document.body.querySelectorAll<HTMLButtonElement>('[role="option"]'),
  );
}

function triggerIn(container: HTMLElement): HTMLButtonElement {
  const trigger = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Choose Model"]',
  );
  if (!trigger) throw new Error("no picker trigger");
  return trigger;
}

function filterInputInBody(): HTMLInputElement | null {
  return document.body.querySelector<HTMLInputElement>(
    'input[aria-label="Filter models"]',
  );
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const writeValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  writeValue?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  clearFieldOptionCache();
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

function mount(
  listOptions: (includeAll: boolean) => Promise<NodeFieldOptions>,
  cacheKey = KEY_BOUND,
  onChange = vi.fn(),
  refreshOnOpen = false,
) {
  act(() => {
    root.render(
      <DynamicOptionsField
        field={MODEL_FIELD}
        label="Model"
        value="gpt-4.1-mini"
        readOnly={false}
        cacheKey={cacheKey}
        refreshOnOpen={refreshOnOpen}
        listOptions={listOptions}
        onChange={onChange}
      />,
    );
  });
  return onChange;
}

describe("DynamicOptionsField", () => {
  it("lists the field's choices only once it is asked for them", async () => {
    const listOptions = vi.fn(async () => LISTING);
    const onChange = mount(listOptions);

    expect(listOptions).not.toHaveBeenCalled();

    // One act for the click and the listing it starts, so the popup draws rows.
    await act(async () => {
      triggerIn(container).click();
    });
    expect(listOptions).toHaveBeenCalledTimes(1);
    // The label is what a person reads; the value is what the node stores.
    expect(optionRows().map((row) => row.textContent)).toEqual([
      "model-alpha",
      "Beta",
    ]);

    await act(async () => {
      optionRows()[1]!.click();
    });
    expect(onChange).toHaveBeenCalledWith("model-beta");
  });

  it("says why there are no choices, and still takes a typed value", async () => {
    const listOptions = vi.fn(async () => ({
      ...LISTING,
      status: "unconfigured" as const,
      options: [],
      total_count: 0,
      message: "Configure an API key to list provider models.",
    }));
    const onChange = mount(listOptions, "node-1{}:model");

    await act(async () => {
      triggerIn(container).click();
    });
    // The reason sits in the popup rather than hiding the field away.
    expect(document.body.textContent).toContain("Configure an API key");
    expect(document.body.textContent).toContain("or type a value");

    const input = container.querySelector<HTMLInputElement>("input")!;
    const writeValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      writeValue?.call(input, "my-own-model");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith("my-own-model");
  });

  it("drops a cached listing once the card's secrets change", async () => {
    const listOptions = vi.fn(async () => LISTING);
    mount(listOptions, KEY_BOUND);

    await act(async () => {
      triggerIn(container).click();
    });
    await act(async () => {
      triggerIn(container).click();
    });
    expect(listOptions).toHaveBeenCalledTimes(1);

    mount(listOptions, "node-1{api_key=configured:main:[]:cred-2}:model");
    await act(async () => {
      triggerIn(container).click();
    });
    expect(listOptions).toHaveBeenCalledTimes(2);
  });

  it("switches between a credential's curated models and the provider catalog", async () => {
    let curatedModel = "model-alpha";
    const listOptions = vi.fn(async (includeAll: boolean) =>
      includeAll
        ? LISTING
        : {
            ...LISTING,
            curated: true,
            options: [{ value: curatedModel }],
            total_count: 1,
          },
    );
    mount(listOptions, KEY_BOUND, vi.fn(), true);
    async function clickMode(text: string) {
      const button = Array.from(document.body.querySelectorAll("button")).find(
        (button) => button.textContent === text,
      );
      expect(button).toBeDefined();
      await act(async () => button?.click());
    }

    await act(async () => triggerIn(container).click());
    expect(optionRows().map((row) => row.textContent)).toEqual(["model-alpha"]);
    await clickMode("Show all");
    expect(listOptions).toHaveBeenLastCalledWith(true);
    expect(optionRows().map((row) => row.textContent)).toEqual([
      "model-alpha",
      "Beta",
    ]);
    await clickMode("Curated only");
    expect(listOptions).toHaveBeenLastCalledWith(false);
    expect(optionRows()).toHaveLength(1);

    await act(async () => triggerIn(container).click());
    curatedModel = "model-changed";
    await act(async () => triggerIn(container).click());
    expect(optionRows().map((row) => row.textContent)).toEqual([
      "model-changed",
    ]);
  });

  it("focuses the popover filter input on trigger click and filters without mutating the field value", async () => {
    const manyOptions = Array.from({ length: 12 }, (_unused, index) => ({
      value:
        index === 11
          ? "vendor/target-model"
          : `vendor/model-${String(index + 1).padStart(2, "0")}`,
    }));
    const listOptions = vi.fn(async () => ({
      curated: false,
      status: "ok" as const,
      options: manyOptions,
      total_count: manyOptions.length,
      truncated: false,
      message: null,
    }));
    const onChange = mount(listOptions);

    await act(async () => {
      triggerIn(container).click();
    });

    const filterInput = filterInputInBody();
    expect(filterInput).not.toBeNull();
    expect(document.activeElement).toBe(filterInput);
    // The whole catalog is in the listbox; the popup scrolls to the rest
    // instead of hiding rows behind a count.
    expect(optionRows()).toHaveLength(12);
    expect(document.body.textContent).not.toContain("Showing");

    await act(async () => {
      setInputValue(filterInput!, "target");
    });

    // Filtering narrows the list without overwriting the card's current value.
    expect(onChange).not.toHaveBeenCalled();
    expect(optionRows().map((row) => row.textContent)).toEqual([
      "vendor/target-model",
    ]);

    // Clearing restores the full list.
    const clearButton = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Clear filter"]',
    );
    expect(clearButton).not.toBeNull();
    await act(async () => {
      clearButton!.click();
    });
    expect(optionRows()).toHaveLength(12);
    expect(document.activeElement).toBe(filterInput);

    // Filter again and commit the highlighted option with Enter.
    await act(async () => {
      setInputValue(filterInput!, "target");
    });
    await act(async () => {
      filterInput!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onChange).toHaveBeenCalledWith("vendor/target-model");
    expect(filterInputInBody()).toBeNull();
  });

  it("fades the list at each edge that has more rows beyond it", async () => {
    const manyOptions = Array.from({ length: 24 }, (_unused, index) => ({
      value: `vendor/model-${String(index + 1).padStart(2, "0")}`,
    }));
    const listOptions = vi.fn(async () => ({
      curated: false,
      status: "ok" as const,
      options: manyOptions,
      total_count: manyOptions.length,
      truncated: false,
      message: null,
    }));
    mount(listOptions);

    await act(async () => {
      triggerIn(container).click();
    });

    const listbox =
      document.body.querySelector<HTMLElement>('[role="listbox"]')!;
    // The whole catalog renders; the popup's listbox is the scroller.
    expect(optionRows()).toHaveLength(24);

    Object.defineProperties(listbox, {
      scrollHeight: { value: 600 },
      clientHeight: { value: 200 },
    });
    // Scrolled into the middle: both edges fade.
    await act(async () => {
      listbox.scrollTop = 40;
      listbox.dispatchEvent(new Event("scroll"));
    });
    expect(listbox.style.maskImage).toContain("transparent, black 8px");
    expect(listbox.style.maskImage).toContain("calc(100% - 8px), transparent");

    // At the very top: only the bottom edge fades.
    await act(async () => {
      listbox.scrollTop = 0;
      listbox.dispatchEvent(new Event("scroll"));
    });
    expect(listbox.style.maskImage).not.toContain("transparent, black 8px");
    expect(listbox.style.maskImage).toContain("calc(100% - 8px), transparent");
  });

  it("still counts a server-truncated catalog in the popup footer", async () => {
    const listOptions = vi.fn(async () => ({
      curated: false,
      status: "ok" as const,
      options: [{ value: "model-a" }, { value: "model-b" }],
      total_count: 7,
      truncated: true,
      message: null,
    }));
    mount(listOptions);

    await act(async () => {
      triggerIn(container).click();
    });

    expect(document.body.textContent).toContain(
      "Showing 2 of 7 — filter above to narrow",
    );
  });

  it.each(["Enter", "Escape"])(
    "keeps the filtered options open on composing %s",
    async (key) => {
      const onChange = mount(vi.fn(async () => LISTING));
      await act(async () => triggerIn(container).click());
      const input = filterInputInBody()!;

      await act(async () => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            isComposing: true,
            bubbles: true,
          }),
        );
      });

      expect(onChange).not.toHaveBeenCalled();
      expect(filterInputInBody()).toBe(input);
    },
  );

  it("keeps the popover open on Enter with no filter match and closes cleanly on Escape", async () => {
    const listOptions = vi.fn(async () => LISTING);
    const onChange = mount(listOptions);

    await act(async () => {
      triggerIn(container).click();
    });

    const filterInput = filterInputInBody()!;
    await act(async () => {
      setInputValue(filterInput, "nonexistent-model");
    });
    expect(optionRows()).toHaveLength(0);
    expect(document.body.textContent).toContain("No match.");

    await act(async () => {
      filterInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(filterInputInBody()).not.toBeNull();

    await act(async () => {
      filterInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(filterInputInBody()).toBeNull();
  });

  it("stays open when clicking the combobox input (mousedown/focus followed by click)", async () => {
    const listOptions = vi.fn(async () => LISTING);
    mount(listOptions);

    const input = container.querySelector<HTMLInputElement>(
      'input[role="combobox"]',
    );
    expect(input).not.toBeNull();
    expect(input!.getAttribute("aria-expanded")).toBe("false");

    // Simulate a real pointer click on an unfocused input: mousedown focuses
    // the input (opening the popover) before mouseup + click fire on it.
    await act(async () => {
      input!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      input!.focus();
    });
    expect(optionRows()).toHaveLength(2);

    await act(async () => {
      input!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      input!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(input!.getAttribute("aria-expanded")).toBe("true");
    expect(optionRows().map((row) => row.textContent)).toEqual([
      "model-alpha",
      "Beta",
    ]);

    // Dismissing with Escape and clicking the already-focused input re-opens it.
    await act(async () => {
      input!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(optionRows()).toHaveLength(0);
    expect(input!.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      input!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(optionRows()).toHaveLength(2);
    expect(input!.getAttribute("aria-expanded")).toBe("true");

    // Clicking outside closes the popover.
    await act(async () => {
      document.body.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true }),
      );
      document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(optionRows()).toHaveLength(0);
    expect(input!.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps the open popup while the feedback picker holds the page", async () => {
    const listOptions = vi.fn(async () => LISTING);
    mount(listOptions);

    await act(async () => {
      triggerIn(container).click();
    });
    expect(optionRows()).toHaveLength(2);

    const input = container.querySelector<HTMLInputElement>(
      'input[role="combobox"]',
    )!;
    // The feedback picker marks `<html>` as frozen and grabs focus for its
    // toolbar: neither that blur nor its overlay presses may dismiss the
    // menu, or its rows could never be the thing a report is about.
    document.documentElement.setAttribute("data-feedback-frozen", "");
    await act(async () => {
      input.dispatchEvent(
        new FocusEvent("focusout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    expect(optionRows()).toHaveLength(2);

    await act(async () => {
      document.body.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true }),
      );
      document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(optionRows()).toHaveLength(2);

    // Once the picker is gone, the menu dismisses as before.
    document.documentElement.removeAttribute("data-feedback-frozen");
    await act(async () => {
      document.body.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true }),
      );
      document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(optionRows()).toHaveLength(0);
  });

  it("places the dropdown trigger inside the input wrapper rather than the label aside", () => {
    const listOptions = vi.fn(async () => LISTING);
    act(() => {
      root.render(
        <DynamicOptionsField
          field={MODEL_FIELD}
          label="Model"
          labelAside={
            <button type="button" aria-label="Use as input">
              plug
            </button>
          }
          value="gpt-4.1-mini"
          readOnly={false}
          cacheKey={KEY_BOUND}
          listOptions={listOptions}
          onChange={vi.fn()}
        />,
      );
    });

    const input = container.querySelector<HTMLInputElement>(
      'input[role="combobox"]',
    )!;
    const trigger = triggerIn(container);
    const asideButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Use as input"]',
    )!;

    expect(asideButton).not.toBeNull();
    // Trigger shares the input's wrapper; the label aside stays separate.
    expect(trigger.parentElement).toBe(input.parentElement);
    expect(asideButton.parentElement).not.toBe(trigger.parentElement);
  });
});
