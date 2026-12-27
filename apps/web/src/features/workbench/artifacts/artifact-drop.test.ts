import { cardArtifactRefs } from "./artifact-card";
import { changeOriginCardReferences } from "./origin-card-commands";
// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import type { ArtifactConversionSpec, Port, CanvasOrigin } from "@/lib/api";
import { artifactPortFixture } from "../test-fixtures";
import type { WorkflowEdge } from "../authoring/types";
import {
  ARTIFACT_GROUPS_DATA_TYPE,
  artifactDropCommands,
  artifactDropTargetFromRow,
  isArtifactDrop,
  readArtifactDrop,
  readArtifactDropGroups,
  originCollectionModes,
  pythonOriginInput,
  resolveArtifactDrop,
  writeArtifactDropGroups,
  writeArtifactDrop,
  type ArtifactDropGraphState,
  type ArtifactDropTarget,
} from "./artifact-drop";

type DropValue = CanvasOrigin["value"];
type ArtifactRef = Extract<DropValue, { artifact_id: string }>;
type ArtifactRefSequence = Extract<
  DropValue,
  { item_refs: readonly unknown[] }
>;

const TARGET: ArtifactDropTarget = {
  nodeId: "node-a",
  portName: "input",
  plugId: null,
};

function ref(id: string): ArtifactRef {
  return {
    artifact_id: `artifact-${id}`,
    artifact_type: id,
    schema_version: 1,
  };
}

/** One table artifact reference, distinguished by artifact id. */
function item(artifactId: string): ArtifactRef {
  return { artifact_id: artifactId, artifact_type: "table", schema_version: 1 };
}

function sequence(...artifactIds: string[]): ArtifactRefSequence {
  return {
    artifact_type: "table",
    schema_version: 1,
    item_refs: artifactIds.map((artifactId) => item(artifactId)),
    ordered: true,
    index_key: "order_index",
    sequence_id: "sequence-1",
  };
}

function port(overrides: Partial<Port> = {}): Port {
  return artifactPortFixture({
    name: "input",
    title: null,
    direction: "input",
    artifact_type: { id: "table", schema_version: 1 },
    also_accepts: [],
    ...overrides,
  });
}

function conversion(
  id: string,
  source: string,
  target: string,
): ArtifactConversionSpec {
  return {
    key: { id, version: 1 },
    source_artifact_type: { id: source, schema_version: 1 },
    target_artifact_type: { id: target, schema_version: 1 },
    title: id,
  };
}

function origin(overrides: Partial<CanvasOrigin> = {}): CanvasOrigin {
  return {
    id: "origin-1",
    to_node: "node-a",
    to_port: "input",
    to_plug: null,
    role: "constant",
    value: ref("table"),
    collection_mode: "direct",
    conversion_path: [],
    ...overrides,
  };
}

function edge(overrides: Partial<WorkflowEdge> = {}): WorkflowEdge {
  return {
    id: "edge-1",
    source: "node-b",
    sourcePort: "output",
    target: "node-a",
    targetPort: "input",
    targetPlug: null,
    data: { enabled: true, collectionMode: "direct" },
    ...overrides,
  };
}

function state(
  overrides: Partial<ArtifactDropGraphState> = {},
): ArtifactDropGraphState {
  return {
    edges: [],
    origins: [],
    conversions: [],
    ...overrides,
  };
}

describe("artifact drop payload", () => {
  function dataTransferStub(): DataTransfer {
    const store = new Map<string, string>();
    return {
      get types() {
        return [...store.keys()];
      },
      effectAllowed: "none",
      dropEffect: "none",
      setData: (type: string, value: string) => {
        store.set(type, value);
      },
      getData: (type: string) => store.get(type) ?? "",
    } as unknown as DataTransfer;
  }

  it("round-trips a single artifact reference", () => {
    const dataTransfer = dataTransferStub();
    writeArtifactDrop(dataTransfer, ref("table"));

    expect(isArtifactDrop(dataTransfer)).toBe(true);
    expect(readArtifactDrop(dataTransfer)).toEqual({
      value: ref("table"),
      shape: "one",
    });
  });

  it("round-trips a sequence as the many shape", () => {
    const dataTransfer = dataTransferStub();
    writeArtifactDrop(dataTransfer, sequence("a", "b"));

    expect(readArtifactDrop(dataTransfer)).toEqual({
      value: sequence("a", "b"),
      shape: "many",
    });
  });

  it("ignores a drag that carries no Grafy artifact", () => {
    expect(readArtifactDrop(dataTransferStub())).toBeNull();
  });
});

describe("artifact drop target identity", () => {
  it("reads a plain input port row from its own element", () => {
    const row = document.createElement("div");
    row.dataset.inputNodeId = "node-a";
    row.dataset.inputPortName = "input";

    expect(artifactDropTargetFromRow(row)).toEqual({
      nodeId: "node-a",
      portName: "input",
      plugId: null,
    });
  });

  it("reads the plug a row currently publishes, not a stale handle", () => {
    const row = document.createElement("div");
    row.dataset.inputNodeId = "node-a";
    row.dataset.inputPlugId = "plug-2";
    row.dataset.inputPlugPort = "input";
    row.dataset.handleid = "input::table::1::one::input::plug-1";

    expect(artifactDropTargetFromRow(row)).toEqual({
      nodeId: "node-a",
      portName: "input",
      plugId: "plug-2",
    });
  });

  it("refuses a row that names no node", () => {
    const row = document.createElement("div");
    row.dataset.inputPortName = "input";

    expect(artifactDropTargetFromRow(row)).toBeNull();
  });
});

describe("artifact drop acceptance", () => {
  it("accepts an exact accepted type", () => {
    expect(
      resolveArtifactDrop(
        { value: ref("table"), shape: "one" },
        port(),
        {},
        [],
      ),
    ).toEqual({ conversionPath: [], collectionMode: "direct" });
  });

  it("accepts another type in the port's declared accepted set", () => {
    const target = port({
      also_accepts: [{ id: "csv", schema_version: 1 }],
    });

    expect(
      resolveArtifactDrop({ value: ref("csv"), shape: "one" }, target, {}, []),
    ).toEqual({ conversionPath: [], collectionMode: "direct" });
  });

  it("prefers the exact accepted type over a declared conversion", () => {
    const target = port({ also_accepts: [{ id: "csv", schema_version: 1 }] });

    expect(
      resolveArtifactDrop({ value: ref("table"), shape: "one" }, target, {}, [
        conversion("to-csv", "table", "csv"),
      ]),
    ).toEqual({ conversionPath: [], collectionMode: "direct" });
  });

  it("auto-selects one unique shortest declared conversion", () => {
    const conversions = [
      conversion("to-table", "csv", "table"),
      conversion("unrelated", "image", "table"),
    ];

    expect(
      resolveArtifactDrop(
        { value: ref("csv"), shape: "one" },
        port(),
        {},
        conversions,
      ),
    ).toEqual({
      conversionPath: [{ id: "to-table", version: 1 }],
      collectionMode: "direct",
    });
  });

  it("refuses two equally short conversions instead of choosing one", () => {
    const conversions = [
      conversion("a", "csv", "table"),
      conversion("b", "csv", "table"),
    ];

    expect(
      resolveArtifactDrop(
        { value: ref("csv"), shape: "one" },
        port(),
        {},
        conversions,
      ),
    ).toBeNull();
  });

  it("accepts a markdown card on a text input with the markdown_to_text conversion", () => {
    expect(
      resolveArtifactDrop(
        { value: ref("text.markdown"), shape: "one" },
        port({ artifact_type: { id: "scalar.text", schema_version: 1 } }),
        {},
        [
          conversion(
            "builtin.text.markdown_to_text",
            "text.markdown",
            "scalar.text",
          ),
        ],
      ),
    ).toEqual({
      conversionPath: [{ id: "builtin.text.markdown_to_text", version: 1 }],
      collectionMode: "direct",
    });
  });

  it("refuses when only a projection could reach the port", () => {
    // A projection is a titled choice among several nested fields, and a drop
    // is a single gesture, so the resolver never sees projections at all.
    expect(
      resolveArtifactDrop(
        { value: ref("customer.record"), shape: "one" },
        port({ artifact_type: { id: "scalar.text", schema_version: 1 } }),
        {},
        [],
      ),
    ).toBeNull();
  });

  it("maps a sequence over an input that takes one item", () => {
    expect(
      resolveArtifactDrop(
        { value: sequence("a"), shape: "many" },
        port({ accepted_shapes: ["one"] }),
        {},
        [],
      ),
    ).toEqual({ conversionPath: [], collectionMode: "map" });
  });

  it("refuses a sequence that would map a step without artifact outputs", () => {
    const payload = { value: sequence("a"), shape: "many" as const };

    const resolution = resolveArtifactDrop(
      payload,
      port({ accepted_shapes: ["one"] }),
      {},
      [],
      { outputs: [] },
    );

    expect(resolution).toBeNull();
  });

  it("refuses a sequence on a variadic input that takes one item", () => {
    expect(
      resolveArtifactDrop(
        { value: sequence("a"), shape: "many" },
        port({ accepted_shapes: ["one"], variadic: true }),
        {},
        [],
      ),
    ).toBeNull();
  });

  it("offers whole or mapped transport for a sequence on a sequence input", () => {
    expect(
      originCollectionModes(
        port({ shape: "many", accepted_shapes: ["many"] }),
        "many",
      ),
    ).toEqual(["direct", "map"]);
    expect(
      originCollectionModes(port({ accepted_shapes: ["one"] }), "one"),
    ).toEqual(["direct"]);
  });

  it("resolves a bound generic port from its artifact type binding", () => {
    const generic = port({
      artifact_type: null,
      artifact_type_variable: "Artifact::T",
    });

    expect(
      resolveArtifactDrop(
        { value: ref("table"), shape: "one" },
        generic,
        {
          "Artifact::T": { id: "table", schema_version: 1 },
        },
        [],
      ),
    ).toEqual({ conversionPath: [], collectionMode: "direct" });
  });
});

describe("artifact drop commands", () => {
  it("records the canvas copy that was connected", () => {
    const commands = artifactDropCommands(
      { value: ref("table"), shape: "one" },
      TARGET,
      port(),
      {},
      state(),
      "copy-b",
    );
    expect(commands?.[0]).toMatchObject({
      kind: "add_origin",
      origin: { source_card_ids: ["copy-b"] },
    });
  });

  it("writes one origin through the collaboration vocabulary", () => {
    const commands = artifactDropCommands(
      { value: ref("table"), shape: "one" },
      TARGET,
      port(),
      {},
      state(),
    );

    expect(commands).toHaveLength(1);
    expect(commands?.[0]).toMatchObject({
      kind: "add_origin",
      origin: {
        to_node: "node-a",
        to_port: "input",
        to_plug: null,
        value: ref("table"),
        collection_mode: "direct",
        conversion_path: [],
      },
    });
  });

  it("records the selected conversion path on the origin", () => {
    const commands = artifactDropCommands(
      { value: ref("csv"), shape: "one" },
      TARGET,
      port(),
      {},
      state({ conversions: [conversion("to-table", "csv", "table")] }),
    );

    expect(commands?.[0]).toMatchObject({
      kind: "add_origin",
      origin: { conversion_path: [{ id: "to-table", version: 1 }] },
    });
  });

  it("removes an enabled edge on the same slot before placing the origin", () => {
    const commands = artifactDropCommands(
      { value: ref("table"), shape: "one" },
      TARGET,
      port(),
      {},
      state({ edges: [edge()] }),
    );

    expect(commands?.map((command) => command.kind)).toEqual([
      "remove_edges",
      "add_origin",
    ]);
    expect(commands?.[0]).toEqual({
      kind: "remove_edges",
      edge_ids: ["edge-1"],
    });
  });

  it("leaves a disabled edge beside the origin", () => {
    const commands = artifactDropCommands(
      { value: ref("table"), shape: "one" },
      TARGET,
      port(),
      {},
      state({
        edges: [edge({ data: { enabled: false, collectionMode: "direct" } })],
      }),
    );

    expect(commands?.map((command) => command.kind)).toEqual(["add_origin"]);
  });

  it("leaves an edge on another slot of the same node alone", () => {
    const commands = artifactDropCommands(
      { value: ref("table"), shape: "one" },
      TARGET,
      port(),
      {},
      state({
        edges: [
          edge({
            targetPort: "other",
          }),
        ],
      }),
    );

    expect(commands?.map((command) => command.kind)).toEqual(["add_origin"]);
  });

  it("targets the plug row when the input takes instance plugs", () => {
    const target: ArtifactDropTarget = {
      nodeId: "node-a",
      portName: "items",
      plugId: "plug-2",
    };
    const commands = artifactDropCommands(
      { value: ref("table"), shape: "one" },
      target,
      port({
        name: "items",
        instance_plugs: true,
        shape: "many",
        accepted_shapes: ["one", "many"],
      }),
      {},
      state({
        edges: [
          edge({
            targetPort: "items",
            targetPlug: "plug-2",
          }),
        ],
      }),
    );

    expect(commands?.map((command) => command.kind)).toEqual([
      "remove_edges",
      "add_origin",
    ]);
    expect(commands?.[1]).toMatchObject({
      kind: "add_origin",
      origin: { to_plug: "plug-2", to_port: "items" },
    });
  });

  it("replaces the origin already on the slot instead of adding a second", () => {
    const commands = artifactDropCommands(
      { value: ref("csv"), shape: "one" },
      TARGET,
      port({ also_accepts: [{ id: "csv", schema_version: 1 }] }),
      {},
      state({ origins: [origin()] }),
    );

    expect(commands).toEqual([
      {
        kind: "update_origin",
        origin_id: "origin-1",
        update: {
          value: ref("csv"),
          source_card_ids: [null],
          collection_mode: "direct",
          conversion_path: [],
        },
      },
    ]);
  });

  it("maps a dropped sequence over an input that takes one item", () => {
    const commands = artifactDropCommands(
      { value: sequence("a", "b"), shape: "many" },
      TARGET,
      port(),
      {},
      state(),
    );

    expect(commands).toEqual([
      {
        kind: "add_origin",
        origin: expect.objectContaining({
          to_node: "node-a",
          to_port: "input",
          value: sequence("a", "b"),
          collection_mode: "map",
        }) as unknown,
      },
    ]);
  });

  it("keeps a mapped sequence input mapped when its sequence is replaced", () => {
    const sequencePort = port({ shape: "many", accepted_shapes: ["many"] });
    const commands = artifactDropCommands(
      { value: sequence("c"), shape: "many" },
      TARGET,
      sequencePort,
      {},
      state({
        origins: [
          origin({ value: sequence("a", "b"), collection_mode: "map" }),
        ],
      }),
    );

    expect(commands).toEqual([
      {
        kind: "update_origin",
        origin_id: "origin-1",
        update: {
          value: sequence("c"),
          source_card_ids: [null],
          collection_mode: "map",
          conversion_path: [],
        },
      },
    ]);
  });

  it("refuses a type the port does not accept without touching the graph", () => {
    const commands = artifactDropCommands(
      { value: ref("image"), shape: "one" },
      TARGET,
      port(),
      {},
      state({ edges: [edge()], origins: [origin()] }),
    );

    expect(commands).toBeNull();
  });

  it("refuses an ambiguous conversion without touching the graph", () => {
    const commands = artifactDropCommands(
      { value: ref("csv"), shape: "one" },
      TARGET,
      port(),
      {},
      state({
        edges: [edge()],
        origins: [origin()],
        conversions: [
          conversion("a", "csv", "table"),
          conversion("b", "csv", "table"),
        ],
      }),
    );

    expect(commands).toBeNull();
  });
});

describe("artifact drop collection on a many input", () => {
  const manyPort = port({
    shape: "many",
    accepted_shapes: ["one", "many"],
  });

  it("keeps identical copies on one many-input independent when edited or removed", () => {
    const first = artifactDropCommands(
      { value: item("same"), shape: "one" },
      TARGET,
      manyPort,
      {},
      state(),
      "A",
    )?.[0];
    expect(first?.kind).toBe("add_origin");
    if (first?.kind !== "add_origin") throw new Error("Expected first origin");
    const second = artifactDropCommands(
      { value: item("same"), shape: "one" },
      TARGET,
      manyPort,
      {},
      state({ origins: [first.origin] }),
      "B",
    )?.[0];
    expect(second?.kind).toBe("update_origin");
    if (second?.kind !== "update_origin") throw new Error("Expected append");
    const combined = { ...first.origin, ...second.update };
    expect(combined.source_card_ids).toEqual(["A", "B"]);
    expect(
      cardArtifactRefs(combined.value).map((ref) => ref.artifact_id),
    ).toEqual(["same", "same"]);
    expect(changeOriginCardReferences(combined, new Set(["A"]))).toEqual([
      {
        kind: "update_origin",
        origin_id: combined.id,
        update: {
          value: { ...combined.value, item_refs: [item("same")] },
          source_card_ids: ["B"],
        },
      },
    ]);
    const edited = changeOriginCardReferences(
      combined,
      new Set(["A"]),
      item("changed"),
    )[0];
    expect(edited).toMatchObject({
      kind: "update_origin",
      update: {
        value: { item_refs: [item("changed"), item("same")] },
        source_card_ids: ["A", "B"],
      },
    });
    expect(changeOriginCardReferences(combined, new Set(["A", "B"]))).toEqual([
      { kind: "remove_origins", origin_ids: [combined.id] },
    ]);
  });

  it("preserves card owners when a cardless Library item is appended", () => {
    const prior = origin({ value: item("same"), source_card_ids: ["A"] });
    const command = artifactDropCommands(
      { value: item("same"), shape: "one" },
      TARGET,
      manyPort,
      {},
      state({ origins: [prior] }),
    )?.[0];
    if (command?.kind !== "update_origin") throw new Error("Expected append");
    const combined = { ...prior, ...command.update };
    expect(combined.source_card_ids).toEqual(["A", null]);
    expect(changeOriginCardReferences(combined, new Set(["B"]))).toEqual([]);
    expect(changeOriginCardReferences(combined, new Set(["A"]))).toMatchObject([
      {
        kind: "update_origin",
        update: {
          source_card_ids: [null],
          value: { item_refs: [item("same")] },
        },
      },
    ]);
  });

  it("keeps repeated wiring from one card idempotent", () => {
    const command = artifactDropCommands(
      { value: item("same"), shape: "one" },
      TARGET,
      manyPort,
      {},
      state({
        origins: [origin({ value: item("same"), source_card_ids: ["A"] })],
      }),
      "A",
    )?.[0];
    expect(command).toBeUndefined();
  });

  it("keeps a legacy append value-matched instead of hiding its old cards", () => {
    const command = artifactDropCommands(
      { value: item("new"), shape: "one" },
      TARGET,
      manyPort,
      {},
      state({ origins: [origin({ value: item("old") })] }),
      "B",
    )?.[0];
    expect(command).toMatchObject({
      kind: "update_origin",
      update: { source_card_ids: null },
    });
  });

  it("groups same-type drops into one ordered sequence", () => {
    const commands = artifactDropCommands(
      { value: item("artifact-second"), shape: "one" },
      TARGET,
      manyPort,
      {},
      state({ origins: [origin({ value: item("artifact-first") })] }),
    );

    const command = commands?.[0];
    expect(command?.kind).toBe("update_origin");
    if (command?.kind !== "update_origin") return;
    const value = command.update.value as ArtifactRefSequence;
    expect(value.item_refs.map((item) => item.artifact_id)).toEqual([
      "artifact-first",
      "artifact-second",
    ]);
    expect(value.artifact_type).toBe("table");
    expect(value.ordered).toBe(true);
    expect(value.index_key).toBe("order_index");
    expect(typeof value.sequence_id).toBe("string");
  });

  it("appends to the sequence already collected on the slot", () => {
    const commands = artifactDropCommands(
      { value: item("artifact-c"), shape: "one" },
      TARGET,
      manyPort,
      {},
      state({
        origins: [origin({ value: sequence("artifact-a", "artifact-b") })],
      }),
    );

    const command = commands?.[0];
    if (command?.kind !== "update_origin") throw new Error("expected update");
    const value = command.update.value as ArtifactRefSequence;
    expect(value.item_refs.map((item) => item.artifact_id)).toEqual([
      "artifact-a",
      "artifact-b",
      "artifact-c",
    ]);
    expect(value.sequence_id).toBe("sequence-1");
  });

  it("replaces across artifact types because one sequence holds one type", () => {
    const commands = artifactDropCommands(
      { value: ref("csv"), shape: "one" },
      TARGET,
      port({
        shape: "many",
        accepted_shapes: ["one", "many"],
        also_accepts: [{ id: "csv", schema_version: 1 }],
      }),
      {},
      state({ origins: [origin()] }),
    );

    const command = commands?.[0];
    if (command?.kind !== "update_origin") throw new Error("expected update");
    expect(command.update.value).toEqual(ref("csv"));
  });

  it("stores one artifact on a many-only port as a sequence of one", () => {
    const commands = artifactDropCommands(
      { value: item("artifact-only"), shape: "one" },
      TARGET,
      port({ shape: "many", accepted_shapes: ["many"] }),
      {},
      state(),
    );

    const command = commands?.[0];
    if (command?.kind !== "add_origin") throw new Error("expected add");
    const value = command.origin.value as ArtifactRefSequence;
    expect(value.item_refs.map((entry) => entry.artifact_id)).toEqual([
      "artifact-only",
    ]);
    expect(value.ordered).toBe(true);
  });

  it("writes a dropped sequence as the collected value", () => {
    const commands = artifactDropCommands(
      { value: sequence("artifact-a", "artifact-b"), shape: "many" },
      TARGET,
      manyPort,
      {},
      state(),
    );

    expect(commands?.[0]).toMatchObject({
      kind: "add_origin",
      origin: { value: sequence("artifact-a", "artifact-b") },
    });
  });

  it("does not collect a converted drop into a mixed contract", () => {
    const commands = artifactDropCommands(
      { value: ref("csv"), shape: "one" },
      TARGET,
      port({ shape: "many", accepted_shapes: ["one", "many"] }),
      {},
      state({
        origins: [origin()],
        conversions: [conversion("to-table", "csv", "table")],
      }),
    );

    const command = commands?.[0];
    if (command?.kind !== "update_origin") throw new Error("expected update");
    expect(command.update.value).toEqual(ref("csv"));
    expect(command.update.conversion_path).toEqual([
      { id: "to-table", version: 1 },
    ]);
  });
});

/**
 * Several cards in one drag: what a canvas reads, and what a reader that never
 * heard of grouped drops still lands.
 */
describe("grouped artifact drops", () => {
  function transfer(): DataTransfer {
    const store = new Map<string, string>();
    return {
      get types() {
        return [...store.keys()];
      },
      effectAllowed: "none",
      dropEffect: "none",
      setData: (type: string, value: string) => {
        store.set(type, value);
      },
      getData: (type: string) => store.get(type) ?? "",
    } as unknown as DataTransfer;
  }

  it("reads an ungrouped drag as the one card it carries", () => {
    const dataTransfer = transfer();
    writeArtifactDrop(dataTransfer, sequence("a", "b"));

    expect(readArtifactDropGroups(dataTransfer)).toEqual([
      { value: sequence("a", "b"), shape: "many" },
    ]);
  });

  it("round-trips every card in the order they should land", () => {
    const dataTransfer = transfer();
    writeArtifactDropGroups(dataTransfer, [
      { value: ref("png"), shape: "one" },
      { value: sequence("a", "b"), shape: "many" },
    ]);

    expect(readArtifactDropGroups(dataTransfer)).toEqual([
      { value: ref("png"), shape: "one" },
      { value: sequence("a", "b"), shape: "many" },
    ]);
  });

  it("offers the first card on the type every reader already looks for", () => {
    const dataTransfer = transfer();
    writeArtifactDropGroups(dataTransfer, [
      { value: ref("png"), shape: "one" },
      { value: ref("csv"), shape: "one" },
    ]);

    expect(readArtifactDrop(dataTransfer)).toEqual({
      value: ref("png"),
      shape: "one",
    });
  });

  it("writes the group list even for a card that is on its own", () => {
    const dataTransfer = transfer();
    writeArtifactDropGroups(dataTransfer, [
      { value: ref("png"), shape: "one" },
    ]);

    expect(dataTransfer.getData(ARTIFACT_GROUPS_DATA_TYPE)).not.toBe("");
    expect(readArtifactDropGroups(dataTransfer)).toEqual([
      { value: ref("png"), shape: "one" },
    ]);
  });

  it("counts a grouped drag as an artifact drag even without the single type", () => {
    const store = new Map([[ARTIFACT_GROUPS_DATA_TYPE, "[]"]]);
    const dataTransfer = {
      types: [ARTIFACT_GROUPS_DATA_TYPE],
      getData: (type: string) => store.get(type) ?? "",
    } as unknown as DataTransfer;

    expect(isArtifactDrop(dataTransfer)).toBe(true);
    // An empty group list is not a card, and nothing else is carried: the drag
    // reads as nothing rather than as a card that does not exist.
    expect(readArtifactDropGroups(dataTransfer)).toEqual([]);
  });

  it("reads nothing when the group list is unreadable", () => {
    const dataTransfer = transfer();
    writeArtifactDrop(dataTransfer, ref("csv"));
    dataTransfer.setData(ARTIFACT_GROUPS_DATA_TYPE, "{ not json");

    expect(readArtifactDropGroups(dataTransfer)).toEqual([]);
  });

  it("skips a card the reader cannot make sense of", () => {
    const store = new Map([
      [
        ARTIFACT_GROUPS_DATA_TYPE,
        JSON.stringify([{ value: ref("csv"), shape: "one" }, { junk: true }]),
      ],
    ]);
    const dataTransfer = {
      types: [ARTIFACT_GROUPS_DATA_TYPE],
      getData: (type: string) => store.get(type) ?? "",
    } as unknown as DataTransfer;

    expect(readArtifactDropGroups(dataTransfer)).toEqual([
      { value: ref("csv"), shape: "one" },
    ]);
  });
});

it.each([undefined, "card-id"])(
  "adds a blob from the library or canvas as a Python input (card %s)",
  (cardId) => {
    const value = ref("file.blob");

    const input = pythonOriginInput({ value, shape: "one" }, cardId);

    expect(input).toMatchObject({
      artifact_type: { id: "file.blob", schema_version: 1 },
      origin: { value, source_card_ids: [cardId ?? null] },
    });
  },
);
