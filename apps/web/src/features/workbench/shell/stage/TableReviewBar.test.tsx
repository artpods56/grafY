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
  reviewProgress,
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
    counts: {
      pending: 3,
      proposed: 0,
      handback: 0,
      verified: 2,
      rejected: 1,
      newData: 0,
      all: 6,
    },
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
    onApprove: vi.fn(),
    onReject: vi.fn(),
    onHandBack: vi.fn(),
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
        {
          pending: 2,
          proposed: 0,
          handback: 0,
          verified: 1,
          rejected: 0,
          newData: 0,
          all: 3,
        },
        "pending",
      ).map((entry) => entry.value),
    ).toEqual(["pending", "verified", "rejected", "all"]);

    expect(
      decisionQueueFilters(
        {
          pending: 2,
          proposed: 0,
          handback: 0,
          verified: 1,
          rejected: 0,
          newData: 1,
          all: 3,
        },
        "pending",
      ).map((entry) => entry.value),
    ).toEqual(["pending", "verified", "rejected", "new_data", "all"]);
  });
});

describe("isReviewComplete", () => {
  const done = {
    pending: 0,
    proposed: 0,
    handback: 0,
    verified: 5,
    rejected: 1,
    newData: 0,
    all: 6,
  };

  it("holds only on the pending queue with nothing left in it", () => {
    expect(isReviewComplete(done, "pending", "")).toBe(true);
    expect(isReviewComplete(done, "all", "")).toBe(false);
    expect(isReviewComplete(done, "pending", "Gor")).toBe(false);
    expect(isReviewComplete(done, "pending", "", true)).toBe(false);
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
        {
          pending: 0,
          proposed: 0,
          handback: 0,
          verified: 0,
          rejected: 0,
          newData: 0,
          all: 0,
        },
        "pending",
        "",
      ),
    ).toBe(false);
  });
});

describe("reviewProgress", () => {
  it("counts decided rows and draws a part per bucket, in order", () => {
    const progress = reviewProgress({
      pending: 112,
      proposed: 0,
      handback: 0,
      verified: 120,
      rejected: 4,
      newData: 0,
      all: 236,
    });
    expect(progress.decided).toBe(124);
    expect(progress.total).toBe(236);
    expect(progress.parts).toEqual([
      { part: "verified", count: 120 },
      { part: "rejected", count: 4 },
      { part: "pending", count: 112 },
    ]);
  });

  it("draws changed rows separately without subtracting unrelated verified decisions", () => {
    const progress = reviewProgress({
      pending: 5,
      proposed: 0,
      handback: 0,
      verified: 2,
      rejected: 3,
      newData: 4,
      all: 10,
    });
    expect(progress.decided).toBe(5);
    expect(progress.parts).toEqual([
      { part: "verified", count: 2 },
      { part: "rejected", count: 3 },
      { part: "new_data", count: 4 },
      { part: "pending", count: 1 },
    ]);
  });
});

/** Opens the meter's filter menu; Base UI portals the menu into the body. */
async function openFilterMenu(container: HTMLElement): Promise<HTMLElement> {
  const trigger = container.querySelector<HTMLElement>(
    "[data-decision-filter-menu]",
  );
  if (!trigger) throw new Error("no filter meter");
  await React.act(async () => {
    trigger.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const menu = document.body.querySelector<HTMLElement>(
    "[role='menu'][aria-label='Filter rows']",
  );
  if (!menu) throw new Error("the filter menu did not open");
  return menu;
}

describe("TableReviewBar", () => {
  it("draws the queue filter as a progress meter with the decided count", () => {
    const container = mount(<TableReviewBar {...barProps()} />);
    const meter = container.querySelector("[data-decision-filter-menu]");
    expect(meter?.getAttribute("data-active-filter")).toBe("pending");
    expect(meter?.getAttribute("aria-label")).toBe(
      "Filter rows: 3 of 6 decided",
    );
    expect(
      container.querySelector("[data-decision-progress-label]")?.textContent,
    ).toBe("3/6");
    expect(
      [
        ...container.querySelectorAll("[data-decision-progress] [data-part]"),
      ].map((part) => part.getAttribute("data-part")),
    ).toEqual(["verified", "rejected", "pending"]);
    // No row of filter buttons and no select beside the meter.
    expect(container.querySelector("[role='combobox']")).toBeNull();
  });

  it("names a filter other than Pending beside the meter", () => {
    const container = mount(
      <TableReviewBar {...barProps({ filter: "rejected" })} />,
    );
    expect(
      container
        .querySelector("[data-decision-filter-menu]")
        ?.getAttribute("data-active-filter"),
    ).toBe("rejected");
    expect(
      container.querySelector("[data-decision-progress-label]")?.textContent,
    ).toBe("Rejected1");
  });

  it("picks a filter from the meter's menu, the active one checked", async () => {
    const props = barProps();
    const container = mount(<TableReviewBar {...props} />);
    const menu = await openFilterMenu(container);
    const items = [...menu.querySelectorAll("[data-decision-filter]")];
    expect(
      items.map((item) => item.getAttribute("data-decision-filter")),
    ).toEqual(["pending", "verified", "rejected", "all"]);
    expect(items.map((item) => item.textContent)).toEqual([
      "Pending3",
      "Verified2",
      "Rejected1",
      "All6",
    ]);
    expect(
      menu
        .querySelector("[data-decision-filter='pending']")
        ?.getAttribute("aria-checked"),
    ).toBe("true");

    await React.act(async () => {
      menu
        .querySelector<HTMLElement>("[data-decision-filter='verified']")
        ?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(props.onFilterChange).toHaveBeenCalledWith("verified");
  });

  it("keeps the row filter on composing Escape", () => {
    const props = barProps({ searchQuery: "Gor" });
    const container = mount(
      <PaneSubHeaderPlacementContext.Provider value="row">
        <TableReviewBar {...props} />
      </PaneSubHeaderPlacementContext.Provider>,
    );
    const search = container.querySelector(
      "input[aria-label='Filter review rows']",
    )!;

    React.act(() => {
      search.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          isComposing: true,
          bubbles: true,
        }),
      );
    });

    expect(props.onSearchChange).not.toHaveBeenCalled();
  });

  it("keeps the row filter an icon until it is wanted or holds text", () => {
    const container = mount(
      <PaneSubHeaderPlacementContext.Provider value="row">
        <TableReviewBar {...barProps()} />
      </PaneSubHeaderPlacementContext.Provider>,
    );
    expect(
      container.querySelector("input[aria-label='Filter review rows']"),
    ).toBeNull();
    React.act(() => {
      container
        .querySelector<HTMLButtonElement>("[data-decision-search-toggle]")
        ?.click();
    });
    const input = container.querySelector<HTMLInputElement>(
      "input[aria-label='Filter review rows']",
    );
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);

    const searching = mount(
      <PaneSubHeaderPlacementContext.Provider value="row">
        <TableReviewBar {...barProps({ searchQuery: "Gor" })} />
      </PaneSubHeaderPlacementContext.Provider>,
    );
    expect(
      searching.querySelector<HTMLInputElement>(
        "input[aria-label='Filter review rows']",
      )?.value,
    ).toBe("Gor");
  });

  it("renders pager, actions, and Save & update when cheap downstream exists", () => {
    const props = barProps({
      dirtyCount: 2,
      canAutoUpdateDownstream: true,
    });
    const container = mount(<TableReviewBar {...props} />);

    expect(
      container.querySelector("[data-decision-position]")?.textContent,
    ).toBe("1 / 3");
    expect(
      container.querySelector("[data-decision-save-label]")?.textContent,
    ).toBe("Save & update");
    // Approve only changes the draft: the count of what Save would keep says so.
    expect(
      container.querySelector("[data-decision-unsaved]")?.textContent,
    ).toBe("2");

    React.act(() => {
      container
        .querySelector<HTMLButtonElement>("[data-decision-approve]")
        ?.click();
      container
        .querySelector<HTMLButtonElement>("[data-decision-reject]")
        ?.click();
      container
        .querySelector<HTMLButtonElement>("[data-decision-save]")
        ?.click();
    });

    expect(props.onApprove).toHaveBeenCalledTimes(1);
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
    expect(
      saving.querySelector("[data-decision-save-label]")?.textContent,
    ).toBe("Saving…");
  });

  it("swaps the per-row tools for a summary once every row is decided", () => {
    const counts = {
      pending: 0,
      proposed: 0,
      handback: 0,
      verified: 5,
      rejected: 1,
      newData: 0,
      all: 6,
    };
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
    expect(summary?.getAttribute("role")).toBe("status");
    expect(summary?.textContent).toBe(
      "Review complete, 5 verified, 1 rejected",
    );
    // The meter says it once, without repeating the counts beside it.
    expect(
      container.querySelector("[data-decision-progress-label]")?.textContent,
    ).toBe("Complete");
    expect(container.querySelector("[data-decision-approve]")).toBeNull();
    expect(container.querySelector("[data-decision-reject]")).toBeNull();
    expect(container.querySelector("[data-decision-position]")).toBeNull();
    expect(container.querySelector("[data-decision-search-toggle]")).toBeNull();
    expect(
      container.querySelector("[data-decision-save-label]")?.textContent,
    ).toBe("Save");
    expect(
      container.querySelector("[data-decision-unsaved]")?.textContent,
    ).toBe("3");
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

  it("names the row's revert Reset, and undoes a dirty draft with it", () => {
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
              pickedCandidateSource: null,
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
    // Not "Discard", which reads as dropping every unsaved decision.
    expect(discardBtn?.textContent).toBe("Reset");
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
          pickedCandidateSource: null,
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
    expect(
      container.querySelector("[data-decision-filter-menu]"),
    ).not.toBeNull();
    // The row filter opens in a popover, so the header keeps no field.
    expect(
      container.querySelector("[data-decision-search-toggle]"),
    ).not.toBeNull();
    expect(
      container.querySelector("input[aria-label='Filter review rows']"),
    ).toBeNull();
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
      "Reset: set this row back to pending",
    );
    expect(reset?.textContent).toBe("");
    // Approve stays the one primary button, beside Reject and Save; shortcuts
    // live on their hover tooltips rather than inline inside the button labels.
    expect(
      container.querySelector("[data-decision-approve]")?.textContent,
    ).toBe("Approve");
    expect(container.querySelector("[data-decision-reject]")?.textContent).toBe(
      "Reject",
    );
    // The rule parts the row loop from the session's Save.
    expect(
      container.querySelector("[data-decision-actions-divider]"),
    ).not.toBeNull();
    expect(
      container.querySelector("[data-decision-unsaved]")?.textContent,
    ).toBe("2");

    React.act(() => {
      reset?.click();
      container
        .querySelector<HTMLButtonElement>("[data-decision-approve]")
        ?.click();
      container
        .querySelector<HTMLButtonElement>("[data-decision-save]")
        ?.click();
    });
    expect(props.onRevert).toHaveBeenCalledTimes(1);
    expect(props.onApprove).toHaveBeenCalledTimes(1);
    expect(props.onSave).toHaveBeenCalledTimes(1);
  });

  it("reads as a strip of its own outside a pane and fills the pane's row inside one", () => {
    const alone = mount(<TableReviewBar {...barProps()} />);
    const standalone = alone.querySelector("[data-table-review-bar]");
    expect(standalone?.getAttribute("data-placement")).toBe("standalone");
    expect(
      alone.querySelector("[data-decision-note-trigger]")?.textContent,
    ).toBe("Note");

    const inPane = mount(
      <PaneSubHeaderPlacementContext.Provider value="row">
        <TableReviewBar {...barProps()} />
      </PaneSubHeaderPlacementContext.Provider>,
    );
    const row = inPane.querySelector("[data-table-review-bar]");
    expect(row?.getAttribute("data-placement")).toBe("row");
    // The pane's strip draws the surface and the rule; the bar adds a class
    // that clears its own, so the strip is not a card inside a gutter.
    expect(row?.className).not.toBe(standalone?.className);
  });

  it("tints the header's search icon while a row filter holds", () => {
    const container = mount(
      <PaneSubHeaderPlacementContext.Provider value="header">
        <TableReviewBar {...barProps({ searchQuery: "Gor" })} />
      </PaneSubHeaderPlacementContext.Provider>,
    );
    const toggle = container.querySelector("[data-decision-search-toggle]");
    expect(toggle?.hasAttribute("data-filtering")).toBe(true);
    expect(toggle?.getAttribute("aria-label")).toBe("Filter rows by name: Gor");
  });

  it("shows the review-complete summary in the pane header too", () => {
    const counts = {
      pending: 0,
      proposed: 0,
      handback: 0,
      verified: 5,
      rejected: 1,
      newData: 0,
      all: 6,
    };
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
    expect(container.querySelector("[data-decision-approve]")).toBeNull();
    // With nothing left to decide, Save is the primary action.
    const save = container.querySelector("[data-decision-save]");
    // It wears another weight than the secondary Save beside Approve.
    const during = mount(
      <PaneSubHeaderPlacementContext.Provider value="header">
        <TableReviewBar {...barProps({ dirtyCount: 1 })} />
      </PaneSubHeaderPlacementContext.Provider>,
    );
    expect(save?.className).not.toBe(
      during.querySelector("[data-decision-save]")?.className,
    );
    expect(
      container.querySelector("[data-decision-save-label]")?.textContent,
    ).toBe("Save");
    // No row tools left, so no rule before Save.
    expect(
      container.querySelector("[data-decision-actions-divider]"),
    ).toBeNull();
  });

  it("makes Approve and Reject a symmetric pair (shortcuts on hover), and one Save with its count", () => {
    const container = mount(
      <TableReviewBar
        {...barProps({ dirtyCount: 12, canAutoUpdateDownstream: true })}
      />,
    );
    const approve = container.querySelector("[data-decision-approve]");
    const reject = container.querySelector("[data-decision-reject]");
    expect(approve?.getAttribute("aria-keyshortcuts")).toBe("X");
    expect(reject?.getAttribute("aria-keyshortcuts")).toBe("R");
    // Shortcut keys live in the hover Tooltip, keeping the button labels clean.
    expect(approve?.textContent).toBe("Approve");
    expect(reject?.textContent).toBe("Reject");

    // One button: the label and the count inside it, no loose "12 unsaved".
    const save = container.querySelector("[data-decision-save]");
    expect(save?.textContent).toBe("Save & update12");
    expect(save?.getAttribute("aria-label")).toBe(
      "Save & update 12 unsaved decisions",
    );
    expect(container.textContent).not.toContain("unsaved");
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
    expect(container.textContent).toContain("input data changed");
  });
});

describe("agent proposals and handbacks in the review bar", () => {
  const PROPOSAL_EVIDENCE = {
    summary: "GeoNames match for the OCR reading",
    confidence: 0.86,
    sources: [
      {
        kind: "source_region",
        label: "Scan p. 3",
        page: 3,
        region: { x: 1, y: 2, width: 30, height: 40 },
        quote: "с. Городище",
      },
      { kind: "candidate", label: "GeoNames 12345", candidate_id: "geonames" },
    ],
  } as const;
  const INSPECTION_CONTEXT = {
    graph_id: "graph-1",
    view_id: "view-1",
    view_title: "Agent view",
    active_pane_id: "pane-a",
    panes: [
      {
        pane_id: "pane-a",
        candidates: null,
        filters: [],
        selection: null,
        viewport: null,
      },
    ],
  } as const;

  function proposedItem(
    decision: Record<string, unknown> = {},
  ): DecisionQueueItem {
    return {
      ...SAMPLE_ITEM,
      decision: {
        key: "G-17",
        status: "proposed",
        pickedCandidate: "geonames",
        pickedCandidateSource: "group",
        lon: 30.1,
        lat: 54.2,
        note: "agent note",
        fieldOverrides: {},
        basedOnHash: "h1",
        evidence: PROPOSAL_EVIDENCE,
        inspectionContext: INSPECTION_CONTEXT,
        decidedBy: "agent",
        decidedAt: "2026-12-01T00:00:00Z",
        ...decision,
      },
    };
  }

  it("shows the Proposed and Handed back tabs only while there are some", () => {
    const withBoth = {
      pending: 1,
      proposed: 2,
      handback: 1,
      verified: 3,
      rejected: 0,
      newData: 0,
      all: 7,
    };
    expect(
      decisionQueueFilters(withBoth, "pending").map((entry) => [
        entry.value,
        entry.label,
      ]),
    ).toEqual([
      ["pending", "Pending"],
      ["proposed", "Proposed"],
      ["handback", "Handed back"],
      ["verified", "Verified"],
      ["rejected", "Rejected"],
      ["all", "All"],
    ]);
    // Standing on a filter keeps its tab even when the count drops to zero.
    expect(
      decisionQueueFilters({ ...withBoth, proposed: 0 }, "proposed").map(
        (entry) => entry.value,
      ),
    ).toContain("proposed");
    // Zero counts hide the tabs.
    expect(
      decisionQueueFilters(
        {
          pending: 1,
          proposed: 0,
          handback: 0,
          verified: 3,
          rejected: 0,
          newData: 0,
          all: 4,
        },
        "pending",
      ).map((entry) => entry.value),
    ).toEqual(["pending", "verified", "rejected", "all"]);
  });

  it("is not complete while proposals or handbacks wait for a human", () => {
    const base = {
      pending: 0,
      proposed: 0,
      handback: 0,
      verified: 5,
      rejected: 1,
      newData: 0,
      all: 6,
    };
    expect(isReviewComplete(base, "pending", "")).toBe(true);
    expect(isReviewComplete({ ...base, proposed: 1 }, "pending", "")).toBe(
      false,
    );
    expect(isReviewComplete({ ...base, handback: 1 }, "pending", "")).toBe(
      false,
    );
  });

  it("draws proposals and handbacks as their own, undecided meter parts", () => {
    const progress = reviewProgress({
      pending: 2,
      proposed: 3,
      handback: 1,
      verified: 4,
      rejected: 1,
      newData: 0,
      all: 11,
    });
    expect(progress.decided).toBe(5);
    expect(progress.parts).toEqual([
      { part: "verified", count: 4 },
      { part: "rejected", count: 1 },
      { part: "proposed", count: 3 },
      { part: "handback", count: 1 },
      { part: "pending", count: 2 },
    ]);
  });

  it.each([
    [0.996, "99.6%"],
    [0.995, "99.5%"],
    [0.004, "0.4%"],
    [1, "100%"],
  ] as const)(
    "reports %s confidence without rounding to a boundary",
    async (confidence, expected) => {
      const activeItem = proposedItem({
        evidence: { ...PROPOSAL_EVIDENCE, confidence },
      });
      const container = mount(<TableReviewBar {...barProps({ activeItem })} />);

      await React.act(async () =>
        container
          .querySelector<HTMLElement>("[data-proposal-evidence]")!
          .click(),
      );

      expect(
        document.querySelector("[data-proposal-status]")?.textContent,
      ).toContain(`${expected} confidence`);
    },
  );

  it("shows the evidence, handback, and reopen controls for a proposal", async () => {
    const props = barProps({
      counts: {
        pending: 0,
        proposed: 1,
        handback: 0,
        verified: 0,
        rejected: 0,
        newData: 0,
        all: 1,
      },
      activeItem: proposedItem(),
      onReopenInspection: vi.fn(),
    });
    const container = mount(<TableReviewBar {...props} />);

    // Accept, not Approve, promotes a proposal.
    expect(
      container.querySelector("[data-decision-approve]")?.textContent,
    ).toBe("Accept");
    expect(container.querySelector("[data-proposal-evidence]")).not.toBeNull();
    expect(container.querySelector("[data-decision-handback]")).not.toBeNull();
    expect(
      container.querySelector("[data-reopen-inspection]")?.textContent,
    ).toContain("Inspect agent view");

    // The evidence popover reads the proposal's badge, confidence, summary,
    // sources, and note.
    const evidenceTrigger = container.querySelector<HTMLElement>(
      "[data-proposal-evidence]",
    );
    await React.act(async () => {
      evidenceTrigger?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const popup = document.body.querySelector("[data-proposal-status]");
    expect(popup?.textContent).toContain("Agent proposal");
    expect(popup?.textContent).toContain("86% confidence");
    expect(
      document.body.querySelector("[data-proposal-summary]")?.textContent,
    ).toBe("GeoNames match for the OCR reading");
    const sources = document.body.querySelectorAll(
      "[data-proposal-sources] li",
    );
    expect(sources).toHaveLength(2);
    expect(sources[0]?.textContent).toContain("region — Scan p. 3");
    expect(sources[0]?.textContent).toContain("Scan p. 3");
    expect(sources[0]?.textContent).toContain("p. 3");
    expect(sources[0]?.textContent).toContain("с. Городище");
    expect(sources[1]?.textContent).toContain("GeoNames 12345");
    expect(sources[1]?.textContent).toContain("candidate geonames");
    expect(
      document.body.querySelector("[data-proposal-note]")?.textContent,
    ).toBe("agent note");

    // Reopen hands the recorded inspection context to the callback.
    await React.act(async () => {
      container.querySelector<HTMLElement>("[data-reopen-inspection]")?.click();
    });
    expect(props.onReopenInspection).toHaveBeenCalledWith(INSPECTION_CONTEXT);
  });

  it("does not submit hand-back guidance on composing Cmd+Enter", async () => {
    const props = barProps({ activeItem: proposedItem() });
    const container = mount(<TableReviewBar {...props} />);
    await React.act(async () =>
      container.querySelector<HTMLElement>("[data-decision-handback]")!.click(),
    );
    const note = document.querySelector<HTMLTextAreaElement>(
      "textarea[aria-label='Hand-back guidance for the agent']",
    )!;
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(note, "Check the scan");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await React.act(async () => {
      note.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          metaKey: true,
          isComposing: true,
          bubbles: true,
        }),
      );
    });

    expect(props.onHandBack).not.toHaveBeenCalled();
    expect(note.isConnected).toBe(true);
  });

  it("hands the record back with the guidance note", async () => {
    const props = barProps({ activeItem: proposedItem() });
    const container = mount(<TableReviewBar {...props} />);
    await React.act(async () => {
      container.querySelector<HTMLElement>("[data-decision-handback]")?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const textarea = document.body.querySelector<HTMLTextAreaElement>(
      "textarea[aria-label='Hand-back guidance for the agent']",
    );
    expect(textarea).not.toBeNull();
    const submit = document.body.querySelector<HTMLButtonElement>(
      "[data-decision-handback-submit]",
    );
    expect(submit?.disabled).toBe(true);
    await React.act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      setter?.call(textarea, "  re-check scan p. 4  ");
      textarea?.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(submit?.disabled).toBe(false);
    await React.act(async () => {
      submit?.click();
    });
    expect(props.onHandBack).toHaveBeenCalledWith("re-check scan p. 4");
  });

  it("keeps the plain Approve label and hides the agent controls without a proposal", () => {
    const container = mount(<TableReviewBar {...barProps()} />);
    expect(
      container.querySelector("[data-decision-approve]")?.textContent,
    ).toBe("Approve");
    expect(container.querySelector("[data-proposal-evidence]")).toBeNull();
    expect(container.querySelector("[data-reopen-inspection]")).toBeNull();
    // The handback control is there for any row in hand, but the evidence and
    // reopen controls need agent state.
    expect(container.querySelector("[data-decision-handback]")).not.toBeNull();
  });

  it("labels a handed-back record in the evidence popover", async () => {
    const container = mount(
      <TableReviewBar
        {...barProps({
          counts: {
            pending: 0,
            proposed: 0,
            handback: 1,
            verified: 0,
            rejected: 0,
            newData: 0,
            all: 1,
          },
          activeItem: proposedItem({
            status: "handback",
            note: "fix the pin",
            evidence: undefined,
            inspectionContext: undefined,
          }),
        })}
      />,
    );
    expect(
      container.querySelector("[data-decision-approve]")?.textContent,
    ).toBe("Approve");
    await React.act(async () => {
      container.querySelector<HTMLElement>("[data-proposal-evidence]")?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      document.body.querySelector("[data-proposal-status]")?.textContent,
    ).toContain("Handed back");
    expect(
      document.body.querySelector("[data-proposal-note]")?.textContent,
    ).toBe("fix the pin");
  });
});
