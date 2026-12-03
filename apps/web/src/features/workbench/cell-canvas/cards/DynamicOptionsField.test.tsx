// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NodeFieldOptions } from "@/lib/api";

import type { ScalarSchemaField } from "../../config-ui/config-schema";
import { clearFieldOptionCache } from "./dynamic-field-options";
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
  listOptions: () => Promise<NodeFieldOptions>,
  cacheKey = KEY_BOUND,
  onChange = vi.fn(),
) {
  act(() => {
    root.render(
      <DynamicOptionsField
        field={MODEL_FIELD}
        label="Model"
        value="gpt-4.1-mini"
        readOnly={false}
        cacheKey={cacheKey}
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
});
