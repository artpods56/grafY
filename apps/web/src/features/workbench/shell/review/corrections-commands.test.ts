import { describe, expect, it } from "vitest";

import type {
  SavedGraphEdge,
  SavedGraphNode,
  SavedGraphOrigin,
} from "@/lib/api";

import {
  CORRECTED_PORT,
  LIST_CORRECTIONS_OPERATOR,
  correctedSourceOf,
  correctionCounts,
  findCorrectionsStep,
  itemCorrections,
  orphanSlots,
  planAddCorrectionsStep,
  planKeepCorrection,
  planRemoveCorrections,
  planSaveCorrection,
  planUseCorrected,
  rawPortReads,
  stepsFrom,
  type CorrectionsDocument,
} from "./corrections-commands";

function ref(id: string) {
  return { artifact_id: id, artifact_type: "scalar.text", schema_version: 1 };
}

function edge(
  id: string,
  from: string,
  fromPort: string,
  to: string,
  toPort: string,
): SavedGraphEdge {
  return {
    id,
    from_node: from,
    from_port: fromPort,
    to_node: to,
    to_port: toPort,
    to_plug: null,
    enabled: true,
    collection_mode: "direct",
    projection: null,
    conversion_path: [],
  };
}

const node = (
  id: string,
  operator: string,
  config: Record<string, unknown> = {},
) => ({ id, operator_id: operator, config });

const read = node("read", "ocr.read");
const tables = node("tables", "table.extract");

function withStep(
  entries: { source_id: string | null; based_on: string }[],
  refs: string[],
): CorrectionsDocument {
  const origin: SavedGraphOrigin = {
    id: "o1",
    to_node: "fix",
    to_port: CORRECTED_PORT,
    to_plug: null,
    value: {
      artifact_type: "scalar.text",
      schema_version: 1,
      item_refs: refs.map(ref),
      ordered: true,
      index_key: "order_index",
    },
    source_card_ids: null,
    collection_mode: "direct",
    conversion_path: [],
  } as SavedGraphOrigin;
  return {
    nodes: [read, node("fix", LIST_CORRECTIONS_OPERATOR, { entries }), tables],
    edges: [
      edge("e1", "read", "text", "fix", "items"),
      edge("e2", "fix", "items", "tables", "text"),
    ],
    origins: refs.length ? [origin] : [],
  };
}

let n = 0;
const nextId = () => `id-${(n += 1)}`;

describe("findCorrectionsStep and itemCorrections", () => {
  it("finds the step that reads the producer's port and its entries", () => {
    const doc = withStep([{ source_id: "s2", based_on: "r2" }], ["c2"]);
    const step = findCorrectionsStep(doc, "read", "text");
    expect(step).toMatchObject({ nodeId: "fix", isList: true });
    expect(step?.refs.map((r) => r.artifact_id)).toEqual(["c2"]);
    expect(findCorrectionsStep(doc, "read", "other")).toBeNull();
    expect(correctedSourceOf(doc, "read", "text")).toEqual({
      nodeId: "fix",
      port: "items",
    });
  });

  it("applies by source id, sticky across a new reading, and reports orphans", () => {
    const doc = withStep(
      [
        { source_id: "s2", based_on: "r2-old" },
        { source_id: "gone", based_on: "x" },
      ],
      ["c2", "cx"],
    );
    const step = findCorrectionsStep(doc, "read", "text");
    const items = [
      { sourceId: "s1", readingId: "r1" },
      { sourceId: "s2", readingId: "r2" },
    ];
    const found = itemCorrections(step, items);
    expect(found[0]).toBeNull();
    expect(found[1]).toMatchObject({ slot: 0, newReading: true });
    expect(orphanSlots(step, items)).toEqual([1]);
  });

  it("applies by the reading when the list carries no source ids", () => {
    const doc = withStep([{ source_id: null, based_on: "r1" }], ["c1"]);
    const step = findCorrectionsStep(doc, "read", "text");
    const found = itemCorrections(step, [
      { sourceId: null, readingId: "r1" },
      { sourceId: null, readingId: "r2" },
    ]);
    expect(found[0]).toMatchObject({ slot: 0, newReading: false });
    expect(found[1]).toBeNull();
  });
});

describe("planAddCorrectionsStep", () => {
  it("adds the step, wires it and re-points every reader of the port in one batch", () => {
    const doc: CorrectionsDocument = {
      nodes: [read, tables],
      edges: [edge("e1", "read", "text", "tables", "text")],
      origins: [],
    };
    const stepNode = {
      id: "fix",
      operator_id: LIST_CORRECTIONS_OPERATOR,
    } as SavedGraphNode;
    const commands = planAddCorrectionsStep({
      doc,
      producerId: "read",
      port: "text",
      isList: true,
      node: stepNode,
      ref: ref("c1"),
      entry: { source_id: "s1", based_on: "r1" },
      newEdgeId: nextId,
      newOriginId: () => "o-new",
    });
    expect(commands.map((command) => command.kind)).toEqual([
      "add_node",
      "remove_edges",
      "add_edge",
      "add_edge",
      "add_origin",
      "update_node_configuration",
    ]);
    expect(commands[2]).toMatchObject({
      edge: { from_node: "read", to_node: "fix", to_port: "items" },
    });
    expect(commands[3]).toMatchObject({
      edge: { from_node: "fix", from_port: "items", to_node: "tables" },
    });
    expect(commands[4]).toMatchObject({
      origin: {
        to_node: "fix",
        to_port: "corrected",
        source_card_ids: null,
        value: { item_refs: [ref("c1")] },
      },
    });
    expect(commands[5]).toMatchObject({
      field: "entries",
      value: [{ source_id: "s1", based_on: "r1" }],
    });
  });
});

describe("later saves", () => {
  const doc = withStep([{ source_id: "s1", based_on: "r1" }], ["c1"]);
  const step = findCorrectionsStep(doc, "read", "text")!;

  it("replaces an item's entry at its slot, or appends a new one", () => {
    const replaced = planSaveCorrection(
      step,
      0,
      ref("c1b"),
      { source_id: "s1", based_on: "r1" },
      nextId,
    );
    expect(replaced[0]).toMatchObject({
      kind: "update_origin",
      origin_id: "o1",
      update: { value: { item_refs: [ref("c1b")] } },
    });
    const appended = planSaveCorrection(
      step,
      null,
      ref("c2"),
      { source_id: "s2", based_on: "r2" },
      nextId,
    );
    expect(appended[1]).toMatchObject({
      value: [
        { source_id: "s1", based_on: "r1" },
        { source_id: "s2", based_on: "r2" },
      ],
    });
  });

  it("removes the last correction with its origin", () => {
    expect(planRemoveCorrections(step, [0], nextId)).toEqual([
      { kind: "remove_origins", origin_ids: ["o1"] },
      {
        kind: "update_node_configuration",
        node_id: "fix",
        field: "entries",
        value: [],
      },
    ]);
  });

  it("keeps a correction on a new reading by moving its based_on", () => {
    expect(planKeepCorrection(step, 0, "r1-new")).toEqual([
      {
        kind: "update_node_configuration",
        node_id: "fix",
        field: "entries",
        value: [{ source_id: "s1", based_on: "r1-new" }],
      },
    ]);
  });
});

describe("raw port guard", () => {
  it("finds a step that reads the raw port and re-points it in one batch", () => {
    const base = withStep([{ source_id: "s1", based_on: "r1" }], ["c1"]);
    const doc = {
      ...base,
      nodes: [...base.nodes, node("csv", "table.save_csv")],
      edges: [...base.edges, edge("e3", "read", "text", "csv", "text")],
    };
    const reads = rawPortReads(doc);
    expect(reads).toEqual([
      {
        edgeId: "e3",
        consumerId: "csv",
        producerId: "read",
        correctionsId: "fix",
      },
    ]);
    const commands = planUseCorrected(doc, reads[0]!, "e4");
    expect(commands).toEqual([
      { kind: "remove_edges", edge_ids: ["e3"] },
      {
        kind: "add_edge",
        edge: expect.objectContaining({
          id: "e4",
          from_node: "fix",
          from_port: "items",
          to_node: "csv",
        }),
      },
    ]);
    expect(correctionCounts(doc).get("read:text")).toEqual({
      count: 1,
      stepId: "fix",
    });
    expect(stepsFrom("fix", doc.edges).sort()).toEqual(["fix", "tables"]);
  });
});
