// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  RecordDecision,
  RecordDraft,
} from "../../artifacts/presentation/shared-record-edit-reducer";
import {
  DecisionQueueBanners,
  DecisionQueueHeader,
  decisionQueueFilters,
  type DecisionQueueBannersProps,
  type DecisionQueueCounts,
  type DecisionQueueHeaderProps,
} from "./DecisionQueueHeader";
import {
  DecisionQueuePane,
  decisionQueueRowStatus,
  formatCoordinates,
  formatDistanceKm,
  parseCellValue,
  type DecisionQueueColumn,
  type DecisionQueueItem,
  type DecisionQueuePaneProps,
} from "./DecisionQueuePane";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function mount(element: React.ReactElement): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => root.render(element));
  return container;
}

function buttonNamed(root: ParentNode, name: string): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].find(
    (button) =>
      button.getAttribute("aria-label") === name ||
      button.textContent?.trim() === name,
  );
  if (!found) throw new Error(`No button named ${name}`);
  return found;
}

function hasButton(root: ParentNode, name: string): boolean {
  return [...root.querySelectorAll("button")].some(
    (button) =>
      button.getAttribute("aria-label") === name ||
      button.textContent?.trim() === name,
  );
}

function click(element: Element) {
  React.act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  React.act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function query<T extends Element>(root: ParentNode, selector: string): T {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`Nothing matches ${selector}`);
  return found;
}

// --- Fixtures ----------------------------------------------------------------

const COUNTS: DecisionQueueCounts = {
  pending: 98,
  verified: 20,
  rejected: 4,
  newData: 0,
  all: 122,
};

function headerProps(
  overrides: Partial<DecisionQueueHeaderProps> = {},
): DecisionQueueHeaderProps {
  return {
    title: "Review decisions",
    onBack: vi.fn(),
    index: 11,
    total: 122,
    onPrev: vi.fn(),
    onNext: vi.fn(),
    filter: "pending",
    counts: COUNTS,
    onFilterChange: vi.fn(),
    canEdit: true,
    dirtyCount: 3,
    saving: false,
    hasActiveItem: true,
    onSave: vi.fn(),
    onApproveAndNext: vi.fn(),
    ...overrides,
  };
}

function decision(overrides: Partial<RecordDecision> = {}): RecordDecision {
  return {
    key: "M-012",
    status: "picked",
    pickedCandidate: "geonames:625144",
    lon: 30.3313,
    lat: 53.9007,
    note: null,
    fieldOverrides: {},
    basedOnHash: "h1",
    decidedBy: "Ada",
    decidedAt: "2026-12-01T10:00:00Z",
    ...overrides,
  };
}

function draft(overrides: Partial<RecordDraft> = {}): RecordDraft {
  return {
    key: "M-012",
    status: "edited",
    pickedCandidate: null,
    lon: null,
    lat: null,
    note: null,
    fieldOverrides: {},
    basedOnHash: "h1",
    dirty: true,
    ...overrides,
  };
}

function item(overrides: Partial<DecisionQueueItem> = {}): DecisionQueueItem {
  return {
    key: "M-012",
    title: "Mohylew",
    subtitle: "Sheet 27",
    mode: "candidate_groups",
    autoResolved: false,
    hasNewData: false,
    currentHash: "h1",
    baseRow: { name: "Mohylew", population: 4200, lat: 53.9, lon: 30.33 },
    candidates: [
      {
        id: "ocr:1",
        source: "Map OCR",
        label: "Mohilew",
        lon: 30.31,
        lat: 53.89,
        distanceKm: 1.24,
      },
      {
        id: "geonames:625144",
        source: "GeoNames",
        label: "Mahilyow",
        lon: 30.3313,
        lat: 53.9007,
        distanceKm: 0,
      },
      {
        id: "wikidata:Q156",
        source: "Wikidata",
        label: "Mogilev",
        lon: null,
        lat: null,
      },
    ],
    decision: null,
    isDirty: false,
    effectiveLon: 30.3313,
    effectiveLat: 53.9007,
    ...overrides,
  };
}

const COLUMNS: readonly DecisionQueueColumn[] = [
  { id: "name", title: "Name", valueType: "text", editable: true },
  {
    id: "population",
    title: "Population",
    valueType: "number",
    editable: true,
  },
  { id: "notes_internal", title: "Internal", valueType: "text" },
];

function paneProps(
  overrides: Partial<DecisionQueuePaneProps> = {},
): DecisionQueuePaneProps {
  const active = item();
  return {
    items: [
      active,
      item({ key: "M-013", title: "Szkłów", candidates: [] }),
      item({
        key: "M-014",
        title: "Orsza",
        decision: decision({ key: "M-014", status: "rejected" }),
      }),
    ],
    activeItem: active,
    columns: COLUMNS,
    canEdit: true,
    filter: "pending",
    onSelectKey: vi.fn(),
    onPickCandidate: vi.fn(),
    onEditField: vi.fn(),
    onSetNote: vi.fn(),
    onApprove: vi.fn(),
    onReject: vi.fn(),
    onRevert: vi.fn(),
    onDiscardDraft: vi.fn(),
    ...overrides,
  };
}

function bannerProps(
  overrides: Partial<DecisionQueueBannersProps> = {},
): DecisionQueueBannersProps {
  return {
    canEdit: true,
    saveError: null,
    onRetrySave: vi.fn(),
    conflict: null,
    onResolveConflict: vi.fn(),
    orphanKeys: [],
    onPruneOrphans: vi.fn(),
    activeItemHasNewData: false,
    onKeepDecisionForNewData: vi.fn(),
    onRevertDecision: vi.fn(),
    ...overrides,
  };
}

// --- Header ------------------------------------------------------------------

describe("DecisionQueueHeader", () => {
  it("shows the step, the pager position and each filter's count", () => {
    const root = mount(<DecisionQueueHeader {...headerProps()} />);
    expect(root.textContent).toContain("Review decisions");
    expect(query(root, "[data-decision-pager]").textContent).toBe("12 of 122");
    const chips = query(root, '[role="group"]');
    const labels = [...chips.querySelectorAll("button")].map(
      (button) => button.textContent,
    );
    expect(labels).toEqual(["Pending98", "Verified20", "Rejected4", "All122"]);
    expect(
      query(chips, '[data-decision-filter="pending"]').getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    expect(query(root, "[data-decision-dirty]").textContent).toBe("3 unsaved");
  });

  it("lists New data only while there is some", () => {
    expect(decisionQueueFilters(COUNTS, "pending").map((f) => f.value)).toEqual(
      ["pending", "verified", "rejected", "all"],
    );
    expect(
      decisionQueueFilters({ ...COUNTS, newData: 2 }, "pending").map(
        (f) => f.value,
      ),
    ).toContain("new_data");
    const markup = renderToStaticMarkup(
      <DecisionQueueHeader
        {...headerProps({ counts: { ...COUNTS, newData: 2 } })}
      />,
    );
    expect(markup).toContain('data-decision-filter="new_data"');
    expect(
      renderToStaticMarkup(<DecisionQueueHeader {...headerProps()} />),
    ).not.toContain('data-decision-filter="new_data"');
  });

  it("pages and filters", () => {
    const props = headerProps();
    const root = mount(<DecisionQueueHeader {...props} />);
    click(buttonNamed(root, "Previous item"));
    click(buttonNamed(root, "Next item"));
    click(query(root, '[data-decision-filter="verified"]'));
    expect(props.onPrev).toHaveBeenCalledOnce();
    expect(props.onNext).toHaveBeenCalledOnce();
    expect(props.onFilterChange).toHaveBeenCalledWith("verified");
  });

  it("disables the pager at its ends", () => {
    const first = mount(<DecisionQueueHeader {...headerProps({ index: 0 })} />);
    expect(buttonNamed(first, "Previous item").disabled).toBe(true);
    expect(buttonNamed(first, "Next item").disabled).toBe(false);
    const last = mount(
      <DecisionQueueHeader {...headerProps({ index: 121 })} />,
    );
    expect(buttonNamed(last, "Next item").disabled).toBe(true);
  });

  it("saves and approves", () => {
    const props = headerProps();
    const root = mount(<DecisionQueueHeader {...props} />);
    click(query(root, "[data-decision-save]"));
    click(query(root, "[data-decision-approve-next]"));
    expect(props.onSave).toHaveBeenCalledOnce();
    expect(props.onApproveAndNext).toHaveBeenCalledOnce();
    expect(
      query(root, "[data-decision-approve-next]").getAttribute(
        "aria-keyshortcuts",
      ),
    ).toBe("X");
  });

  it("disables Save with nothing unsaved, read-only, or while saving", () => {
    const save = (props: Partial<DecisionQueueHeaderProps>) =>
      query<HTMLButtonElement>(
        mount(<DecisionQueueHeader {...headerProps(props)} />),
        "[data-decision-save]",
      );
    expect(save({ dirtyCount: 0 }).disabled).toBe(true);
    expect(save({ canEdit: false }).disabled).toBe(true);
    const saving = save({ saving: true });
    expect(saving.disabled).toBe(true);
    expect(saving.textContent).toBe("Saving…");
    expect(save({}).disabled).toBe(false);
  });

  it("disables Approve and next without an item or without edit rights", () => {
    const approve = (props: Partial<DecisionQueueHeaderProps>) =>
      query<HTMLButtonElement>(
        mount(<DecisionQueueHeader {...headerProps(props)} />),
        "[data-decision-approve-next]",
      );
    expect(approve({ hasActiveItem: false }).disabled).toBe(true);
    expect(approve({ canEdit: false }).disabled).toBe(true);
  });

  it("goes back to the canvas, icon-only on compact", () => {
    const props = headerProps({ compact: true, onShowOnCanvas: vi.fn() });
    const root = mount(<DecisionQueueHeader {...props} />);
    click(buttonNamed(root, "Back to canvas"));
    click(buttonNamed(root, "Show on canvas"));
    expect(props.onBack).toHaveBeenCalledOnce();
    expect(props.onShowOnCanvas).toHaveBeenCalledOnce();
    expect(root.querySelector('[role="group"]')).toBeNull();
  });

  it("opens the companion map beside the queue only when offered", () => {
    const bare = mount(<DecisionQueueHeader {...headerProps()} />);
    expect(bare.querySelector("[data-decision-open-map]")).toBeNull();

    const props = headerProps({ onOpenMapBeside: vi.fn() });
    const root = mount(<DecisionQueueHeader {...props} />);
    const open = query<HTMLButtonElement>(root, "[data-decision-open-map]");
    expect(open.textContent?.trim()).toBe("Open map beside");
    click(open);
    expect(props.onOpenMapBeside).toHaveBeenCalledOnce();

    const compact = mount(
      <DecisionQueueHeader
        {...headerProps({
          compact: true,
          onOpenMapBeside: vi.fn(),
          openMapLabel: "Open Mohilew map",
        })}
      />,
    );
    const icon = query(compact, "[data-decision-open-map]");
    expect(icon.getAttribute("aria-label")).toBe("Open Mohilew map");
    expect(icon.textContent?.trim()).toBe("");
  });
});

// --- Banners -----------------------------------------------------------------

describe("DecisionQueueBanners", () => {
  it("draws nothing with nothing to say", () => {
    expect(
      renderToStaticMarkup(<DecisionQueueBanners {...bannerProps()} />),
    ).toBe("");
  });

  it("offers Retry on a failed save", () => {
    const props = bannerProps({ saveError: "The server is unreachable." });
    const root = mount(<DecisionQueueBanners {...props} />);
    const line = query(root, '[data-review-line="decisionSaveError"]');
    expect(line.getAttribute("role")).toBe("alert");
    expect(line.textContent).toContain("The server is unreachable.");
    click(buttonNamed(line, "Retry"));
    expect(props.onRetrySave).toHaveBeenCalledOnce();
  });

  it("resolves a teammate's conflicting decision", () => {
    const props = bannerProps({
      conflict: {
        key: "M-012",
        theirs: decision({ status: "rejected", decidedBy: "Ada" }),
      },
    });
    const root = mount(<DecisionQueueBanners {...props} />);
    const line = query(root, '[data-review-line="decisionConflict"]');
    expect(line.textContent).toContain(
      "Ada rejected M-012 while you were editing it.",
    );
    click(buttonNamed(line, "Keep mine"));
    click(buttonNamed(line, "Use theirs"));
    expect(props.onResolveConflict).toHaveBeenNthCalledWith(1, "keep_mine");
    expect(props.onResolveConflict).toHaveBeenNthCalledWith(2, "use_theirs");
  });

  it("removes orphaned decisions, only with edit rights", () => {
    const props = bannerProps({ orphanKeys: ["M-200", "M-201"] });
    const root = mount(<DecisionQueueBanners {...props} />);
    const line = query(root, '[data-review-line="decisionOrphans"]');
    expect(line.textContent).toContain("2 decisions");
    click(buttonNamed(line, "Remove orphans"));
    expect(props.onPruneOrphans).toHaveBeenCalledOnce();

    const readOnly = mount(
      <DecisionQueueBanners
        {...bannerProps({ orphanKeys: ["M-200"], canEdit: false })}
      />,
    );
    expect(buttonNamed(readOnly, "Remove orphans").disabled).toBe(true);
  });

  it("keeps or reopens a decision over new source data", () => {
    const props = bannerProps({ activeItemHasNewData: true });
    const root = mount(<DecisionQueueBanners {...props} />);
    const line = query(root, '[data-review-line="decisionNewData"]');
    click(buttonNamed(line, "Keep decision"));
    click(buttonNamed(line, "Review again"));
    expect(props.onKeepDecisionForNewData).toHaveBeenCalledOnce();
    expect(props.onRevertDecision).toHaveBeenCalledOnce();
  });
});

// --- Pane --------------------------------------------------------------------

describe("decision queue formatting", () => {
  it("reads row status in precedence order", () => {
    expect(decisionQueueRowStatus(item()).label).toBe("Pending");
    expect(decisionQueueRowStatus(item({ autoResolved: true })).label).toBe(
      "Auto",
    );
    expect(
      decisionQueueRowStatus(
        item({ decision: decision({ status: "manual_pin" }) }),
      ).label,
    ).toBe("Manual pin");
    expect(
      decisionQueueRowStatus(
        item({ decision: decision({ status: "rejected" }) }),
      ),
    ).toEqual({ mark: "rejected", label: "Rejected" });
    expect(
      decisionQueueRowStatus(item({ decision: decision(), hasNewData: true })),
    ).toEqual({ mark: "attention", label: "New data" });
    expect(
      decisionQueueRowStatus(
        item({ decision: draft(), isDirty: true, hasNewData: true }),
      ).label,
    ).toBe("Unsaved");
  });

  it("formats coordinates, distances and typed values", () => {
    expect(formatCoordinates(53.9007, 30.3313)).toBe("53.90070, 30.33130");
    expect(formatCoordinates(null, 30)).toBeNull();
    expect(formatDistanceKm(2.14)).toBe("2.1 km");
    expect(formatDistanceKm(23.6)).toBe("24 km");
    expect(parseCellValue("53.9", "number")).toEqual({ ok: true, value: 53.9 });
    expect(parseCellValue("", "number")).toEqual({ ok: true, value: null });
    expect(parseCellValue("abc", "number")).toEqual({ ok: false });
    expect(parseCellValue(" Mohylew ", "text")).toEqual({
      ok: true,
      value: " Mohylew ",
    });
  });
});

describe("DecisionQueuePane", () => {
  it("lists the queue with the active row marked", () => {
    const root = mount(<DecisionQueuePane {...paneProps()} />);
    const rows = root.querySelectorAll('[role="listbox"] [data-decision-key]');
    expect(
      [...rows].map((row) => row.getAttribute("data-decision-key")),
    ).toEqual(["M-012", "M-013", "M-014"]);
    const active = query(root, '[data-decision-active="true"]');
    expect(active.getAttribute("data-decision-key")).toBe("M-012");
    expect(active.getAttribute("aria-selected")).toBe("true");
    expect(
      query(root, '[data-decision-key="M-014"]').getAttribute(
        "data-decision-status",
      ),
    ).toBe("Rejected");
    expect(query(root, "[data-decision-coordinates]").textContent).toBe(
      "53.90070, 30.33130",
    );
  });

  it("selects a row on click and with the arrow keys", () => {
    const props = paneProps();
    const root = mount(<DecisionQueuePane {...props} />);
    click(query(root, '[data-decision-key="M-013"]'));
    expect(props.onSelectKey).toHaveBeenCalledWith("M-013");
    React.act(() => {
      query(root, '[role="listbox"]').dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    expect(props.onSelectKey).toHaveBeenLastCalledWith("M-013");
  });

  it("narrows the rows by name or key", () => {
    const root = mount(<DecisionQueuePane {...paneProps()} />);
    type(query<HTMLInputElement>(root, "[data-decision-search]"), "orsz");
    expect(
      [...root.querySelectorAll('[role="listbox"] [data-decision-key]')].map(
        (row) => row.getAttribute("data-decision-key"),
      ),
    ).toEqual(["M-014"]);
    type(query<HTMLInputElement>(root, "[data-decision-search]"), "nowhere");
    expect(query(root, "[data-decision-empty]").textContent).toContain(
      "No items match “nowhere”.",
    );
    click(buttonNamed(root, "Clear search"));
    expect(
      root.querySelectorAll('[role="listbox"] [data-decision-key]'),
    ).toHaveLength(3);
  });

  it("numbers the candidates and picks one", () => {
    const props = paneProps({
      activeItem: item({ decision: decision() }),
    });
    const root = mount(<DecisionQueuePane {...props} />);
    const radios = [
      ...root.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    ];
    expect(radios.map((radio) => radio.textContent)).toEqual([
      "1MohilewMap OCR53.89000, 30.310001.2 km",
      "2MahilyowGeoNames53.90070, 30.331300.0 km",
      "3MogilevWikidataNo coordinates",
    ]);
    expect(radios[1]?.getAttribute("aria-checked")).toBe("true");
    expect(radios[0]?.getAttribute("aria-checked")).toBe("false");
    click(radios[0] as HTMLButtonElement);
    expect(props.onPickCandidate).toHaveBeenCalledWith(
      props.activeItem,
      props.activeItem?.candidates[0],
    );
  });

  it("edits the editable fields with the overrides laid over the row", () => {
    const active = item({
      decision: draft({ fieldOverrides: { name: "Mohylów" } }),
      isDirty: true,
    });
    const props = paneProps({ activeItem: active });
    const root = mount(<DecisionQueuePane {...props} />);
    const fields = root.querySelectorAll("[data-decision-field]");
    expect(
      [...fields].map((field) => field.getAttribute("data-decision-field")),
    ).toEqual(["name", "population"]);
    const name = query<HTMLInputElement>(root, '[data-decision-field="name"]');
    expect(name.value).toBe("Mohylów");
    const population = query<HTMLInputElement>(
      root,
      '[data-decision-field="population"]',
    );
    expect(population.value).toBe("4200");

    type(population, "4300");
    expect(props.onEditField).toHaveBeenLastCalledWith(
      active,
      "population",
      4300,
    );
    type(population, "43x");
    expect(props.onEditField).toHaveBeenCalledTimes(1);
    expect(population.getAttribute("aria-invalid")).toBe("true");
    type(name, "Mohilew");
    expect(props.onEditField).toHaveBeenLastCalledWith(
      active,
      "name",
      "Mohilew",
    );
  });

  it("writes the reviewer's note", () => {
    const props = paneProps();
    const root = mount(<DecisionQueuePane {...props} />);
    const note = query<HTMLTextAreaElement>(root, "[data-decision-note]");
    expect(note.getAttribute("placeholder")).toBe(
      "Add a note for this decision…",
    );
    type(note, "Matches the 1910 survey sheet.");
    expect(props.onSetNote).toHaveBeenCalledWith(
      props.activeItem,
      "Matches the 1910 survey sheet.",
    );
  });

  it("approves and rejects the item in hand", () => {
    const props = paneProps();
    const root = mount(<DecisionQueuePane {...props} />);
    const detail = query(root, "[data-decision-detail]");
    click(buttonNamed(detail, "Approve"));
    click(buttonNamed(detail, "Reject"));
    expect(props.onApprove).toHaveBeenCalledWith(props.activeItem);
    expect(props.onReject).toHaveBeenCalledWith(props.activeItem);
    expect(hasButton(detail, "Revert decision")).toBe(false);
    expect(hasButton(detail, "Discard changes")).toBe(false);
  });

  it("reverts a decision and discards a draft", () => {
    const committed = paneProps({ activeItem: item({ decision: decision() }) });
    const root = mount(<DecisionQueuePane {...committed} />);
    click(buttonNamed(root, "Revert decision"));
    expect(committed.onRevert).toHaveBeenCalledWith("M-012");

    const drafted = paneProps({
      activeItem: item({ decision: draft(), isDirty: true }),
    });
    const other = mount(<DecisionQueuePane {...drafted} />);
    expect(hasButton(other, "Revert decision")).toBe(false);
    click(buttonNamed(other, "Discard changes"));
    expect(drafted.onDiscardDraft).toHaveBeenCalledWith("M-012");
  });

  it("is read-only without edit rights", () => {
    const props = paneProps({
      canEdit: false,
      activeItem: item({ decision: decision() }),
    });
    const root = mount(<DecisionQueuePane {...props} />);
    const detail = query(root, "[data-decision-detail]");
    expect(detail.getAttribute("data-decision-readonly")).toBe("true");
    for (const name of ["Approve", "Reject", "Revert decision"]) {
      expect(buttonNamed(detail, name).disabled).toBe(true);
    }
    for (const radio of root.querySelectorAll<HTMLButtonElement>(
      '[role="radio"]',
    )) {
      expect(radio.disabled).toBe(true);
    }
    expect(
      query<HTMLInputElement>(root, '[data-decision-field="name"]').disabled,
    ).toBe(true);
    expect(
      query<HTMLTextAreaElement>(root, "[data-decision-note]").disabled,
    ).toBe(true);
    // The queue still pages for a reader.
    click(query(root, '[data-decision-key="M-013"]'));
    expect(props.onSelectKey).toHaveBeenCalledWith("M-013");
  });

  it("keeps typed keys away from the workbench, except ⌘S", () => {
    const root = mount(<DecisionQueuePane {...paneProps()} />);
    const heard: string[] = [];
    const listener = (event: KeyboardEvent) =>
      heard.push(`${event.metaKey ? "Meta+" : ""}${event.key}`);
    window.addEventListener("keydown", listener);
    try {
      const press = (target: Element, init: KeyboardEventInit) =>
        React.act(() => {
          target.dispatchEvent(
            new KeyboardEvent("keydown", { bubbles: true, ...init }),
          );
        });
      press(query(root, "[data-decision-note]"), { key: "x" });
      press(query(root, '[data-decision-field="name"]'), { key: "j" });
      press(query(root, '[data-decision-field="name"]'), { key: "Delete" });
      press(query(root, "[data-decision-search]"), { key: "k" });
      press(query(root, "[data-decision-note]"), { key: "s", metaKey: true });
      // A row is not a text field: J and X reach the queue's shortcuts.
      press(query(root, '[data-decision-key="M-013"]'), { key: "j" });
    } finally {
      window.removeEventListener("keydown", listener);
    }
    expect(heard).toEqual(["Meta+s", "j"]);
  });

  it("celebrates a cleared Pending queue and offers every item", () => {
    const onShowAll = vi.fn();
    const root = mount(
      <DecisionQueuePane
        {...paneProps({ items: [], activeItem: null, onShowAll })}
      />,
    );
    const empty = query(root, "[data-decision-empty]");
    expect(empty.getAttribute("data-decision-empty")).toBe("cleared");
    expect(empty.textContent).toContain("All items reviewed.");
    click(buttonNamed(root, "Show all items"));
    expect(onShowAll).toHaveBeenCalledOnce();
    expect(root.textContent).toContain("Select an item to review it.");
  });

  it("names what each empty filter is missing", () => {
    const say = (filter: DecisionQueuePaneProps["filter"]) =>
      renderToStaticMarkup(
        <DecisionQueuePane
          {...paneProps({ items: [], activeItem: null, filter })}
        />,
      );
    expect(say("verified")).toContain("No verified items yet.");
    expect(say("rejected")).toContain("No rejected items.");
    expect(say("new_data")).toContain("No items with new data.");
    const all = say("all");
    expect(all).toContain("No items to review.");
    // All is already every item: there is nothing wider to show.
    expect(all).not.toContain("Show all items");
  });

  it("heads the item in hand with its status, key and coordinates", () => {
    const root = mount(
      <DecisionQueuePane
        {...paneProps({ activeItem: item({ decision: decision() }) })}
      />,
    );
    const detail = query(root, "[data-decision-detail]");
    expect(query(detail, "[data-decision-detail-status]").textContent).toBe(
      "Picked",
    );
    expect(query(detail, "[data-decision-coordinates]").textContent).toBe(
      "53.90070, 30.33130",
    );

    const unplaced = mount(
      <DecisionQueuePane
        {...paneProps({
          activeItem: item({
            decision: draft(),
            isDirty: true,
            effectiveLat: null,
            effectiveLon: null,
          }),
        })}
      />,
    );
    expect(query(unplaced, "[data-decision-detail-status]").textContent).toBe(
      "Unsaved",
    );
    expect(query(unplaced, "[data-decision-coordinates]").textContent).toBe(
      "No coordinates",
    );
  });
});
