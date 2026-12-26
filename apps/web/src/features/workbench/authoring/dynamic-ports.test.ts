import { describe, expect, it } from "vitest";

import { artifactPortFixture, nodeSpecFixture } from "../test-fixtures";
import { createWorkflowNodeData, resolveInstancePorts } from "./types";

const key = { id: "scalar.text", schema_version: 1 };
const item = { name: "item", artifact_type: key };
const spec = nodeSpecFixture({
  operator_id: "demo.dynamic",
  dynamic_ports_config_field: "declarations",
  inputs: [artifactPortFixture({ name: "prefix", direction: "input" })],
  outputs: [artifactPortFixture({ name: "summary", direction: "output" })],
});

describe("instance artifact ports", () => {
  it("appends both directions after static ports and applies static shape overrides", () => {
    const shaped = {
      ...spec,
      outputs: [
        artifactPortFixture({
          name: "summary",
          direction: "output",
          shape_field: "layout",
        }),
      ],
    };
    const result = {
      name: "result",
      artifact_type: key,
      shape: "many",
      required: false,
      title: "Results",
      description: "All matches",
    };

    const resolved = resolveInstancePorts(shaped, {
      layout: "many",
      declarations: { inputs: [item], outputs: [result] },
    });

    expect(resolved.inputs).toEqual([
      ...spec.inputs,
      {
        ...item,
        direction: "input",
        kind: "artifact",
        artifact_type_variable: null,
        also_accepts: [],
        service_contracts: [],
        shape: "one",
        accepted_shapes: ["one"],
        instance_plugs: false,
        variadic: false,
        required: true,
        shape_field: null,
        title: null,
        description: null,
        exclusive_group: null,
      },
    ]);
    expect(resolved.outputs).toMatchObject([
      { name: "summary", shape: "many", accepted_shapes: ["many"] },
      { ...result, direction: "output", accepted_shapes: ["many"] },
    ]);
    expect(shaped.outputs[0]?.shape).toBe("one");
    expect(shaped.inputs).toHaveLength(1);
  });

  it("uses schema defaults for both shapes and omitted manifests", () => {
    const withDefaults = {
      ...spec,
      inputs: [
        artifactPortFixture({
          name: "prefix",
          direction: "input",
          shape_field: "layout",
        }),
      ],
      config_schema: {
        properties: {
          layout: { default: "many" },
          declarations: { default: { outputs: [item] } },
        },
      },
    };

    const resolved = resolveInstancePorts(withDefaults, {});

    expect(resolved.inputs[0]?.shape).toBe("many");
    expect(resolved.outputs).toMatchObject([...spec.outputs, item]);
  });

  it("materializes defaults on the first instance", () => {
    const catalog = {
      ...spec,
      inputs: [{ ...spec.inputs[0]!, shape_field: "layout" }],
      config_schema: {
        properties: {
          layout: { default: "many" },
          declarations: { default: { outputs: [item] } },
        },
      },
    };

    const data = createWorkflowNodeData(catalog);

    expect(data.spec.inputs[0]?.shape).toBe("many");
    expect(data.spec.outputs).toMatchObject([...spec.outputs, item]);
  });

  it("limits valid, distinct declarations independently in each direction", () => {
    const entries = Array.from({ length: 257 }, (_, index) => ({
      ...item,
      name: String(index),
    }));
    const ports = [null, entries[0], ...entries];

    const resolved = resolveInstancePorts(spec, {
      declarations: { inputs: ports, outputs: ports },
    });

    expect(resolved.inputs).toMatchObject([
      ...spec.inputs,
      ...entries.slice(0, 256),
    ]);
    expect(resolved.outputs).toMatchObject([
      ...spec.outputs,
      ...entries.slice(0, 256),
    ]);
  });

  it.each([undefined, null])(
    "ignores declarations when the field is %s",
    (field) => {
      const catalog = { ...spec, dynamic_ports_config_field: field };

      const resolved = resolveInstancePorts(catalog, {
        declarations: { inputs: [item] },
      });

      expect(resolved).toBe(catalog);
    },
  );

  it.each([
    {},
    { declarations: null },
    { declarations: false },
    { declarations: "text" },
    { declarations: [item] },
    { declarations: {} },
    { declarations: { inputs: item, outputs: "item" } },
    { declarations: Object.create({ inputs: [item] }) },
  ])("ignores missing or malformed manifests %#", (config) => {
    const resolved = resolveInstancePorts(spec, config);

    expect(resolved).toBe(spec);
  });

  it("skips bad entries independently and accepts the first valid name per direction", () => {
    const other = { ...item, title: "Second" };
    const declarations = {
      extra: true,
      inputs: [
        null,
        { ...item, name: "prefix" },
        { ...item, required: 1 },
        item,
        other,
      ],
      outputs: [
        { ...item, name: "summary" },
        other,
        item,
        { ...item, name: "prefix" },
      ],
    };

    const resolved = resolveInstancePorts(spec, { declarations });

    expect(resolved.inputs).toMatchObject([
      ...spec.inputs,
      { ...item, title: null },
    ]);
    expect(resolved.outputs).toMatchObject([
      ...spec.outputs,
      other,
      { name: "prefix" },
    ]);
  });

  it("reserves schema fields and aliases only in their declared direction", () => {
    const catalog = {
      ...spec,
      input_schema: { properties: { prefixAlias: {}, setting: {} } },
      output_schema: { properties: { summaryAlias: {}, metadata: {} } },
    };
    const ports = ["prefixAlias", "setting", "summaryAlias", "metadata"].map(
      (name) => ({ ...item, name }),
    );

    const resolved = resolveInstancePorts(catalog, {
      declarations: { inputs: ports, outputs: ports },
    });

    expect(resolved.inputs.map((port) => port.name)).toEqual([
      "prefix",
      "summaryAlias",
      "metadata",
    ]);
    expect(resolved.outputs.map((port) => port.name)).toEqual([
      "summary",
      "prefixAlias",
      "setting",
    ]);
  });

  it("counts Unicode code points and keeps the valid direction when the other is malformed", () => {
    const name = "🧭".repeat(255);
    const port = {
      name,
      artifact_type: { id: name, schema_version: 2 },
      title: null,
      description: null,
    };

    const resolved = resolveInstancePorts(spec, {
      declarations: { inputs: false, outputs: [port] },
    });

    expect(resolved.outputs).toMatchObject([...spec.outputs, port]);
  });

  it.each(
    [
      null,
      [],
      "item",
      {},
      { name: "item" },
      { artifact_type: key },
      ...[
        "",
        " ",
        " item",
        "\u0085item",
        "item\u0085",
        "\ufeffitem",
        "item\ufeff",
        "item ",
        "a@b",
        "config.ports",
        "x".repeat(256),
        3,
      ].map((name) => ({ ...item, name })),
      ...[
        null,
        [],
        "text",
        { id: "x" },
        { schema_version: 1 },
        { ...key, other: 1 },
        ...[
          "",
          " x",
          "x ",
          "\u0085x",
          "x\u0085",
          "\ufeffx",
          "x\ufeff",
          "x".repeat(256),
          8,
        ].map((id) => ({ ...key, id })),
        ...[true, "1", 0, -1, 1.5, 2 ** 53].map((schema_version) => ({
          ...key,
          schema_version,
        })),
      ].map((artifact_type) => ({ ...item, artifact_type })),
      { ...item, extra: 1 },
      { ...item, shape: "both" },
      { ...item, shape: null },
      { ...item, required: null },
      { ...item, required: 1 },
      { ...item, title: false },
      { ...item, description: 1 },
    ].map((declaration) => ({ declaration })),
  )("rejects malformed declaration $declaration", ({ declaration }) => {
    const resolved = resolveInstancePorts(spec, {
      declarations: { inputs: [declaration] },
    });

    expect(resolved.inputs).toEqual(spec.inputs);
  });
});
