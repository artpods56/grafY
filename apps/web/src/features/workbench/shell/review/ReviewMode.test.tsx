// @vitest-environment jsdom

import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";

import { button, cleanup, click, render } from "../dialogs/test-render";
import { stripWindow, STRIP_SLOT } from "./PagesStrip";
import { SequenceReviewBridge } from "../stage/SequenceReviewBridge";
import type { StageView } from "../stage/stage-types";
import {
  initialReviewState,
  reviewReducer,
  type ReviewAction,
  type ReviewState,
} from "./review-reducer";
import type { ReviewView } from "./review-view";

// The viewers read stored bytes; a test only needs to see which one is shown.
// The editor reads the stored payload; a test only needs to see it open.
vi.mock("./ReviewEditor", () => ({
  ReviewEditor: ({ artifact }: { artifact: ArtifactRef }) => (
    <div data-review-editor="">
      <textarea data-editing={artifact.artifact_id} aria-label="Review draft" />
    </div>
  ),
  reviewEditorFor: () => null,
}));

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

function ReviewMode({
  view,
  compact,
  onBack,
}: {
  view: ReviewView;
  compact: boolean;
  onBack: () => void;
}) {
  const stageView: StageView = {
    id: "review-test",
    root: {
      kind: "split",
      id: "s0",
      axis: "row",
      ratio: 0.5,
      first: { kind: "leaf", paneId: "p0" },
      second: { kind: "leaf", paneId: "p1" },
    },
    panes: {
      p0: { id: "p0", source: { kind: "review-slot", role: "source" } },
      p1: { id: "p1", source: { kind: "review-slot", role: "output" } },
    },
    activePaneId: "p1",
    maximizedPaneId: null,
    coordinator: {
      kind: "sequence-review",
      nodeId: view.current?.nodeId ?? "read",
      port: view.current?.port ?? "text",
      itemIndex: view.state.index,
      compare: view.compare?.on ? "previous" : null,
      history: null,
    },
  };
  return (
    <SequenceReviewBridge
      reviewView={view}
      stageView={stageView}
      compact={compact}
      options={[]}
      onBack={onBack}
      onToggleMaximize={() => undefined}
      onActivatePane={() => undefined}
      onResizeSplit={() => undefined}
      onSplitPane={() => undefined}
      onClosePane={() => undefined}
      onSetSource={() => undefined}
    />
  );
}

describe("ReviewMode", () => {
  it.each(["Enter", "Escape"])(
    "keeps the page input open on composing %s",
    (key) => {
      const { view, actions } = fixture();
      render(<ReviewMode view={view} compact={false} onBack={vi.fn()} />);
      click(region().querySelector<HTMLElement>('[aria-label="Go to Page"]')!);
      const page = region().querySelector<HTMLInputElement>(
        'input[type="number"]',
      )!;
      page.value = "3";

      React.act(() => {
        page.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            isComposing: true,
            bubbles: true,
          }),
        );
      });

      expect(document.activeElement).toBe(page);
      expect(actions).toEqual([]);
    },
  );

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

  it("keeps the entry's number when its strip picture does not load", () => {
    const { view, actions } = fixture({
      thumbnailOf: (index) => `/api/v1/thumbnail/${index + 1}`,
    });
    render(<ReviewMode view={view} compact={false} onBack={() => undefined} />);
    const slot = document.querySelector<HTMLButtonElement>(
      '[data-review-strip-item="2"]',
    );
    const picture = slot?.querySelector("img");
    expect(picture?.getAttribute("src")).toBe("/api/v1/thumbnail/2");

    React.act(() => picture?.dispatchEvent(new Event("error")));

    // The failed picture gives up its blank box for the number, and only its
    // own: the strip keeps the pictures that did load.
    expect(slot?.textContent).toBe("2");
    expect(slot?.querySelector("img")).toBeNull();
    expect(slot?.getAttribute("aria-label")).toBe("Page 2");
    expect(
      document.querySelectorAll("[data-review-strip-item] img").length,
    ).toBe(4);
    click(slot as HTMLButtonElement);
    expect(actions).toContainEqual({ type: "goTo", index: 1 });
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

const editing = {
  available: true,
  disabled: false,
  reason: null,
  hasStep: false,
  producerTitle: "Read document",
  base: null,
  onDraft: () => undefined,
};

describe("ReviewMode corrections and checks", () => {
  it("marks with Checked, next and with X", () => {
    const { view, actions } = fixture({ canCheck: true });
    render(<ReviewMode view={view} compact={false} onBack={() => undefined} />);
    click(button("Checked, next"));
    press("x");
    expect(actions.filter((action) => action.type === "check")).toHaveLength(2);
  });

  it("offers Edit for a correctable output, and E opens it", () => {
    const { view, actions } = fixture({ editing });
    render(<ReviewMode view={view} compact={false} onBack={() => undefined} />);
    click(button("Edit"));
    press("e");
    expect(actions.filter((action) => action.type === "edit")).toHaveLength(2);
  });

  it("says when an output can't be corrected, with no Edit", () => {
    const { view } = fixture({
      editing: {
        ...editing,
        available: false,
        reason: "This kind of output can't be corrected here yet.",
      },
    });
    render(<ReviewMode view={view} compact={false} onBack={() => undefined} />);
    expect(region().textContent).toContain("can't be corrected here yet");
    expect(
      Array.from(document.querySelectorAll("button")).some(
        (candidate) => candidate.textContent === "Edit",
      ),
    ).toBe(false);
  });

  it("shows the correction in place of the reading, marked in the strip", () => {
    const { view } = fixture({
      entryAt: () => ({
        output: ref("t1"),
        source: null,
        sourceAligned: false,
        failure: null,
        correction: {
          ref: ref("c1"),
          label: "Corrected by Anna · 2 min ago",
          newReading: false,
        },
      }),
      marksAt: () => ({ corrected: true, checked: true, newReading: false }),
    });
    render(<ReviewMode view={view} compact={false} onBack={() => undefined} />);
    expect(
      document
        .querySelector('[data-review-pane="output"] [data-shown]')
        ?.getAttribute("data-shown"),
    ).toBe("c1");
    expect(region().textContent).toContain("✎ Corrected by Anna");
    expect(
      document
        .querySelector('[data-review-strip-item="1"]')
        ?.getAttribute("aria-label"),
    ).toBe("Page 1 · Corrected · Checked");
  });

  it("asks before keeping a correction over a new reading", () => {
    const keep = vi.fn();
    const useNew = vi.fn();
    const { view } = fixture({
      entryAt: () => ({
        output: ref("t1"),
        source: null,
        sourceAligned: false,
        failure: null,
        correction: { ref: ref("c1"), label: "Corrected", newReading: true },
      }),
      editing,
      corrections: { keep, useNew, remove: vi.fn() },
    });
    render(<ReviewMode view={view} compact={false} onBack={() => undefined} />);
    expect(region().textContent).toContain(
      "This page was read again after you corrected it.",
    );
    click(button("Keep my correction"));
    click(button("Use the new reading"));
    expect(keep).toHaveBeenCalled();
    expect(useNew).toHaveBeenCalled();
  });

  it("holds the editor through a conflict and offers both ways out", () => {
    const base = fixture().view;
    const { view, actions } = fixture({
      editing,
      state: { ...base.state, phase: { kind: "conflict", name: "Anna" } },
    });
    render(<ReviewMode view={view} compact={false} onBack={() => undefined} />);
    expect(document.querySelector("[data-editing]")).not.toBeNull();
    expect(region().textContent).toContain(
      "Anna corrected this page while you were editing.",
    );
    click(button("Keep mine"));
    click(button("Use Anna's"));
    expect(actions.map((action) => action.type)).toEqual([
      "keepMine",
      "useTheirs",
    ]);
  });

  it.each(["x", "e"])("ignores repeats of the %s action", (key) => {
    const { view, actions } = fixture({ canCheck: true, editing });
    render(<ReviewMode view={view} compact={false} onBack={vi.fn()} />);

    press(key);
    React.act(() => {
      region().dispatchEvent(
        new KeyboardEvent("keydown", { key, repeat: true, bubbles: true }),
      );
    });

    expect(actions).toEqual([{ type: key === "x" ? "check" : "edit" }]);
  });

  it.each(["s", "Enter"])("saves from the body with Ctrl+%s", (key) => {
    const { view, actions } = fixture({
      editing,
      state: {
        ...fixture().view.state,
        phase: { kind: "editing", dirty: true, ask: null, error: null },
      },
    });
    render(<ReviewMode view={view} compact={false} onBack={vi.fn()} />);
    expect(document.activeElement).toBe(document.body);

    React.act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true }),
      );
    });

    expect(actions).toEqual([
      { type: "save", next: key === "Enter", hasStep: false },
    ]);
  });

  it.each([
    ["s", "ctrlKey"],
    ["s", "metaKey"],
    ["Enter", "ctrlKey"],
    ["Enter", "metaKey"],
  ])("leaves %s with %s to Show pages", (key, modifier) => {
    const { view, actions } = fixture({
      editing,
      state: {
        ...fixture().view.state,
        phase: { kind: "editing", dirty: true, ask: null, error: null },
      },
    });
    render(<ReviewMode view={view} compact={false} onBack={vi.fn()} />);
    const select = region().querySelector<HTMLElement>(
      '[role="combobox"][aria-label="Show pages"]',
    )!;
    React.act(() => select.focus());
    const event = new KeyboardEvent("keydown", {
      key,
      [modifier]: true,
      bubbles: true,
    });

    React.act(() => {
      select.dispatchEvent(event);
    });

    expect(actions).toEqual([]);
  });

  it.each(["s", "Enter"])("saves once from the editor with Ctrl+%s", (key) => {
    const { view, actions } = fixture({
      editing,
      state: {
        ...fixture().view.state,
        phase: { kind: "editing", dirty: true, ask: null, error: null },
      },
    });
    render(<ReviewMode view={view} compact={false} onBack={vi.fn()} />);
    const editor = document.querySelector("textarea")!;
    editor.focus();

    React.act(() => {
      for (const repeat of [false, true]) {
        editor.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            ctrlKey: true,
            repeat,
            bubbles: true,
          }),
        );
      }
    });

    expect(actions).toEqual([
      { type: "save", next: key === "Enter", hasStep: false },
    ]);
  });

  it.each(["s", "Enter"])("leaves Ctrl+%s to a nested menu", (key) => {
    const { view, actions } = fixture({
      editing,
      state: {
        ...fixture().view.state,
        phase: { kind: "editing", dirty: true, ask: null, error: null },
      },
    });
    render(<ReviewMode view={view} compact={false} onBack={vi.fn()} />);
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    const item = document.createElement("button");
    menu.append(item);
    region().append(menu);
    item.focus();
    const event = new KeyboardEvent("keydown", {
      key,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });

    React.act(() => {
      item.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(false);
    expect(actions).toEqual([]);
  });

  it("asks before leaving changes, and saves with ⌘S", () => {
    const base = fixture().view;
    const { view, actions } = fixture({
      editing: { ...editing, hasStep: true },
      state: {
        ...base.state,
        phase: {
          kind: "editing",
          dirty: true,
          ask: { kind: "next" },
          error: null,
        },
      },
    });
    render(<ReviewMode view={view} compact={false} onBack={() => undefined} />);
    expect(region().textContent).toContain("You have changes on this page.");
    click(button("Discard changes"));
    React.act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "s",
          metaKey: true,
          bubbles: true,
        }),
      );
    });
    expect(actions).toEqual([
      { type: "discard" },
      { type: "save", next: false, hasStep: true },
    ]);
  });

  it("on a phone the footer checks, and turns into Discard and Save while editing", () => {
    const base = fixture().view;
    const { view, actions } = fixture({
      canCheck: true,
      editing,
      state: {
        ...base.state,
        phase: { kind: "editing", dirty: true, ask: null, error: null },
      },
    });
    render(<ReviewMode view={view} compact onBack={() => undefined} />);
    const footer = document.querySelector("[data-review-footer]");
    expect(footer?.textContent).toContain("Save correction");
    click(button("Save correction"));
    expect(actions).toContainEqual({ type: "save", hasStep: false });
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
