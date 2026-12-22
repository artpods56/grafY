import { assert, describe, expect, it } from "vitest";

import type { NodeRegistry, NodeSpec, SavedGraphNode } from "@/lib/api";

import {
  answerFormatEdge,
  askModelSpec,
  fixtureDocument,
  fixtureNode,
  fixturePort,
  richRegistry,
  schemaSourceSpec,
  vectorLayerSpec,
} from "./cell-config-fixtures.test-support";
import {
  countConfigShelfCells,
  computeOperatorCardLayout,
} from "./cell-card-geometry";
import type { OperatorCardSurfaceData } from "./cell-contracts";
import {
  appendixExpandedHeightCells,
  buildOperatorCardsAndSurfaces,
  freshOperatorCardSize,
  type CellNodeSecretState,
} from "./cell-operator-adapter";

function operator(
  document: Parameters<typeof buildOperatorCardsAndSurfaces>[0],
  id: string,
  options?: Parameters<typeof buildOperatorCardsAndSurfaces>[2],
) {
  const { cards, surfaces } = buildOperatorCardsAndSurfaces(
    document,
    richRegistry,
    options,
  );
  const surface = surfaces.get(id);
  const card = cards.find((candidate) => candidate.id === id);
  assert(surface?.kind === "operator" && card);
  return { surface, card };
}

function fieldIds(surface: OperatorCardSurfaceData): string[] {
  return (surface.configFields ?? []).map(({ id }) => id);
}

function rowsOf(surface: OperatorCardSurfaceData, id: string) {
  return surface.configFields?.find((field) => field.id === id)?.denseRows;
}

/** Where an entry sits in the band's order, or -1 when the card hides it. */
function fieldIndex(surface: OperatorCardSurfaceData, id: string): number {
  return (surface.configFields ?? []).findIndex((field) => field.id === id);
}

function advancedRow(surface: OperatorCardSurfaceData) {
  return surface.configFields?.find((field) => field.id === ":advanced");
}

const ask = fixtureNode("ask", askModelSpec, {
  base_url: "https://api.example.test/v1",
});
const schema = fixtureNode("schema", schemaSourceSpec);

describe("operator config fields: visibleWhen", () => {
  it("hides `Schema Name` and `Strict` until `Answer format` is wired", () => {
    const unwired = operator(fixtureDocument([ask, schema]), "ask");
    const wired = operator(
      fixtureDocument([ask, schema], [answerFormatEdge()]),
      "ask",
    );

    expect(fieldIds(unwired.surface)).toEqual(["base_url", "model"]);
    expect(fieldIds(wired.surface)).toEqual([
      "base_url",
      "model",
      "schema_name",
      "strict",
    ]);
    // The two fields pair on one more 2-row shelf, so the card grows by it.
    expect(countConfigShelfCells(wired.surface.configFields ?? [])).toBe(4);
    expect(wired.card.heightCells - unwired.card.heightCells).toBe(2);
    expect(wired.surface.connectedInputPorts?.answer_format).toEqual({
      connected: true,
      artifactTypeKey: "json.schema@1",
    });
  });

  it("treats a disabled edge as no wire at all", () => {
    const { surface } = operator(
      fixtureDocument([ask, schema], [answerFormatEdge(false)]),
      "ask",
    );
    expect(fieldIds(surface)).not.toContain("schema_name");
    expect(surface.connectedInputPorts?.answer_format?.connected).toBe(false);
  });
});

describe("operator config fields: secrets", () => {
  it("moves secret inputs off the config band onto `secretInputs`", () => {
    const { surface } = operator(fixtureDocument([ask]), "ask");
    expect(fieldIds(surface)).not.toContain("api_key");
    expect(surface.configFields?.some((field) => field.id === "api_key")).toBe(
      false,
    );
    expect(surface.secretInputs).toEqual([
      expect.objectContaining({
        name: "api_key",
        title: "API key",
        state: "unknown",
        ready: false,
      }),
    ]);
  });

  it("reports a saved key as configured while its binding holds, stale once it changes", () => {
    const saved: SavedGraphNode = ask;
    const secrets: CellNodeSecretState = {
      statuses: { ask: { api_key: { state: "configured" } } },
      savedNodes: [saved],
      scope: "graph-1:epoch-1",
    };
    const held = operator(fixtureDocument([ask]), "ask", { secrets });
    expect(held.surface.secretInputs?.[0]).toMatchObject({
      state: "configured",
      ready: true,
    });

    // The key was saved for another base URL, so it cannot be trusted here.
    const moved = fixtureNode("ask", askModelSpec, {
      base_url: "https://other.example.test",
    });
    const changed = operator(fixtureDocument([moved]), "ask", { secrets });
    expect(changed.surface.secretInputs?.[0]).toMatchObject({
      state: "stale",
      ready: false,
    });
    // A new binding is a new revision, so a half-typed key starts over.
    expect(changed.surface.secretInputs?.[0]?.revision).not.toBe(
      held.surface.secretInputs?.[0]?.revision,
    );
  });

  it("gives an operator without secret inputs no `secretInputs`", () => {
    const layer = fixtureNode("layer", vectorLayerSpec, { title: "Roads" });
    const { surface } = operator(fixtureDocument([layer]), "layer");
    expect(surface.secretInputs).toBeUndefined();
  });
});

describe("operator config fields: rich schema metadata", () => {
  const layer = fixtureNode("layer", vectorLayerSpec, {
    title: "Roads",
    opacity: 0.4,
  });

  it("carries each field's full schema and stored value", () => {
    const { surface } = operator(fixtureDocument([layer]), "layer");
    const opacity = surface.configFields?.find(({ id }) => id === "opacity");
    expect(opacity).toMatchObject({
      label: "Opacity",
      kind: "number",
      value: 0.4,
      rawValue: 0.4,
      span: 1,
      denseRows: 2,
      schemaField: {
        type: "number",
        widget: "slider",
        minimum: 0,
        maximum: 1,
        defaultValue: 1,
      },
    });
    const blend = surface.configFields?.find(({ id }) => id === "blend");
    expect(blend).toMatchObject({
      span: 2,
      schemaField: {
        widget: "segmented",
        enumLabels: { normal: "Normal", multiply: "Multiply" },
      },
      options: [
        { value: "normal", label: "Normal" },
        { value: "multiply", label: "Multiply" },
      ],
    });
    const style = surface.configFields?.find(({ id }) => id === "style");
    expect(style?.schemaField).toMatchObject({
      type: "discriminated-union",
      discriminator: "kind",
      branches: [{ tag: "simple" }, { tag: "categorized_points" }],
    });
  });

  it("folds untouched advanced fields behind one `Advanced` row", () => {
    const folded = operator(fixtureDocument([layer]), "layer");
    expect(fieldIds(folded.surface)).toEqual([
      "title",
      "visible",
      "opacity",
      "blend",
      "style",
      ":advanced",
    ]);
    expect(advancedRow(folded.surface)).toMatchObject({
      kind: "advanced",
      label: "Advanced",
      denseRows: 1,
      section: { key: "advanced", open: false, count: 2 },
    });

    const opened = operator(fixtureDocument([layer]), "layer", {
      configSections: { layer: { advanced: true } },
    });
    // Opening the fold adds its fields under its own row: the header stays at
    // the head of the section instead of dropping below what it discloses.
    expect(fieldIds(opened.surface)).toEqual([
      "title",
      "visible",
      "opacity",
      "blend",
      "style",
      ":advanced",
      "min_zoom",
      "max_zoom",
    ]);
    expect(advancedRow(opened.surface)).toMatchObject({
      label: "Advanced",
      section: { key: "advanced", open: true, count: 2 },
    });
    expect(opened.surface.configSections).toEqual({ advanced: true });
    // Min and max zoom pair on one more 2-row shelf.
    expect(opened.card.heightCells - folded.card.heightCells).toBe(2);
  });

  it("keeps an advanced field the person changed in view", () => {
    const zoomed = fixtureNode("layer", vectorLayerSpec, {
      title: "Roads",
      min_zoom: 6,
    });
    const { surface } = operator(fixtureDocument([zoomed]), "layer");
    expect(fieldIds(surface)).toContain("min_zoom");
    expect(fieldIds(surface)).not.toContain("max_zoom");
    // The row counts only what is still folded away, and its own field shows
    // beneath it rather than in the primary parameters above.
    expect(advancedRow(surface)?.section).toMatchObject({
      open: false,
      count: 1,
    });
    expect(fieldIndex(surface, ":advanced")).toBeLessThan(
      fieldIndex(surface, "min_zoom"),
    );
    expect(fieldIndex(surface, "min_zoom")).toBe(
      (surface.configFields?.length ?? 0) - 1,
    );
  });

  it("sizes the card for the fold's rows in both states", () => {
    const folded = operator(fixtureDocument([layer]), "layer");
    const opened = operator(fixtureDocument([layer]), "layer", {
      configSections: { layer: { advanced: true } },
    });
    const counted = (surface: OperatorCardSurfaceData) =>
      countConfigShelfCells(surface.configFields ?? []);
    const foldedBand = computeOperatorCardLayout(
      folded.card,
      folded.surface,
    ).configBand;
    const openedBand = computeOperatorCardLayout(
      opened.card,
      opened.surface,
    ).configBand;
    assert(foldedBand && openedBand);

    // The band the card is sized for is the one its entries describe, so the
    // tray of disclosed fields can neither be clipped nor leave a dead row.
    expect(foldedBand.heightCells).toBe(counted(folded.surface));
    expect(openedBand.heightCells).toBe(counted(opened.surface));
    // The ports sit above the band, so opening the section moves nothing.
    expect(openedBand.startRow).toBe(foldedBand.startRow);
    // Disclosed fields are min and max zoom on one 2-row shelf, nothing more.
    expect(openedBand.startRow + openedBand.heightCells).toBe(
      foldedBand.startRow + foldedBand.heightCells + 2,
    );
    expect(opened.card.heightCells - folded.card.heightCells).toBe(2);
  });

  it("names a field validation rejects", () => {
    const untitled = fixtureNode("layer", vectorLayerSpec, { title: "" });
    const { surface } = operator(fixtureDocument([untitled]), "layer");
    expect(
      surface.configFields?.find(({ id }) => id === "title")?.issue,
    ).toBeTruthy();
  });
});

describe("operator config fields: rows for composite fields", () => {
  it("grows the `Style` union with the branch it is on", () => {
    const simple = operator(
      fixtureDocument([fixtureNode("layer", vectorLayerSpec, { title: "A" })]),
      "layer",
    );
    // Header row, then Fill and Stroke width paired on one 2-row shelf.
    expect(rowsOf(simple.surface, "style")).toBe(3);

    const categorized = operator(
      fixtureDocument([
        fixtureNode("layer", vectorLayerSpec, {
          title: "A",
          style: {
            kind: "categorized_points",
            categories: [{ id: "c1", title: "Roads", color: "#ff0000" }],
          },
        }),
      ]),
      "layer",
    );
    // Header; the list's title row, one item (its title row, then Color),
    // and the "Add" row.
    expect(rowsOf(categorized.surface, "style")).toBe(1 + (1 + 3 + 1));
    expect(categorized.card.heightCells - simple.card.heightCells).toBe(3);
  });

  it("adds one item's rows for every item an object list holds", () => {
    const style = (count: number) => ({
      kind: "categorized_points",
      categories: Array.from({ length: count }, (_, index) => ({
        id: `c${index}`,
        title: `Category ${index}`,
        color: "#ff0000",
      })),
    });
    const rows = (count: number) =>
      rowsOf(
        operator(
          fixtureDocument([
            fixtureNode("layer", vectorLayerSpec, {
              title: "A",
              style: style(count),
            }),
          ]),
          "layer",
        ).surface,
        "style",
      );
    expect(rows(2)! - rows(1)!).toBe(3);
    expect(rows(3)! - rows(2)!).toBe(3);
  });

  it("never lets the config band push the ports above it", () => {
    const { card } = operator(
      fixtureDocument([
        fixtureNode("layer", vectorLayerSpec, {
          title: "A",
          style: {
            kind: "categorized_points",
            categories: [{ id: "c1", title: "Roads", color: "#ff0000" }],
          },
        }),
      ]),
      "layer",
    );
    expect(card.ports.map(({ id, rowOffset }) => [id, rowOffset])).toEqual([
      ["features", 1],
      ["layer", 1],
    ]);
  });

  it("packs consecutive fixed ports on adjacent cell rows with a single trailing gap row", () => {
    const basePort = {
      accepted_shapes: ["one"] as const,
      instance_plugs: false,
      variadic: false,
      shape: "one" as const,
      required: true,
    };
    const multiPortSpec: NodeSpec = {
      ...vectorLayerSpec,
      operator_id: "test.multi-port",
      title: "Multi-port",
      config_schema: { type: "object", properties: {} },
      inputs: [
        {
          ...basePort,
          name: "source",
          title: "Source",
          direction: "input",
          kind: "artifact",
          artifact_type: { id: "scalar.text", schema_version: 1 },
        },
        {
          ...basePort,
          name: "engine",
          title: "Engine",
          direction: "input",
          kind: "service",
          service_contracts: [{ id: "svc.demo", version: 1 }],
        },
      ],
      outputs: [
        {
          ...basePort,
          name: "first",
          title: "First",
          direction: "output",
          kind: "artifact",
          artifact_type: { id: "scalar.text", schema_version: 1 },
        },
        {
          ...basePort,
          name: "second",
          title: "Second",
          direction: "output",
          kind: "artifact",
          artifact_type: { id: "scalar.text", schema_version: 1 },
        },
        {
          ...basePort,
          name: "third",
          title: "Third",
          direction: "output",
          kind: "artifact",
          artifact_type: { id: "scalar.text", schema_version: 1 },
        },
      ],
    };
    const { cards } = buildOperatorCardsAndSurfaces(
      fixtureDocument([fixtureNode("multi", multiPortSpec, {})]),
      { ...richRegistry, nodes: [...richRegistry.nodes, multiPortSpec] },
    );
    const card = cards.find((candidate) => candidate.id === "multi");
    assert(card);
    expect(card.ports.map(({ id, rowOffset }) => [id, rowOffset])).toEqual([
      ["source", 1],
      ["engine", 2],
      ["first", 1],
      ["second", 2],
      ["third", 3],
    ]);
    // Row 0 header, rows 1..3 ports, row 4 trailing bottom gap.
    expect(card.heightCells).toBe(5);
  });
});

describe("operator execution appendix layout", () => {
  const sampleOutputs = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      port: `out_${index}`,
      label: `Output ${index + 1}`,
      count: 1,
      kind: "single" as const,
      typeLabel: "Text",
      toneColor: "light-dark(#b46735, #e88a50)",
      artifactIds: [`art-${index}`],
    }));

  it("sizes expanded outputs accurately up to 6 rows and caps at 8 cells", () => {
    expect(
      appendixExpandedHeightCells({
        kind: "output",
        heightCells: 0,
        outputs: sampleOutputs(1),
      }),
    ).toBe(3);
    expect(
      appendixExpandedHeightCells({
        kind: "output",
        heightCells: 0,
        outputs: sampleOutputs(2),
      }),
    ).toBe(4);
    expect(
      appendixExpandedHeightCells({
        kind: "output",
        heightCells: 0,
        outputs: sampleOutputs(3),
      }),
    ).toBe(5);
    expect(
      appendixExpandedHeightCells({
        kind: "output",
        heightCells: 0,
        outputs: sampleOutputs(6),
      }),
    ).toBe(8);
    expect(
      appendixExpandedHeightCells({
        kind: "output",
        heightCells: 0,
        outputs: sampleOutputs(9),
      }),
    ).toBe(8);
    expect(
      appendixExpandedHeightCells({
        kind: "error",
        heightCells: 0,
      }),
    ).toBe(4);
    expect(
      appendixExpandedHeightCells({
        kind: "output",
        heightCells: 0,
      }),
    ).toBe(4);
  });

  it("shrinks the card cleanly when the appendix collapses and expands to fit outputs", () => {
    const node = fixtureNode("ask", askModelSpec, {
      base_url: "https://api.example.test/v1",
    });
    const base = operator(fixtureDocument([node]), "ask");
    const expanded = operator(fixtureDocument([node]), "ask", {
      nodeRunState: {
        ask: {
          status: "done",
          appendix: {
            kind: "output",
            title: "Outputs",
            kindBadge: "Output",
            heightCells: 4,
            summaryText: "5 outputs · 5 items",
            itemCount: 5,
            outputs: sampleOutputs(5),
          },
        },
      },
    });
    const collapsed = operator(fixtureDocument([node]), "ask", {
      collapsedAppendices: new Set(["ask"]),
      nodeRunState: {
        ask: {
          status: "done",
          appendix: {
            kind: "output",
            title: "Outputs",
            kindBadge: "Output",
            heightCells: 7,
            summaryText: "5 outputs · 5 items",
            itemCount: 5,
            outputs: sampleOutputs(5),
          },
        },
      },
    });

    // Without an appendix, config shelves take 1 tail cell; 7-cell appendix adds 6 cells.
    expect(expanded.surface.appendix?.heightCells).toBe(7);
    expect(expanded.card.heightCells).toBe(base.card.heightCells + 6);
    // Collapsed appendix uses 2 cells (1 more than the 1 config tail cell).
    expect(collapsed.surface.appendix?.collapsed).toBe(true);
    expect(collapsed.card.heightCells).toBe(base.card.heightCells + 1);
    expect(expanded.card.heightCells - collapsed.card.heightCells).toBe(5);
  });

  it("uses clean non-jargon fallback title when only saved appendix_height exists", () => {
    const savedNode = {
      ...fixtureNode("ask", askModelSpec),
      layout: { width: 300, body_height: null, appendix_height: 120 },
    };
    const { surface } = operator(fixtureDocument([savedNode]), "ask");
    expect(surface.appendix).toMatchObject({
      kind: "output",
      title: "Outputs",
      heightCells: 5,
    });
  });
});

describe("schema builder plug ports", () => {
  const schemaType = { id: "json.schema", schema_version: 1 };

  const schemaBuilderSpec: NodeSpec = {
    pack_slugs: [],
    task_slugs: [],
    role: "operator",
    operator_id: "schema.builder",
    operator_version: 1,
    title: "Schema Builder",
    description: "",
    plugin_slug: "builtin.schema",
    catalog_visible: true,
    origin: "builtin",
    runnable: true,
    input_schema: {},
    output_schema: {},
    inputs: [
      fixturePort("schemas", {
        title: "Answer format",
        artifact_type: schemaType,
        shape: "many",
        accepted_shapes: ["one"],
        required: false,
        variadic: true,
        instance_plugs: true,
      }),
      fixturePort("trigger"),
      fixturePort("extra"),
    ],
    outputs: [
      fixturePort("json_schema", {
        direction: "output",
        artifact_type: schemaType,
      }),
    ],
    config_schema: {},
  };

  const collectSpec: NodeSpec = {
    ...schemaBuilderSpec,
    operator_id: "test.collector",
    title: "Collect",
    inputs: [
      fixturePort("items", {
        title: "Items",
        artifact_type: { id: "scalar.text", schema_version: 1 },
        shape: "many",
        accepted_shapes: ["many"],
        required: false,
        instance_plugs: true,
      }),
    ],
    outputs: [
      fixturePort("sequence", {
        direction: "output",
        artifact_type: { id: "scalar.text", schema_version: 1 },
        shape: "many",
      }),
    ],
  };

  const registry: NodeRegistry = {
    ...richRegistry,
    nodes: [...richRegistry.nodes, schemaBuilderSpec, collectSpec],
  };

  const builder = (
    id: string,
    fields: Record<string, unknown>[],
    plugs: { port: string; id: string }[],
  ) => ({
    ...fixtureNode(id, schemaBuilderSpec, { fields }),
    input_plugs: plugs,
  });

  const build = (nodes: Parameters<typeof fixtureDocument>[0]) =>
    buildOperatorCardsAndSurfaces(fixtureDocument(nodes), registry);

  it("labels a schema builder's plugs with their field names and offers no add row", () => {
    const { cards, surfaces } = build([
      builder(
        "builder",
        [
          {
            id: "customer",
            name: "Customer",
            kind: "schema",
            required: true,
            description: "",
          },
          {
            id: "lines",
            name: "",
            kind: "sequence",
            item_kind: "schema",
            required: false,
            description: "",
          },
          {
            id: "notes",
            name: "Notes",
            kind: "string",
            required: false,
            description: "",
          },
        ],
        [
          { port: "schemas", id: "customer" },
          { port: "schemas", id: "by-hand" },
          { port: "schemas", id: "spare" },
        ],
      ),
    ]);

    const surface = surfaces.get("builder");
    const group =
      surface?.kind === "operator" ? surface.instancePlugGroups?.[0] : null;
    expect(group?.portName).toBe("schemas");
    expect(group?.canAdd).toBe(false);
    expect(group?.plugs.map((plug) => [plug.plugId, plug.label])).toEqual([
      ["customer", "Customer"],
      ["by-hand", "Unnamed field"],
      // A plug no field uses keeps the label of its place.
      ["spare", "Answer format #3"],
    ]);

    const card = cards.find((candidate) => candidate.id === "builder");
    expect(
      card?.ports
        .filter((port) => port.id.startsWith("schemas::"))
        .map((port) => [port.id, port.name]),
    ).toEqual([
      ["schemas::customer", "Customer"],
      ["schemas::by-hand", "Unnamed field"],
      ["schemas::spare", "Answer format #3"],
    ]);
  });

  it("shows no plug group at all when no field takes a connected format", () => {
    const { cards, surfaces } = build([
      builder(
        "builder",
        [
          {
            id: "notes",
            name: "Notes",
            kind: "string",
            required: false,
            description: "",
          },
        ],
        [],
      ),
    ]);
    const surface = surfaces.get("builder");
    expect(surface?.kind === "operator" && surface.instancePlugGroups).toEqual(
      [],
    );
    const card = cards.find((candidate) => candidate.id === "builder");
    expect(
      card?.ports.filter((port) => port.id.startsWith("schemas::")),
    ).toEqual([]);
  });

  it("keeps the card height right without the add row", () => {
    const { cards } = build([
      builder(
        "one",
        [
          {
            id: "customer",
            name: "Customer",
            kind: "schema",
            required: false,
            description: "",
          },
        ],
        [{ port: "schemas", id: "customer" }],
      ),
      builder(
        "none",
        [
          {
            id: "notes",
            name: "Notes",
            kind: "string",
            required: false,
            description: "",
          },
        ],
        [],
      ),
    ]);
    const one = cards.find((candidate) => candidate.id === "one");
    const none = cards.find((candidate) => candidate.id === "none");
    // One plug row plus the separator row under the group; the add row is gone.
    expect(one && none && one.heightCells - none.heightCells).toBe(2);
  });

  it("keeps other nodes' instance plugs exactly as before", () => {
    const collect = {
      ...fixtureNode("collect", collectSpec),
      input_plugs: [
        { port: "items", id: "plug-a" },
        { port: "items", id: "plug-b" },
      ],
    };
    const { cards, surfaces } = build([collect]);

    const surface = surfaces.get("collect");
    const group =
      surface?.kind === "operator" ? surface.instancePlugGroups?.[0] : null;
    expect(group?.canAdd).toBe(true);
    expect(group?.plugs.map((plug) => plug.label)).toEqual([
      "Items #1",
      "Items #2",
    ]);

    const card = cards.find((candidate) => candidate.id === "collect");
    expect(
      card?.ports
        .filter((port) => port.id.startsWith("items::"))
        .map((port) => [port.id, port.name]),
    ).toEqual([
      ["items::plug-a", "Items #1"],
      ["items::plug-b", "Items #2"],
    ]);
  });
});

it.each([
  ["ocr.detect_tiff_text", 1, true],
  ["ocr.split_tiff_windows", 1, true],
  ["ocr.detect_tiff_text_in_windows", 1, true],
  ["ocr.detect_tiff_text", 2, false],
  ["ocr.split_tiff_windows", 2, false],
  ["ocr.recognize_tiff_text", 1, false],
  ["sequence.apply_corrections", 1, false],
  ["value.apply_correction", 1, false],
] as const)(
  "uses the retired version for the Legacy badge on %s@%i regardless of catalog visibility",
  (operator_id, operator_version, retired) => {
    const spec = { ...askModelSpec, operator_id, operator_version };
    const document = fixtureDocument([fixtureNode("step", spec)]);

    const cards = [false, true].map((catalog_visible) =>
      buildOperatorCardsAndSurfaces(document, {
        ...richRegistry,
        nodes: [{ ...spec, catalog_visible }],
      }),
    );

    for (const { surfaces } of cards) {
      const surface = surfaces.get("step");
      assert(surface?.kind === "operator");
      expect(!!surface.legacy).toBe(retired);
    }
    expect(cards[0]?.cards).toEqual(cards[1]?.cards);
  },
);

const areaSpec: NodeSpec = {
  ...askModelSpec,
  operator_id: "image.select_tiff_window",
  operator_version: 1,
  inputs: [fixturePort("tiff")],
  outputs: [
    fixturePort("window", { direction: "output", title: "Selected area" }),
  ],
  config_schema: {
    type: "object",
    properties: {
      scope: { type: "string", enum: ["Whole TIFF page", "Selected area"] },
      page: { type: "integer" },
    },
  },
};
it("reserves the entire empty step before placing its output", () => {
  const registry = { ...richRegistry, nodes: [areaSpec] };

  const size = freshOperatorCardSize(areaSpec, registry);

  expect(size).toEqual({ width: 300, height: 425 });
});

it.each(["Whole TIFF page", "Selected area"])(
  "reserves 17 cells for %s despite a saved appendix",
  (scope) => {
    const node = {
      ...fixtureNode("area", areaSpec, { scope }),
      layout: { appendix_height: 225 },
    };
    const registry = { ...richRegistry, nodes: [areaSpec] };

    const result = buildOperatorCardsAndSurfaces(
      fixtureDocument([node]),
      registry,
      {
        nodeRunState: {
          area: {
            appendix: {
              kind: "output",
              title: "Outputs",
              summaryText: "",
              heightCells: 4,
              kindBadge: "Output",
            },
          },
        },
      },
    );

    expect(result.cards[0]).toMatchObject({
      heightCells: 17,
      widthCells: 12,
      ports: expect.arrayContaining([
        expect.objectContaining({ id: "tiff", name: "Scan" }),
      ]),
    });
    expect(result.surfaces.get("area")).toMatchObject({
      areaPreview: { bandCells: 12 },
      appendix: null,
    });
  },
);
it("gives spare height to the picture and keeps errors", () => {
  const node = {
    ...fixtureNode("area", areaSpec),
    layout: { body_height: 500 },
  };
  const registry = { ...richRegistry, nodes: [areaSpec] };

  const result = buildOperatorCardsAndSurfaces(
    fixtureDocument([node]),
    registry,
    {
      nodeRunState: {
        area: {
          appendix: {
            kind: "error",
            title: "Error",
            summaryText: "Failed",
            heightCells: 4,
            kindBadge: "Error",
          },
        },
      },
    },
  );

  expect(result.surfaces.get("area")).toMatchObject({
    areaPreview: { bandCells: 16 },
    appendix: { kind: "error" },
  });
});
