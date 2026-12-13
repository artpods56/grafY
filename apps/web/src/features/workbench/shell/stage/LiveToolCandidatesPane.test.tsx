// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readFileSync } from "node:fs";
import path from "node:path";

import type { PaneChromeSlots } from "../../artifacts/presentation/chrome-types";
import { PaneChromeProvider } from "../../artifacts/presentation/pane-chrome-context";
import type { PinnedLiveToolPhase } from "../../artifacts/presentation/pinned-live-tool-reducer";
import type { PlaceCandidateRow } from "../../artifacts/presentation/place-candidates-model";

import {
  formatCandidateDistance,
  LiveToolCandidatesPane,
  type LiveToolPaneModel,
} from "./LiveToolCandidatesPane";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

function mount(model: LiveToolPaneModel): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => root.render(<LiveToolCandidatesPane model={model} />));
  return container;
}

const settled = {
  recordKey: "r7",
  recordLabel: "Городище",
  toolNodeId: "lookup",
  toolTitle: "GeoNames",
} as const;

function row(index: number, overrides: Partial<PlaceCandidateRow> = {}) {
  return {
    index,
    pinIndex: index,
    id: `geonames:${index}`,
    label: `Place ${index}`,
    source: "GeoNames",
    lon: 30 + index / 10,
    lat: 53,
    distanceKm: index * 1.25,
    matchedBy: "name",
    detail: `Detail ${index}`,
    attributes: {},
    ...overrides,
  } satisfies PlaceCandidateRow;
}

const ROWS = [row(1, { matchedBy: "both" }), row(2, { matchedBy: "near" })];

function model(
  phase: PinnedLiveToolPhase,
  overrides: Partial<LiveToolPaneModel> = {},
): LiveToolPaneModel {
  return {
    toolNodeId: "lookup",
    toolTitle: "GeoNames",
    phase,
    statusLine: "",
    rows: [],
    chosenCandidateId: null,
    hoveredCandidateId: null,
    canChoose: true,
    idleMessage: "Select a record to search GeoNames.",
    onChoose: vi.fn(),
    onHover: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
}

function status(container: HTMLElement): string {
  return (
    container.querySelector("[data-live-tool-status]")?.textContent ?? ""
  ).trim();
}

const READY: PinnedLiveToolPhase = {
  kind: "ready",
  ...settled,
  candidates: { source: "GeoNames", query: "Городище", near: null, rows: ROWS },
  artifactRef: null,
};

describe("LiveToolCandidatesPane", () => {
  it("asks for a record while idle", () => {
    const container = mount(model({ kind: "idle" }));
    expect(container.querySelector("[data-live-tool-pane='idle']")).not.toBe(
      null,
    );
    expect(status(container)).toBe("Select a record to search GeoNames.");
    expect(container.querySelector("table")).toBeNull();
  });

  it("names the tool and the record while searching", () => {
    const container = mount(
      model(
        { kind: "loading", requestId: 3, ...settled },
        { statusLine: "Searching GeoNames for Городище…" },
      ),
    );
    expect(status(container)).toBe("Searching GeoNames for Городище…");
    expect(
      container
        .querySelector("[data-live-tool-status]")
        ?.getAttribute("aria-live"),
    ).toBe("polite");
    expect(container.querySelector("table")).toBeNull();
  });

  it("says which record found nothing", () => {
    const container = mount(
      model(
        { kind: "empty", ...settled, query: "Городище" },
        { statusLine: "No matches in GeoNames for Городище" },
      ),
    );
    expect(status(container)).toBe("No matches in GeoNames for Городище");
    expect(container.querySelector("table")).toBeNull();
    expect(container.querySelector("[data-live-tool-retry]")).toBeNull();
  });

  it("offers Retry on a failure and calls it", () => {
    const onRetry = vi.fn();
    const container = mount(
      model(
        {
          kind: "error",
          ...settled,
          reason: "failed",
          message: "The tool call failed (HTTP 500).",
        },
        {
          statusLine: "GeoNames could not finish the search for Городище",
          onRetry,
        },
      ),
    );
    expect(status(container)).toBe(
      "GeoNames could not finish the search for Городище",
    );
    expect(
      container.querySelector("[data-live-tool-detail]")?.textContent,
    ).toBe("The tool call failed (HTTP 500).");
    const retry = container.querySelector<HTMLButtonElement>(
      "[data-live-tool-retry]",
    );
    expect(retry).not.toBeNull();
    React.act(() => retry?.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("waits out a request limit instead of offering Retry", () => {
    const container = mount(
      model(
        {
          kind: "error",
          ...settled,
          reason: "rate_limit",
          message: "GeoNames hourly credit limit reached.",
        },
        {
          statusLine: "GeoNames limit reached while searching for Городище",
        },
      ),
    );
    expect(status(container)).toBe(
      "GeoNames limit reached while searching for Городище",
    );
    expect(container.querySelector("[data-live-tool-retry]")).toBeNull();
    expect(
      container.querySelector("[data-live-tool-detail]")?.textContent,
    ).toContain("once the limit resets");
  });

  it("lists numbered rows with their place, detail, distance and match", () => {
    const container = mount(
      model(READY, {
        rows: ROWS,
        statusLine: "GeoNames found 2 candidates for Городище",
      }),
    );
    expect(status(container)).toBe("GeoNames found 2 candidates for Городище");
    const rows = [...container.querySelectorAll("[data-candidate-row]")];
    expect(
      rows.map((item) => item.getAttribute("data-candidate-number")),
    ).toEqual(["1", "2"]);
    const cells = [...(rows[0]?.querySelectorAll("td") ?? [])].map(
      (cell) => cell.textContent,
    );
    expect(cells).toEqual([
      "1",
      "Place 1",
      "Detail 1",
      "1.3 km",
      "Name and near",
      "Choose",
    ]);
    // No middle-dot separators anywhere in the pane's text.
    expect(container.textContent).not.toContain("·");
  });

  it("numbers only places with coordinates, as their pins are numbered", () => {
    const rows = [
      row(1, { pinIndex: null, lon: null, lat: null }),
      row(2, { pinIndex: 1 }),
    ];
    const onChoose = vi.fn();
    const container = mount(model(READY, { rows, onChoose }));
    expect(
      [...container.querySelectorAll("[data-candidate-row]")].map(
        (item) => item.querySelector("td")?.textContent,
      ),
    ).toEqual(["—", "1"]);
    const unplaced = container.querySelector<HTMLButtonElement>(
      "[data-candidate-choose='geonames:1']",
    );
    expect(unplaced?.disabled).toBe(true);
    React.act(() => unplaced?.click());
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("chooses the row's candidate", () => {
    const onChoose = vi.fn();
    const container = mount(model(READY, { rows: ROWS, onChoose }));
    const choose = container.querySelector<HTMLButtonElement>(
      "[data-candidate-choose='geonames:2']",
    );
    expect(choose?.getAttribute("aria-label")).toBe("Choose Place 2");
    React.act(() => choose?.click());
    expect(onChoose).toHaveBeenCalledWith(ROWS[1]);
  });

  it("marks the chosen row and its pressed button", () => {
    const container = mount(
      model(READY, { rows: ROWS, chosenCandidateId: "geonames:1" }),
    );
    const chosen = container.querySelector("[data-candidate-row='geonames:1']");
    expect(chosen?.getAttribute("data-chosen")).toBe("true");
    const button = chosen?.querySelector("[data-candidate-choose]");
    expect(button?.getAttribute("aria-pressed")).toBe("true");
    expect(button?.textContent).toBe("Chosen");
    expect(
      container
        .querySelector("[data-candidate-row='geonames:2']")
        ?.getAttribute("data-chosen"),
    ).toBeNull();
  });

  it("reports the hovered row and marks the one the map points at", () => {
    const onHover = vi.fn();
    const container = mount(
      model(READY, {
        rows: ROWS,
        onHover,
        hoveredCandidateId: "geonames:2",
      }),
    );
    expect(
      container
        .querySelector("[data-candidate-row='geonames:2']")
        ?.getAttribute("data-hovered"),
    ).toBe("true");
    const first = container.querySelector("[data-candidate-row='geonames:1']");
    // React derives enter and leave from `pointerover` and `pointerout`.
    React.act(() => {
      first?.dispatchEvent(
        new PointerEvent("pointerover", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    expect(onHover).toHaveBeenLastCalledWith("geonames:1");
    React.act(() => {
      first?.dispatchEvent(
        new PointerEvent("pointerout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    expect(onHover).toHaveBeenLastCalledWith(null);
  });

  it("shows a reader the candidates without Choose", () => {
    const container = mount(model(READY, { rows: ROWS, canChoose: false }));
    expect(container.querySelectorAll("[data-candidate-row]")).toHaveLength(2);
    expect(container.querySelector("[data-candidate-choose]")).toBeNull();
  });
});

describe("LiveToolCandidatesPane controls", () => {
  const idle: PinnedLiveToolPhase = { kind: "idle" };
  const ready = READY;

  function control(container: ParentNode, selector: string) {
    return container.querySelector<HTMLButtonElement>(selector);
  }

  function press(element: Element | null) {
    if (!element) throw new Error("nothing to press");
    React.act(() => {
      element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  }

  it("offers Search while waiting for a request", () => {
    const onSearchNow = vi.fn();
    const container = mount(
      model(idle, { idleMessage: "Automatic search paused.", onSearchNow }),
    );
    press(control(container, "[data-live-tool-search]"));
    expect(onSearchNow).toHaveBeenCalledOnce();
    expect(
      control(mount(model(ready, { onSearchNow })), "[data-live-tool-search]"),
    ).toBeNull();
  });

  it("pauses a following pane and resumes a paused one in one click", () => {
    const onToggleFollow = vi.fn();
    const following = mount(model(ready, { following: true, onToggleFollow }));
    const pause = control(following, "[data-live-tool-follow-toggle]");
    expect(pause?.textContent).toBe("Pause");
    expect(pause?.getAttribute("data-live-tool-follow-toggle")).toBe("pause");
    press(pause);
    const paused = mount(model(idle, { following: false, onToggleFollow }));
    const follow = control(paused, "[data-live-tool-follow-toggle]");
    expect(follow?.textContent).toBe("Follow");
    press(follow);
    expect(onToggleFollow).toHaveBeenCalledTimes(2);
    expect(
      control(mount(model(idle)), "[data-live-tool-follow-toggle]"),
    ).toBeNull();
  });

  it("lets each open map show or drop the pins once two maps are open", async () => {
    const onSetTargetMaps = vi.fn();
    const maps = [
      { id: "companion", title: "Seats map" },
      { id: "reference", title: "1795 survey" },
    ];
    expect(
      control(
        mount(
          model(ready, {
            availableMaps: maps.slice(0, 1),
            targetMapPaneIds: ["companion"],
            onSetTargetMaps,
          }),
        ),
        "[data-live-tool-maps]",
      ),
    ).toBeNull();
    const container = mount(
      model(ready, {
        availableMaps: maps,
        targetMapPaneIds: ["companion"],
        onSetTargetMaps,
      }),
    );
    const trigger = control(container, "[data-live-tool-maps]");
    expect(trigger?.textContent).toBe("Maps 1/2");
    await React.act(async () => {
      trigger?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const survey = [...document.querySelectorAll("[role='checkbox']")].find(
      (box) =>
        document.getElementById(box.getAttribute("aria-labelledby") ?? "")
          ?.textContent === "1795 survey",
    );
    press(survey ?? null);
    expect(onSetTargetMaps).toHaveBeenCalledWith(["companion", "reference"]);
  });

  it("offers to add a missing account next to the status", () => {
    const onRepairCredential = vi.fn();
    const container = mount(
      model(idle, {
        credentialStatus: "missing",
        idleMessage: "GeoNames needs an API key.",
        onRepairCredential,
      }),
    );
    const repair = control(container, "[data-live-tool-repair]");
    expect(repair?.textContent).toBe("Add key");
    press(repair);
    expect(onRepairCredential).toHaveBeenCalledOnce();
    expect(
      control(
        mount(model(idle, { credentialStatus: "ready", onRepairCredential })),
        "[data-live-tool-repair]",
      ),
    ).toBeNull();
  });

  it("puts Lookup settings and Open tool in Canvas in the pane menu", () => {
    const onOpenSetup = vi.fn();
    const onOpenToolInCanvas = vi.fn();
    let slots: PaneChromeSlots = {};
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    React.act(() =>
      root.render(
        <PaneChromeProvider setSlots={(next) => (slots = next)}>
          <LiveToolCandidatesPane
            model={model(idle, { onOpenSetup, onOpenToolInCanvas })}
          />
        </PaneChromeProvider>,
      ),
    );
    expect(slots.menuItems?.map((item) => item.label)).toEqual([
      "Lookup settings…",
      "Open tool in Canvas",
    ]);
    slots.menuItems?.forEach((item) => item.onSelect());
    expect(onOpenSetup).toHaveBeenCalledOnce();
    expect(onOpenToolInCanvas).toHaveBeenCalledOnce();
  });

  it("keeps to the Stage chrome: no amber controls, no middle dots", () => {
    const container = mount(
      model(ready, {
        statusLine: "GeoNames found 2 candidates for Городище",
        rows: ROWS,
        following: true,
        onToggleFollow: vi.fn(),
        availableMaps: [
          { id: "a", title: "A" },
          { id: "b", title: "B" },
        ],
        targetMapPaneIds: ["a"],
        onSetTargetMaps: vi.fn(),
      }),
    );
    expect(container.textContent).not.toContain("\u00b7");
    expect(container.textContent).not.toMatch(/\bresults?\b/i);
    const source = readFileSync(
      path.resolve(__dirname, "LiveToolCandidatesPane.tsx"),
      "utf8",
    );
    // Amber stays on the request-limit message alone.
    expect(source.match(/colorWarning/g)).toHaveLength(1);
    expect(source).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});

describe("formatCandidateDistance", () => {
  it("rounds to one decimal, whole kilometres from 100", () => {
    expect(formatCandidateDistance(1.25)).toBe("1.3 km");
    expect(formatCandidateDistance(0)).toBe("0.0 km");
    expect(formatCandidateDistance(123.6)).toBe("124 km");
    expect(formatCandidateDistance(null)).toBe("");
    expect(formatCandidateDistance(Number.NaN)).toBe("");
  });
});
