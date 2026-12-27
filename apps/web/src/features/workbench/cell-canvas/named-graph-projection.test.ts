import { describe, expect, it } from "vitest";

import type {
  CellCardSurfaceData,
  GraphFramePort,
  GraphFrameSurfaceData,
} from "./cell-contracts";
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
  return card(`graph:${id}`, col, {
    title: `Graph ${id}`,
    kind: "graph",
    ports: [],
    widthCells: 20,
    heightCells: 12,
    resizable: false,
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

/** The frames of these Graphs, by the id of their card. */
function framed(
  ...graphs: Pick<GraphFrameSurfaceData, "graphId" | "memberIds">[]
): Record<string, GraphFrameSurfaceData> {
  return Object.fromEntries(
    graphs.map((graph) => [
      `graph:${graph.graphId}`,
      {
        kind: "graph",
        name: `Graph ${graph.graphId}`,
        color: "slate",
        callerCount: 0,
        callability: [],
        ports: [],
        ...graph,
      },
    ]),
  );
}

const STEP: CellCardSurfaceData = { kind: "operator" };

/** What a call takes or hands back, straight from a member's own port. */
function open(memberId: string, port: CellPort): GraphFramePort {
  return { memberId, memberPort: port.id, port };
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
  const steps: CellGraph = {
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

  it("shows what a call takes and hands back, and a socket for each other wire", () => {
    const surfaces = framed({ graphId: "g", memberIds: ["step", "note"] });
    // An engine from outside is shared by every call, so no call offers it.
    surfaces["graph:g"] = {
      ...surfaces["graph:g"]!,
      ports: [open("step", input), open("step", output)],
    };
    const original = structuredClone(steps);

    const projected = projectNamedGraphs(steps, surfaces, new Set(["g"])).graph;

    const [capsule] = projected.cards;
    expect(projected.cards.map((item) => item.id)).toEqual([
      "graph:g",
      "document",
      "engine",
      "a",
      "b",
    ]);
    expect(capsule).toMatchObject({
      title: "Graph g",
      kind: "graph",
      resizable: false,
      widthCells: 16,
      heightCells: 6,
      col: 22,
      row: 3,
      ports: [
        { ...input, rowOffset: 3 },
        { ...output, rowOffset: 3 },
        {
          ...service,
          id: expect.any(String),
          rowOffset: 4,
          helperCaption: "Same engine in every call",
        },
      ],
    });
    const engineSocket = capsule!.ports[2]!.id;
    expect(projected.pipes).toEqual([
      {
        ...steps.pipes[0],
        targetCardId: "graph:g",
        targetPortId: engineSocket,
      },
      { ...steps.pipes[1], targetCardId: "graph:g", targetPortId: "text" },
      { ...steps.pipes[2], sourceCardId: "graph:g", sourcePortId: "text" },
      { ...steps.pipes[3], sourceCardId: "graph:g", sourcePortId: "text" },
      steps.pipes[4],
    ]);
    expect(steps).toEqual(original);
    expect(projectNamedGraphs(steps, surfaces, new Set()).graph).toBe(steps);
  });

  it("keeps an open port that no wire reaches, and ignores the order of wires", () => {
    const surfaces = framed({ graphId: "g", memberIds: ["step"] });
    surfaces["graph:g"] = {
      ...surfaces["graph:g"]!,
      ports: [open("step", input), open("step", output)],
    };
    const collapse = (pipes: readonly CellPipeModel[]) =>
      projectNamedGraphs({ ...steps, pipes }, surfaces, new Set(["g"])).graph;

    const unwired = collapse([]);
    const reversed = collapse([...steps.pipes].reverse());

    expect(unwired.cards[0]?.ports.map(({ name }) => name)).toEqual([
      "Original text",
      "Text blocks",
    ]);
    expect(reversed.cards).toEqual(collapse(steps.pipes).cards);
  });

  it.each([
    { memberPort: "text", plug: { port: "text", id: "plug-1" } },
    { memberPort: "text::plug-1", plug: undefined },
  ])(
    "follows a fixed port or plug back to $memberPort",
    ({ memberPort, plug }) => {
      const member = card("step", 24, {
        ports: [{ ...input, id: "text::plug-1", plug }, output],
      });
      const surfaces = framed({ graphId: "g", memberIds: ["step"] });
      surfaces["graph:g"] = {
        ...surfaces["graph:g"]!,
        ports: [
          {
            memberId: "step",
            memberPort,
            port: { ...input, id: "text@step" },
          },
        ],
      };

      const { graph } = projectNamedGraphs(
        {
          cards: [frame("g", 20), member, card("document", 0)],
          pipes: [
            wire("document", "document", "step", {
              targetPortId: "text::plug-1",
            }),
          ],
        },
        surfaces,
        new Set(["g"]),
      );

      expect(graph.pipes[0]).toMatchObject({
        targetCardId: "graph:g",
        targetPortId: "text@step",
      });
      expect(graph.cards[0]?.ports).toHaveLength(1);
    },
  );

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

    const { graph: projected } = projectNamedGraphs(
      graph,
      framed(
        { graphId: "left", memberIds: ["start", "next"] },
        { graphId: "right", memberIds: ["end"] },
      ),
      new Set(["left", "right"]),
    );

    const [left, right] = projected.cards;
    expect(left?.ports).toMatchObject([
      {
        name: "Text blocks",
        direction: "output",
        helperCaption: "Only on this canvas",
      },
    ]);
    expect(right?.ports).toMatchObject([
      { name: "Original text", direction: "input" },
    ]);
    expect(projected.pipes).toEqual([
      {
        id: "between",
        sourceCardId: "graph:left",
        sourcePortId: left!.ports[0]!.id,
        targetCardId: "graph:right",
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
      {
        ...framed({ graphId: "g", memberIds: ["one", "two"] }),
        one: STEP,
        two: STEP,
      },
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
      ...framed({
        graphId: "g",
        memberIds: ["active", "ok", "failed", "engine"],
      }),
      engine: { kind: "operator" as const, isEngine: true },
      active: results("Previously processed"),
      ok: results("Trace", "Text blocks"),
      failed: results("Old output"),
    };

    const projected = projectNamedGraphs(graph, surfaces, new Set(["g"]));

    expect(projected.summaries.get("g")).toEqual({
      steps: 3,
      completed: 1,
      failed: 1,
      working: 1,
      result: "Text blocks · 3",
    });
    expect(projected.graph.cards[0]?.status).toBe("error");
    expect(projectNamedGraphs(graph, surfaces, new Set()).summaries).toEqual(
      projected.summaries,
    );
  });

  it("summarizes terminal results and ignores disabled dependencies", () => {
    const graph = {
      cards: [
        frame("g", 0),
        card("a", 0),
        card("b", 20),
        card("c", 40),
        card("held", 60, { kind: "artifact" }),
      ],
      pipes: [
        wire("internal", "a", "b"),
        wire("disabled", "a", "c", { enabled: false }),
      ],
    };

    const projected = projectNamedGraphs(
      graph,
      {
        ...framed({ graphId: "g", memberIds: ["a", "b", "held"] }),
        a: results("Raw"),
        b: results("Final"),
      },
      new Set(["missing"]),
    );

    expect(projected.summaries.size).toBe(1);
    expect(projected.summaries.get("g")).toMatchObject({
      steps: 2,
      result: "Final · 3",
    });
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
      { ...framed({ graphId: "g", memberIds: ["in"] }), in: surface },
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

    const projected = projectNamedGraphs(
      graph,
      framed({ graphId: "a", memberIds: [] }, { graphId: "b", memberIds: [] }),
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
