import { describe, expect, it } from "vitest";

import { frameCardId } from "../../../cell-canvas/graph-frame-cards";
import { activeCanvasGraph, canvasGraphs } from "./canvas-graphs";
import {
  graphOutline,
  graphPanelReducer,
  graphSelection,
  initialGraphPanel,
} from "./graph-outline";
import { stepsModel, type StepsModelNode } from "./steps-model";

function nodes(...ids: string[]): StepsModelNode[] {
  return ids.map((id, x) => ({
    id,
    title: id,
    kind: "step",
    position: { x, y: 0 },
    operatorId: "test",
  }));
}

const wire = (source: string, target: string) => ({
  source,
  target,
  enabled: true,
});

describe("canvas graphs", () => {
  it("respects named boundaries and ignores disabled, dangling and self edges", () => {
    const groups = canvasGraphs(
      nodes(
        "ocr",
        "clean",
        "match",
        "review",
        "note",
        "export",
        "table",
        "other",
      ),
      [
        wire("ocr", "clean"),
        wire("clean", "match"),
        wire("review", "match"),
        wire("review", "export"),
        wire("export", "table"),
        wire("table", "export"),
        { ...wire("export", "note"), data: { enabled: false } },
        { ...wire("other", "table"), enabled: false },
        wire("other", "other"),
        wire("missing", "other"),
      ],
      [
        { id: "read", title: "OCR", nodeIds: ["ocr", "clean", "gone", "ocr"] },
        { id: "check", title: "Review", nodeIds: ["match", "clean"] },
        { id: "empty", title: "Unfilled", nodeIds: [] },
      ],
    );
    expect(
      groups.map(({ title, kind, nodeIds }) => [title, kind, nodeIds]),
    ).toEqual([
      ["OCR", "named", ["ocr", "clean"]],
      ["Review", "named", ["match"]],
      ["Unfilled", "named", []],
      ["Unnamed graph 1", "anonymous", ["review", "export", "table"]],
      ["Loose steps", "loose", ["note", "other"]],
    ]);
  });

  it("keeps local ids stable on reorder and direction changes, and disjoint from frame ids", () => {
    const first = canvasGraphs(
      nodes("b", "c", "a"),
      [wire("b", "c"), wire("b", "a")],
      [],
    );
    const second = canvasGraphs(
      nodes("a", "c", "b"),
      [wire("c", "b"), wire("a", "b")],
      [],
    );
    expect(first[0]?.id).toBe(second[0]?.id);
    const groups = canvasGraphs(
      nodes("a", "b", "c", "d"),
      [wire("a", "b"), wire("c", "b")],
      [
        { id: first[0]!.id, title: "One", nodeIds: [] },
        { id: "loose", title: "Two", nodeIds: [] },
      ],
    );
    expect(new Set(groups.map((group) => group.id)).size).toBe(4);
  });

  const groups = canvasGraphs(
    nodes("ocr", "label", "match", "table", "loose"),
    [wire("label", "match")],
    [
      {
        id: "read",
        title: "Read",
        nodeIds: ["ocr"],
        memberIds: ["ocr", "note", "card"],
      },
      { id: "check", title: "Check", nodeIds: ["table"] },
    ],
  );

  it("only sets a breadcrumb for one named or connected group", () => {
    expect(activeCanvasGraph(groups, [frameCardId("read")])?.title).toBe(
      "Read",
    );
    expect(activeCanvasGraph(groups, ["card", "note", "ocr"])?.id).toBe("read");
    expect(activeCanvasGraph(groups, ["label", "match"])?.kind).toBe(
      "anonymous",
    );
    expect(activeCanvasGraph(groups, ["loose"])).toBeNull();
    expect(activeCanvasGraph(groups, ["read", "label"])).toBeNull();
    expect(activeCanvasGraph(groups, ["ocr", "missing"])).toBeNull();
    expect(activeCanvasGraph(groups, [])).toBeNull();
  });

  it("distinguishes add, move and remove for steps, cards and notes", () => {
    expect(graphSelection(groups, ["read"]).canName).toBe(false);
    expect(graphSelection(groups, ["loose", "label"]).canName).toBe(true);
    const owned = graphSelection(groups, ["card", "note"]);
    expect(owned.canName).toBe(false);
    expect(owned.forGraph("check")).toEqual({
      canAdd: true,
      canRemove: false,
      moving: true,
    });
    expect(owned.forGraph("read")).toEqual({
      canAdd: false,
      canRemove: true,
      moving: false,
    });
    expect(graphSelection(groups, ["ocr", "label"]).forGraph("read")).toEqual({
      canAdd: true,
      canRemove: true,
      moving: false,
    });
  });
});

describe("Graphs outline", () => {
  const input = {
    nodes: [
      ...nodes("OCR", "Match", "Clean", "Unwired"),
      ...nodes("Mistral", "Idle engine").map((node) => ({
        ...node,
        kind: "engine" as const,
      })),
    ],
    edges: [
      wire("OCR", "Clean"),
      wire("Clean", "Match"),
      wire("Mistral", "OCR"),
    ],
    blocked: [],
    states: {
      OCR: { state: "fresh" as const, lastResultFingerprint: "current" },
      Clean: { state: "stale" as const, lastResultFingerprint: "old" },
    },
    keys: {},
  };
  const model = stepsModel(input);
  const groups = canvasGraphs(input.nodes, input.edges, [
    {
      id: "official",
      title: "Read maps",
      nodeIds: ["Clean", "OCR", "Mistral"],
    },
    { id: "draft", title: "Empty frame", nodeIds: [] },
  ]);

  it("retains each group's reading order, folds local engines and cuts external connectors", () => {
    const [frame, empty, loose] = graphOutline(groups, model, "all", "");
    expect(frame?.rows.map((row) => row.id)).toEqual(["OCR", "Clean"]);
    expect(frame?.rows[0]?.spine.below).toBe(true);
    expect(frame?.rows[1]?.spine.above).toBe(true);
    expect(frame?.rows[1]?.spine.below).toBe(false);
    expect(frame?.engines).toEqual([]);
    expect(frame?.edges).toEqual([
      wire("OCR", "Clean"),
      wire("Mistral", "OCR"),
    ]);
    expect(loose?.edges).toEqual([]);
    expect(empty?.graph.title).toBe("Empty frame");
    expect(loose?.engines.map((engine) => engine.id)).toEqual(["Idle engine"]);
    expect(
      loose?.rows.every((row) => !row.spine.above && !row.spine.below),
    ).toBe(true);
  });

  it("searches graph names, steps and engines while keeping the status filter", () => {
    const find = (query: string) => graphOutline(groups, model, "all", query);
    expect(find(" READ maps ")[0]?.rows).toHaveLength(2);
    expect(find("mistral")[0]?.rows.map((row) => row.id)).toEqual(["OCR"]);
    expect(find("clean")[0]?.rows[0]?.spine.above).toBe(false);
    expect(find("not present")).toEqual([]);
    const filtered = graphOutline(groups, model, "outOfDate", "maps");
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.rows.map((row) => row.id)).toEqual(["Clean"]);
    expect(graphOutline(groups, model, "attention", "")).toEqual([]);
  });

  it("keeps the query while closing a naming or dissolve dialog", () => {
    const search = graphPanelReducer(initialGraphPanel, {
      kind: "search",
      query: "maps",
    });
    const name = graphPanelReducer(search, {
      kind: "name",
      graphId: "official",
    });
    expect(name.dialog).toEqual({ kind: "name", graphId: "official" });
    expect(graphPanelReducer(name, { kind: "close" })).toEqual(search);
  });
});
