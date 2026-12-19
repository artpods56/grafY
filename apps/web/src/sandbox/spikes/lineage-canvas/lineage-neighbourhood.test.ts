import { describe, expect, it } from "vitest";

import {
  identyfikacjaPanes,
  recordLineageGraph,
} from "../../fixtures/graphs/record-lineage";
import {
  buildLineageNeighbourhood,
  type LineageNeighbourhood,
} from "./lineage-neighbourhood";

function lineage(
  activePaneId: string | null,
  focusStepId: string | null = null,
): LineageNeighbourhood {
  return buildLineageNeighbourhood({
    graph: recordLineageGraph,
    panes: identyfikacjaPanes,
    activePaneId,
    focusStepId,
  });
}

function card(view: LineageNeighbourhood, id: string) {
  const found = view.cards.find((item) => item.id === id);
  if (!found) throw new Error(`no card ${id}`);
  return found;
}

describe("buildLineageNeighbourhood", () => {
  it("centres on the active pane's step with one hop up and one down", () => {
    const view = lineage("review");
    expect(view.focusId).toBe("step:review");
    expect(view.cards.map((item) => [item.id, item.role]).sort()).toEqual([
      ["step:compose_map", "downstream"],
      ["step:match_places", "upstream"],
      ["step:review", "focus"],
    ]);
  });

  it("reads the way up as a breadcrumb", () => {
    expect(lineage("review").crumbs.map((crumb) => crumb.label)).toEqual([
      "Spis wołości",
      "Match place names",
      "Review decisions",
    ]);
  });

  it("names the step, not the pane, when exploring away from the pane", () => {
    const view = lineage("review", "match_places");
    expect(view.focusId).toBe("step:match_places");
    expect(view.crumbs.at(-1)).toEqual({
      label: "Match place names",
      stepId: "match_places",
    });
  });

  it("collapses helper steps into a thin pipe with no card", () => {
    const view = lineage("review");
    const pipe = view.pipes.find((item) =>
      item.id.startsWith("step:review->step:compose_map"),
    );
    expect(pipe?.via).toEqual([
      "Table to geo features",
      "Vector layer",
      "Collect",
    ]);
    const titles = view.cards.map((item) => item.title);
    expect(titles).not.toContain("Vector layer");
    expect(titles).not.toContain("Collect");
  });

  it("lays the view out in three columns, every pipe crossing one gap", () => {
    const view = lineage("review");
    const focus = card(view, "step:review");
    for (const item of view.cards) {
      if (item.role === "upstream") expect(item.x).toBeLessThan(focus.x);
      if (item.role === "downstream") expect(item.x).toBeGreaterThan(focus.x);
    }
    for (const pipe of view.pipes) expect(pipe.points).toHaveLength(4);
  });

  it("turns a link between two neighbours on one side into a tail", () => {
    const view = lineage("map");
    expect(card(view, "step:review").role).toBe("upstream");
    expect(card(view, "step:match_places").role).toBe("upstream");
    const drawn = view.pipes.map((pipe) => pipe.id);
    expect(drawn.some((id) => id.includes("match_places->step:review"))).toBe(
      false,
    );
    const tail = view.tails.find(
      (item) => item.kind === "in" && item.link.stepId === "match_places",
    );
    expect(tail?.link.label).toBe("Dopasowania");
  });

  it("puts the pane mark on the outputs and tails a pane shows", () => {
    const view = lineage("review");
    const review = card(view, "step:review");
    expect(review.outputs.find((port) => port.isReview)?.paneIds).toEqual([
      "review",
    ]);
    expect(
      review.outputs.find((port) => port.name === "resolved")?.paneIds,
    ).toEqual([]);
    expect(
      card(view, "step:compose_map").outputs.find((port) => port.name === "map")
        ?.paneIds,
    ).toEqual(["map"]);
    const ocr = view.tails.find(
      (tail) => tail.kind === "in" && tail.link.stepId === "translit_ocr",
    );
    expect(ocr?.link).toMatchObject({
      label: "Odczyty OCR z map",
      paneIds: ["ocr"],
    });
  });

  it("names an output by the card a person put it on", () => {
    const view = lineage("review", "match_places");
    const outputs = view.cards
      .filter((item) => item.title === "Transliterate Cyrillic")
      .map((item) => item.outputs[0]?.label)
      .sort();
    expect(outputs).toEqual(["Odczyty OCR z map", "Spis wołości"]);
    expect(card(view, "step:match_places").outputs[0]?.label).toBe(
      "Dopasowania",
    );
  });

  it("is read-only: no service inputs and no unwired holes", () => {
    const view = lineage("review", "recognize_sheets");
    const recognize = card(view, "step:recognize_sheets");
    expect(recognize.inputs.map((port) => port.name)).toEqual(["regions"]);
    for (const item of view.cards) {
      for (const port of item.inputs) expect(port.connected).toBe(true);
    }
  });

  it("marks List[T] outputs for a double ring", () => {
    const view = lineage("review", "detect_sheets");
    const sheets = card(view, "card:sheets");
    expect(sheets.kind).toBe("source");
    expect(sheets.outputs[0]?.sequence).toBe(true);
    expect(
      card(view, "step:detect_sheets").outputs.find(
        (port) => port.name === "regions",
      )?.sequence,
    ).toBe(true);
  });

  it("draws nothing for a pane it cannot place", () => {
    const view = lineage("missing");
    expect(view.focusId).toBeNull();
    expect(view.cards).toEqual([]);
  });
});
