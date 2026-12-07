import { describe, expect, it } from "vitest";

import type { PreflightBlock } from "../../run/run-preflight";

import {
  engineHost,
  filterRows,
  spineLanes,
  stepChip,
  stepsModel,
  topologicalOrder,
  type StepsModelEdge,
  type StepsModelInput,
  type StepsModelNode,
  type StepsModelState,
} from "./steps-model";

function node(
  id: string,
  x: number,
  y: number,
  extra: Partial<StepsModelNode> = {},
): StepsModelNode {
  return {
    id,
    title: extra.title ?? id,
    operatorId: "op",
    kind: "step",
    position: { x, y },
    ...extra,
  };
}

const edge = (source: string, target: string): StepsModelEdge => ({
  source,
  target,
  enabled: true,
});

function state(
  value: StepsModelState["state"],
  extra: Partial<StepsModelState> = {},
): StepsModelState {
  return { state: value, lastResultFingerprint: "f".repeat(64), ...extra };
}

function input(extra: Partial<StepsModelInput>): StepsModelInput {
  return { nodes: [], edges: [], states: {}, keys: {}, blocked: [], ...extra };
}

describe("topologicalOrder", () => {
  it("orders by the pipes, then top to bottom, then left to right", () => {
    const nodes = [
      node("c", 0, 0),
      node("a", 100, 50),
      node("b", 0, 50),
      node("d", 0, 10),
    ];
    // c → a; b and d are free; ties by y then x.
    const order = topologicalOrder(nodes, [edge("c", "a")]);
    expect(order.map((n) => n.id)).toEqual(["c", "d", "b", "a"]);
  });

  it("keeps every node when the pipes form a cycle", () => {
    const nodes = [node("a", 0, 0), node("b", 0, 10)];
    const order = topologicalOrder(nodes, [edge("a", "b"), edge("b", "a")]);
    expect(order.map((n) => n.id)).toEqual(["a", "b"]);
  });
});

describe("spineLanes", () => {
  it("links adjacent rows on the main spine and breaks between independent branches", () => {
    const lanes = spineLanes(
      [{ id: "a" }, { id: "b" }, { id: "c" }],
      [edge("a", "b")],
    );
    expect(lanes).toEqual([
      {
        above: false,
        below: true,
        busIn: false,
        busOut: false,
        busThrough: false,
      },
      {
        above: true,
        below: false,
        busIn: false,
        busOut: false,
        busThrough: false,
      },
      {
        above: false,
        below: false,
        busIn: false,
        busOut: false,
        busThrough: false,
      },
    ]);
  });

  it("routes skip-edges through the bus lane and ignores disabled or unknown edges", () => {
    const lanes = spineLanes(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
      [
        edge("a", "b"),
        edge("a", "d"),
        { source: "b", target: "c", enabled: false },
        edge("engine-1", "a"),
      ],
    );
    expect(lanes).toEqual([
      {
        above: false,
        below: true,
        busIn: false,
        busOut: true,
        busThrough: false,
      },
      {
        above: true,
        below: false,
        busIn: false,
        busOut: false,
        busThrough: true,
      },
      {
        above: false,
        below: false,
        busIn: false,
        busOut: false,
        busThrough: true,
      },
      {
        above: false,
        below: false,
        busIn: true,
        busOut: false,
        busThrough: false,
      },
    ]);
  });
});

describe("stepChip", () => {
  it("reads the instance state as the card pill does", () => {
    expect(stepChip(state("fresh"), true)).toBe("upToDate");
    expect(stepChip(state("stale"), true)).toBe("outOfDate");
    expect(
      stepChip(state("stale", { lastResultFingerprint: null }), true),
    ).toBe("notRun");
    expect(stepChip(state("queued"), true)).toBe("waiting");
    expect(stepChip(state("running"), true)).toBe("working");
    expect(stepChip(state("failed"), true)).toBe("failed");
    expect(stepChip(undefined, true)).toBe("notRun");
    expect(stepChip(undefined, false)).toBe("loading");
  });
});

describe("stepsModel", () => {
  const engine = node("ocr", -200, 0, {
    title: "Mistral OCR",
    kind: "engine",
    host: "api.mistral.ai",
  });
  const read = node("read", 0, 0, { title: "Read document" });
  const tables = node("tables", 200, 0, { title: "Extract tables" });

  it("folds engines into their consumer's sub-line and counts the steps", () => {
    const model = stepsModel(
      input({
        nodes: [engine, read, tables],
        edges: [edge("ocr", "read"), edge("read", "tables")],
        states: { read: state("fresh"), tables: state("stale") },
        keys: { ocr: { kind: "configured" } },
      }),
    );
    expect(model.rows.map((row) => row.id)).toEqual(["read", "tables"]);
    expect(model.rows[0]?.engines[0]?.text).toBe(
      "Mistral OCR · key ✓ · api.mistral.ai",
    );
    expect(model.summary).toBe("2 steps · 1 out of date");
  });

  it("lists a missing key before a run with its fix", () => {
    const blocked: PreflightBlock[] = [
      {
        nodeId: "read",
        kind: "missing_key",
        sentence: "Mistral OCR needs an API key.",
        fix: "step.addKey",
        engineNodeId: "ocr",
        secretName: "api_key",
      },
    ];
    const model = stepsModel(
      input({
        nodes: [engine, read],
        edges: [edge("ocr", "read")],
        states: { read: state("stale", { lastResultFingerprint: null }) },
        keys: { ocr: { kind: "missing", secretName: "api_key" } },
        blocked,
      }),
    );
    expect(model.attention).toEqual([
      expect.objectContaining({
        nodeId: "read",
        action: "step.addKey",
        actionLabel: "Add key",
        engineNodeId: "ocr",
      }),
    ]);
    expect(model.rows[0]?.engines[0]?.text).toBe(
      "Mistral OCR · no key · api.mistral.ai",
    );
    expect(model.rows[0]?.engineMissingKey).toBe("ocr");
  });

  it("words a failed step from its code, with Remove from the list on items_failed", () => {
    const model = stepsModel(
      input({
        nodes: [engine, read],
        edges: [edge("ocr", "read")],
        states: {
          read: state("failed", {
            errorCode: "items_failed",
            errorDetail: { count: 2, total: 200, attempted: 200, first: 56 },
          }),
        },
        canRemoveItem: (nodeId, index) => nodeId === "read" && index === 56,
      }),
    );
    const [item] = model.attention;
    expect(item?.sentence).toContain(
      "Read document couldn't read 2 of 200 pages",
    );
    expect(item?.action).toBe("run.retryFailed");
    expect(item?.note).toBe("198 pages are done and won't be read again.");
    expect(item?.removeItemIndex).toBe(56);
    expect(model.rows[0]?.progress).toBe("198 of 200 pages · 2 failed");
    expect(model.rows[0]?.itemsFailed).toBe(true);
    expect(model.summary).toBe("1 step · 1 failed");
  });

  it("names the missing key on a failed step (09's sentence)", () => {
    const model = stepsModel(
      input({
        nodes: [engine, read],
        edges: [edge("ocr", "read")],
        states: {
          read: state("failed", {
            errorCode: "missing_key",
            errorDetail: { node_id: "ocr", secret_name: "api_key" },
          }),
        },
      }),
    );
    expect(model.attention[0]?.sentence).toBe(
      "Read document couldn't start: Mistral OCR needs an API key.",
    );
    expect(model.attention[0]?.action).toBe("step.addKey");
    expect(model.attention[0]?.engineNodeId).toBe("ocr");
  });

  it("never lists an interrupted Run as a step's failure", () => {
    const model = stepsModel(
      input({
        nodes: [read],
        states: { read: state("failed", { errorCode: "interrupted" }) },
      }),
    );
    expect(model.attention).toEqual([]);
  });

  it("counts a working mapped step's pages", () => {
    const model = stepsModel(
      input({
        nodes: [read],
        states: { read: state("running") },
        itemsOf: () => ({ done: 57, total: 200 }),
      }),
    );
    expect(model.rows[0]?.progress).toBe("57 of 200 pages");
  });

  it("filters to the rows that need attention or are out of date", () => {
    const model = stepsModel(
      input({
        nodes: [read, tables],
        states: {
          read: state("failed", { errorCode: "internal" }),
          tables: state("stale"),
        },
      }),
    );
    expect(filterRows(model.rows, "attention").map((r) => r.id)).toEqual([
      "read",
    ]);
    expect(filterRows(model.rows, "outOfDate").map((r) => r.id)).toEqual([
      "tables",
    ]);
  });
});

describe("engineHost", () => {
  it("reads the host from a base URL setting", () => {
    expect(engineHost({ base_url: "https://api.mistral.ai/v1" })).toBe(
      "api.mistral.ai",
    );
    expect(engineHost({ model: "x" })).toBeNull();
    expect(engineHost(null)).toBeNull();
  });
});

describe("stepsModel raw-port line", () => {
  it("flags a step reading a corrected output without its corrections", () => {
    const model = stepsModel(
      input({
        nodes: [
          node("read", 0, 0, { title: "Read document" }),
          node("fix", 100, 0, { title: "Corrections" }),
          node("csv", 200, 0, { title: "Save as CSV" }),
        ],
        edges: [edge("read", "fix"), edge("read", "csv")],
        states: {
          read: state("fresh"),
          fix: state("fresh"),
          csv: state("fresh"),
        },
        rawPortReads: [{ edgeId: "e3", consumerId: "csv", producerId: "read" }],
      }),
    );
    const line = model.attention.find((item) => item.nodeId === "csv");
    expect(line).toMatchObject({
      sentence:
        "Save as CSV reads Read document's text without your corrections.",
      action: "steps.useCorrected",
      actionLabel: "Use corrected text",
      edgeId: "e3",
    });
    expect(model.rows.find((row) => row.id === "csv")?.attention).toBe(true);
  });
});
