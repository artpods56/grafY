// @vitest-environment jsdom

import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";

import { cleanup, click, render } from "../dialogs/test-render";
import { stripWindow, STRIP_SLOT } from "./PagesStrip";
import { ReviewMode } from "./ReviewMode";
import {
  initialReviewState,
  reviewReducer,
  type ReviewAction,
  type ReviewState,
} from "./review-reducer";
import type { ReviewView } from "./review-view";

// The viewers read stored bytes; a test only needs to see which one is shown.
vi.mock("./ReviewArtifactView", () => ({
  ReviewArtifactView: ({ artifact }: { artifact: ArtifactRef }) => (
    <div data-shown={artifact.artifact_id} />
  ),
  PaneMessage: ({ children }: { children: React.ReactNode }) => (
    <div role="status">{children}</div>
  ),
}));

afterEach(cleanup);

function ref(id: string, type = "scalar.text"): ArtifactRef {
  return { artifact_id: id, artifact_type: type, schema_version: 1 };
}

function fixture(
  overrides: Partial<ReviewView> = {},
  count = 5,
): { view: ReviewView; actions: ReviewAction[] } {
  const actions: ReviewAction[] = [];
  let state: ReviewState = initialReviewState();
  state = reviewReducer(
    state,
    { type: "loaded", count, failedCount: 0 },
    () => undefined,
  );
  const items = Array.from({ length: count }, (_, i) => ref(`t${i + 1}`));
  const scans = Array.from({ length: count }, (_, i) =>
    ref(`s${i + 1}`, "image.raster"),
  );
  const view: ReviewView = {
    workspaceId: "w1",
    state,
    dispatch: (action) => actions.push(action),
    stepTitle: "Read document",
    outputTitle: "Transcription",
    outputs: [
      {
        nodeId: "read",
        port: "text",
        stepTitle: "Read document",
        outputTitle: "Transcription",
      },
    ],
    current: { nodeId: "read", port: "text" },
    onPickOutput: () => undefined,
    unit: "page",
    levels: [
      {
        key: "origin:o1",
        title: "Pages",
        refs: scans,
        aligned: true,
        previewKind: "image",
        visual: true,
      },
    ],
    sourceLevel: "origin:o1",
    onPickSource: () => undefined,
    entryAt: (index) => ({
      output: items[index] ?? null,
      source: scans[index] ?? null,
      sourceAligned: true,
      failure: null,
    }),
    previewKindOf: (artifact) =>
      artifact.artifact_type === "image.raster" ? "image" : "text",
    thumbnailOf: () => null,
    banner: null,
    empty: null,
    ...overrides,
  };
  return { view, actions };
}

function region(): HTMLElement {
  const found = document.querySelector('section[aria-label="Review"]');
  if (!(found instanceof HTMLElement)) throw new Error("No Review region");
  return found;
}

function press(key: string) {
  React.act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

describe("ReviewMode", () => {
  it("shows the scan beside the text under a header with the pager", () => {
    const { view } = fixture();
    render(<ReviewMode view={view} compact={false} onBack={() => undefined} />);
    expect(region().textContent).toContain("Read document › Transcription");
    expect(region().textContent).toContain("Page 1 of 5");
    expect(
      document
        .querySelector('[data-review-pane="source"] [data-shown]')
        ?.getAttribute("data-shown"),
    ).toBe("s1");
    expect(
      document
        .querySelector('[data-review-pane="output"] [data-shown]')
        ?.getAttribute("data-shown"),
    ).toBe("t1");
    expect(document.querySelectorAll("[data-review-strip-item]").length).toBe(
      5,
    );
  });

  it("pages with J, K and the arrows, and Esc goes back", () => {
    const { view, actions } = fixture();
    render(<ReviewMode view={view} compact={false} onBack={() => undefined} />);
    press("j");
    press("ArrowRight");
    press("k");
    press("Escape");
    expect(actions.map((action) => action.type)).toEqual([
      "next",
      "next",
      "prev",
      "close",
    ]);
  });

  it("opens a page from the strip", () => {
    const { view, actions } = fixture();
    render(<ReviewMode view={view} compact={false} onBack={() => undefined} />);
    click(
      document.querySelector<HTMLButtonElement>(
        '[data-review-strip-item="3"]',
      ) as HTMLButtonElement,
    );
    expect(actions).toContainEqual({ type: "goTo", index: 2 });
  });

  it("says when there is no matching source", () => {
    const { view } = fixture({
      entryAt: () => ({
        output: ref("t1"),
        source: null,
        sourceAligned: false,
        failure: null,
      }),
    });
    render(<ReviewMode view={view} compact={false} onBack={() => undefined} />);
    expect(region().textContent).toContain("No matching source for this item.");
  });

  it("shows the out-of-date banner with its action", () => {
    const run = vi.fn();
    const { view } = fixture({
      banner: {
        kind: "outOfDate",
        text: "This output was made before the step changed. Run to update it.",
        action: { label: "Run Read document", onClick: run },
      },
    });
    render(<ReviewMode view={view} compact={false} onBack={() => undefined} />);
    expect(
      document.querySelector('[data-review-banner="outOfDate"]')?.textContent,
    ).toContain("Run to update it.");
  });

  it("shows the empty state with Run", () => {
    const runAll = vi.fn();
    const { view } = fixture({
      empty: {
        text: "Nothing to review yet. Run a step first.",
        action: { label: "Run", onClick: runAll },
      },
    });
    render(<ReviewMode view={view} compact={false} onBack={() => undefined} />);
    expect(region().textContent).toContain("Nothing to review yet.");
    const run = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Run",
    );
    click(run as HTMLButtonElement);
    expect(runAll).toHaveBeenCalled();
  });

  it("on a phone: Back to canvas, Scan | Text | Both and a paging footer", () => {
    const onBack = vi.fn();
    const { view, actions } = fixture();
    render(<ReviewMode view={view} compact onBack={onBack} />);
    expect(region().textContent).toContain("Transcription · 1 of 5");
    expect(document.querySelector('[role="radiogroup"]')).not.toBeNull();
    click(
      document.querySelector<HTMLButtonElement>(
        'button[aria-label="Next page"]',
      ) as HTMLButtonElement,
    );
    expect(actions).toContainEqual({ type: "next" });
    click(
      document.querySelector<HTMLButtonElement>(
        'button[aria-label="Back to canvas"]',
      ) as HTMLButtonElement,
    );
    expect(onBack).toHaveBeenCalled();
  });
});

describe("stripWindow", () => {
  it("draws only the slots in view, plus a few either side", () => {
    expect(stripWindow(0, STRIP_SLOT * 10, 200)).toEqual({ start: 0, end: 16 });
    expect(stripWindow(STRIP_SLOT * 100, STRIP_SLOT * 10, 200)).toEqual({
      start: 94,
      end: 116,
    });
    expect(stripWindow(0, 1000, 0)).toEqual({ start: 0, end: 0 });
  });
});
