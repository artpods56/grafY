import { describe, expect, it } from "vitest";

import { configPatchCommands } from "./config-commands";
import {
  applyGraphCommand,
  authoredGraphDocument,
  createCanvasDraft,
  emptyCanvasDocument,
  type AuthoredGraphDocument,
} from "./graph-document";
import {
  editSchemaBuilderFields,
  type SchemaBuilderEdit,
} from "./schema-builder";

const FIELDS = [
  { id: "title", name: "title", kind: "string" },
  { id: "customer", name: "customer", kind: "schema", required: true },
  { id: "lines", name: "lines", kind: "sequence", item_kind: "schema" },
];

const wire = (plug: string) => ({
  id: `wire-${plug}`,
  from_node: "child",
  from_port: "json_schema",
  to_node: "builder",
  to_port: "schemas",
  to_plug: plug,
  collection_mode: "direct" as const,
  conversion_path: [],
  enabled: true,
});

/** A Schema Builder with a plug for each id in `plugs`, the `wired` ones connected. */
function builder(
  fields: readonly Record<string, unknown>[],
  plugs: readonly string[],
  wired: readonly string[],
): AuthoredGraphDocument {
  const node = (id: string) => ({
    id,
    kind: "builtin" as const,
    operator_id: "schema.builder",
    operator_version: 1,
    config: {},
    position: { x: 0, y: 0 },
    input_plugs: [],
    refresh_generation: 0,
    artifact_type_bindings: [],
  });
  return authoredGraphDocument(
    createCanvasDraft({
      ...emptyCanvasDocument(),
      name: "Formats",
      nodes: [
        {
          ...node("builder"),
          config: { title: "Order", fields: [...fields] },
          input_plugs: plugs.map((id) => ({ id, port: "schemas" })),
        },
        node("child"),
      ],
      edges: wired.map(wire),
    }),
  );
}

const builderNode = (document: AuthoredGraphDocument) =>
  document.nodes.find(({ id }) => id === "builder");

function edit(document: AuthoredGraphDocument, change: SchemaBuilderEdit) {
  const fields = editSchemaBuilderFields(
    builderNode(document)?.config?.fields,
    change,
  );
  const commands = configPatchCommands(document, "builder", { fields });
  const next = commands.reduce(applyGraphCommand, document);
  return {
    kinds: commands.map(({ kind }) => kind),
    config: builderNode(next)?.config,
    plugs: builderNode(next)?.input_plugs.map(({ id }) => id),
    wired: next.edges.map(({ to_plug }) => to_plug),
  };
}

describe("a change of a Schema Builder's fields", () => {
  const document = builder(
    FIELDS,
    ["customer", "lines"],
    ["customer", "lines"],
  );

  it("leaves the ports alone when no field starts or stops taking a format", () => {
    const edits: SchemaBuilderEdit[] = [
      { type: "add", id: "extra" },
      { type: "remove", id: "title" },
      { type: "rename", id: "customer", name: "client" },
      { type: "required", id: "lines", required: true },
      { type: "type", id: "customer", choice: "list:schema" },
    ];
    for (const change of edits) {
      const result = edit(document, change);
      expect(result.kinds).toEqual(["update_node_configuration"]);
      expect(result.plugs).toEqual(["customer", "lines"]);
      expect(result.wired).toEqual(["customer", "lines"]);
    }
  });

  it("moves a port with its field, wire and all, in one command", () => {
    const result = edit(document, { type: "move", id: "lines", direction: -1 });
    expect(result.kinds).toEqual(["update_node_configuration_and_input_plugs"]);
    expect(result.plugs).toEqual(["lines", "customer"]);
    expect(result.wired).toEqual(["customer", "lines"]);
    expect(result.config?.title).toBe("Order");
  });

  it("drops a port with the field, or with the type, that took the format", () => {
    for (const change of [
      { type: "remove", id: "customer" },
      { type: "type", id: "customer", choice: "string" },
    ] satisfies SchemaBuilderEdit[]) {
      const result = edit(document, change);
      expect(result.plugs).toEqual(["lines"]);
      expect(result.wired).toEqual(["lines"]);
    }
  });

  it("opens a port for a field that starts taking a format, in field order", () => {
    const result = edit(document, {
      type: "type",
      id: "title",
      choice: "schema",
    });
    expect(result.plugs).toEqual(["title", "customer", "lines"]);
    expect(result.wired).toEqual(["customer", "lines"]);
  });

  it("keeps the wires of ports added by hand, whose ids name no field", () => {
    const older = builder(FIELDS, ["p1", "p2"], ["p1", "p2"]);
    const renamed = edit(older, { type: "rename", id: "lines", name: "rows" });
    expect(renamed.plugs).toEqual(["p1", "p2"]);
    expect(renamed.wired).toEqual(["p1", "p2"]);

    const removed = edit(older, { type: "remove", id: "customer" });
    expect(removed.plugs).toEqual(["p2"]);
    expect(removed.wired).toEqual(["p2"]);
  });

  it("reads past an empty port added by hand, as a run does", () => {
    const older = builder(FIELDS, ["empty", "p1", "p2"], ["p1", "p2"]);
    const result = edit(older, {
      type: "rename",
      id: "customer",
      name: "client",
    });
    expect(result.plugs).toEqual(["p1", "p2"]);
    expect(result.wired).toEqual(["p1", "p2"]);
  });

  it("preserves a sole wired legacy plug during ambiguous reconciliation", () => {
    const older = builder(FIELDS, ["empty", "p1", "p2"], ["p2"]);
    const result = edit(older, {
      type: "rename",
      id: "customer",
      name: "client",
    });
    expect(result.plugs).toEqual(["empty", "p1", "p2"]);
    expect(result.wired).toEqual(["p2"]);
  });

  it("preserves wired plugs belonging to a malformed field on unrelated edits", () => {
    const malformed = [
      { id: "customer", name: "customer", kind: "schema" },
      { id: "mystery", name: "mystery", kind: "future_kind" },
    ];
    const bothWired = builder(malformed, ["p1", "p2"], ["p1", "p2"]);
    const afterRenameBoth = edit(bothWired, {
      type: "rename",
      id: "customer",
      name: "client",
    });
    expect(afterRenameBoth.plugs).toEqual(["p1", "p2"]);
    expect(afterRenameBoth.wired).toEqual(["p1", "p2"]);

    const secondOnlyWired = builder(malformed, ["p1", "p2"], ["p2"]);
    const afterRenameSecond = edit(secondOnlyWired, {
      type: "rename",
      id: "customer",
      name: "client",
    });
    expect(afterRenameSecond.plugs).toEqual(["p1", "p2"]);
    expect(afterRenameSecond.wired).toEqual(["p2"]);

    // Repairing the malformed field back to a connected format reclaims p2.
    const repaired = edit(secondOnlyWired, {
      type: "type",
      id: "mystery",
      choice: "schema",
    });
    expect(repaired.plugs).toEqual(["p1", "p2"]);
    expect(repaired.wired).toEqual(["p2"]);
  });

  it("gives a spare port to the next field that takes a format", () => {
    const older = builder([], ["spare"], ["spare"]);
    const result = edit(
      { ...older, nodes: builder(FIELDS.slice(0, 1), ["spare"], []).nodes },
      { type: "type", id: "title", choice: "schema" },
    );
    expect(result.plugs).toEqual(["spare"]);
    expect(result.wired).toEqual(["spare"]);
  });

  it("sends any other setting as one command for each field", () => {
    expect(
      configPatchCommands(document, "builder", { title: "Order 2" }),
    ).toEqual([
      {
        kind: "update_node_configuration",
        node_id: "builder",
        field: "title",
        value: "Order 2",
      },
    ]);
    expect(
      configPatchCommands(document, "child-gone", { a: 1, b: 2 }).map(
        ({ kind }) => kind,
      ),
    ).toEqual(["update_node_configuration", "update_node_configuration"]);
  });
});

it("commits definitions with their references without disturbing a connected format", () => {
  const document = builder(
    FIELDS,
    ["customer", "lines"],
    ["customer", "lines"],
  );
  const patch = {
    fields: [
      ...FIELDS,
      { id: "four", name: "result", kind: "ref", ref: "Status" },
    ],
    definitions: [
      {
        id: "status",
        name: "Status",
        kind: "enum",
        enum_values: ["paid", "open"],
      },
    ],
  };

  const commands = configPatchCommands(document, "builder", patch);
  const updated = commands.reduce(applyGraphCommand, document);

  expect(commands).toHaveLength(1);
  expect(builderNode(updated)?.config).toEqual({ title: "Order", ...patch });
  expect(updated.edges).toEqual(document.edges);
  expect(builderNode(updated)?.input_plugs).toEqual(
    builderNode(document)?.input_plugs,
  );
});
