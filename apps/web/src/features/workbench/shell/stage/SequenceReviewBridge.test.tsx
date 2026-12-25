// @vitest-environment jsdom

import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";
import { stringifyLosslessJson } from "@/lib/lossless-json";

import {
  button,
  cleanup,
  click,
  render,
  typeInto,
} from "../dialogs/test-render";
import { initialReviewState } from "../review/review-reducer";
import type { ReviewView } from "../review/review-view";
import { SequenceReviewBridge } from "./SequenceReviewBridge";
import { StageModeContext } from "./stage-mode";
import type { StageView } from "./stage-types";

vi.mock("../review/ReviewArtifactView", () => ({
  ReviewArtifactView: ({ artifact }: { artifact: ArtifactRef }) => (
    <p>{artifact.artifact_id}</p>
  ),
  PaneMessage: ({ children }: { children: React.ReactNode }) => (
    <p>{children}</p>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const saved: StageView = {
  id: "reading",
  root: {
    kind: "split",
    id: "split",
    axis: "row",
    ratio: 0.4,
    first: { kind: "leaf", paneId: "scan" },
    second: { kind: "leaf", paneId: "text" },
  },
  panes: {
    scan: { id: "scan", source: { kind: "review-slot", role: "source" } },
    text: { id: "text", source: { kind: "review-slot", role: "output" } },
  },
  activePaneId: "text",
  maximizedPaneId: null,
  coordinator: {
    kind: "sequence-review",
    nodeId: "ocr",
    port: "text",
    itemIndex: 0,
    compare: null,
    history: null,
  },
};

function openReader(
  overrides: Partial<ReviewView> = {},
  compact = false,
  mode: "edit" | "use" = "use",
) {
  const page = {
    artifact_id: "Page 1",
    artifact_type: "image.raster",
    schema_version: 1,
  };
  const dispatch = vi.fn();
  const onBack = vi.fn();
  const view: ReviewView = {
    workspaceId: "w",
    state: { ...initialReviewState(), count: 2, phase: { kind: "reading" } },
    stepTitle: "Internal OCR",
    outputTitle: "Transcript",
    current: { nodeId: "ocr", port: "text" },
    dispatch,
    outputs: [],
    onPickOutput: vi.fn(),
    unit: "page",
    levels: [
      {
        key: "scans",
        title: "Scans",
        refs: [page],
        aligned: true,
        visual: true,
        previewKind: "image",
      },
    ],
    sourceLevel: "scans",
    onPickSource: vi.fn(),
    entryAt: () => ({
      output: {
        artifact_id: "Maslaki",
        artifact_type: "scalar.text",
        schema_version: 1,
      },
      source: page,
      sourceAligned: true,
      failure: null,
    }),
    previewKindOf: (ref) =>
      ref.artifact_type === "image.raster" ? "image" : "text",
    thumbnailOf: () => null,
    canCheck: true,
    onShowOnCanvas: vi.fn(),
    banner: {
      kind: "outOfDate",
      text: "32 outputs out of date",
      action: { label: "Run again", onClick: vi.fn() },
    },
    editing: {
      available: true,
      hasStep: false,
      reason: null,
      disabled: false,
      producerTitle: "Internal OCR",
      base: null,
      onDraft: vi.fn(),
    },
    empty: null,
    ...overrides,
  };
  render(
    <StageModeContext.Provider value={mode}>
      <SequenceReviewBridge
        reviewView={view}
        stageView={saved}
        compact={compact}
        options={[]}
        onBack={onBack}
        onToggleMaximize={vi.fn()}
        onActivatePane={vi.fn()}
        onResizeSplit={vi.fn()}
        onSplitPane={vi.fn()}
        onClosePane={vi.fn()}
        onSetSource={vi.fn()}
      />
    </StageModeContext.Provider>,
  );
  return { dispatch, onBack };
}

function press(key: string, ctrlKey = false) {
  React.act(() => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true }),
    );
  });
}

const saveTriggers = [
  { shortcut: "Ctrl+S", keys: { key: "s", ctrlKey: true }, next: false },
  { shortcut: "Cmd+S", keys: { key: "s", metaKey: true }, next: false },
  { shortcut: "Save button", keys: null, next: false },
  {
    shortcut: "Ctrl+Enter",
    keys: { key: "Enter", ctrlKey: true },
    next: true,
  },
  {
    shortcut: "Cmd+Enter",
    keys: { key: "Enter", metaKey: true },
    next: true,
  },
] as const;

/** Fire one save trigger; the Save button clicks the editor's own button. */
function fireSaveTrigger(
  keys: { key: string; ctrlKey?: boolean; metaKey?: boolean } | null,
): KeyboardEvent | null {
  if (!keys) {
    click(button("Save"));
    return null;
  }
  const event = new KeyboardEvent("keydown", {
    ...keys,
    bubbles: true,
    cancelable: true,
  });
  React.act(() => {
    document.body.dispatchEvent(event);
  });
  return event;
}

async function openTableEditor(id: string, content: string) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(content)));
  const onDraft = vi.fn();
  const { dispatch } = openReader(
    {
      state: {
        ...initialReviewState(),
        count: 2,
        phase: { kind: "editing", dirty: false, error: null, ask: null },
      },
      editing: {
        available: true,
        disabled: false,
        reason: null,
        hasStep: true,
        producerTitle: "Table",
        base: {
          artifact_id: id,
          artifact_type: "table.data",
          schema_version: 1,
        },
        onDraft,
      },
    },
    false,
    "edit",
  );
  await React.act(async () => {});
  const cell = document.querySelector<HTMLInputElement>(
    'input[aria-label="Count, row 1"]',
  )!;
  return { cell, dispatch, onDraft };
}

const schemaText = JSON.stringify({
  type: "object",
  properties: { city: { type: "string" } },
  required: ["city"],
});

async function openSchemaEditor(id: string, text = schemaText) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(JSON.stringify({ value: text }))),
  );
  const onDraft = vi.fn();
  const { dispatch } = openReader(
    {
      state: {
        ...initialReviewState(),
        count: 2,
        phase: { kind: "editing", dirty: false, error: null, ask: null },
      },
      editing: {
        available: true,
        disabled: false,
        reason: null,
        hasStep: true,
        producerTitle: "Schema",
        base: {
          artifact_id: id,
          artifact_type: "json.schema",
          schema_version: 1,
        },
        onDraft,
      },
    },
    false,
    "edit",
  );
  await React.act(async () => {});
  await React.act(async () => {
    await vi.dynamicImportSettled();
  });
  const name = document.querySelector<HTMLInputElement>(
    'input[aria-label="Name for field 1"]',
  )!;
  return { name, dispatch, onDraft };
}

describe("sequence table corrections", () => {
  it("shows a stored integer exactly and saves another cell without native JSON source access", async () => {
    const parse = JSON.parse;
    vi.stubGlobal("JSON", {
      parse: (text: string) => parse(text),
      stringify: JSON.stringify,
    });
    const { cell, dispatch } = await openTableEditor(
      "portable",
      `{
        "columns": [
          {"id":"count","title":"Count","value_type":"integer"},
          {"id":"id","title":"ID","value_type":"integer"}
        ],
        "rows": [{"count":1,"id":9007199254740993}]
      }`,
    );
    const id = document.querySelector<HTMLInputElement>(
      'input[aria-label="ID, row 1"]',
    )!;

    typeInto(cell, "2");
    click(button("Save"));

    expect(id.value).toBe("9007199254740993");
    expect(dispatch).toHaveBeenCalledWith({ type: "save", hasStep: true });
  });

  it.each(["mixed", "unknown", "json"])(
    "preserves the exact integer in untouched %s JSON when saving another cell",
    async (valueType) => {
      const original = '{"ids":[9007199254740993,-9007199254740993e0]}';
      const { cell, onDraft, dispatch } = await openTableEditor(
        valueType,
        `{
          "columns": [
            {"id":"count","title":"Count","value_type":"integer"},
            {"id":"meta","title":"Meta","value_type":"${valueType}"}
          ],
          "rows": [{"count":1,"meta":${original}}]
        }`,
      );
      typeInto(cell, "2");

      click(button("Save"));

      expect(dispatch).toHaveBeenCalledWith({ type: "save", hasStep: true });
      const saved = onDraft.mock.lastCall?.[0];
      expect(stringifyLosslessJson(saved.rows)).toBe(
        `[{"count":2,"meta":${original}}]`,
      );
    },
  );

  it.each(saveTriggers)(
    "commits an open cell draft with $shortcut",
    async ({ shortcut, keys, next }) => {
      const { cell, dispatch, onDraft } = await openTableEditor(
        `draft-${shortcut}`,
        `{
          "columns": [{"id":"count","title":"Count","value_type":"integer"}],
          "rows": [{"count":1}]
        }`,
      );
      const save = vi.fn();
      dispatch.mockImplementation((action) => {
        if (action.type === "save")
          save(onDraft.mock.lastCall?.[0].rows, action.next ?? false);
      });
      typeInto(cell, "2");
      expect(document.activeElement).toBe(document.body);
      expect(onDraft.mock.lastCall?.[0].rows).toEqual([{ count: 1 }]);

      const event = fireSaveTrigger(keys);

      if (event) expect(event.defaultPrevented).toBe(true);
      expect(save).toHaveBeenCalledExactlyOnceWith([{ count: 2 }], next);
    },
  );

  it("clears Save next after each rejected Ctrl+Enter so a corrected Save stays on the record", async () => {
    const { cell, dispatch } = await openTableEditor(
      "retry",
      `{
        "columns": [{"id":"count","title":"Count","value_type":"integer"}],
        "rows": [{"count":1}]
      }`,
    );
    const rejected = vi.fn();
    cell
      .closest("[data-review-save-target]")!
      .addEventListener("grafy:review-save-rejected", rejected);
    typeInto(cell, "1.5");

    press("Enter", true);
    press("Enter", true);

    expect(rejected).toHaveBeenCalledTimes(2);
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "save" }),
    );

    typeInto(cell, "2");
    click(button("Save"));

    expect(dispatch).toHaveBeenLastCalledWith({ type: "save", hasStep: true });
  });
});

describe("sequence schema corrections", () => {
  it.each(saveTriggers)(
    "saves an open schema edit with $shortcut",
    async ({ shortcut, keys, next }) => {
      const { name, dispatch, onDraft } = await openSchemaEditor(
        `schema-${shortcut}`,
      );
      const save = vi.fn();
      dispatch.mockImplementation((action) => {
        if (action.type === "save")
          save(onDraft.mock.lastCall?.[0], action.next ?? false);
      });
      typeInto(name, "town");
      expect(document.activeElement).toBe(document.body);
      const published = onDraft.mock.lastCall?.[0];
      expect(JSON.parse(published.value).properties).toEqual({
        town: { type: "string" },
      });

      const event = fireSaveTrigger(keys);

      if (event) expect(event.defaultPrevented).toBe(true);
      expect(save).toHaveBeenCalledExactlyOnceWith(published, next);
    },
  );

  it("rejects an invalid schema on Ctrl+Enter and a corrected Ctrl+S stays on the record", async () => {
    const { name, dispatch } = await openSchemaEditor("schema-retry");
    const rejected = vi.fn();
    window.addEventListener("grafy:review-save-rejected", rejected);
    try {
      typeInto(name, "");

      const invalid = new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      React.act(() => {
        document.body.dispatchEvent(invalid);
      });

      expect(invalid.defaultPrevented).toBe(true);
      expect(rejected).toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "save" }),
      );

      typeInto(name, "town");
      const corrected = new KeyboardEvent("keydown", {
        key: "s",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      React.act(() => {
        document.body.dispatchEvent(corrected);
      });

      expect(dispatch).toHaveBeenLastCalledWith({
        type: "save",
        hasStep: true,
      });
      expect(dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ next: true }),
      );
    } finally {
      window.removeEventListener("grafy:review-save-rejected", rejected);
    }
  });
});

describe("shared sequence review", () => {
  it.each([false, true])(
    "keeps reading and checking without editor or canvas controls (compact %s)",
    (compact) => {
      const { dispatch, onBack } = openReader({}, compact);
      expect(document.body.textContent).toContain("Page 1");
      expect(document.body.textContent).toContain("Maslaki");
      expect(document.body.textContent).not.toContain("Internal OCR");
      expect(document.body.textContent).not.toContain("out of date");
      expect(document.body.textContent).not.toContain("Run again");
      expect(document.body.textContent).not.toContain("Edit");
      expect(
        document.querySelector('[aria-label="Back to canvas"]'),
      ).toBeNull();
      expect(document.querySelector("[data-pane-menu]")).toBeNull();
      expect(document.querySelector("[data-review-check]")).not.toBeNull();
      press("j");
      press("k");
      press("x");
      press("Escape");
      press("e");
      press("s", true);
      expect(dispatch.mock.calls).toEqual([
        [{ type: "next" }],
        [{ type: "prev" }],
        [{ type: "check" }],
      ]);
      expect(onBack).not.toHaveBeenCalled();
    },
  );

  it("does not grant checking when opening the same link as a reader", () => {
    const { dispatch } = openReader({ canCheck: false });
    expect(document.querySelector("[data-review-check]")).toBeNull();
    press("x");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("does not offer run or canvas navigation when a compact review has no material", () => {
    const { dispatch, onBack } = openReader(
      {
        empty: {
          text: "Run the OCR step",
          action: { label: "Run", onClick: vi.fn() },
        },
      },
      true,
    );
    expect(document.body.textContent).toContain("No data is available");
    expect(document.querySelector("button")).toBeNull();
    press("x");
    press("Escape");
    expect(dispatch).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();
  });
});
