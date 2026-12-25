import { describe, expect, it } from "vitest";

import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import type { ContextualRouteChoice } from "../../authoring/node-catalog";
import type { NodeSpec } from "@/lib/api";

import { siblingAnswerFormatCommands } from "./siblingAnswerFormatCommands";

const MAKE_TABLE_SPEC = {
  inputs: [
    { name: "data", title: "Data" },
    { name: "json_schema", title: "Answer format" },
  ],
} as unknown as Pick<NodeSpec, "inputs">;

const EXTRACTION_SPEC = {
  inputs: [{ name: "data", title: "Data" }],
} as unknown as Pick<NodeSpec, "inputs">;

const DATA_PORT = { name: "data" } as ContextualRouteChoice["candidatePort"];
const OTHER_PORT = {
  name: "table",
} as ContextualRouteChoice["candidatePort"];

const EMPTY_DOCUMENT: AuthoredGraphDocument = {
  name: "g",
  nodes: [],
  edges: [],
  origins: [],
  graphs: [],
  cards: [],
  bindings: [],
  notes: [],
  views: [],
};

function documentWith(
  parts: Partial<Pick<AuthoredGraphDocument, "edges" | "origins">>,
): AuthoredGraphDocument {
  return { ...EMPTY_DOCUMENT, ...parts };
}

const EXTRACTION_EDGE = {
  id: "edge-format",
  from_node: "node-builder",
  from_port: "schema",
  to_node: "node-extract",
  to_port: "json_schema",
  to_plug: null,
  enabled: true,
  collection_mode: "map" as const,
  projection: { path: ["format"] },
  conversion_path: [{ id: "json.to-schema", version: 2 }],
};

const FORMAT_ORIGIN = {
  id: "origin-format",
  to_node: "node-extract",
  to_port: "json_schema",
  to_plug: null,
  collection_mode: "direct" as const,
  role: "constant" as const,
  conversion_path: [],
  value: {
    artifact_id: "artifact-1",
    artifact_type: "json.schema@1",
    schema_version: 1,
    content_hash: null,
  },
};

function run(input: {
  operatorId?: string;
  spec?: Pick<NodeSpec, "inputs">;
  candidatePort?: ContextualRouteChoice["candidatePort"];
  upstream?: boolean;
  sourceOperatorId?: string;
  sourcePortName?: string;
  document?: AuthoredGraphDocument;
}): GraphCommand[] {
  return siblingAnswerFormatCommands({
    operatorId: input.operatorId ?? "table.from_structured",
    spec: input.spec ?? MAKE_TABLE_SPEC,
    choice: { candidatePort: input.candidatePort ?? DATA_PORT },
    upstream: input.upstream ?? false,
    sourceNodeId: "node-extract",
    sourceOperatorId: input.sourceOperatorId ?? "extract.structured",
    sourcePortName: input.sourcePortName ?? "data",
    newNodeId: "node-new",
    document: input.document ?? EMPTY_DOCUMENT,
  });
}

describe("siblingAnswerFormatCommands", () => {
  it("copies the extraction's format edge onto the new Make table", () => {
    const commands = run({
      document: documentWith({ edges: [EXTRACTION_EDGE] }),
    });
    expect(commands).toHaveLength(1);
    const command = commands[0];
    expect(command?.kind).toBe("add_edge");
    if (command?.kind !== "add_edge") return;
    expect(command.edge).toMatchObject({
      from_node: "node-builder",
      from_port: "schema",
      to_node: "node-new",
      to_port: "json_schema",
      to_plug: null,
      enabled: true,
      collection_mode: "map",
      projection: { path: ["format"] },
      conversion_path: [{ id: "json.to-schema", version: 2 }],
    });
    expect(command.edge.id).toMatch(/^edge-/);
    expect(command.edge.id).not.toBe(EXTRACTION_EDGE.id);
  });

  it("copies a format origin by value under a fresh id", () => {
    const commands = run({
      document: documentWith({
        origins: [{ ...FORMAT_ORIGIN, role: "constant" }],
      }),
    });
    expect(commands).toHaveLength(1);
    const command = commands[0];
    expect(command?.kind).toBe("add_origin");
    if (command?.kind !== "add_origin") return;
    expect(command.origin).toMatchObject({
      to_node: "node-new",
      to_port: "json_schema",
      to_plug: null,
      collection_mode: "direct",
      value: FORMAT_ORIGIN.value,
    });
    expect(command.origin.id).toMatch(/^origin-/);
    expect(command.origin.id).not.toBe(FORMAT_ORIGIN.id);
  });

  it("prefers the wired format over a dropped one", () => {
    const commands = run({
      document: documentWith({
        edges: [EXTRACTION_EDGE],
        origins: [{ ...FORMAT_ORIGIN, role: "constant" }],
      }),
    });
    expect(commands[0]?.kind).toBe("add_edge");
  });

  it("skips a disabled format edge", () => {
    const commands = run({
      document: documentWith({
        edges: [{ ...EXTRACTION_EDGE, enabled: false }],
      }),
    });
    expect(commands).toEqual([]);
  });

  it("adds nothing when the extraction has no format yet", () => {
    expect(run({})).toEqual([]);
  });

  it("answers only a downstream Make table data drop from Extract structured data", () => {
    const document = documentWith({ edges: [EXTRACTION_EDGE] });
    expect(run({ document, upstream: true })).toEqual([]);
    expect(run({ document, operatorId: "extract.from_table" })).toEqual([]);
    expect(run({ document, candidatePort: OTHER_PORT })).toEqual([]);
    // An unrelated producer with its own json_schema input or another output never copies it.
    expect(run({ document, sourceOperatorId: "plugin.custom_json" })).toEqual(
      [],
    );
    expect(run({ document, sourcePortName: "summary" })).toEqual([]);
    // An operator without a json_schema input never gets a stray wire.
    expect(run({ document, spec: EXTRACTION_SPEC })).toEqual([]);
  });
});
