import { describe, expect, it } from "vitest";

import type {
  ArtifactOutputValue,
  ArtifactRef,
  ArtifactRefSequence,
} from "@/lib/api";

import {
  alignMapped,
  failedSources,
  mappedInputList,
  reviewPairing,
  type ArtifactKind,
  type PairingEdge,
  type PairingNode,
  type PairingOrigin,
} from "./review-pairing";

function ref(id: string, type = "image.raster"): ArtifactRef {
  return { artifact_id: id, artifact_type: type, schema_version: 1 };
}

function list(
  ids: readonly string[],
  type: string,
  extra: Partial<ArtifactRefSequence> = {},
): ArtifactRefSequence {
  return {
    artifact_type: type,
    schema_version: 1,
    index_key: "order_index",
    ordered: true,
    item_refs: ids.map((id) => ref(id, type)),
    ...extra,
  };
}

const PREVIEW: Record<string, string> = {
  "image.raster": "image",
  "file.pdf": "pdf",
  "scalar.text": "text",
  "table.rows": "table",
};
const previewKindOf = (kind: ArtifactKind) =>
  PREVIEW[kind.artifact_type] ?? null;

const NODES: PairingNode[] = [
  {
    id: "ocr",
    title: "Read document",
    outputTitles: { text: "Transcription" },
    inputTitles: { pages: "Pages" },
  },
  {
    id: "sum",
    title: "Summarise",
    outputTitles: { summary: "Summary" },
    inputTitles: { text: "Text" },
  },
  { id: "join", title: "Join", outputTitles: { rows: "Rows" } },
  { id: "pdf", title: "Extract text", outputTitles: { text: "Text" } },
];

function edge(
  source: string,
  sourcePort: string,
  target: string,
  targetPort: string,
  collectionMode: "direct" | "map" = "map",
): PairingEdge {
  return {
    source,
    sourcePort,
    target,
    targetPort,
    collectionMode,
    enabled: true,
  };
}

function origin(
  id: string,
  toNode: string,
  toPort: string,
  value: ArtifactOutputValue,
  collectionMode: "direct" | "map" = "map",
): PairingOrigin {
  return { id, toNode, toPort, collectionMode, value };
}

const SCANS = list(["s1", "s2", "s3"], "image.raster", {
  sequence_id: "scans",
});

describe("reviewPairing", () => {
  it("pairs a map chain through source_item_ids and defaults to the scans", () => {
    const ocrText = list(["t1", "t2", "t3"], "scalar.text", {
      sequence_id: "ocr-out",
      metadata: { source_item_ids: ["s1", "s2", "s3"] },
    });
    const summary = list(["u1", "u2", "u3"], "scalar.text", {
      metadata: { source_item_ids: ["t3", "t1", "t2"] },
    });
    const pairing = reviewPairing({
      nodeId: "sum",
      port: "summary",
      output: summary,
      nodes: NODES,
      edges: [edge("ocr", "text", "sum", "text")],
      origins: [origin("o1", "ocr", "pages", SCANS)],
      storedOutput: (node, port) =>
        node === "ocr" && port === "text" ? ocrText : null,
      previewKindOf,
    });
    expect(pairing.kind).toBe("map");
    expect(pairing.levels.map((level) => level.key)).toEqual([
      "ocr:text",
      "origin:o1",
    ]);
    expect(pairing.levels[0]?.title).toBe("Read document › Transcription");
    expect(pairing.levels[1]?.refs.map((r) => r?.artifact_id)).toEqual([
      "s3",
      "s1",
      "s2",
    ]);
    expect(pairing.defaultLevel).toBe("origin:o1");
    expect(pairing.unit).toBe("page");
  });

  it("pairs by position when the output names the mapped list as its source sequence", () => {
    const text = list(["t1", "t2", "t3"], "scalar.text", {
      metadata: { source_sequence_id: "scans" },
    });
    const pairing = reviewPairing({
      nodeId: "ocr",
      port: "text",
      output: text,
      nodes: NODES,
      edges: [],
      origins: [origin("o1", "ocr", "pages", SCANS)],
      storedOutput: () => null,
      previewKindOf,
    });
    expect(pairing.kind).toBe("map");
    expect(pairing.levels[0]?.refs.map((r) => r?.artifact_id)).toEqual([
      "s1",
      "s2",
      "s3",
    ]);
    expect(pairing.levels[0]?.title).toBe("Pages");
  });

  it("claims nothing when a mapped output names neither ids nor the list", () => {
    const text = list(["t1", "t2", "t3"], "scalar.text", {
      metadata: { source_sequence_id: "another-list" },
    });
    const pairing = reviewPairing({
      nodeId: "ocr",
      port: "text",
      output: text,
      nodes: NODES,
      edges: [],
      origins: [origin("o1", "ocr", "pages", SCANS)],
      storedOutput: () => null,
      previewKindOf,
    });
    expect(pairing.kind).toBe("none");
    expect(pairing.defaultLevel).toBeNull();
    // Still offered in Source ▾, paged alongside by position.
    expect(pairing.levels[0]).toMatchObject({
      key: "origin:o1",
      aligned: false,
    });
  });

  it("pairs a ONCE step's one output with its one input", () => {
    const pairing = reviewPairing({
      nodeId: "pdf",
      port: "text",
      output: ref("t", "scalar.text"),
      nodes: NODES,
      edges: [],
      origins: [origin("o2", "pdf", "file", ref("doc", "file.pdf"), "direct")],
      storedOutput: () => null,
      previewKindOf,
    });
    expect(pairing.kind).toBe("once");
    expect(pairing.isList).toBe(false);
    expect(pairing.defaultLevel).toBe("origin:o2");
    // A multi-page PDF pages on its own; the unit is pages.
    expect(pairing.unit).toBe("page");
  });

  it("walks through a ONCE text step to the PDF it read", () => {
    const pairing = reviewPairing({
      nodeId: "sum",
      port: "summary",
      output: ref("u", "scalar.text"),
      nodes: NODES,
      edges: [edge("pdf", "text", "sum", "text", "direct")],
      origins: [origin("o2", "pdf", "file", ref("doc", "file.pdf"), "direct")],
      storedOutput: (node) => (node === "pdf" ? ref("t", "scalar.text") : null),
      previewKindOf,
    });
    expect(pairing.levels.map((level) => level.key)).toEqual([
      "pdf:text",
      "origin:o2",
    ]);
    expect(pairing.defaultLevel).toBe("origin:o2");
  });

  it("says a join has no matching source", () => {
    const rows = list(["r1", "r2"], "table.rows");
    const pairing = reviewPairing({
      nodeId: "join",
      port: "rows",
      output: rows,
      nodes: NODES,
      edges: [],
      origins: [
        origin("a", "join", "left", SCANS),
        origin("b", "join", "right", SCANS),
      ],
      storedOutput: () => null,
      previewKindOf,
    });
    expect(pairing.kind).toBe("none");
    expect(pairing.defaultLevel).toBeNull();
    expect(pairing.unit).toBe("item");
  });
});

describe("alignMapped", () => {
  it("hands out a file listed twice in order", () => {
    const input = list(["a", "b", "a"], "image.raster");
    const output = list(["x", "y", "z"], "scalar.text", {
      metadata: { source_item_ids: ["a", "b", "a"] },
    });
    expect(alignMapped(output, input)).toEqual([0, 1, 2]);
  });
});

describe("failedSources", () => {
  it("names the failed pages of the mapped list with their reasons", () => {
    expect(
      failedSources(
        {
          items: [
            { index: 1, code: "x", message: "Timed out" },
            { index: 9, message: "Gone" },
          ],
        },
        SCANS,
      ),
    ).toEqual([
      { index: 1, ref: ref("s2"), reason: "Timed out" },
      { index: 9, ref: null, reason: "Gone" },
    ]);
  });
});

describe("mappedInputList", () => {
  it("reads the one list a step maps over", () => {
    expect(
      mappedInputList("ocr", {
        edges: [],
        origins: [origin("o1", "ocr", "pages", SCANS)],
        storedOutput: () => null,
      }),
    ).toBe(SCANS);
  });
});
