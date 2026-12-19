// @vitest-environment jsdom

import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";

import { cleanup, render } from "../dialogs/test-render";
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

afterEach(cleanup);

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

function openReader(overrides: Partial<ReviewView> = {}, compact = false) {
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
    <StageModeContext.Provider value="use">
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
