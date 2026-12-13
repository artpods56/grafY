// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PaneSubHeaderPlacementContext } from "../../artifacts/presentation/pane-chrome-context";
import type { DecisionQueueItem } from "./decision-queue-model";
import {
  DecisionQueueBanners,
  TableReviewBar,
  decisionQueueFilters,
  isReviewComplete,
  type TableReviewBarProps,
} from "./TableReviewBar";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => {
    root.render(element);
  });
  return container;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    React.act(() => root.unmount());
  }
  document.body.replaceChildren();
});

const SAMPLE_ITEM: DecisionQueueItem = {
  key: "G-17",
  sourceRowIndex: 0,
  sourceRowIndices: [0],
  title: "с. Городище",
  subtitle: null,
  mode: "single_row",
  autoResolved: false,
  hasNewData: false,
  currentHash: "h1",
  baseRow: { ref_key: "G-17", seat_name: "с. Городище" },
  candidates: [],
  decision: null,
  isDirty: false,
  originalPin: { lon: 29.8, lat: 54.25 },
  effectivePin: { lon: 29.8, lat: 54.25 },
  effectiveLon: 29.8,
  effectiveLat: 54.25,
};

function barProps(
  overrides: Partial<TableReviewBarProps> = {},
): TableReviewBarProps {
  return {
    filter: "pending",
    counts: { pending: 3, verified: 2, rejected: 1, newData: 0, all: 6 },
    onFilterChange: vi.fn(),
    searchQuery: "",
    onSearchChange: vi.fn(),
    index: 0,
    total: 3,
    onPrev: vi.fn(),
    onNext: vi.fn(),
    activeItem: SAMPLE_ITEM,
    canEdit: true,
    dirtyCount: 0,
    saving: false,
    onSave: vi.fn(),
    onApproveAndNext: vi.fn(),
    onReject: vi.fn(),
    onSetNote: vi.fn(),
    onPickCandidate: vi.fn(),
    onRevert: vi.fn(),
    onDiscardDraft: vi.fn(),
    ...overrides,
  };
}

describe("decisionQueueFilters", () => {
  it("hides New data until there is some or the user stands on it", () => {
    expect(
      decisionQueueFilters(
        { pending: 2, verified: 1, rejected: 0, newData: 0, all: 3 },
        "pending",
      ).map((entry) => entry.value),
    ).toEqual(["pending", "verified", "rejected", "all"]);

    expect(
      decisionQueueFilters(
        { pending: 2, verified: 1, rejected: 0, newData: 1, all: 3 },
        "pending",
      ).map((entry) => entry.value),
    ).toEqual(["pending", "verified", "rejected", "new_data", "all"]);
  });
});

describe("isReviewComplete", () => {
  const done = { pending: 0, verified: 5, rejected: 1, newData: 0, all: 6 };

  it("holds only on the pending queue with nothing left in it", () => {
    expect(isReviewComplete(done, "pending", "")).toBe(true);
    expect(isReviewComplete(done, "all", "")).toBe(false);
    expect(isReviewComplete(done, "pending", "Gor")).toBe(false);
    expect(isReviewComplete({ ...done, pending: 1 }, "pending", "")).toBe(
      false,
    );
  });

  it("waits for rows with new source data and needs rows at all", () => {
    expect(isReviewComplete({ ...done, newData: 1 }, "pending", "")).toBe(
      false,
    );
    expect(
      isReviewComplete(
        { pending: 0, verified: 0, rejected: 0, newData: 0, all: 0 },
        "pending",
        "",
      ),
    ).toBe(false);
  });
});

describe("TableReviewBar", () => {
  it("renders filter chips, pager, actions, and Save & update when cheap downstream exists", () => {
    const props = barProps({
      dirtyCount: 2,
      canAutoUpdateDownstream: true,
    });
    const container = mount(<TableReviewBar {...props} />);

    expect(
      container.querySelector("[data-decision-position]")?.textContent,
    ).toBe("1 / 3");
    expect(container.querySelector("[data-decision-save]")?.textContent).toBe(
      "Save & update",
    );
    // Approve only changes the draft: the count of what Save would keep says so.
    expect(
      container.querySelector("[data-decision-unsaved]")?.textContent,
    ).toBe("2 unsaved");

    React.act(() => {
      container
        .querySelector<HTMLButtonElement>("[data-decision-approve-next]")
        ?.click();
      container
        .querySelector<HTMLButtonElement>("[data-decision-reject]")
        ?.click();
      container
        .querySelector<HTMLButtonElement>("[data-decision-save]")
        ?.click();
    });

    expect(props.onApproveAndNext).toHaveBeenCalledTimes(1);
    expect(props.onReject).toHaveBeenCalledTimes(1);
    expect(props.onSave).toHaveBeenCalledTimes(1);
  });

  it("offers no Save while nothing is unsaved", () => {
    const container = mount(
      <TableReviewBar {...barProps({ dirtyCount: 0 })} />,
    );
    expect(container.querySelector("[data-decision-save]")).toBeNull();
    expect(container.querySelector("[data-decision-unsaved]")).toBeNull();

    const saving = mount(
      <TableReviewBar {...barProps({ dirtyCount: 0, saving: true })} />,
    );
    expect(saving.querySelector("[data-decision-save]")?.textContent).toBe(
      "Saving…",
    );
  });

  it("swaps the per-row tools for a summary once every row is decided", () => {
    const counts = { pending: 0, verified: 5, rejected: 1, newData: 0, all: 6 };
    const container = mount(
      <TableReviewBar
        {...barProps({
          counts,
          index: -1,
          total: 0,
          activeItem: null,
          dirtyCount: 3,
        })}
      />,
    );
    const summary = container.querySelector("[data-decision-complete]");
    expect(summary?.textContent).toContain("Review complete");
    expect(summary?.textContent).toContain("5 verified");
    expect(summary?.textContent).toContain("1 rejected");
    expect(container.querySelector("[data-decision-approve-next]")).toBeNull();
    expect(container.querySelector("[data-decision-reject]")).toBeNull();
    expect(container.querySelector("[data-decision-position]")).toBeNull();
    expect(container.querySelector("[data-decision-save]")?.textContent).toBe(
      "Save",
    );
    expect(
      container.querySelector("[data-decision-unsaved]")?.textContent,
    ).toBe("3 unsaved");
  });

  it("hides the pager while the filter shows no rows", () => {
    const container = mount(
      <TableReviewBar
        {...barProps({
          searchQuery: "zzz",
          index: -1,
          total: 0,
          activeItem: null,
        })}
      />,
    );
    expect(container.querySelector("[data-decision-position]")).toBeNull();
    expect(container.querySelector("[data-decision-complete]")).toBeNull();
  });

  it("shows Discard for dirty drafts and Reset for saved decisions", () => {
    const onDiscardDraft = vi.fn();
    const onRevert = vi.fn();
    const dirty = mount(
      <TableReviewBar
        {...barProps({
          activeItem: {
            ...SAMPLE_ITEM,
            isDirty: true,
            decision: {
              key: "G-17",
              status: "edited",
              pickedCandidate: null,
              lon: null,
              lat: null,
              note: null,
              fieldOverrides: { seat_name: "New" },
              basedOnHash: "h1",
              dirty: true,
            },
          },
          onDiscardDraft,
          onRevert,
        })}
      />,
    );
    const discardBtn = dirty.querySelector<HTMLButtonElement>(
      "[data-decision-revert]",
    );
    expect(discardBtn?.textContent).toContain("Discard");
    React.act(() => {
      discardBtn?.click();
    });
    expect(onDiscardDraft).toHaveBeenCalledTimes(1);
    expect(onRevert).not.toHaveBeenCalled();
  });

  it("keeps every control on one line once folded into the pane header", () => {
    const props = barProps({
      dirtyCount: 2,
      activeItem: {
        ...SAMPLE_ITEM,
        decision: {
          key: "G-17",
          status: "approved",
          pickedCandidate: null,
          lon: null,
          lat: null,
          note: "Checked the parish register",
          fieldOverrides: {},
          basedOnHash: "h1",
          dirty: false,
        },
      },
    });
    const container = mount(
      <PaneSubHeaderPlacementContext.Provider value="header">
        <TableReviewBar {...props} />
      </PaneSubHeaderPlacementContext.Provider>,
    );
    const bar = container.querySelector("[data-table-review-bar]");
    expect(bar?.getAttribute("data-placement")).toBe("header");
    // The filter is a select, not a row of buttons.
    expect(container.querySelector("[data-decision-filter]")).toBeNull();
    expect(
      container.querySelector("[aria-label='Filter queue'][role='combobox']"),
    ).not.toBeNull();
    expect(
      container.querySelector("input[aria-label='Filter review rows']"),
    ).not.toBeNull();
    expect(
      container.querySelector("[data-decision-position]")?.textContent,
    ).toBe("1 / 3");
    // Note and Reset become icons and keep their names.
    expect(
      container
        .querySelector("[data-decision-note-trigger]")
        ?.getAttribute("aria-label"),
    ).toBe("Note (has text)");
    const reset = container.querySelector<HTMLButtonElement>(
      "[data-decision-revert]",
    );
    expect(reset?.getAttribute("aria-label")).toBe(
      "Reset this row back to Pending",
    );
    expect(reset?.textContent).toBe("");
    // Approve & next stays the one primary button, beside Reject and Save.
    expect(
      container.querySelector("[data-decision-approve-next]")?.textContent,
    ).toBe("Approve & next");
    expect(container.querySelector("[data-decision-reject]")).not.toBeNull();
    expect(
      container.querySelector("[data-decision-unsaved]")?.textContent,
    ).toBe("2 unsaved");

    React.act(() => {
      reset?.click();
      container
        .querySelector<HTMLButtonElement>("[data-decision-approve-next]")
        ?.click();
      container
        .querySelector<HTMLButtonElement>("[data-decision-save]")
        ?.click();
    });
    expect(props.onRevert).toHaveBeenCalledTimes(1);
    expect(props.onApproveAndNext).toHaveBeenCalledTimes(1);
    expect(props.onSave).toHaveBeenCalledTimes(1);
  });

  it("reads as a row of its own outside a folding pane", () => {
    const container = mount(<TableReviewBar {...barProps()} />);
    expect(
      container
        .querySelector("[data-table-review-bar]")
        ?.getAttribute("data-placement"),
    ).toBe("row");
    expect(
      container.querySelector("[data-decision-note-trigger]")?.textContent,
    ).toBe("Note");
  });

  it("shows the review-complete summary in the pane header too", () => {
    const counts = { pending: 0, verified: 5, rejected: 1, newData: 0, all: 6 };
    const container = mount(
      <PaneSubHeaderPlacementContext.Provider value="header">
        <TableReviewBar
          {...barProps({
            counts,
            index: -1,
            total: 0,
            activeItem: null,
            dirtyCount: 1,
          })}
        />
      </PaneSubHeaderPlacementContext.Provider>,
    );
    const summary = container.querySelector("[data-decision-complete]");
    expect(summary?.textContent).toContain("Review complete");
    expect(summary?.textContent).toContain("5 verified");
    expect(container.querySelector("[data-decision-approve-next]")).toBeNull();
    expect(container.querySelector("[data-decision-save]")?.textContent).toBe(
      "Save",
    );
  });

  it("renders banners for save error, conflict, new data, and orphans", () => {
    const onRetrySave = vi.fn();
    const onPruneOrphans = vi.fn();
    const container = mount(
      <DecisionQueueBanners
        canEdit
        saveError="Network offline"
        onRetrySave={onRetrySave}
        conflict={null}
        onResolveConflict={vi.fn()}
        orphanKeys={["OLD-1"]}
        onPruneOrphans={onPruneOrphans}
        activeItemHasNewData
        onKeepDecisionForNewData={vi.fn()}
        onRevertDecision={vi.fn()}
      />,
    );
    expect(container.textContent).toContain("Network offline");
    expect(container.textContent).toContain("OLD-1");
    expect(container.textContent).toContain("source row changed");
  });
});
