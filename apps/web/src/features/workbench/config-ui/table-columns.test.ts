import { describe, expect, it } from "vitest";

import type {
  ArtifactRef,
  ArtifactRefSequence,
  NodeSpec,
  Port,
  CanvasOrigin,
} from "@/lib/api";

import {
  columnMatchesValue,
  portsReferencedBySchema,
  filterPortColumns,
  orderColumnsForField,
  resolvePortTableSources,
  suggestDecisionColumnPatch,
  type PortTableColumn,
  type PortTableSource,
  type PortTableSourcesInput,
} from "./table-columns";

/** A column-naming field pointed at one input port. */
function columnField(
  port: string,
  valueTypes?: readonly string[],
): Record<string, unknown> {
  return {
    anyOf: [{ type: "string" }, { type: "null" }],
    title: "Keep rows where column",
    ...(valueTypes
      ? { "x-grafy-column-from-port": { port, valueTypes } }
      : { "x-grafy-column-from-port": { port } }),
  };
}

function port(name: string, title?: string): Port {
  return {
    name,
    title: title ?? null,
    direction: "input",
    kind: "artifact",
    shape: "one",
    accepted_shapes: ["one"],
    required: true,
    instance_plugs: false,
    variadic: false,
  };
}

function spec(
  properties: Record<string, unknown>,
  inputs: readonly Port[] = [],
): Pick<NodeSpec, "config_schema" | "inputs"> {
  return {
    config_schema: { type: "object", additionalProperties: true, properties },
    inputs,
  };
}

function tableRef(artifactId: string): ArtifactRef {
  return {
    artifact_id: artifactId,
    artifact_type: "table.data",
    schema_version: 1,
  };
}

function tableSequence(refs: readonly ArtifactRef[]): ArtifactRefSequence {
  return {
    artifact_type: "table.data",
    index_key: "order_index",
    item_refs: refs,
    ordered: true,
    schema_version: 1,
  };
}

function origin(overrides: {
  id?: string;
  toNode: string;
  toPort: string;
  value: ArtifactRef | ArtifactRefSequence;
}): CanvasOrigin {
  return {
    id: overrides.id ?? "origin-1",
    to_node: overrides.toNode,
    to_port: overrides.toPort,
    role: "constant",
    collection_mode: "direct",
    conversion_path: [],
    value: overrides.value,
  };
}

const tableColumns: PortTableColumn[] = [
  { id: "seat_id", title: "Seat", value_type: "text" },
  { id: "seat_name", title: "Seat name", value_type: "text" },
  { id: "decided_lon", title: "Decided longitude", value_type: "number" },
  { id: "decided_lat", title: "Decided latitude", value_type: "number" },
];

describe("portsReferencedBySchema", () => {
  it("lists the ports the config fields name columns of", () => {
    expect(
      portsReferencedBySchema(
        spec({ column: columnField("input") }).config_schema,
      ),
    ).toEqual(["input"]);
  });

  it("lists each port once, in the order the schema mentions it", () => {
    const schema = spec({
      label_column: columnField("rows"),
      key_column: columnField("rows"),
      lon_column: columnField("geometry", ["number"]),
      engine: { type: "string" },
    }).config_schema;
    expect(portsReferencedBySchema(schema)).toEqual(["rows", "geometry"]);
  });

  it("reaches ports named by nested object, list, and union fields", () => {
    const schema = spec({
      layer: {
        type: "object",
        properties: { column: columnField("nested_object") },
      },
      layers: {
        type: "array",
        items: {
          type: "object",
          title: "Layer",
          properties: { column: columnField("nested_list") },
        },
      },
      style: {
        oneOf: [
          {
            type: "object",
            title: "By column",
            properties: {
              kind: { const: "column" },
              column: columnField("union_branch"),
            },
          },
          {
            type: "object",
            title: "Fixed",
            properties: { kind: { const: "fixed" } },
          },
        ],
      },
    }).config_schema;
    expect(portsReferencedBySchema(schema)).toEqual([
      "nested_object",
      "nested_list",
      "union_branch",
    ]);
  });

  it("counts a format picker's port beside a column picker's", () => {
    expect(
      portsReferencedBySchema(
        spec({
          explode_field: {
            type: "string",
            "x-grafy-schema-field-from-port": {
              port: "json_schema",
              kind: "array",
            },
          },
          column: columnField("items"),
        }).config_schema,
      ),
    ).toEqual(["json_schema", "items"]);
  });

  it("lists nothing for a schema without hints or one that is not an object", () => {
    expect(
      portsReferencedBySchema(
        spec({ engine: { type: "string" } }).config_schema,
      ),
    ).toEqual([]);
    expect(portsReferencedBySchema(null)).toEqual([]);
    expect(portsReferencedBySchema("config_schema")).toEqual([]);
    expect(
      portsReferencedBySchema({
        properties: {
          column: {
            type: "string",
            "x-grafy-column-from-port": { port: "" },
          },
        },
      }),
    ).toEqual([]);
  });
});

describe("resolvePortTableSources", () => {
  const filterSpec = spec({ column: columnField("input") }, [
    port("input", "Table"),
    port("mask"),
  ]);

  function sourcesFor(
    overrides: Partial<PortTableSourcesInput> = {},
  ): Record<string, PortTableSource> {
    const input: PortTableSourcesInput = {
      nodeId: "filter",
      spec: filterSpec,
      nodes: [
        { id: "producer", title: "Normalize seats" },
        { id: "filter", title: "Select rows" },
      ],
      edges: [],
      origins: [],
      fingerprintsByNodeId: {},
      ...overrides,
    };
    return resolvePortTableSources(input);
  }

  it("names every port a column field reads, and nothing else", () => {
    expect(Object.keys(sourcesFor())).toEqual(["input"]);
  });

  it("resolves schema-field ports alongside table-column ports", () => {
    const mixedSpec = spec(
      {
        column: columnField("input"),
        collection: {
          type: "string",
          "x-grafy-schema-field-from-port": {
            port: "format",
            kind: "array",
          },
        },
      },
      [port("input", "Table"), port("format", "Answer format")],
    );

    const result = sourcesFor({
      spec: mixedSpec,
      edges: [
        {
          source: "producer",
          sourcePort: "format",
          target: "filter",
          targetPort: "format",
        },
      ],
    });

    expect(result.input).toEqual({
      kind: "unconnected",
      portLabel: "Table",
    });
    expect(result.format).toMatchObject({
      kind: "edge",
      producerNodeId: "producer",
      producerPort: "format",
    });
  });

  it("offers declared columns when the primary input is empty and its alternate is connected", () => {
    const joinSpec = spec(
      {
        right_key: {
          type: "string",
          "x-grafy-column-from-port": {
            port: "right",
            alternate: {
              port: "scans",
              columns: [
                { id: "position", title: "Position", value_type: "integer" },
                { id: "filename", title: "Filename", value_type: "text" },
              ],
            },
          },
        },
      },
      [port("right", "Right table"), port("scans", "Scans")],
    );

    const result = sourcesFor({
      spec: joinSpec,
      origins: [
        {
          ...origin({
            toNode: "filter",
            toPort: "scans",
            value: {
              artifact_type: "image.page",
              index_key: "order_index",
              item_refs: [
                {
                  artifact_id: "scan-1",
                  artifact_type: "image.page",
                  schema_version: 1,
                },
              ],
              ordered: true,
              schema_version: 1,
            },
          }),
          source_card_ids: ["card-scans"],
        },
      ],
      cardTitlesById: { "card-scans": "Volost scans" },
    });

    expect(result).toEqual({
      right: {
        kind: "declared",
        sourceLabel: "Volost scans",
        columns: [
          { id: "position", title: "Position", value_type: "integer" },
          { id: "filename", title: "Filename", value_type: "text" },
        ],
      },
    });
  });

  it("keeps a connected primary table ahead of an alternate input", () => {
    const joinSpec = spec(
      {
        right_key: {
          type: "string",
          "x-grafy-column-from-port": {
            port: "right",
            alternate: {
              port: "scans",
              columns: [
                { id: "position", title: "Position", value_type: "integer" },
              ],
            },
          },
        },
      },
      [port("right"), port("scans")],
    );

    const result = sourcesFor({
      spec: joinSpec,
      edges: [
        {
          source: "producer",
          sourcePort: "rows",
          target: "filter",
          targetPort: "right",
        },
        {
          source: "scan-producer",
          sourcePort: "images",
          target: "filter",
          targetPort: "scans",
        },
      ],
    });

    expect(result.right).toMatchObject({
      kind: "edge",
      producerNodeId: "producer",
      producerPort: "rows",
    });
  });

  it("follows an enabled edge to the step that produced the table", () => {
    expect(
      sourcesFor({
        edges: [
          {
            source: "producer",
            sourcePort: "rows",
            target: "filter",
            targetPort: "input",
            enabled: true,
          },
        ],
        fingerprintsByNodeId: { producer: "fp-1" },
      }),
    ).toEqual({
      input: {
        kind: "edge",
        producerNodeId: "producer",
        producerPort: "rows",
        producerResultFingerprint: "fp-1",
        sourceLabel: "Normalize seats",
      },
    });
  });

  it("calls an unmapped producer step by its id and says it stored nothing", () => {
    expect(
      sourcesFor({
        edges: [
          {
            source: "unknown-step",
            sourcePort: "rows",
            target: "filter",
            targetPort: "input",
          },
        ],
      }).input,
    ).toMatchObject({
      kind: "edge",
      producerNodeId: "unknown-step",
      producerResultFingerprint: null,
      sourceLabel: "unknown-step",
    });
  });

  it("prefers the edge over a table dropped on the same port", () => {
    const sources = sourcesFor({
      edges: [
        {
          source: "producer",
          sourcePort: "rows",
          target: "filter",
          targetPort: "input",
        },
      ],
      fingerprintsByNodeId: { producer: "fp-1" },
      origins: [
        origin({
          toNode: "filter",
          toPort: "input",
          value: tableRef("table-1"),
        }),
      ],
    });
    expect(sources.input?.kind).toBe("edge");
  });

  it("ignores a disabled edge and reads the dropped table instead", () => {
    expect(
      sourcesFor({
        edges: [
          {
            source: "producer",
            sourcePort: "rows",
            target: "filter",
            targetPort: "input",
            enabled: false,
          },
        ],
        fingerprintsByNodeId: { producer: "fp-1" },
        origins: [
          origin({
            toNode: "filter",
            toPort: "input",
            value: tableRef("table-1"),
          }),
        ],
      }).input,
    ).toEqual({
      kind: "origin",
      artifactId: "table-1",
      sourceLabel: "Library table",
    });
  });

  it("ignores edges that land on another port or another step", () => {
    const edge = {
      source: "producer",
      sourcePort: "rows",
      target: "filter",
      targetPort: "mask",
    };
    expect(sourcesFor({ edges: [edge] }).input?.kind).toBe("unconnected");
    expect(
      sourcesFor({
        edges: [{ ...edge, targetPort: "input", target: "another" }],
      }).input?.kind,
    ).toBe("unconnected");
  });

  it("names a dropped table after its card and takes the first of a sequence", () => {
    expect(
      sourcesFor({
        origins: [
          origin({
            toNode: "filter",
            toPort: "input",
            value: tableRef("table-9"),
          }),
        ],
        cardTitlesById: { "table-9": "  Council seats 2024  " },
      }).input,
    ).toEqual({
      kind: "origin",
      artifactId: "table-9",
      sourceLabel: "Council seats 2024",
    });
    expect(
      sourcesFor({
        origins: [
          {
            ...origin({
              toNode: "filter",
              toPort: "input",
              value: tableRef("table-9"),
            }),
            source_card_ids: ["card-7"],
          },
        ],
        cardTitlesById: { "card-7": "Volost register" },
      }).input,
    ).toEqual({
      kind: "origin",
      artifactId: "table-9",
      sourceLabel: "Volost register",
    });
    expect(
      sourcesFor({
        origins: [
          origin({
            toNode: "filter",
            toPort: "input",
            value: tableSequence([tableRef("table-a"), tableRef("table-b")]),
          }),
        ],
      }).input,
    ).toMatchObject({ kind: "origin", artifactId: "table-a" });
  });

  it("treats an origin whose sequence is empty as unconnected", () => {
    expect(
      sourcesFor({
        origins: [
          origin({
            toNode: "filter",
            toPort: "input",
            value: tableSequence([]),
          }),
        ],
      }).input,
    ).toEqual({ kind: "unconnected", portLabel: "Table" });
  });

  it("labels an unconnected port with its own title, or its name", () => {
    expect(sourcesFor().input).toEqual({
      kind: "unconnected",
      portLabel: "Table",
    });
    const untitled = spec({ column: columnField("mask") }, [port("mask")]);
    expect(
      resolvePortTableSources({
        nodeId: "filter",
        spec: untitled,
        nodes: [],
        edges: [],
        origins: [],
        fingerprintsByNodeId: {},
      }).mask,
    ).toEqual({ kind: "unconnected", portLabel: "mask" });
  });
});

describe("orderColumnsForField", () => {
  it("puts every column first when the field expects no particular type", () => {
    for (const valueTypes of [undefined, []]) {
      const ordered = orderColumnsForField(tableColumns, valueTypes);
      expect(ordered.matching).toEqual(tableColumns);
      expect(ordered.other).toEqual([]);
      expect(ordered.matching).not.toBe(tableColumns);
    }
  });

  it("floats the expected value types up without losing table order", () => {
    const ordered = orderColumnsForField(tableColumns, ["text"]);
    expect(ordered.matching.map((column) => column.id)).toEqual([
      "seat_id",
      "seat_name",
    ]);
    expect(ordered.other.map((column) => column.id)).toEqual([
      "decided_lon",
      "decided_lat",
    ]);
  });

  it("still lists every column when none has the expected type", () => {
    const ordered = orderColumnsForField(tableColumns, ["date", "boolean"]);
    expect(ordered.matching).toEqual([]);
    expect(ordered.other).toEqual(tableColumns);
  });
});

describe("filterPortColumns", () => {
  it("matches title, id, and value type in any case", () => {
    const query = (value: string) =>
      filterPortColumns(tableColumns, value).map((column) => column.id);
    expect(query("SEAT")).toEqual(["seat_id", "seat_name"]);
    expect(query("decided_l")).toEqual(["decided_lon", "decided_lat"]);
    expect(query("num")).toEqual(["decided_lon", "decided_lat"]);
    expect(query("seat name")).toEqual(["seat_name"]);
  });

  it("keeps the whole listing for an empty or blank query", () => {
    expect(filterPortColumns(tableColumns, "")).toEqual(tableColumns);
    expect(filterPortColumns(tableColumns, "   ")).toEqual(tableColumns);
    expect(filterPortColumns(tableColumns, "")).not.toBe(tableColumns);
  });

  it("answers nothing when no column matches", () => {
    expect(filterPortColumns(tableColumns, "ward")).toEqual([]);
  });
});

describe("columnMatchesValue", () => {
  const duplicated: PortTableColumn[] = [
    { id: "a", title: "Value", value_type: "text" },
    { id: "b", title: "Value", value_type: "text" },
    { id: "c", title: "Only", value_type: "text" },
  ];

  it("accepts an exact column id", () => {
    expect(columnMatchesValue(duplicated, "b")).toBe(true);
    expect(columnMatchesValue(tableColumns, "seat_id")).toBe(true);
  });

  it("accepts a title only one column carries", () => {
    expect(columnMatchesValue(duplicated, "Only")).toBe(true);
    expect(columnMatchesValue(tableColumns, "Seat name")).toBe(true);
  });

  it("rejects an ambiguous title and a name the table does not have", () => {
    expect(columnMatchesValue(duplicated, "Value")).toBe(false);
    expect(columnMatchesValue(duplicated, "")).toBe(false);
    expect(columnMatchesValue(tableColumns, "ward")).toBe(false);
    expect(columnMatchesValue([], "seat_id")).toBe(false);
  });

  it("does not match a title by case or by surrounding space", () => {
    expect(columnMatchesValue(tableColumns, "seat")).toBe(false);
    expect(columnMatchesValue(tableColumns, " Seat ")).toBe(false);
  });
});

describe("suggestDecisionColumnPatch", () => {
  const seats: PortTableColumn[] = [
    { id: "seq", title: "Row", value_type: "integer" },
    { id: "decided_lon", title: "Longitude", value_type: "number" },
    { id: "decided_lat", title: "Latitude", value_type: "number" },
    { id: "seat_name", title: "Seat name", value_type: "text" },
    { id: "seat_id", title: "Seat id", value_type: "text" },
    { id: "notes", title: "Notes", value_type: "text" },
  ];

  it("fills every column setting the step still lacks", () => {
    expect(suggestDecisionColumnPatch(seats, {})).toEqual({
      key_column: "seat_id",
      lon_column: "decided_lon",
      lat_column: "decided_lat",
      label_column: "seat_name",
    });
  });

  it("answers only the fields left blank", () => {
    expect(
      suggestDecisionColumnPatch(seats, {
        key_column: "seq",
        label_column: "notes",
        lon_column: "  ",
        lat_column: "seq",
      }),
    ).toEqual({ lon_column: "decided_lon" });
    expect(
      suggestDecisionColumnPatch(seats, {
        key_column: "seq",
        lat_column: null,
      }),
    ).toEqual({
      lon_column: "decided_lon",
      lat_column: "decided_lat",
      label_column: "seat_name",
    });
  });

  it("leaves a field whose value is not a column name alone", () => {
    expect(
      suggestDecisionColumnPatch(seats, { key_column: 3, lon_column: true }),
    ).toEqual({ lat_column: "decided_lat", label_column: "seat_name" });
  });

  it("prefers a column actually named lon over one merely matching it", () => {
    const both: PortTableColumn[] = [
      { id: "lng", title: "Lng", value_type: "number" },
      { id: "lon", title: "Lon", value_type: "number" },
      { id: "latitude", title: "Latitude", value_type: "decimal" },
    ];
    expect(suggestDecisionColumnPatch(both, {})).toEqual({
      lon_column: "lon",
      lat_column: "latitude",
    });
  });

  it("will not name a text column as a coordinate", () => {
    const textOnly: PortTableColumn[] = [
      { id: "lon", title: "Lon", value_type: "text" },
      { id: "lat", title: "Lat", value_type: "text" },
      { id: "name", title: "Name", value_type: "text" },
    ];
    expect(suggestDecisionColumnPatch(textOnly, {})).toEqual({
      key_column: "lon",
      label_column: "name",
    });
  });

  it("leaves a column the config already named to the other settings", () => {
    const reused: PortTableColumn[] = [
      { id: "lon", title: "Lon", value_type: "number" },
      { id: "name", title: "Name", value_type: "text" },
    ];
    expect(suggestDecisionColumnPatch(reused, { key_column: "lon" })).toEqual({
      label_column: "name",
    });
  });

  it("never suggests a coordinate as the key", () => {
    const oneColumn: PortTableColumn[] = [
      { id: "lon", title: "Lon", value_type: "number" },
    ];
    expect(suggestDecisionColumnPatch(oneColumn, {})).toEqual({
      lon_column: "lon",
    });
  });

  it("keeps the label off the columns the other settings landed on", () => {
    expect(
      suggestDecisionColumnPatch(
        [
          { id: "id", title: "Id", value_type: "text" },
          { id: "name", title: "Name", value_type: "text" },
        ],
        {},
      ),
    ).toEqual({ key_column: "id", label_column: "name" });
  });

  it("falls back to an id-suffixed column, then to the first column", () => {
    const suffixed: PortTableColumn[] = [
      { id: "seq", title: "Row", value_type: "integer" },
      { id: "ward_id", title: "Ward", value_type: "text" },
    ];
    expect(suggestDecisionColumnPatch(suffixed, {}).key_column).toBe("ward_id");
    const plain: PortTableColumn[] = [
      { id: "c_2", title: "Second", value_type: "text" },
      { id: "c_1", title: "First", value_type: "text" },
    ];
    expect(suggestDecisionColumnPatch(plain, {})).toEqual({
      key_column: "c_2",
      label_column: "c_1",
    });
  });

  it("reads a label from a title that only says what a place is called", () => {
    expect(
      suggestDecisionColumnPatch(
        [
          { id: "id", title: "Identifier", value_type: "text" },
          { id: "toponym", title: "Place name", value_type: "text" },
          { id: "notes", title: "Notes", value_type: "text" },
        ],
        {},
      ).label_column,
    ).toBe("toponym");
  });

  it("answers nothing for a table with no columns", () => {
    expect(suggestDecisionColumnPatch([], {})).toEqual({});
  });

  it("names columns by id, so a run needs no title lookup", () => {
    const patch = suggestDecisionColumnPatch(seats, {});
    for (const value of Object.values(patch)) {
      expect(columnMatchesValue(seats, value)).toBe(true);
    }
  });
});
