import { describe, expect, it } from "vitest";

import type {
  ArtifactConversionSpec,
  ArtifactTypeSpec,
  FieldProjection,
} from "@/lib/api";
import {
  MAX_CONVERSION_PATH_CANDIDATES,
  MAX_CONVERSION_PATH_LENGTH,
  acceptedPortMetaArtifactTypes,
  connectionRouteDeliveredArtifactType,
  connectionRouteForPortSelection,
  connectionRouteSelection,
  connectionRoutesForPorts,
  deduplicateMarkdownTextRoutes,
  portsCanConnect,
  shortestConversionPathsToAny,
} from "./connection-routes";
import type { PortMeta } from "./types";

describe("service contract routes", () => {
  const readerOutput: PortMeta = {
    portName: "engine",
    shape: "one",
    direction: "output",
    serviceContracts: [{ id: "ocr.document", version: 1 }],
  };
  const readerInput: PortMeta = {
    portName: "engine",
    shape: "one",
    direction: "input",
    serviceContracts: [{ id: "ocr.document", version: 1 }],
  };
  const mismatchedInput: PortMeta = {
    portName: "engine",
    shape: "one",
    direction: "input",
    serviceContracts: [{ id: "other.service", version: 1 }],
  };

  it("accepts a matching service contract and rejects a mismatched one", () => {
    expect(connectionRoutesForPorts(readerOutput, readerInput, [], [])).toEqual(
      [{ kind: "exact", conversionPath: [] }],
    );
    expect(portsCanConnect(readerOutput, readerInput)).toBe(true);
    expect(
      connectionRouteForPortSelection(readerOutput, readerInput, [], [], {
        conversionPath: [],
      }),
    ).toEqual({ kind: "exact", conversionPath: [] });
    expect(
      connectionRouteForPortSelection(readerOutput, mismatchedInput, [], [], {
        conversionPath: [],
      }),
    ).toBeNull();
    expect(
      connectionRouteForPortSelection(readerOutput, readerInput, [], [], {
        conversionPath: [{ id: "not-a-service-conversion", version: 1 }],
      }),
    ).toBeNull();
    expect(
      connectionRouteForPortSelection(readerOutput, readerInput, [], [], {
        projection: { path: ["engine"] },
        conversionPath: [],
      }),
    ).toBeNull();
    expect(
      connectionRoutesForPorts(readerOutput, mismatchedInput, [], []),
    ).toEqual([]);
    expect(portsCanConnect(readerOutput, mismatchedInput)).toBe(false);
  });

  it("does not mix a service port with an artifact port", () => {
    const textInput: PortMeta = {
      portName: "text",
      artifactTypeId: "scalar.text",
      schemaVersion: 1,
      shape: "one",
      direction: "input",
    };

    expect(connectionRoutesForPorts(readerOutput, textInput, [], [])).toEqual(
      [],
    );
    expect(portsCanConnect(readerOutput, textInput)).toBe(false);
  });
});

function artifactType(
  id: string,
  fieldProjections: readonly FieldProjection[] = [],
): ArtifactTypeSpec {
  return {
    key: { id, schema_version: 1 },
    title: id,
    preview_kind: "file",
    bundle: { format: "inline-json", version: 1 },
    payload_schema: {},
    field_projections: fieldProjections,
  };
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

function sourcePort(id: string): PortMeta {
  return {
    portName: "output",
    artifactTypeId: id,
    schemaVersion: 1,
    shape: "one",
    direction: "output",
  };
}

function targetPort(id: string): PortMeta {
  return {
    portName: "input",
    artifactTypeId: id,
    schemaVersion: 1,
    shape: "one",
    direction: "input",
  };
}

describe("registry field projection routes", () => {
  it("connects a nested string projection directly to scalar.text@1", () => {
    const displayName: FieldProjection = {
      path: ["profile", "display_name"],
      target_artifact_type: { id: "scalar.text", schema_version: 1 },
      title: "Display name",
    };

    expect(
      connectionRoutesForPorts(
        sourcePort("customer.record"),
        targetPort("scalar.text"),
        [artifactType("customer.record", [displayName])],
        [],
      ),
    ).toEqual([
      {
        kind: "projection",
        projection: displayName,
        conversionPath: [],
      },
    ]);
  });

  it("composes a nested integer projection with integer_to_text", () => {
    const age: FieldProjection = {
      path: ["profile", "age"],
      target_artifact_type: { id: "scalar.integer", schema_version: 1 },
      title: "Age",
    };
    const integerToText = conversion(
      "builtin.scalar.integer_to_text",
      "scalar.integer",
      "scalar.text",
    );

    expect(
      connectionRoutesForPorts(
        sourcePort("customer.record"),
        targetPort("scalar.text"),
        [artifactType("customer.record", [age])],
        [integerToText],
      ),
    ).toEqual([
      {
        kind: "projection-conversion",
        projection: age,
        conversionPath: [integerToText],
      },
    ]);
  });

  it("keeps multiple nested string projections ambiguous in path order", () => {
    const displayName: FieldProjection = {
      path: ["profile", "display_name"],
      target_artifact_type: { id: "scalar.text", schema_version: 1 },
      title: "Display name",
    };
    const city: FieldProjection = {
      path: ["address", "city"],
      target_artifact_type: { id: "scalar.text", schema_version: 1 },
      title: "City",
    };

    const routes = connectionRoutesForPorts(
      sourcePort("customer.record"),
      targetPort("scalar.text"),
      [artifactType("customer.record", [displayName, city])],
      [],
    );

    expect(routes.map((route) => route.kind)).toEqual([
      "projection",
      "projection",
    ]);
    expect(
      routes.map((route) =>
        route.kind === "projection" ? route.projection.path : [],
      ),
    ).toEqual([
      ["address", "city"],
      ["profile", "display_name"],
    ]);
  });

  it("replays the exact persisted nested projection path", () => {
    const billingName: FieldProjection = {
      path: ["billing", "display_name"],
      target_artifact_type: { id: "scalar.text", schema_version: 1 },
      title: "Billing display name",
    };
    const profileName: FieldProjection = {
      path: ["profile", "display_name"],
      target_artifact_type: { id: "scalar.text", schema_version: 1 },
      title: "Profile display name",
    };
    const artifactTypes = [
      artifactType("customer.record", [profileName, billingName]),
    ];
    const persistedSelection = {
      projection: { path: ["profile", "display_name"] },
      conversionPath: [],
    };

    const replayed = connectionRouteForPortSelection(
      sourcePort("customer.record"),
      targetPort("scalar.text"),
      artifactTypes,
      [],
      persistedSelection,
    );

    expect(replayed).toEqual({
      kind: "projection",
      projection: profileName,
      conversionPath: [],
    });
    expect(connectionRouteSelection(replayed!)).toEqual(persistedSelection);
    expect(
      connectionRouteForPortSelection(
        sourcePort("customer.record"),
        targetPort("scalar.text"),
        artifactTypes,
        [],
        {
          projection: { path: ["display_name"] },
          conversionPath: [],
        },
      ),
    ).toBeNull();
  });
});

describe("conversion route discovery", () => {
  it("keeps repeated shortest paths sorted and scoped to their conversion array", () => {
    const first = conversion("a", "x", "y");
    const second = conversion("b", "x", "y");
    const other = conversion("c", "x", "z");
    const conversions = [second, first];
    const source = first.source_artifact_type;
    const targets = [first.target_artifact_type, other.target_artifact_type];

    const paths = shortestConversionPathsToAny(source, targets, conversions);
    const changed = shortestConversionPathsToAny(source, targets, [other]);
    const repeated = shortestConversionPathsToAny(source, targets, conversions);

    expect(paths).toEqual([[first], [second]]);
    expect(changed).toEqual([[other]]);
    expect(repeated).toEqual(paths);
  });

  it("orders generic bindings by target type across repeated registry lookups", () => {
    const source = sourcePort("x");
    const target: PortMeta = {
      portName: "items",
      artifactTypeVariable: "T",
      shape: "one",
      direction: "input",
    };
    const toZ = conversion("a", "x", "z");
    const toY = conversion("b", "x", "y");
    const conversions = [toZ, toY];

    const routes = connectionRoutesForPorts(source, target, [], conversions);
    const changed = connectionRoutesForPorts(source, target, [], [toZ]);
    const repeated = connectionRoutesForPorts(source, target, [], conversions);

    expect(routes.map((route) => route.conversionPath)).toEqual([
      [],
      [toY],
      [toZ],
    ]);
    expect(changed.map((route) => route.conversionPath)).toEqual([[], [toZ]]);
    expect(repeated).toEqual(routes);
  });

  it("keeps an over-limit search distinct from an unreachable target", () => {
    const conversions = Array.from(
      { length: MAX_CONVERSION_PATH_CANDIDATES + 1 },
      (_, index) => conversion(`parallel-${index}`, "x", "z"),
    );
    const source = artifactType("x").key;
    const targets = [artifactType("z").key];

    const paths = shortestConversionPathsToAny(source, targets, conversions);
    const repeated = shortestConversionPathsToAny(source, targets, conversions);

    expect(paths).toBeNull();
    expect(repeated).toBeNull();
  });

  it("offers exact and integer-to-text bindings for an unbound generic target", () => {
    const integerToText = conversion(
      "builtin.scalar.integer_to_text",
      "scalar.integer",
      "scalar.text",
    );
    const routes = connectionRoutesForPorts(
      {
        portName: "value",
        artifactTypeId: "scalar.integer",
        schemaVersion: 1,
        shape: "one",
        direction: "output",
      },
      {
        portName: "items",
        artifactTypeVariable: "T",
        shape: "one",
        direction: "input",
      },
      [],
      [integerToText],
    );

    expect(routes).toEqual([
      {
        kind: "exact",
        conversionPath: [],
        artifactTypeBinding: {
          endpoint: "target",
          variable: "T",
          artifactType: { id: "scalar.integer", schema_version: 1 },
        },
      },
      {
        kind: "conversion",
        conversionPath: [integerToText],
        artifactTypeBinding: {
          endpoint: "target",
          variable: "T",
          artifactType: { id: "scalar.text", schema_version: 1 },
        },
      },
    ]);
  });

  it("binds an unbound generic source to a concrete target and rejects variable-to-variable", () => {
    const genericSource: PortMeta = {
      portName: "items",
      artifactTypeVariable: "T",
      shape: "many",
      direction: "output",
    };
    const concreteTarget: PortMeta = {
      portName: "items",
      artifactTypeId: "scalar.text",
      schemaVersion: 1,
      shape: "many",
      direction: "input",
    };

    expect(
      connectionRoutesForPorts(genericSource, concreteTarget, [], []),
    ).toEqual([
      {
        kind: "exact",
        conversionPath: [],
        artifactTypeBinding: {
          endpoint: "source",
          variable: "T",
          artifactType: { id: "scalar.text", schema_version: 1 },
        },
      },
    ]);
    expect(
      connectionRoutesForPorts(
        genericSource,
        {
          portName: "other",
          artifactTypeVariable: "U",
          shape: "many",
          direction: "input",
        },
        [],
        [],
      ),
    ).toEqual([]);
  });

  it("discovers and orders a transitive x to y to z path", () => {
    const routes = connectionRoutesForPorts(
      sourcePort("x"),
      targetPort("z"),
      [],
      [conversion("y-to-z", "y", "z"), conversion("x-to-y", "x", "y")],
    );

    expect(routes).toHaveLength(1);
    expect(routes[0]?.kind).toBe("conversion");
    expect(routes[0]?.conversionPath.map((step) => step.key.id)).toEqual([
      "x-to-y",
      "y-to-z",
    ]);
  });

  it("retains equal-depth alternatives in stable id order", () => {
    const routes = connectionRoutesForPorts(
      sourcePort("x"),
      targetPort("z"),
      [],
      [
        conversion("x-to-b", "x", "b"),
        conversion("b-to-z", "b", "z"),
        conversion("x-to-a", "x", "a"),
        conversion("a-to-z", "a", "z"),
      ],
    );

    expect(
      routes.map((route) => route.conversionPath.map((step) => step.key.id)),
    ).toEqual([
      ["x-to-a", "a-to-z"],
      ["x-to-b", "b-to-z"],
    ]);
  });

  it("keeps distinct projection semantics ambiguous even at different depths", () => {
    const projection: FieldProjection = {
      path: ["value"],
      target_artifact_type: { id: "projected", schema_version: 1 },
      title: "Value",
    };
    const routes = connectionRoutesForPorts(
      sourcePort("x"),
      targetPort("z"),
      [artifactType("x", [projection])],
      [
        conversion("x-to-z", "x", "z"),
        conversion("projected-to-y", "projected", "y"),
        conversion("y-to-z", "y", "z"),
      ],
    );

    expect(routes.map((route) => route.kind)).toEqual([
      "conversion",
      "projection-conversion",
    ]);
  });

  it("rejects cycles, overlong paths, and overflowing candidate sets", () => {
    const cyclicRoutes = connectionRoutesForPorts(
      sourcePort("x"),
      targetPort("z"),
      [],
      [
        conversion("x-to-a", "x", "a"),
        conversion("a-to-x", "a", "x"),
        conversion("a-to-z", "a", "z"),
      ],
    );
    expect(cyclicRoutes[0]?.conversionPath.map((step) => step.key.id)).toEqual([
      "x-to-a",
      "a-to-z",
    ]);

    const withinBound = Array.from(
      { length: MAX_CONVERSION_PATH_LENGTH },
      (_, index) =>
        conversion(
          `step-${index}`,
          index === 0 ? "x" : `n-${index}`,
          index === MAX_CONVERSION_PATH_LENGTH - 1 ? "z" : `n-${index + 1}`,
        ),
    );
    expect(
      connectionRoutesForPorts(
        sourcePort("x"),
        targetPort("z"),
        [],
        withinBound,
      )[0]?.conversionPath,
    ).toHaveLength(MAX_CONVERSION_PATH_LENGTH);

    const beyondBound = [
      ...withinBound.slice(0, -1),
      conversion(
        "step-before-z",
        `n-${MAX_CONVERSION_PATH_LENGTH - 1}`,
        "last",
      ),
      conversion("step-to-z", "last", "z"),
    ];
    expect(
      connectionRoutesForPorts(
        sourcePort("x"),
        targetPort("z"),
        [],
        beyondBound,
      ),
    ).toEqual([]);

    const overflowing = Array.from(
      { length: MAX_CONVERSION_PATH_CANDIDATES + 1 },
      (_, index) => conversion(`parallel-${index}`, "x", "z"),
    );
    expect(
      connectionRoutesForPorts(
        sourcePort("x"),
        targetPort("z"),
        [],
        overflowing,
      ),
    ).toEqual([]);

    const overflowingProjections = Array.from(
      { length: MAX_CONVERSION_PATH_CANDIDATES + 1 },
      (_, index): FieldProjection => ({
        path: [`value-${index}`],
        target_artifact_type: { id: "z", schema_version: 1 },
        title: `Value ${index}`,
      }),
    );
    expect(
      connectionRoutesForPorts(
        sourcePort("x"),
        targetPort("z"),
        [artifactType("x", overflowingProjections)],
        [],
      ),
    ).toEqual([]);
  });

  it("replays an exact persisted non-shortest path", () => {
    const conversions = [
      conversion("x-to-z", "x", "z"),
      conversion("x-to-y", "x", "y"),
      conversion("y-to-z", "y", "z"),
    ];
    const replayed = connectionRouteForPortSelection(
      sourcePort("x"),
      targetPort("z"),
      [],
      conversions,
      {
        conversionPath: [
          { id: "x-to-y", version: 1 },
          { id: "y-to-z", version: 1 },
        ],
      },
    );
    expect(replayed).not.toBeNull();
    expect(connectionRouteSelection(replayed!).conversionPath).toEqual([
      { id: "x-to-y", version: 1 },
      { id: "y-to-z", version: 1 },
    ]);
  });

  it("gives an exact whole-artifact match zero-hop precedence", () => {
    const projection: FieldProjection = {
      path: ["value"],
      target_artifact_type: { id: "x", schema_version: 1 },
      title: "Value",
    };
    const routes = connectionRoutesForPorts(
      sourcePort("x"),
      targetPort("x"),
      [artifactType("x", [projection])],
      [conversion("x-to-x", "x", "x")],
    );

    expect(routes).toEqual([{ kind: "exact", conversionPath: [] }]);
  });
});

describe("conversion routes that repeat a projection", () => {
  const markdownField: FieldProjection = {
    path: ["markdown"],
    target_artifact_type: { id: "scalar.text", schema_version: 1 },
    title: "Markdown",
  };
  const markdownToText = conversion(
    "builtin.text.markdown_to_text",
    "text.markdown",
    "scalar.text",
  );
  const markdownTypes = [
    artifactType("text.markdown", [markdownField]),
    artifactType("scalar.text"),
  ];

  it("routes a markdown output to a text input through the projection alone", () => {
    expect(
      connectionRoutesForPorts(
        sourcePort("text.markdown"),
        targetPort("scalar.text"),
        markdownTypes,
        [markdownToText],
      ),
    ).toEqual([
      { kind: "projection", projection: markdownField, conversionPath: [] },
    ]);
  });

  it("gives a generic input one markdown-to-text choice, the projection", () => {
    const genericTarget: PortMeta = {
      portName: "value",
      shape: "one",
      direction: "input",
      artifactTypeVariable: "T",
    };

    expect(
      connectionRoutesForPorts(
        sourcePort("text.markdown"),
        genericTarget,
        markdownTypes,
        [markdownToText],
      ).map((route) => route.kind),
    ).toEqual(["exact", "projection"]);
  });

  it("keeps one chained route when a conversion follows the projected type", () => {
    const textToNumber = conversion(
      "text-to-number",
      "scalar.text",
      "scalar.number",
    );

    const routes = connectionRoutesForPorts(
      sourcePort("text.markdown"),
      targetPort("scalar.number"),
      [...markdownTypes, artifactType("scalar.number")],
      [markdownToText, textToNumber],
    );

    expect(routes.map((route) => route.kind)).toEqual([
      "projection-conversion",
    ]);
    expect(routes[0]?.conversionPath.map((step) => step.key.id)).toEqual([
      "text-to-number",
    ]);
  });

  it("keeps the markdown_to_text conversion when projections are excluded", () => {
    expect(
      connectionRoutesForPorts(
        sourcePort("text.markdown"),
        targetPort("scalar.text"),
        markdownTypes,
        [markdownToText],
        { includeProjections: false },
      ),
    ).toEqual([{ kind: "conversion", conversionPath: [markdownToText] }]);
  });

  it("keeps an unrelated conversion and projection that reach the same target type", () => {
    const titleField: FieldProjection = {
      path: ["title"],
      target_artifact_type: { id: "scalar.text", schema_version: 1 },
      title: "Title",
    };
    const recordToText = conversion(
      "custom.record_to_text",
      "record.entry",
      "scalar.text",
    );

    const routes = connectionRoutesForPorts(
      sourcePort("record.entry"),
      targetPort("scalar.text"),
      [artifactType("record.entry", [titleField]), artifactType("scalar.text")],
      [recordToText],
    );

    expect(routes.map((route) => route.kind)).toEqual([
      "conversion",
      "projection",
    ]);
  });

  it("retains a persisted markdown conversion without duplicating its projection", () => {
    const routes = deduplicateMarkdownTextRoutes(
      [
        { kind: "projection", projection: markdownField, conversionPath: [] },
        { kind: "conversion", conversionPath: [markdownToText] },
      ],
      {
        conversionPath: [{ id: "builtin.text.markdown_to_text", version: 1 }],
      },
    );

    expect(routes).toEqual([
      { kind: "conversion", conversionPath: [markdownToText] },
    ]);
  });

  it("leaves a conversion whose target is not a projection target in place", () => {
    const numberField: FieldProjection = {
      path: ["count"],
      target_artifact_type: { id: "scalar.integer", schema_version: 1 },
      title: "Count",
    };
    const recordToText = conversion(
      "record-to-text",
      "record.with.number",
      "scalar.text",
    );

    expect(
      connectionRoutesForPorts(
        sourcePort("record.with.number"),
        targetPort("scalar.text"),
        [artifactType("record.with.number", [numberField])],
        [recordToText],
      ),
    ).toEqual([{ kind: "conversion", conversionPath: [recordToText] }]);
  });
});

describe("multi-type input ports", () => {
  const multiTypeTarget: PortMeta = {
    portName: "file",
    artifactTypeId: "file.csv",
    schemaVersion: 1,
    shape: "one",
    direction: "input",
    alsoAccepts: [{ id: "file.xlsx", schema_version: 1 }],
  };

  it("lists primary and additional accepted artifact types without duplicates", () => {
    expect(acceptedPortMetaArtifactTypes(multiTypeTarget)).toEqual([
      { id: "file.csv", schema_version: 1 },
      { id: "file.xlsx", schema_version: 1 },
    ]);
  });

  it("accepts an edge of either declared artifact type and converts into either", () => {
    expect(
      connectionRoutesForPorts(sourcePort("file.csv"), multiTypeTarget, [], []),
    ).toEqual([{ kind: "exact", conversionPath: [] }]);
    expect(
      connectionRoutesForPorts(
        sourcePort("file.xlsx"),
        multiTypeTarget,
        [],
        [],
      ),
    ).toEqual([{ kind: "exact", conversionPath: [] }]);
    expect(portsCanConnect(sourcePort("file.xlsx"), multiTypeTarget)).toBe(
      true,
    );

    const toXlsx = conversion("to-xlsx", "raw.sheet", "file.xlsx");
    expect(
      connectionRoutesForPorts(
        sourcePort("raw.sheet"),
        multiTypeTarget,
        [],
        [toXlsx],
      ),
    ).toEqual([{ kind: "conversion", conversionPath: [toXlsx] }]);
  });
});

describe("delivered artifact type", () => {
  const text: FieldProjection = {
    path: ["text"],
    target_artifact_type: { id: "scalar.text", schema_version: 1 },
    title: "Text",
  };
  const textToMarkdown = conversion(
    "builtin.text_to_markdown",
    "scalar.text",
    "text.markdown",
  );
  const markdownToTable = conversion(
    "builtin.markdown_to_table",
    "text.markdown",
    "table.data",
  );

  it("is null when the route feeds the output unchanged", () => {
    const [route] = connectionRoutesForPorts(
      sourcePort("scalar.text"),
      targetPort("scalar.text"),
      [],
      [],
    );

    expect(connectionRouteDeliveredArtifactType(route!)).toBeNull();
  });

  it("is the projected field's type", () => {
    const [route] = connectionRoutesForPorts(
      sourcePort("ocr.page_result"),
      targetPort("scalar.text"),
      [artifactType("ocr.page_result", [text])],
      [],
    );

    expect(connectionRouteDeliveredArtifactType(route!)).toEqual({
      id: "scalar.text",
      schema_version: 1,
    });
  });

  it("is the last conversion's target, after any projection", () => {
    const route = connectionRouteForPortSelection(
      sourcePort("ocr.page_result"),
      targetPort("table.data"),
      [artifactType("ocr.page_result", [text])],
      [textToMarkdown, markdownToTable],
      {
        projection: { path: ["text"] },
        conversionPath: [
          { id: "builtin.text_to_markdown", version: 1 },
          { id: "builtin.markdown_to_table", version: 1 },
        ],
      },
    );

    expect(route?.kind).toBe("projection-conversion");
    expect(connectionRouteDeliveredArtifactType(route!)).toEqual({
      id: "table.data",
      schema_version: 1,
    });
  });
});
