// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { pickSelectOption } from "@/components/ui/select.test-helpers";
import type { NodeFieldOptions } from "@/lib/api/contract";
import { schemaFields } from "../../config-ui/config-schema";
import { ConfigNoticeContext } from "../../config-ui/useDependentFields";
import { NodeConfigPane } from "../../shell/stage/NodeConfigPane";
import { askModelSpec } from "../cell-config-fixtures.test-support";
import { buildSchemaConfigEntries } from "../cell-config-plan";
import { CellConfigBand } from "./CellConfigFields";
import { clearFieldOptionCache } from "../../config-ui/field-option-cache";

const schema = {
  type: "object",
  properties: {
    model: {
      type: "string",
      title: "Model",
      default: "first",
      "x-grafy-dynamic-options": true,
    },
    effort: {
      type: "string",
      title: "Reasoning level",
      default: "default",
      enum: ["default", "none", "low", "medium", "high", "xhigh"],
      "x-grafy-advanced": true,
      "x-grafy-widget": "segmented",
      "x-grafy-enum-labels": {
        default: "Default",
        none: "Off",
        low: "Low",
        medium: "Medium",
        high: "High",
        xhigh: "XHigh",
      },
      "x-grafy-enum-from-option": {
        field: "model",
        fallback: ["default", "low", "medium", "high"],
      },
    },
  },
};
const listing: NodeFieldOptions = {
  status: "ok",
  curated: false,
  truncated: false,
  total_count: 4,
  message: null,
  options: [
    {
      value: "first",
      dependent_choices: [
        {
          field: "effort",
          values: ["none", "low", "medium", "xhigh"],
          default_label: "XHigh",
        },
      ],
    },
    {
      value: "mandatory",
      dependent_choices: [
        { field: "effort", values: ["low", "high"], default_label: "High" },
      ],
    },
    { value: "plain", dependent_choices: [{ field: "effort", values: [] }] },
    { value: "unknown" },
  ],
};
let container: HTMLDivElement;
let root: Root;
const commit = vi.fn();
const notify = vi.fn();

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  clearFieldOptionCache();
  commit.mockClear();
  notify.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(
  config: Record<string, string>,
  list: () => Promise<NodeFieldOptions>,
  scope = "node{}",
  pane = false,
) {
  const fieldOptions = { scope, list };
  await act(async () =>
    root.render(
      <ConfigNoticeContext.Provider value={notify}>
        {pane ? (
          <NodeConfigPane
            spec={{ ...askModelSpec, config_schema: schema }}
            title="Read"
            canEdit
            config={config}
            onConfigChange={commit}
            fieldOptions={fieldOptions}
            runState="fresh"
            canStartRun={false}
            canCancelRun={false}
          />
        ) : (
          <CellConfigBand
            fields={buildSchemaConfigEntries({
              fields: schemaFields(schema),
              sections: { advanced: true },
              config,
            })}
            fieldOptions={fieldOptions}
            style={{}}
            onChange={commit}
          />
        )}
      </ConfigNoticeContext.Provider>,
    ),
  );
}

async function pickModel(model: string) {
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Choose Model"]')!
      .click(),
  );
  const option = [
    ...document.body.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((item) => item.textContent === model);
  await act(async () => option!.click());
}

it("shows the advertised default and commits Off separately", async () => {
  await render({}, async () => listing);
  const trigger = container.querySelector<HTMLElement>(
    '[data-config-field="effort"] button',
  )!;
  expect(trigger.textContent).toContain("Default (XHigh)");

  await pickSelectOption(trigger, "Off");

  expect(commit).toHaveBeenCalledWith("effort", "none");
});

it("resets an incompatible override only on an explicit model switch and reuses the catalogue", async () => {
  const list = vi.fn(async () => listing);
  await render({ model: "first", effort: "none" }, list);

  await pickModel("mandatory");

  expect(list).toHaveBeenCalledTimes(1);
  expect(commit.mock.calls).toEqual([
    ["model", "mandatory"],
    ["effort", "default"],
  ]);
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({
      title: expect.stringContaining("Reasoning level reset to Default"),
    }),
  );

  await render({ model: "mandatory", effort: "default" }, list);

  expect(container.textContent).toContain("Default (High)");
  expect(container.textContent).not.toContain("Off");
});

it("keeps compatible choices on a switch and hides a known unsupported field", async () => {
  await render({ model: "first", effort: "low" }, async () => listing);

  await pickModel("mandatory");

  expect(commit.mock.calls).toEqual([["model", "mandatory"]]);

  await render({ model: "plain" }, async () => listing);

  expect(container.textContent).not.toContain("Reasoning level");
});

it.each([false, true])(
  "keeps an incompatible saved override visible without rewriting it (pane %s)",
  async (pane) => {
    await render(
      { model: "mandatory", effort: "none" },
      async () => listing,
      "node{}",
      pane,
    );

    expect(container.textContent).toContain("Saved value: Off");
    expect(commit).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  },
);

it("uses the current credential when an older response arrives late", async () => {
  const old = Promise.withResolvers<NodeFieldOptions>();
  await render({ model: "mandatory" }, () => old.promise, "old");
  await render({ model: "mandatory" }, async () => listing, "new");

  await act(async () => old.resolve({ ...listing, options: [] }));

  expect(container.textContent).toContain("Default (High)");
  expect(container.textContent).not.toContain("Medium");
  expect(commit).not.toHaveBeenCalled();
});

it.each(["unknown", "unreachable", "error"])(
  "falls back without changing a saved graph when discovery is %s",
  async (mode) => {
    await render({ model: "unknown", effort: "medium" }, async () => {
      if (mode === "error") throw new Error("offline");
      return mode === "unknown"
        ? listing
        : { ...listing, status: "unreachable" };
    });

    expect(container.textContent).toContain("Medium");
    expect(container.textContent).toContain("High");
    expect(container.textContent).not.toContain("Off");
    expect(commit).not.toHaveBeenCalled();
  },
);

it("resets a customized level on a switch to a model with no selector", async () => {
  await render({ model: "first", effort: "medium" }, async () => listing);

  await pickModel("plain");

  expect(commit.mock.calls).toEqual([
    ["model", "plain"],
    ["effort", "default"],
  ]);
  expect(notify).toHaveBeenCalledOnce();
});

it.each([
  { model: "mandatory", effort: "none", reset: true },
  { model: "first", effort: "none", reset: false },
  { model: "mandatory", effort: "low", reset: false },
])(
  "applies delayed discovery only to the same Stage edit ($model, $effort)",
  async ({ model, effort, reset }) => {
    const request = Promise.withResolvers<NodeFieldOptions>();
    const list = () => request.promise;
    await render({ model: "first", effort: "none" }, list, "stage", true);
    const input = container.querySelector<HTMLInputElement>(
      'input[value="first"]',
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "mandatory");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(commit.mock.calls).toEqual([["model", "mandatory"]]);
    await render({ model, effort }, list, "stage", true);

    await act(async () => request.resolve(listing));

    expect(notify).toHaveBeenCalledTimes(reset ? 1 : 0);
    expect(commit.mock.calls.slice(1)).toEqual(
      reset ? [["effort", "default"]] : [],
    );
  },
);
