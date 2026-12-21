import { describe, expect, it } from "vitest";

import type { CellCardSurfaceData } from "./cell-contracts";
import { rectsOverlap } from "./cell-group-drag";
import type {
  CellCardModel,
  CellGraph,
  CellPipeModel,
  CellPort,
} from "./cell-model";
import { routeCellGraph } from "./cell-router";
import { projectNamedGraphs } from "./named-graph-projection";

const input: CellPort = {
  id: "text",
  name: "Original text",
  direction: "input",
  rowOffset: 1,
  artifactTypeId: "scalar.text@1",
  shape: "one",
};
const output: CellPort = {
  ...input,
  direction: "output",
  name: "Text blocks",
  shape: "many",
};
const service: CellPort = {
  id: "engine",
  name: "OCR engine",
  kind: "service",
  serviceContractLabel: "Recognize text",
  required: true,
  direction: "input",
  rowOffset: 2,
  artifactTypeId: "ocr.engine@1",
  shape: "one",
};

function card(
  id: string,
  col: number,
  patch: Partial<CellCardModel> = {},
): CellCardModel {
  return {
    id,
    title: id,
    subtitle: "",
    kind: "operator",
    col,
    row: 0,
    widthCells: 12,
    heightCells: 8,
    ports: [input, output],
    ...patch,
  };
}

function frame(id: string, col: number) {
  return card(id, col, {
    kind: "annotation",
    ports: [],
    widthCells: 20,
    heightCells: 12,
    resizable: true,
  });
}

function wire(
  id: string,
  sourceCardId: string,
  targetCardId: string,
  patch: Partial<CellPipeModel> = {},
): CellPipeModel {
  return {
    id,
    sourceCardId,
    sourcePortId: "text",
    targetCardId,
    targetPortId: "text",
    ...patch,
  };
}

function named(id: string, ...nodeIds: string[]) {
  return { id, kind: "named" as const, title: `Graph ${id}`, nodeIds };
}

function results(...labels: string[]): CellCardSurfaceData {
  return {
    kind: "operator",
    appendix: {
      kind: "output",
      title: "Outputs",
      kindBadge: "Output",
      heightCells: 3,
      summaryText: "3 items",
      outputs: labels.map((label, index) => ({
        port: index === labels.length - 1 ? "text" : "trace",
        label,
        kind: "sequence",
        count: 3,
        typeLabel: "Text",
        artifactIds: ["a", "b", "c"],
      })),
    },
  };
}

describe("projectNamedGraphs", () => {
  it("uses the real boundary sockets, preserving service types, fan-out, and edge metadata", () => {
    const graph: CellGraph = {
      cards: [
        frame("g", 20),
        card("step", 24, { ports: [input, service, output] }),
        card("note", 23, { kind: "annotation", ports: [] }),
        card("document", 0),
        card("engine", 0, {
          row: 10,
          ports: [{ ...service, direction: "output" }],
        }),
        card("a", 48),
        card("b", 48, { row: 10 }),
      ],
      pipes: [
        wire("ocr", "engine", "step", {
          sourcePortId: "engine",
          targetPortId: "engine",
        }),
        wire("document", "document", "step"),
        wire("first", "step", "a", {
          collectionMode: "map",
          conversionLabel: "Extract text",
        }),
        wire("second", "step", "b", { enabled: false, incompatible: true }),
        wire("unrelated", "document", "b"),
      ],
    };
    const original = structuredClone(graph);
    const groups = [{ ...named("g", "step"), memberIds: ["step", "note"] }];
    const collapse = (scene: CellGraph) =>
      projectNamedGraphs(scene, {}, groups, new Set(["g"])).graph;
    const projected = collapse(graph);
    const [capsule] = projected.cards;
    expect(projected.cards.map((item) => item.id)).toEqual([
      "g",
      "document",
      "engine",
      "a",
      "b",
    ]);
    expect(capsule).toMatchObject({
      id: "g",
      title: "Graph g",
      kind: "annotation",
      resizable: false,
      widthCells: 16,
      heightCells: 6,
      col: 22,
      row: 3,
      ports: [
        { ...input, id: expect.any(String), rowOffset: 3 },
        { ...service, id: expect.any(String), rowOffset: 4 },
        { ...output, id: expect.any(String), rowOffset: 3 },
      ],
    });
    const ids = capsule!.ports.map((port) => port.id);
    expect(new Set(ids).size).toBe(3);
    expect(projected.pipes).toEqual([
      { ...graph.pipes[0], targetCardId: "g", targetPortId: ids[1] },
      { ...graph.pipes[1], targetCardId: "g", targetPortId: ids[0] },
      { ...graph.pipes[2], sourceCardId: "g", sourcePortId: ids[2] },
      { ...graph.pipes[3], sourceCardId: "g", sourcePortId: ids[2] },
      graph.pipes[4],
    ]);
    expect(
      collapse({ ...graph, pipes: [...graph.pipes].reverse() }).cards,
    ).toEqual(projected.cards);
    expect(projectNamedGraphs(graph, {}, groups, new Set()).graph).toBe(graph);
    expect(graph).toEqual(original);
  });

  it("routes between two capsules and removes internal and dangling pipes without phantom ports", () => {
    const graph = {
      cards: [
        frame("left", 0),
        frame("right", 35),
        card("start", 1),
        card("next", 16),
        card("end", 36),
      ],
      pipes: [
        wire("internal", "start", "next"),
        wire("between", "next", "end"),
        wire("hidden", "outside", "next"),
        wire("stale", "start", "end", { targetPortId: "removed" }),
      ],
    };
    const groups = [named("left", "start", "next"), named("right", "end")];
    const { graph: projected } = projectNamedGraphs(
      graph,
      {},
      groups,
      new Set(["left", "right"]),
    );
    const [left, right] = projected.cards;
    expect(left?.ports).toMatchObject([
      { name: "Text blocks", direction: "output" },
    ]);
    expect(right?.ports).toMatchObject([
      { name: "Original text", direction: "input" },
    ]);
    expect(projected.pipes).toEqual([
      {
        id: "between",
        sourceCardId: "left",
        sourcePortId: left!.ports[0]!.id,
        targetCardId: "right",
        targetPortId: right!.ports[0]!.id,
      },
    ]);
    const routes = routeCellGraph(projected, {
      exits: "side",
      underCards: "avoid",
      depth: true,
    });
    expect(routes.pipes.get("between")?.points.length).toBeGreaterThan(1);
  });

  it("keeps identically named outputs on different steps distinct and rejects a wrong-direction socket", () => {
    const graph = {
      cards: [
        frame("g", 20),
        card("one", 20, { status: "done" }),
        card("two", 30, { status: "done" }),
        card("a", 48),
        card("b", 48, { row: 10 }),
        card("stale", 0, { ports: [input] }),
      ],
      pipes: [
        wire("a", "one", "a"),
        wire("b", "two", "b"),
        wire("bad", "stale", "two"),
      ],
    };
    const { graph: projected } = projectNamedGraphs(
      graph,
      {},
      [named("g", "one", "two")],
      new Set(["g"]),
    );
    const [capsule] = projected.cards;
    expect(capsule?.status).toBe("done");
    expect(capsule?.ports.map((p) => p.rowOffset)).toEqual([3, 4]);
    expect(projected.pipes.map((p) => p.id)).toEqual(["a", "b"]);
    expect(new Set(projected.pipes.map((p) => p.sourcePortId)).size).toBe(2);
  });

  it("counts runnable steps and prefers the exported output to unrelated results and errors", () => {
    const graph = {
      cards: [
        frame("g", 20),
        card("active", 20, { status: "working" }),
        card("ok", 36, { status: "done" }),
        card("failed", 52, { status: "error" }),
        card("other", 68),
        card("engine", 78),
      ],
      pipes: [wire("export", "ok", "other")],
    };
    const surfaces = {
      engine: { kind: "operator" as const, isEngine: true },
      active: results("Previously processed"),
      ok: results("Trace", "Text blocks"),
      failed: results("Old output"),
    };
    const group = named("g", "active", "ok", "failed", "engine");
    const projected = projectNamedGraphs(
      graph,
      surfaces,
      [group],
      new Set(["g"]),
    );
    expect(projected.summaries.get("g")).toEqual({
      steps: 3,
      completed: 1,
      failed: 1,
      working: 1,
      result: "Text blocks · 3",
    });
    expect(projected.graph.cards[0]?.status).toBe("error");
    expect(
      projectNamedGraphs(graph, surfaces, [group], new Set()).summaries,
    ).toEqual(projected.summaries);
  });

  it("summarizes terminal results, ignores disabled dependencies and never collapses loose or absent frames", () => {
    const graph = {
      cards: [card("a", 0), card("b", 20), card("c", 40)],
      pipes: [
        wire("internal", "a", "b"),
        wire("disabled", "a", "c", { enabled: false }),
      ],
    };
    const groups = [
      named("missing", "a", "b"),
      { ...named("other", "c"), kind: "loose" as const },
    ];
    const projected = projectNamedGraphs(
      graph,
      { a: results("Raw"), b: results("Final") },
      groups,
      new Set(["missing", "other"]),
    );
    expect(projected.summaries.size).toBe(1);
    expect(projected.summaries.get("missing")?.result).toBe("Final · 3");
    expect(projected.graph).toBe(graph);
  });

  it("passes the exact exported output to a collapsed graph's single-line sample", () => {
    const surface = results("Trace", "Text blocks");
    if (surface.kind !== "operator") throw new Error("Expected an operator");
    const exported = surface.appendix!.outputs![1]!;
    exported.preview = {
      refs: [
        {
          artifact_id: "a",
          artifact_type: "scalar.text",
          schema_version: 1,
          content_hash: null,
        },
      ],
      workspaceId: "w",
      kind: "text",
      thumbnails: [],
    };
    const { summaries } = projectNamedGraphs(
      {
        cards: [frame("g", 20), card("in", 22), card("out", 50)],
        pipes: [wire("export", "in", "out")],
      },
      { in: surface },
      [named("g", "in")],
      new Set(["g"]),
    );
    expect(summaries.get("g")?.resultOutput).toBe(exported);
  });

  it("places even empty capsules clear of each other and of unrelated cards", () => {
    const neighbor = card("neighbor", -80, {
      row: -80,
      widthCells: 160,
      heightCells: 160,
    });
    const graph = {
      cards: [frame("a", 0), neighbor, frame("b", 0)],
      pipes: [],
    };
    const groups = [named("a"), named("b")];
    const projected = projectNamedGraphs(
      graph,
      {},
      groups,
      new Set(["b", "a"]),
    );
    const [a, existing, b] = projected.graph.cards;
    expect(existing).toBe(neighbor);
    expect(a).toMatchObject({ heightCells: 5, ports: [], status: "idle" });
    expect(projected.summaries.get("a")?.result).toBeNull();
    expect(rectsOverlap(a!, b!)).toBe(false);
    expect(rectsOverlap(a!, neighbor)).toBe(false);
    expect(rectsOverlap(b!, neighbor)).toBe(false);
  });
});
