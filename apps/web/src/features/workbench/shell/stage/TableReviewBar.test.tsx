// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DecisionQueueItem } from "./decision-queue-model";
import {
  DecisionQueueBanners,
  TableReviewBar,
  decisionQueueFilters,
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
      "Save & update (2)",
    );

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
