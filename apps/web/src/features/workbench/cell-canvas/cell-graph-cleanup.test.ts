import { describe, expect, it } from "vitest";

import type {
  ArtifactTypeSpec,
  CanvasCard,
  CanvasGraph,
  CanvasNote,
  NodeRegistry,
  NodeSpec,
  Port,
} from "@/lib/api";

import {
  applyGraphCommandNormalized,
  createCanvasDraft,
  emptyCanvasDocument,
  type AuthoredGraphDocument,
  type AuthoredGraphEdge,
  type AuthoredGraphNode,
  type AuthoredGraphOrigin,
  type GraphCommand,
} from "../authoring/graph-document";

import { findArtifactMergeSuggestions } from "./cell-artifact-stacking";
import { cellGraphFromAuthoredDocument } from "./cell-document-adapter";
import {
  buildCleanupUndoPlan,
  mergeCleanupUndoSnapshots,
  planCellGraphCleanup,
  type CellCleanupOptions,
} from "./cell-graph-cleanup";
import { CELL_SIZE, type CellCardModel } from "./cell-model";
import { DEFAULT_CELL_ROUTING } from "./cell-look";
import { routeCellGraph } from "./cell-router";

// --- The catalog ------------------------------------------------------------

const algorithms = ["flow", "compact", "vertical", "lanes"] as const;

const PNG = { id: "image.png", schema_version: 1 };
const MD = { id: "text.markdown", schema_version: 1 };
const TABLE = { id: "table.data", schema_version: 1 };
const TIFF = { id: "file.tiff", schema_version: 1 };
const REGIONS = { id: "ocr.tiff_text_regions", schema_version: 1 };
const SCALAR_INT = { id: "scalar.integer", schema_version: 1 };
const MAP = { id: "geo.map_layer", schema_version: 1 };

function catalogEntry(
  key: { id: string; schema_version: number },
  preview: ArtifactTypeSpec["preview_kind"],
): ArtifactTypeSpec {
  return {
    key,
    title: key.id,
    preview_kind: preview,
    bundle: { format: "inline-json", version: 1 },
    field_projections: [],
    payload_schema: {},
  };
}

function port(name: string, overrides: Partial<Port> = {}): Port {
  return {
    name,
    title: name,
    kind: "artifact",
    direction: "input",
    artifact_type: MD,
    accepted_shapes: ["one"],
    shape: "one",
    instance_plugs: false,
    required: false,
    ...overrides,
  } as Port;
}

function servicePort(name: string, overrides: Partial<Port> = {}): Port {
  return port(name, {
    kind: "service",
    artifact_type: null,
    service_contracts: [{ id: "engine.contract", version: 1 }],
    ...overrides,
  });
}

function nodeSpec(
  operatorId: string,
  inputs: Port[],
  outputs: Port[],
  overrides: Partial<NodeSpec> = {},
): NodeSpec {
  return {
    operator_id: operatorId,
    operator_version: 1,
    title: operatorId,
    description: "",
    role: "operator",
    origin: "builtin",
    runnable: true,
    catalog_visible: true,
    plugin_slug: "test",
    pack_slugs: [],
    task_slugs: [],
    input_schema: {},
    output_schema: {},
    config_schema: {},
    inputs,
    outputs,
    ...overrides,
  };
}

const NAME_FORM: NodeSpec["config_schema"] = {
  type: "object",
  required: ["name"],
  properties: {
    name: { type: "string", title: "Name" },
    required: { type: "boolean", title: "Required", default: true },
    description: { type: "string", title: "Description" },
  },
};

function standInPort(direction: Port["direction"]): Port {
  return port("value", {
    title: "Value",
    direction,
    artifact_type: null,
    artifact_type_variable: "T",
    required: true,
  });
}

const registry: NodeRegistry = {
  areas: [],
  tasks: [],
  packs: [],
  plugins: [],
  artifact_conversions: [],
  artifact_types: [
    catalogEntry(PNG, "image"),
    catalogEntry(MD, "markdown"),
    catalogEntry(TABLE, "table"),
    catalogEntry(TIFF, "tiff"),
    catalogEntry(REGIONS, "tiff-text"),
    catalogEntry(SCALAR_INT, "text"),
    catalogEntry(MAP, "map"),
  ],
  nodes: [
    // Stand-ins for the steps that feed a page and take its results, each with
    // the name form the measured canvas gave them.
    nodeSpec("test.source", [], [standInPort("output")], {
      config_schema: NAME_FORM,
    }),
    nodeSpec("test.sink", [standInPort("input")], [], {
      config_schema: NAME_FORM,
    }),
    nodeSpec(
      "text.template",
      [
        "filename",
        "index",
        "volume",
        "context",
        "text",
        "next_text",
        "prev_text",
        "hints",
        "retry_error",
        "variables",
      ].map((name) => port(name)),
      [port("text", { direction: "output" })],
    ),
    nodeSpec(
      "extract.structured",
      [
        port("text"),
        port("document"),
        port("json_schema"),
        servicePort("extractor"),
      ],
      [port("data", { direction: "output" })],
    ),
    nodeSpec(
      "llm.structured_extractor",
      [],
      [servicePort("extractor", { direction: "output" })],
      { role: "provider" },
    ),
    nodeSpec(
      "json.check_continuity",
      [
        port("data"),
        port("previous_context"),
        port("filename"),
        port("volume"),
      ],
      ["data", "issues", "valid"].map((name) =>
        port(name, { direction: "output" }),
      ),
    ),
    nodeSpec(
      "json.select",
      [port("data")],
      [port("data", { direction: "output" })],
    ),
    // Reads a document picture through a service and hands back markdown.
    nodeSpec(
      "test.document_ocr",
      [port("document", { artifact_type: PNG }), servicePort("engine")],
      [port("markdown", { direction: "output", artifact_type: MD })],
    ),
    // A provider: it stores nothing, so every output is a service.
    nodeSpec(
      "test.mistral_provider",
      [],
      [servicePort("engine", { direction: "output" })],
      { role: "provider" },
    ),
    nodeSpec(
      "test.extract_table",
      [port("markdown", { artifact_type: MD })],
      [port("table", { direction: "output", artifact_type: TABLE })],
    ),
    nodeSpec(
      "test.recognize",
      [port("regions", { artifact_type: REGIONS }), servicePort("engine")],
      [port("text", { direction: "output", artifact_type: MD })],
    ),
    nodeSpec(
      "test.transliterate",
      [port("regions", { artifact_type: REGIONS }), servicePort("engine")],
      [port("text_out", { direction: "output", artifact_type: MD })],
    ),
    nodeSpec(
      "test.read_png",
      [],
      [port("png", { direction: "output", artifact_type: PNG })],
    ),
    nodeSpec(
      "test.counter",
      [],
      [port("count", { direction: "output", artifact_type: SCALAR_INT })],
    ),
  ],
  service_contracts: [{ id: "engine.contract", version: 1, title: "Engine" }],
};

// --- Fixtures ---------------------------------------------------------------

/** A saved node with the layout a drag leaves behind, unless told otherwise. */
function node(
  id: string,
  operatorId: string,
  x: number,
  y: number,
  overrides: Partial<AuthoredGraphNode> = {},
): AuthoredGraphNode {
  return {
    id,
    kind: "builtin",
    operator_id: operatorId,
    operator_version: 1,
    position: { x, y },
    // Bloated on purpose: cleanup takes a card back to its 300px default.
    layout: { width: 525, body_height: 250, appendix_height: null },
    artifact_type_bindings: [],
    input_plugs: [],
    config: {},
    refresh_generation: 0,
    ...overrides,
  };
}

function sizedNode(
  id: string,
  operatorId: string,
  x: number,
  y: number,
): AuthoredGraphNode {
  return node(id, operatorId, x, y, { layout: null });
}

function edge(
  id: string,
  fromNode: string,
  fromPort: string,
  toNode: string,
  toPort: string,
  overrides: Partial<AuthoredGraphEdge> = {},
): AuthoredGraphEdge {
  return {
    id,
    from_node: fromNode,
    from_port: fromPort,
    to_node: toNode,
    to_port: toPort,
    to_plug: null,
    enabled: true,
    collection_mode: "direct",
    projection: null,
    conversion_path: [],
    route_offset: null,
    ...overrides,
  };
}

/** The card-to-plug wire: this card's artifact fills that node's input. */
function origin(
  id: string,
  cardIds: readonly string[],
  toNode: string,
  toPort: string,
  key: { id: string; schema_version: number },
): AuthoredGraphOrigin {
  return {
    id,
    source_card_ids: cardIds,
    to_node: toNode,
    to_port: toPort,
    to_plug: null,
    value: {
      artifact_id: `artifact-${cardIds[0]}`,
      artifact_type: key.id,
      schema_version: key.schema_version,
    },
    role: "constant",
    collection_mode: "direct",
    conversion_path: [],
  };
}

function cardNode(
  id: string,
  x: number,
  y: number,
  key: { id: string; schema_version: number } | null,
  layout: { width?: number; bodyHeight?: number } | null = null,
): CanvasCard {
  return {
    id,
    graph_id: null,
    position: { x, y },
    layout: layout && {
      width: layout.width ?? null,
      body_height: layout.bodyHeight ?? null,
      appendix_height: null,
    },
    mode: null,
    title: null,
    source: key && {
      kind: "artifact",
      artifact_ref: {
        artifact_id: `artifact-${id}`,
        artifact_type: key.id,
        schema_version: key.schema_version,
      },
    },
  };
}

/** The line from a step's output into the card that shows it. */
interface Follow {
  readonly source: string;
  readonly port: string;
  readonly cardId: string;
  readonly bend: { x: number; y: number } | null;
}

function link(
  source: string,
  port: string,
  cardId: string,
  bend: Follow["bend"] = null,
): Follow {
  return { source, port, cardId, bend };
}

type OutputValues = NonNullable<CellCleanupOptions["cardOutputValues"]>;

/** Cards and notes for a canvas, and what the following cards last showed. */
interface CardLayer {
  readonly cards: readonly CanvasCard[];
  readonly notes: readonly CanvasNote[];
  readonly outputs: OutputValues;
}

function makeCardLayer(
  cards: readonly CanvasCard[],
  follows: readonly Follow[] = [],
  notes: readonly CanvasNote[] = [],
): CardLayer {
  const outputs = new Map<string, ReturnType<OutputValues["get"]> & object>();
  return {
    outputs,
    notes,
    cards: cards.map((card) => {
      const follow = follows.find(({ cardId }) => cardId === card.id);
      if (!follow) return card;
      if (card.source?.kind === "artifact") {
        const { artifact_type, schema_version } = card.source.artifact_ref;
        outputs.set(card.id, {
          artifactTypeId: artifact_type,
          schemaVersion: schema_version,
          shape: "one",
        });
      }
      return {
        ...card,
        source: {
          kind: "output",
          node_id: follow.source,
          port: follow.port,
          projection: null,
          route_offset: follow.bend,
        },
      };
    }),
  };
}

function documentOf(
  nodes: AuthoredGraphNode[],
  edges: AuthoredGraphEdge[] = [],
  origins: AuthoredGraphOrigin[] = [],
): AuthoredGraphDocument {
  return {
    ...emptyCanvasDocument(),
    name: "Cleanup",
    nodes,
    edges,
    origins,
  };
}

function note(
  id: string,
  x: number,
  y: number,
  width = 250,
  height = 125,
): CanvasNote {
  return {
    id,
    graph_id: null,
    position: { x, y },
    layout: { width, height },
    text: id,
    color: "#475569",
  };
}

function graph(
  id: string,
  empty_position: CanvasGraph["empty_position"] = null,
) {
  return { id, name: id, color: "#475569", empty_position };
}

// --- Reading the plan back as a canvas --------------------------------------

function applyCommands(
  document: AuthoredGraphDocument,
  commands: readonly GraphCommand[],
): AuthoredGraphDocument {
  return commands.reduce(
    (current, command) => applyGraphCommandNormalized(current, command),
    document,
  );
}

/** Drop every projection the adapters add, so two documents compare fairly. */
function normalize(document: AuthoredGraphDocument): AuthoredGraphDocument {
  return applyGraphCommandNormalized(document, {
    kind: "replace_document",
    document,
  });
}

interface Canvas {
  readonly document: AuthoredGraphDocument;
  readonly outputs: OutputValues;
  readonly cards: ReadonlyMap<string, CellCardModel>;
  readonly scene: ReturnType<typeof cellGraphFromAuthoredDocument>;
}

/**
 * The canvas the plan produces, every card read back the way the canvas reads it.
 * Assertions are made on cells, ports, and routes because that is what a person
 * actually sees.
 */
function canvasOf(
  document: AuthoredGraphDocument,
  outputs: OutputValues = new Map(),
): Canvas {
  const scene = cellGraphFromAuthoredDocument(document, registry, {
    cardOutputValues: outputs,
  });
  return {
    document,
    outputs,
    scene,
    cards: new Map(scene.graph.cards.map((card) => [card.id, card])),
  };
}

interface Scenario {
  readonly source: AuthoredGraphDocument;
  readonly cardState: CardLayer;
}

const NO_CARDS = makeCardLayer([]);

function planned(
  source: AuthoredGraphDocument,
  layer: CardLayer = NO_CARDS,
  options?: CellCleanupOptions,
) {
  const { cards, notes, outputs } = layer;
  return tidied(canvasOf({ ...source, cards, notes }, outputs), options);
}

/** Tidy a canvas up and read the outcome back. */
function tidied(before: Canvas, options: CellCleanupOptions = {}) {
  const plan = planCellGraphCleanup(before.document, registry, {
    cardOutputValues: before.outputs,
    ...options,
  });
  return {
    plan,
    before,
    after: canvasOf(
      applyCommands(before.document, plan.graphCommands),
      before.outputs,
    ),
  };
}

function plannedScenario(scenario: Scenario, options?: CellCleanupOptions) {
  return planned(scenario.source, scenario.cardState, options);
}

function cardOf(canvas: Canvas, id: string): CellCardModel {
  const card = canvas.cards.get(id);
  if (!card) throw new Error(`the canvas has no card ${id}`);
  return card;
}

function portRow(
  card: CellCardModel,
  id: string,
  direction?: "input" | "output",
): number {
  const port = card.ports.find(
    (entry) => entry.id === id && (!direction || entry.direction === direction),
  );
  if (!port) throw new Error(`card ${card.id} has no port ${id}`);
  return port.rowOffset;
}

/** Do two cards' rectangles meet once each gets `marginCells` of port gutter? */
function overlaps(
  a: CellCardModel,
  b: CellCardModel,
  marginCells: number,
): boolean {
  return (
    a.col - marginCells < b.col + b.widthCells + marginCells &&
    b.col - marginCells < a.col + a.widthCells + marginCells &&
    a.row - marginCells < b.row + b.heightCells + marginCells &&
    b.row - marginCells < a.row + a.heightCells + marginCells
  );
}

function foreground(canvas: Canvas): CellCardModel[] {
  return [...canvas.cards.values()].filter(
    (card) => card.kind && !["annotation", "graph"].includes(card.kind),
  );
}

/** The same round trip the canvas makes before it offers to pile cards up. */
function mergeSuggestions(canvas: Canvas) {
  return findArtifactMergeSuggestions(
    [...canvas.cards.values()],
    canvas.scene.surfaceById,
    () => true,
  );
}

function clashes(
  cards: readonly CellCardModel[],
  marginCells: number,
): string[] {
  const found: string[] = [];
  for (let left = 0; left < cards.length; left += 1) {
    for (let right = left + 1; right < cards.length; right += 1) {
      const a = cards[left] as CellCardModel;
      const b = cards[right] as CellCardModel;
      if (overlaps(a, b, marginCells)) found.push(`${a.id} / ${b.id}`);
    }
  }
  return found;
}

// --- 1. One pipeline, read left to right ------------------------------------

describe("planCellGraphCleanup: a single pipeline", () => {
  /**
   * [Image Card] --origin--> [Document OCR] (+ [Mistral Provider] on its
   * service input) --link--> [Markdown Card] --origin--> [Extract Table]
   * --link--> [Table Card]
   */
  function scenario() {
    const source = documentOf(
      [
        node("ocr", "test.document_ocr", 1000, 410),
        node("mistral", "test.mistral_provider", 1010, 700),
        node("extract", "test.extract_table", 1500, 405),
      ],
      [edge("ocr-engine", "mistral", "engine", "ocr", "engine")],
      [
        origin("ocr-image", ["image-card"], "ocr", "document", PNG),
        origin(
          "extract-markdown",
          ["markdown-card"],
          "extract",
          "markdown",
          MD,
        ),
      ],
    );
    const cardState = makeCardLayer(
      [
        cardNode("image-card", 700, 400, PNG),
        cardNode("markdown-card", 900, 380, MD, {
          width: 1200,
          bodyHeight: 600,
        }),
        cardNode("table-card", 1400, 420, TABLE, {
          width: 1200,
          bodyHeight: 900,
        }),
      ],
      [
        link("ocr", "markdown", "markdown-card"),
        link("extract", "table", "table-card"),
      ],
    );
    return { source, cardState };
  }

  it("resizes every card to the size its kind is worth", () => {
    const { plan, after } = plannedScenario(scenario());
    expect(cardOf(after, "markdown-card")).toMatchObject({
      widthCells: 16,
      heightCells: 12,
    });
    expect(cardOf(after, "table-card")).toMatchObject({
      widthCells: 20,
      heightCells: 12,
    });
    // A bloated operator goes back to the 300px card the band computes itself.
    expect(cardOf(after, "ocr")).toMatchObject({ widthCells: 12 });
    expect(
      after.document.nodes.find((entry) => entry.id === "ocr")?.layout,
    ).toBeNull();
    expect(
      after.document.nodes.find((entry) => entry.id === "extract")?.layout,
    ).toBeNull();
    expect(
      after.document.cards.find((entry) => entry.id === "markdown-card")
        ?.layout,
    ).toEqual({ width: 400, body_height: 300, appendix_height: null });
    expect(plan.affectedCardCount).toBe(6);
  });

  it("reads strictly left to right", () => {
    const { after } = plannedScenario(scenario());
    const columns = [
      "image-card",
      "ocr",
      "markdown-card",
      "extract",
      "table-card",
    ].map((id) => cardOf(after, id).col);
    expect([...columns].sort((a, b) => a - b)).toEqual(columns);
    expect(new Set(columns).size).toBe(columns.length);
  });

  it("tucks the single-consumer provider under the head card, right-aligned", () => {
    const { after } = plannedScenario(scenario());
    const ocr = cardOf(after, "ocr");
    const image = cardOf(after, "image-card");
    const provider = cardOf(after, "mistral");
    // The provider holds no column of its own: it shares the head's.
    const headColumnRight = Math.max(
      ...foreground(after)
        .filter((card) => card.col < ocr.col)
        .map((card) => card.col + card.widthCells),
    );
    expect(provider.col + provider.widthCells).toBe(headColumnRight);
    // It reads underneath the card above it, in the same column, not a new row
    // of the pipeline: the trunk still starts at the corner it had.
    expect(provider.row).toBeGreaterThanOrEqual(
      image.row + image.heightCells + 2,
    );
    expect(image.col).toBe(28);
    expect(image.row).toBe(15);
    // ...and its wire runs straight into the card it serves.
    expect(provider.col + provider.widthCells).toBeLessThanOrEqual(ocr.col);
  });

  it("keeps the trunk on one baseline instead of staircasing it", () => {
    const { after } = plannedScenario(scenario());
    const rows = [
      "image-card",
      "ocr",
      "markdown-card",
      "extract",
      "table-card",
    ].map((id) => cardOf(after, id).row);
    expect(new Set(rows).size).toBe(1);
  });

  it("leaves no card, or the port cells around it, on top of another", () => {
    const { after } = plannedScenario(scenario());
    const cards = foreground(after);
    expect(cards).toHaveLength(6);
    // One cell of margin is where a card's ports and their wells live.
    expect(clashes(cards, 1)).toEqual([]);
  });

  it("never offers a merge seam between cards that only look paired", () => {
    const { after } = plannedScenario(scenario());
    expect(mergeSuggestions(after)).toEqual([]);
  });

  it("routes every pipe without pushing one below the glass", () => {
    const { after } = plannedScenario(scenario());
    const routed = routeCellGraph(after.scene.graph, {
      exits: "side",
      underCards: "avoid",
      depth: true,
    });
    expect(routed.pipes.size).toBe(after.scene.graph.pipes.length);
    expect(after.scene.graph.pipes.length).toBeGreaterThan(0);
    expect(routed.maxDepthUsed).toBe(0);
  });

  it("keeps the corner the canvas had", () => {
    const { before, after } = plannedScenario(scenario());
    const corner = (canvas: Canvas) => ({
      col: Math.min(...foreground(canvas).map((card) => card.col)),
      row: Math.min(...foreground(canvas).map((card) => card.row)),
    });

    expect(corner(after)).toEqual(corner(before));
  });

  it("sees one experiment and reports the box it filled", () => {
    const { plan, after } = plannedScenario(scenario());
    expect(plan.experimentCount).toBe(1);
    expect(plan.changed).toBe(true);
    const cards = foreground(after);
    expect(plan.bounds).toEqual({
      x: Math.min(...cards.map((card) => card.col)) * CELL_SIZE,
      y: Math.min(...cards.map((card) => card.row)) * CELL_SIZE,
      width:
        (Math.max(...cards.map((card) => card.col + card.widthCells)) -
          Math.min(...cards.map((card) => card.col))) *
        CELL_SIZE,
      height:
        (Math.max(...cards.map((card) => card.row + card.heightCells)) -
          Math.min(...cards.map((card) => card.row))) *
        CELL_SIZE,
    });
  });
});

// --- 2. Branches and several experiments ------------------------------------

describe("planCellGraphCleanup: shared services", () => {
  function twoTexts() {
    return documentOf(
      [
        sizedNode("a", "text.template", 0, 0),
        sizedNode("b", "text.template", 0, 600),
        sizedNode("first", "llm.structured_extractor", 0, 250),
        sizedNode("second", "llm.structured_extractor", 0, 950),
        ...["first-a", "first-b", "second-a", "second-b"].map((id, i) =>
          sizedNode(id, "extract.structured", 500, i * 375),
        ),
      ],
      ["first", "second"].flatMap((provider) =>
        ["a", "b"].flatMap((text) => {
          const reader = provider + "-" + text;
          return [
            edge("text-" + reader, text, "text", reader, "text"),
            edge(
              "service-" + reader,
              provider,
              "extractor",
              reader,
              "extractor",
            ),
          ];
        }),
      ),
    );
  }

  it.each([
    {
      tuckProviders: true,
      order: ["first-a", "second-a", "first-b", "second-b"],
    },
    {
      tuckProviders: false,
      order: ["first-a", "first-b", "second-a", "second-b"],
    },
  ])(
    "orders the readers of two shared extractors with tuckProviders=$tuckProviders",
    ({ tuckProviders, order }) => {
      const source = twoTexts();

      const { after } = planned(source, NO_CARDS, {
        params: { tuckProviders },
      });

      const readers = foreground(after)
        .filter((card) => card.id.includes("-"))
        .sort((a, b) => a.row - b.row);
      expect(readers.map((card) => card.id)).toEqual(order);
    },
  );

  it.each(algorithms)(
    "settles and undoes the shared services in %s",
    (algorithm) => {
      const source = twoTexts();
      const options = { params: { algorithm } };

      const { plan, before, after } = planned(source, NO_CARDS, options);

      expect(clashes(foreground(after), 1)).toEqual([]);
      expect(after.document.edges).toEqual(before.document.edges);

      const repeat = tidied(after, options);

      expect(repeat.plan.changed).toBe(false);

      const undo = buildCleanupUndoPlan(after.document, plan.undoSnapshot);
      const restored = applyCommands(after.document, undo.graphCommands);

      expect(normalize(restored)).toEqual(normalize(before.document));
    },
  );
});

describe("planCellGraphCleanup: branches and stacked experiments", () => {
  function scenario() {
    const source = documentOf(
      [
        sizedNode("top", "test.read_png", 300, -200),
        node("recognize", "test.recognize", 700, 780),
        node("reader-a", "test.mistral_provider", 450, 900),
        node("transliterate", "test.transliterate", 700, 1010),
        node("reader-b", "test.mistral_provider", 430, 1130),
      ],
      [
        edge("recognize-a", "reader-a", "engine", "recognize", "engine"),
        edge(
          "transliterate-b",
          "reader-b",
          "engine",
          "transliterate",
          "engine",
        ),
      ],
      [
        origin("recognize-scan", ["tiff-card"], "recognize", "regions", TIFF),
        origin(
          "transliterate-scan",
          ["tiff-card"],
          "transliterate",
          "regions",
          TIFF,
        ),
      ],
    );
    const cardState = makeCardLayer(
      [
        cardNode("top-card", 700, -210, PNG),
        cardNode("tiff-card", 200, 800, TIFF),
      ],
      [link("top", "png", "top-card")],
    );
    return { source, cardState };
  }

  it.each(algorithms)(
    "keeps the upper experiment on top in %s",
    (algorithm) => {
      const { plan, after } = plannedScenario(scenario(), {
        params: { algorithm },
      });
      expect(plan.experimentCount).toBe(2);
      const first = ["top", "top-card"].map((id) => cardOf(after, id));
      const second = ["tiff-card", "recognize", "transliterate"].map((id) =>
        cardOf(after, id),
      );
      const firstBottom = Math.max(
        ...first.map((card) => card.row + card.heightCells),
      );
      expect(
        Math.min(...second.map((card) => card.row)),
      ).toBeGreaterThanOrEqual(firstBottom + 5);
    },
  );

  it("runs the first branch along the lane and drops the second beneath it", () => {
    const { after } = plannedScenario(scenario());
    const tiff = cardOf(after, "tiff-card");
    const recognize = cardOf(after, "recognize");
    const transliterate = cardOf(after, "transliterate");
    // Branch A is the lane the experiment was entered on: level with its head.
    expect(recognize.row).toBe(tiff.row);
    // Branch B opens a lane below, with room for a floating title between.
    expect(transliterate.row).toBeGreaterThan(
      recognize.row + recognize.heightCells,
    );
    expect(transliterate.col).toBe(recognize.col);
    expect(clashes(foreground(after), 1)).toEqual([]);
  });

  it("aligns a provider that owns a column to the port it feeds", () => {
    const { after } = plannedScenario(scenario());
    const tiff = cardOf(after, "tiff-card");
    const recognize = cardOf(after, "recognize");
    const transliterate = cardOf(after, "transliterate");
    const readerA = cardOf(after, "reader-a");
    const readerB = cardOf(after, "reader-b");

    // Branch A's provider shares the head's column, right-aligned to its seam.
    expect(readerA.col + readerA.widthCells).toBe(tiff.col + tiff.widthCells);
    expect(readerA.row).toBeGreaterThan(tiff.row + tiff.heightCells);
    // Branch B's provider has an empty column to itself, so it drops to put its
    // output exactly on the service-input row of the card it serves.
    expect(readerB.row + portRow(readerB, "engine")).toBe(
      transliterate.row + portRow(transliterate, "engine"),
    );
    // ...which is not where the lane's top row would have put it.
    expect(readerB.row).not.toBe(transliterate.row);
    expect(recognize.id).toBeTruthy();
  });
});

// --- 3. Paired comparisons and the parked cards -----------------------------

describe("planCellGraphCleanup: paired cards and strays", () => {
  function scenario() {
    const source = documentOf([
      sizedNode("producer", "test.read_png", 0, 0),
      sizedNode("stray", "test.counter", 60, 1400),
    ]);
    const cardState = makeCardLayer(
      [
        cardNode("wired-md", 420, 0, MD),
        // 25px clear of the wired card, level with it: a side-by-side compare.
        cardNode("companion-md", 420 + 250 + 25, 10, MD),
        cardNode("stray-card", 600, 1600, SCALAR_INT),
      ],
      [link("producer", "png", "wired-md")],
    );
    return { source, cardState };
  }

  it.each(algorithms)(
    "keeps a paired card beside its partner in %s",
    (algorithm) => {
      const { plan, after } = plannedScenario(scenario(), {
        params: { algorithm },
      });
      const wired = cardOf(after, "wired-md");
      const companion = cardOf(after, "companion-md");
      expect(plan.experimentCount).toBe(1);
      expect(companion.row).toBe(wired.row);
      // Two cells: clear enough that the canvas never reads them as one pile.
      expect(companion.col - (wired.col + wired.widthCells)).toBe(2);
      expect(mergeSuggestions(after)).toEqual([]);
    },
  );

  it.each(algorithms)(
    "keeps both comparisons beside the wired card on a second %s pass",
    (algorithm) => {
      const { source, cardState } = scenario();
      const cards = {
        ...cardState,
        cards: [...cardState.cards, cardNode("second-md", 700, 60, MD)],
      };
      const options = { params: { algorithm } };
      const { after } = planned(source, cards, options);

      const again = tidied(after, options).plan;

      expect(cardOf(after, "second-md").row).toBe(
        cardOf(after, "wired-md").row,
      );
      expect(again.changed).toBe(false);
    },
  );

  it("parks the cards that belong to nothing, below the wired graph", () => {
    const { after } = plannedScenario(scenario());
    const experimentBottom = Math.max(
      cardOf(after, "wired-md").row + cardOf(after, "wired-md").heightCells,
      cardOf(after, "producer").row + cardOf(after, "producer").heightCells,
      cardOf(after, "companion-md").row +
        cardOf(after, "companion-md").heightCells,
    );
    const strayNode = cardOf(after, "stray");
    const strayCard = cardOf(after, "stray-card");
    expect(strayNode.row).toBeGreaterThanOrEqual(experimentBottom + 5);
    expect(strayCard.row).toBeGreaterThanOrEqual(strayNode.row);
    // The strip keeps the order the author left them in.
    expect(strayCard.col).toBeGreaterThan(strayNode.col);
    expect(clashes(foreground(after), 1)).toEqual([]);
  });
});

// --- 4. Cleaning up a selection --------------------------------------------

describe("planCellGraphCleanup: a scoped selection", () => {
  function scenario() {
    const source = documentOf(
      [
        node("mess-a", "test.read_png", 1500, 900),
        node("mess-b", "test.read_png", 1450, 400),
        node("far-node", "test.counter", 40, 40, {
          layout: { width: 700, body_height: 500, appendix_height: 400 },
        }),
      ],
      [edge("a-b", "mess-b", "png", "mess-a", "png")],
    );
    const cardState = makeCardLayer(
      [
        cardNode("mess-card", 1900, 700, PNG),
        cardNode("far-card", 900, 120, MD, { width: 800, bodyHeight: 500 }),
      ],
      [link("mess-a", "png", "mess-card")],
    );
    return { source, cardState };
  }

  it("arranges only the selection, at the selection's own corner", () => {
    const { source, cardState } = scenario();
    const { plan, after } = planned(source, cardState, {
      selectedCardIds: new Set(["mess-a", "mess-b", "mess-card"]),
    });
    // Anchored where the selection already stood.
    expect(plan.bounds?.x).toBe(1450);
    const moved = ["mess-a", "mess-b", "mess-card"].map((id) =>
      cardOf(after, id),
    );
    expect(Math.min(...moved.map((card) => card.col))).toBe(58);
    expect(Math.min(...moved.map((card) => card.row))).toBe(16);
    expect(plan.affectedCardCount).toBe(3);
    // Still a pipeline: the card it feeds sits right of the card that feeds it.
    expect(cardOf(after, "mess-card").col).toBeGreaterThan(
      cardOf(after, "mess-a").col,
    );

    // Whatever stands clear is left exactly as the author left it.
    const far = cardOf(after, "far-node");
    expect({ col: far.col, row: far.row }).toEqual({ col: 2, row: 2 });
    expect(
      after.document.nodes.find((entry) => entry.id === "far-node")?.layout,
    ).toEqual({
      width: 700,
      body_height: 500,
      appendix_height: 400,
    });
    // Only the card the selection grew into makes room, by whole cells.
    const farCard = after.document.cards.find(({ id }) => id === "far-card");
    expect(farCard?.position).toEqual({ x: 900, y: 120 + 21 * CELL_SIZE });
    expect(clashes(foreground(after), 1)).toEqual([]);
    expect(farCard?.layout).toMatchObject({ width: 800, body_height: 500 });
  });

  it.each(algorithms)(
    "keeps the selection anchored after clearing an obstacle in %s",
    (algorithm) => {
      const source = documentOf(
        [
          sizedNode("a", "json.select", 100, 125),
          sizedNode("b", "json.select", 900, 600),
          sizedNode("c", "json.check_continuity", 400, 800),
          sizedNode("fixed", "json.select", 100, 125),
        ],
        [
          edge("a-c", "a", "data", "c", "data"),
          edge("b-c", "b", "data", "c", "previous_context"),
        ],
      );
      const options = {
        selectedCardIds: new Set(["a", "b", "c"]),
        params: { algorithm },
      };
      const { after } = planned(source, makeCardLayer([]), options);

      const again = tidied(after, options).plan;

      expect(clashes(foreground(after), 1)).toEqual([]);
      expect(again.changed).toBe(false);
    },
  );

  it("treats a single selected card as no selection at all", () => {
    const { source, cardState } = scenario();
    const { plan } = planned(source, cardState, {
      selectedCardIds: new Set(["mess-a"]),
    });
    expect(plan.experimentCount).toBe(1);
    expect(plan.affectedCardCount).toBe(5);
  });
});

// --- 5. The furniture layer and hand-drawn wire offsets ---------------------

describe("planCellGraphCleanup: notes and route offsets", () => {
  it("clears a nudged wire and keeps a distant note in place", () => {
    const source = documentOf(
      [
        sizedNode("left", "test.read_png", 400, 400),
        sizedNode("right", "test.counter", 900, 410),
      ],
      [
        edge("l-r", "left", "png", "right", "count", {
          route_offset: { x: 40, y: -60 },
        }),
      ],
    );
    const cardState = makeCardLayer(
      [],
      [],
      [note("note", 1800, 380, 240, 120)],
    );
    const { plan, after } = planned(source, cardState);
    // A wire the author nudged by hand has no reason to keep that nudge.
    expect(
      after.document.edges.find((entry) => entry.id === "l-r")?.route_offset,
    ).toBeNull();
    expect(
      plan.graphCommands.filter((command) => command.kind === "update_edge"),
    ).toHaveLength(1);
    // A note with no card near it keeps its place, on the grid.
    expect(after.document.notes[0]).toMatchObject({
      position: { x: 1800, y: 375 },
      layout: { width: 250, height: 125 },
    });
  });

  it("clears a following card's stored offset too", () => {
    const source = documentOf([
      sizedNode("producer", "test.read_png", 100, 100),
    ]);
    const cardState = makeCardLayer(
      [cardNode("card", 600, 100, PNG)],
      [link("producer", "png", "card", { x: 30, y: 20 })],
    );
    const { after } = planned(source, cardState);
    expect(after.document.cards[0]?.source).toEqual({
      kind: "output",
      node_id: "producer",
      port: "png",
      projection: null,
      route_offset: null,
    });
  });
});

// --- Graphs -----------------------------------------------------------------

describe("planCellGraphCleanup: Graphs", () => {
  const GAP = 6;

  /**
   * `read` and `check` are Graphs with a wire between them, drawn over each other.
   * `spare` is an unwired step of `read`, and `idle` is a Graph without members.
   */
  function scenario() {
    const source = {
      ...documentOf(
        [
          sizedNode("load", "test.read_png", 0, 0),
          sizedNode("ocr", "test.document_ocr", 60, 30),
          sizedNode("spare", "test.counter", 90, 900),
          sizedNode("table", "test.extract_table", 100, 50),
          sizedNode("outside", "test.counter", 700, 400),
        ],
        [
          edge("scan", "load", "png", "ocr", "document"),
          edge("text", "ocr", "markdown", "table", "markdown"),
        ],
      ),
      graphs: [graph("read"), graph("check"), graph("idle", { x: 25, y: 25 })],
    };
    const inGraph: Record<string, string> = {
      load: "read",
      ocr: "read",
      spare: "read",
      table: "check",
    };
    const layer = makeCardLayer(
      [{ ...cardNode("rows", 130, 60, TABLE), graph_id: "check" }],
      [link("table", "table", "rows")],
      [
        { ...note("hint", 65, 40), graph_id: "read" },
        note("loose-note", 80, 45),
      ],
    );
    return {
      source: {
        ...source,
        nodes: source.nodes.map((entry) => ({
          ...entry,
          graph_id: inGraph[entry.id] ?? null,
        })),
      },
      layer,
    };
  }

  const frames = (canvas: Canvas) =>
    [...canvas.cards.values()].filter((card) => card.kind === "graph");
  const boxes = (canvas: Canvas) =>
    [...canvas.cards.values()].filter((card) => card.kind !== "graph");
  const insideOf = (canvas: Canvas, graphId: string) => {
    const surface = canvas.scene.surfaceById[`graph:${graphId}`];
    if (surface?.kind !== "graph") throw new Error(`no Graph ${graphId}`);
    const frame = cardOf(canvas, `graph:${graphId}`);
    return surface.memberIds.map((id) => {
      const card = cardOf(canvas, id);
      return { id, col: card.col - frame.col, row: card.row - frame.row };
    });
  };

  it.each(algorithms)(
    "uses numbered Graph titles for a whole-project %s cleanup",
    (algorithm) => {
      const graphs = [
        { ...graph("end"), name: "10. Publish" },
        { ...graph("start"), name: "1. Prepare" },
        { ...graph("middle"), name: "2. Read" },
      ];
      const source = {
        ...documentOf(
          graphs.map(({ id }, index) => ({
            ...sizedNode("step-" + id, "test.counter", 0, index * 600),
            graph_id: id,
          })),
        ),
        graphs,
      };
      const options = { params: { algorithm } };

      const { plan, before, after } = planned(source, NO_CARDS, options);

      const reading = frames(after).sort(
        (a, b) => a.row - b.row || a.col - b.col,
      );
      expect(reading.map((c) => c.id)).toEqual([
        "graph:start",
        "graph:middle",
        "graph:end",
      ]);
      expect(reading[0]!.row).toBe(reading[1]!.row);
      expect(clashes(reading, GAP / 2)).toEqual([]);

      const repeat = tidied(after, options);
      const undo = buildCleanupUndoPlan(after.document, plan.undoSnapshot);
      const restored = applyCommands(after.document, undo.graphCommands);

      expect(repeat.plan.changed).toBe(false);
      expect(normalize(restored)).toEqual(normalize(before.document));
    },
  );

  it("sets every frame apart, with its own members in it and nothing else", () => {
    const { source, layer } = scenario();

    const { after } = planned(source, layer);

    expect(clashes(boxes(after), 0)).toEqual([]);
    const drawn = frames(after);
    expect(clashes(drawn, GAP / 2)).toEqual([]);
    for (const frame of drawn) {
      const surface = after.scene.surfaceById[frame.id];
      const members = surface?.kind === "graph" ? surface.memberIds : [];
      const covered = boxes(after).filter((card) => overlaps(frame, card, 0));
      expect(covered.map(({ id }) => id).sort()).toEqual([...members].sort());
    }
    // The wire between them says which frame comes first.
    expect(cardOf(after, "graph:check").col).toBeGreaterThan(
      cardOf(after, "graph:read").col,
    );
  });

  it("keeps an unwired step and a note inside the frame of their Graph", () => {
    const { source, layer } = scenario();

    const { after } = planned(source, layer);

    const inside = insideOf(after, "read");
    expect(inside.map(({ id }) => id)).toEqual([
      "load",
      "ocr",
      "spare",
      "hint",
    ]);
    for (const { col, row } of inside) {
      expect(col).toBeGreaterThanOrEqual(2);
      expect(row).toBeGreaterThanOrEqual(3);
    }
  });

  it("writes flat commands, and moves only the empty frame by its corner", () => {
    const { source, layer } = scenario();

    const { plan } = planned(source, layer);

    expect(new Set(plan.graphCommands.map(({ kind }) => kind))).toEqual(
      new Set([
        "move_nodes",
        "move_cards",
        "update_card",
        "move_notes",
        "move_empty_graph",
      ]),
    );
    expect(
      plan.graphCommands.filter(({ kind }) => kind === "move_empty_graph"),
    ).toMatchObject([{ graph_id: "idle" }]);
  });

  it("changes nothing on a second pass, and undoes to the pixel", () => {
    const { source, layer } = scenario();
    const { plan, before, after } = planned(source, layer);

    const again = tidied(after).plan;
    const undo = buildCleanupUndoPlan(after.document, plan.undoSnapshot);
    const restored = applyCommands(after.document, undo.graphCommands);

    expect(again.graphCommands).toEqual([]);
    expect(normalize(restored)).toEqual(normalize(before.document));
  });

  it("tidies one Graph where it stands and pushes its neighbour whole", () => {
    const { source, layer } = scenario();
    const spread = {
      ...source,
      nodes: source.nodes.map((entry) => {
        // `check` starts right of `read`, a few pixels off the grid.
        if (entry.id === "table")
          return { ...entry, position: { x: 507, y: 11 } };
        if (entry.id === "outside")
          return { ...entry, position: { x: 100, y: 3000 } };
        return entry;
      }),
    };
    const beside = {
      ...layer,
      cards: layer.cards.map((card) => ({
        ...card,
        position: { x: 903, y: 217 },
      })),
      notes: layer.notes.slice(0, 1),
    };

    const { plan, before, after } = planned(spread, beside, {
      scopeGraphIds: new Set(["read"]),
    });

    const corner = ({ col, row }: CellCardModel) => ({ col, row });
    expect(corner(cardOf(after, "graph:read"))).toEqual(
      corner(cardOf(before, "graph:read")),
    );
    expect(insideOf(after, "read")).not.toEqual(insideOf(before, "read"));
    // The neighbour moved, and kept its inside to the pixel.
    const offset = (canvas: Canvas) => {
      const table = canvas.document.nodes.find(({ id }) => id === "table")!;
      const rows = canvas.document.cards[0]!;
      return {
        x: rows.position.x - table.position.x,
        y: rows.position.y - table.position.y,
      };
    };
    expect(cardOf(after, "graph:check").col).toBeGreaterThan(
      cardOf(before, "graph:check").col,
    );
    expect(offset(after)).toEqual(offset(before));
    expect(after.document.cards[0]?.layout).toEqual(
      before.document.cards[0]?.layout,
    );
    expect(corner(cardOf(after, "outside"))).toEqual(
      corner(cardOf(before, "outside")),
    );
    expect(plan.affectedCardCount).toBe(3);
  });

  it("reads a selected frame as its Graph, and an unknown one as nothing", () => {
    const { source, layer } = scenario();

    const byFrame = planned(source, layer, {
      selectedCardIds: new Set(["graph:read"]),
    }).plan;
    const byGraph = planned(source, layer, {
      scopeGraphIds: new Set(["read"]),
    }).plan;
    const gone = planned(source, layer, {
      scopeGraphIds: new Set(["gone"]),
    }).plan;

    expect(byFrame.graphCommands).toEqual(byGraph.graphCommands);
    expect(byGraph.changed).toBe(true);
    expect(gone.changed).toBe(false);
  });

  it("moves a note that covers a card, a frame or another note", () => {
    const source = {
      ...documentOf([
        { ...sizedNode("step", "test.counter", 200, 200), graph_id: "read" },
        sizedNode("loose", "test.counter", 1000, 200),
      ]),
      graphs: [graph("read")],
    };
    const layer = makeCardLayer(
      [],
      [],
      [
        note("on-frame", 160, 140),
        note("on-step", 1010, 210),
        note("on-note", 1020, 220),
      ],
    );

    const { after } = planned(source, layer);

    const notes = [...after.cards.values()].filter(
      (card) => card.kind === "annotation",
    );
    const others = [
      ...frames(after),
      cardOf(after, "loose"),
      cardOf(after, "step"),
    ];
    expect(clashes(notes, 0)).toEqual([]);
    for (const entry of notes) {
      expect(others.filter((card) => overlaps(entry, card, 0))).toEqual([]);
    }
  });
});

// --- 6. Undo ----------------------------------------------------------------

describe("buildCleanupUndoPlan", () => {
  it.each(algorithms)("puts every card back exactly after %s", (algorithm) => {
    const source = documentOf(
      [
        node("ocr", "test.document_ocr", 1000, 410, {
          layout: { width: 480, body_height: 220, appendix_height: 300 },
        }),
        node("mistral", "test.mistral_provider", 1010, 700),
        node("extract", "test.extract_table", 1500, 405),
      ],
      [
        edge("ocr-engine", "mistral", "engine", "ocr", "engine", {
          route_offset: { x: 12, y: 8 },
        }),
      ],
      [
        origin("ocr-image", ["image-card"], "ocr", "document", PNG),
        origin("extract-md", ["markdown-card"], "extract", "markdown", MD),
      ],
    );
    const cardState = makeCardLayer(
      [
        cardNode("image-card", 700, 400, PNG),
        cardNode("markdown-card", 900, 380, MD, {
          width: 1200,
          bodyHeight: 600,
        }),
        cardNode("map-card", 2000, 900, MAP, { width: 900, bodyHeight: 700 }),
      ],
      [
        link("ocr", "markdown", "markdown-card", { x: 5, y: -5 }),
        link("extract", "table", "map-card"),
      ],
      [note("note", 1500, 200, 240, 120)],
    );

    const original = structuredClone(
      canvasOf({ ...source, ...cardState }).document,
    );

    const { plan, before, after } = planned(source, cardState, {
      params: { algorithm },
    });

    expect(plan.changed).toBe(true);
    expect(foreground(before)).toHaveLength(6);
    expect(clashes(foreground(after), 1)).toEqual([]);
    // Something really did move, or the undo proves nothing.
    expect(after.document.nodes[0]?.position).not.toEqual(
      original.nodes[0]?.position,
    );
    expect(after.document.cards.map((entry) => entry.position)).not.toEqual(
      original.cards.map((entry) => entry.position),
    );

    const undo = buildCleanupUndoPlan(after.document, plan.undoSnapshot);
    const restored = applyCommands(after.document, undo.graphCommands);

    expect(undo.changed).toBe(true);
    expect(normalize(restored)).toEqual(normalize(original));
  });

  it.each(["undo", "restore initial"])(
    "preserves edits to a note and boundary wires on scoped %s",
    (action) => {
      const source = documentOf(
        [
          sizedNode("a", "json.select", 100, 125),
          sizedNode("b", "json.select", 900, 600),
          sizedNode("c", "json.select", 2400, 900),
        ],
        [
          edge("a-b", "a", "data", "b", "data", {
            route_offset: { x: 25, y: 0 },
          }),
          edge("b-c", "b", "data", "c", "data", {
            route_offset: { x: 0, y: 50 },
          }),
        ],
      );
      const cardState = makeCardLayer(
        [cardNode("preview", 2500, 1200, MD)],
        [link("b", "data", "preview")],
        [note("note", 3000, 1000)],
      );
      const selectedCardIds = new Set(["a", "b"]);
      const first = planned(source, cardState, { selectedCardIds });
      const second = tidied(first.after, {
        selectedCardIds,
        params: { columnGapCells: 8 },
      });
      const edited = applyCommands(second.after.document, [
        {
          kind: "update_edge",
          edge_id: "b-c",
          update: { route_offset: { x: 75, y: 100 } },
        },
        {
          kind: "update_card",
          card_id: "preview",
          update: {
            source: {
              kind: "output",
              node_id: "b",
              port: "data",
              route_offset: { x: 25, y: 40 },
            },
          },
        },
        {
          kind: "move_notes",
          positions: [{ note_id: "note", x: 3250, y: 900 }],
        },
      ]);
      const snapshot =
        action === "undo"
          ? second.plan.undoSnapshot
          : mergeCleanupUndoSnapshots(
              first.plan.undoSnapshot,
              second.plan.undoSnapshot,
            );

      const undo = buildCleanupUndoPlan(edited, snapshot);
      const restored = applyCommands(edited, undo.graphCommands);

      expect(undo.changed).toBe(true);
      expect(restored.nodes[1]?.position).toEqual(
        (action === "undo" ? first.after.document : source).nodes[1]?.position,
      );
      expect(restored.edges[0]?.route_offset).toEqual(
        action === "undo" ? null : { x: 25, y: 0 },
      );
      expect(restored.edges[1]?.route_offset).toEqual({ x: 75, y: 100 });
      expect(restored.notes).toEqual(edited.notes);
      expect(restored.cards).toEqual(edited.cards);
      expect(snapshot.nodes.has("a")).toBe(false);
    },
  );

  it("is a no-op when nothing was recorded", () => {
    const source = documentOf([sizedNode("solo", "test.read_png", 100, 100)]);
    const undo = buildCleanupUndoPlan(source, {
      nodes: new Map(),
      cards: new Map(),
      notes: new Map(),
      edgeRouteOffsets: new Map(),
      cardRouteOffsets: new Map(),
      emptyGraphs: new Map(),
    });
    expect(undo.changed).toBe(false);
    expect(undo.graphCommands).toEqual([]);
  });
});

// --- The plan's own honesty -------------------------------------------------

describe("planCellGraphCleanup: the plan itself", () => {
  it("emits nothing when the graph is already straight", () => {
    const source = documentOf([
      sizedNode("solo", "test.read_png", 4 * CELL_SIZE, 5 * CELL_SIZE),
    ]);
    const { plan } = planned(source, makeCardLayer([]));
    expect(plan.changed).toBe(false);
    expect(plan.graphCommands).toEqual([]);
    expect(plan.experimentCount).toBe(0);
    expect(plan.affectedCardCount).toBe(1);
  });

  it("can leave sizes alone and only tidy the layout", () => {
    const source = documentOf([node("solo", "test.read_png", 100, 100)]);
    const { plan } = planned(source, makeCardLayer([]), { resizeCards: false });
    expect(
      plan.graphCommands.some(
        (command) => command.kind === "update_node_layout",
      ),
    ).toBe(false);
    // The document it was handed is never touched.
    expect(source.nodes[0]?.layout).toEqual({
      width: 525,
      body_height: 250,
      appendix_height: null,
    });
    expect(source.nodes[0]?.position).toEqual({ x: 100, y: 100 });
  });

  it("parks a card that no step feeds or reads", () => {
    const source = documentOf([sizedNode("solo", "test.read_png", 0, 0)]);
    const cardState = makeCardLayer([cardNode("ghost", 3000, 3000, PNG)]);
    const { plan, after } = planned(source, cardState);
    expect(cardOf(after, "solo")).toMatchObject({ col: 0, row: 0 });
    // The card is part of the canvas, so it is parked too, not left out there.
    expect(cardOf(after, "ghost").col).toBeGreaterThan(
      cardOf(after, "solo").col,
    );
    expect(plan.experimentCount).toBe(0);
  });

  it("records what it overwrote without editing the document", () => {
    const source = documentOf([node("solo", "test.read_png", 111, 222)]);
    const plan = planCellGraphCleanup(source, registry);
    expect(source.nodes[0]?.position).toEqual({ x: 111, y: 222 });
    expect(plan.undoSnapshot.nodes.get("solo")?.position).toEqual({
      x: 111,
      y: 222,
    });
    expect(createCanvasDraft(source).document.nodes[0]?.id).toBe("solo");
  });
});

// --- Tunable cleanup parameters ---------------------------------------------

describe("planCellGraphCleanup: tunable parameters", () => {
  it("applies custom column, lane, stack, and experiment gaps", () => {
    const source = documentOf(
      [
        sizedNode("top", "test.read_png", 0, 0),
        sizedNode("recognize", "test.recognize", 400, 500),
        sizedNode("reader-a", "test.mistral_provider", 200, 620),
        sizedNode("transliterate", "test.transliterate", 400, 740),
      ],
      [edge("rec-engine", "reader-a", "engine", "recognize", "engine")],
      [
        origin("rec-scan", ["tiff-card"], "recognize", "regions", TIFF),
        origin("tr-scan", ["tiff-card"], "transliterate", "regions", TIFF),
      ],
    );
    const cardState = makeCardLayer(
      [
        cardNode("top-card", 400, 0, PNG),
        cardNode("tiff-card", 100, 500, TIFF),
      ],
      [link("top", "png", "top-card")],
    );

    const { after } = planned(source, cardState, {
      params: {
        columnGapCells: 7,
        laneGapCells: 5,
        stackGapCells: 4,
        experimentGapCells: 9,
      },
    });

    const top = cardOf(after, "top");
    const topCard = cardOf(after, "top-card");
    const tiff = cardOf(after, "tiff-card");
    const readerA = cardOf(after, "reader-a");
    const recognize = cardOf(after, "recognize");
    const transliterate = cardOf(after, "transliterate");

    // Column gap: 7 cells between pipeline steps
    expect(topCard.col - (top.col + top.widthCells)).toBe(7);
    expect(recognize.col - (tiff.col + tiff.widthCells)).toBe(7);
    // Stack gap: 4 cells between tiff and tucked provider below it
    expect(readerA.row - (tiff.row + tiff.heightCells)).toBe(4);
    // Experiment gap: 9 cells between experiment 1 bottom and experiment 2 top
    const exp1Bottom = Math.max(
      top.row + top.heightCells,
      topCard.row + topCard.heightCells,
    );
    expect(tiff.row - exp1Bottom).toBe(9);
    // Lane gap: 5 cells between first lane bottom and second branch
    const lane1Bottom = Math.max(
      tiff.row + tiff.heightCells,
      readerA.row + readerA.heightCells,
      recognize.row + recognize.heightCells,
    );
    expect(transliterate.row - lane1Bottom).toBe(5);
  });

  it("scales canonical card sizes via compact and roomy presets", () => {
    const source = documentOf([sizedNode("producer", "test.read_png", 0, 0)]);
    const cardState = makeCardLayer(
      [cardNode("md-card", 500, 0, MD), cardNode("tbl-card", 900, 0, TABLE)],
      [link("producer", "png", "md-card"), link("producer", "png", "tbl-card")],
    );

    const compact = planned(source, cardState, {
      params: { cardSize: "compact" },
    }).after;
    const roomy = planned(source, cardState, {
      params: { cardSize: "roomy" },
    }).after;

    expect(cardOf(compact, "md-card")).toMatchObject({
      widthCells: 12,
      heightCells: 9,
    });
    expect(cardOf(compact, "tbl-card")).toMatchObject({
      widthCells: 16,
      heightCells: 10,
    });
    expect(cardOf(roomy, "md-card")).toMatchObject({
      widthCells: 20,
      heightCells: 15,
    });
    expect(cardOf(roomy, "tbl-card")).toMatchObject({
      widthCells: 24,
      heightCells: 15,
    });
  });

  it("respects tuckProviders, alignPorts, keepCompanions, and clearRouteOffsets toggles", () => {
    const source = documentOf(
      [
        sizedNode("ocr", "test.document_ocr", 500, 200),
        sizedNode("mistral", "test.mistral_provider", 100, 500),
      ],
      [
        edge("ocr-engine", "mistral", "engine", "ocr", "engine", {
          route_offset: { x: 40, y: -20 },
        }),
      ],
      [origin("ocr-img", ["img-card"], "ocr", "document", PNG)],
    );
    const cardState = makeCardLayer(
      [
        cardNode("img-card", 100, 200, PNG),
        cardNode("md-card", 900, 200, MD),
        cardNode("pair-md", 900 + 250 + 25, 200, MD),
      ],
      [link("ocr", "markdown", "md-card", { x: 15, y: 10 })],
    );

    const { after } = planned(source, cardState, {
      params: {
        tuckProviders: false,
        alignPorts: false,
        keepCompanions: false,
        clearRouteOffsets: false,
      },
    });

    // Without tuckProviders, mistral is ranked as its own root rather than right-aligned under img-card
    const img = cardOf(after, "img-card");
    const mistral = cardOf(after, "mistral");
    expect(mistral.col).toBe(img.col);

    // Without keepCompanions, pair-md is parked below the experiment rather than beside md-card
    const md = cardOf(after, "md-card");
    const pair = cardOf(after, "pair-md");
    expect(pair.row).toBeGreaterThan(md.row + md.heightCells);

    // Without clearRouteOffsets, manual offsets remain untouched
    expect(after.document.edges[0]?.route_offset).toEqual({ x: 40, y: -20 });
    expect(after.document.cards[1]?.source).toMatchObject({
      route_offset: { x: 15, y: 10 },
    });
  });

  it.each(algorithms)(
    "keeps a seven-node DAG with joins and skip edges stable in %s",
    (algorithm) => {
      const source = documentOf(
        [
          sizedNode("a", "json.check_continuity", 925, 75),
          sizedNode("b", "json.check_continuity", 1175, 525),
          sizedNode("c", "json.check_continuity", 900, 850),
          sizedNode("d", "json.check_continuity", 275, 1025),
          sizedNode("e", "json.check_continuity", 600, 500),
          sizedNode("f", "json.check_continuity", 200, 950),
          sizedNode("g", "json.check_continuity", 900, 850),
        ],
        [
          edge("ab", "a", "data", "b", "volume"),
          edge("ac", "a", "data", "c", "previous_context"),
          edge("bd", "b", "data", "d", "filename"),
          edge("cd", "c", "data", "d", "volume"),
          edge("ad", "a", "data", "d", "data"),
          edge("be", "b", "data", "e", "previous_context"),
          edge("ae", "a", "data", "e", "volume"),
          edge("de", "d", "data", "e", "data"),
          edge("af", "a", "data", "f", "previous_context"),
          edge("eg", "e", "data", "g", "filename"),
          edge("ag", "a", "data", "g", "previous_context"),
        ],
      );
      const options = { params: { algorithm } };
      const { after } = planned(source, makeCardLayer([]), options);

      const again = tidied(after, options).plan;

      expect(after.scene.graph.pipes).toHaveLength(source.edges.length);
      expect(again.graphCommands).toEqual([]);
      expect(again.changed).toBe(false);
    },
  );

  it("is idempotent on a second cleanup with the same parameters", () => {
    const source = documentOf(
      [
        node("ocr", "test.document_ocr", 1000, 410),
        node("mistral", "test.mistral_provider", 1010, 700),
      ],
      [edge("ocr-engine", "mistral", "engine", "ocr", "engine")],
      [origin("ocr-image", ["image-card"], "ocr", "document", PNG)],
    );
    const cardState = makeCardLayer(
      [
        cardNode("image-card", 700, 400, PNG),
        cardNode("markdown-card", 900, 380, MD, {
          width: 1200,
          bodyHeight: 600,
        }),
      ],
      [link("ocr", "markdown", "markdown-card")],
    );

    const first = planned(source, cardState);
    const second = tidied(first.after);

    expect(first.plan.changed).toBe(true);
    expect(second.plan.graphCommands).toEqual([]);
    expect(second.plan.changed).toBe(false);
  });

  it("restores the initial state after multiple cleanups with different parameters and scopes", () => {
    const source = documentOf(
      [
        node("ocr", "test.document_ocr", 1010, 415),
        node("mistral", "test.mistral_provider", 1020, 705),
        node("stray", "test.counter", 1850, 95),
      ],
      [
        edge("ocr-engine", "mistral", "engine", "ocr", "engine", {
          route_offset: { x: 25, y: -50 },
        }),
      ],
      [origin("ocr-image", ["image-card"], "ocr", "document", PNG)],
    );
    const cardState = makeCardLayer(
      [
        cardNode("image-card", 710, 405, PNG),
        cardNode("markdown-card", 910, 385, MD, {
          width: 900,
          bodyHeight: 500,
        }),
      ],
      [link("ocr", "markdown", "markdown-card", { x: 10, y: 10 })],
    );

    // Cleanup 1: scoped selection with compact sizes
    const first = planned(source, cardState, {
      selectedCardIds: new Set(["ocr", "image-card", "markdown-card"]),
      params: { algorithm: "compact", cardSize: "compact", columnGapCells: 3 },
    });
    expect(first.plan.changed).toBe(true);

    // Cleanup 2: whole canvas with roomy sizes and wide gutters
    const second = tidied(first.after, {
      params: { algorithm: "vertical", cardSize: "roomy", columnGapCells: 8 },
    });
    expect(second.plan.changed).toBe(true);

    // Merged initial snapshot reverts all the way back to the original canvas in one pass
    const revert = buildCleanupUndoPlan(
      second.after.document,
      mergeCleanupUndoSnapshots(
        first.plan.undoSnapshot,
        second.plan.undoSnapshot,
      ),
    );
    const restored = applyCommands(second.after.document, revert.graphCommands);

    expect(revert.changed).toBe(true);
    expect(normalize(restored)).toEqual(normalize(first.before.document));
  });
});

// The Scan page step has eight inputs and two outputs. The extended version
// also passes predictions to the prompt and exposes the continuity issues.
function pageStep(extended: boolean) {
  const variables: [string, string][] = [
    ["image_filename", "filename"],
    ["volume_number", "volume"],
    ["previous_context", "context"],
    ["current_text", "text"],
    ["next_text", "next_text"],
  ];
  if (extended) variables.push(["predictions", "hints"]);
  variables.push(["retry_error", "retry_error"]);
  const inputs = [...variables.map(([id]) => id), "document", "json_schema"];
  const outputs = ["page_data", "context", ...(extended ? ["issues"] : [])];
  const source = documentOf(
    [
      ...inputs.map((id, i) =>
        node(id, "test.source", 100, 1100 - i * 100, {
          config: { name: id },
          artifact_type_bindings: [{ variable: "T", artifact_type: MD }],
        }),
      ),
      node("prompt", "text.template", 500, 600),
      node("extract", "extract.structured", 900, 450),
      node("provider", "llm.structured_extractor", 460, 1200),
      node("check", "json.check_continuity", 1300, 560),
      node("select", "json.select", 1800, 720),
      ...outputs.map((id, i) =>
        node(id, "test.sink", 2000, 400 + i * 300, {
          config: { name: id },
          artifact_type_bindings: [{ variable: "T", artifact_type: MD }],
        }),
      ),
    ],
    [
      ...variables.map(([id, name]) => edge(id, id, "value", "prompt", name)),
      edge("prompt-extract", "prompt", "text", "extract", "text"),
      edge("service", "provider", "extractor", "extract", "extractor"),
      edge("page", "document", "value", "extract", "document"),
      edge("schema", "json_schema", "value", "extract", "json_schema"),
      edge("data", "extract", "data", "check", "data"),
      edge("filename", "image_filename", "value", "check", "filename"),
      edge("volume", "volume_number", "value", "check", "volume"),
      edge(
        "previous",
        "previous_context",
        "value",
        "check",
        "previous_context",
      ),
      edge("projection", "check", "data", "select", "data"),
      edge("page-result", "check", "data", "page_data", "value"),
      edge("context-result", "select", "data", "context", "value"),
      ...(extended
        ? [edge("issues-result", "check", "issues", "issues", "value")]
        : []),
    ],
  );
  return {
    source,
    cardState: makeCardLayer([]),
    feeds: variables.map(([id]) => id),
  };
}

/** Count proper intersections of different paths on the default router.
 * Shared stubs, touches at bends and collinear segments are not crossings. */
function routedCrossings(canvas: Canvas) {
  const paths = routeCellGraph(canvas.scene.graph, DEFAULT_CELL_ROUTING);
  const horizontal = [],
    vertical = [];
  for (const { id, points } of paths.pipes.values()) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!,
        b = points[i]!;
      if (a.x === b.x)
        vertical.push({
          id,
          x: a.x,
          top: Math.min(a.y, b.y),
          bottom: Math.max(a.y, b.y),
        });
      else
        horizontal.push({
          id,
          y: a.y,
          left: Math.min(a.x, b.x),
          right: Math.max(a.x, b.x),
        });
    }
  }
  let crossings = 0;
  for (const h of horizontal)
    for (const v of vertical) {
      if (
        h.id !== v.id &&
        h.left < v.x &&
        v.x < h.right &&
        v.top < h.y &&
        h.y < v.bottom
      )
        crossings++;
    }
  return crossings;
}

describe.each(algorithms)("Scan page step in %s", (algorithm) => {
  it.each([15, 17])(
    "separates all %i cards and keeps the direction of every wire",
    (count) => {
      const scenario = pageStep(count === 17);

      const { plan, after } = plannedScenario(scenario, {
        params: { algorithm },
      });

      expect(plan.affectedCardCount).toBe(count);
      expect(plan.experimentCount).toBe(1);
      expect(after.scene.graph.pipes).toHaveLength(
        scenario.source.edges.length,
      );
      expect(clashes(foreground(after), 1)).toEqual([]);
      for (const pipe of after.scene.graph.pipes) {
        const from = cardOf(after, pipe.sourceCardId);
        const to = cardOf(after, pipe.targetCardId);
        if (algorithm === "vertical")
          expect(from.row + from.heightCells).toBeLessThan(to.row);
        else expect(from.col + from.widthCells).toBeLessThan(to.col);
      }
    },
  );

  it.each([15, 17])(
    "orders the %i-card fan-in by its template ports and cuts routed crossings",
    (count) => {
      const scenario = pageStep(count === 17);

      const { after } = plannedScenario(scenario, { params: { algorithm } });

      const inputs = scenario.feeds.map((id) => cardOf(after, id));
      // The highest left-facing input is approached from the right in a waterfall.
      const positions = inputs.map((card) =>
        algorithm === "vertical"
          ? -card.col
          : card.row + portRow(card, "value"),
      );
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      expect(new Set(positions).size).toBe(inputs.length);
      // Previous layout: 21 proper intersections (27 for the extended graph).

      expect(routedCrossings(after)).toBeLessThanOrEqual(
        algorithm === "vertical" ? 14 : 10,
      );
    },
  );

  it.each([15, 17])(
    "keeps the %i-card graph's routes clear of unrelated cards",
    (count) => {
      const { after } = plannedScenario(pageStep(count === 17), {
        params: { algorithm },
      });
      const cards = foreground(after);

      const routed = routeCellGraph(after.scene.graph, DEFAULT_CELL_ROUTING);

      for (const wire of after.scene.graph.pipes) {
        const path = routed.pipes.get(wire.id)!.cellPath;
        for (const card of cards) {
          if (card.id === wire.sourceCardId || card.id === wire.targetCardId)
            continue;
          const blocked = path.some(
            (cell) =>
              cell.col >= card.col &&
              cell.col < card.col + card.widthCells &&
              cell.row >= card.row &&
              cell.row < card.row + card.heightCells,
          );
          expect(blocked, wire.id + " under " + card.id).toBe(false);
        }
      }
    },
  );

  it.each([15, 17])(
    "leaves the %i-card graph unchanged on a second pass",
    (count) => {
      const scenario = pageStep(count === 17);
      const { after } = plannedScenario(scenario, { params: { algorithm } });

      const again = tidied(after, { params: { algorithm } }).plan;

      expect(again.graphCommands).toEqual([]);
      expect(again.changed).toBe(false);
    },
  );

  it("makes room for the selection and leaves the boundary wire untouched", () => {
    const source = documentOf(
      [
        sizedNode("a", "test.read_png", 200, 200),
        sizedNode("b", "test.document_ocr", 1300, 1200),
        sizedNode(
          "fixed",
          "test.document_ocr",
          algorithm === "vertical" ? 200 : 600,
          algorithm === "vertical" ? 400 : 200,
        ),
      ],
      [
        edge("in", "a", "png", "b", "document", {
          route_offset: { x: 5, y: 7 },
        }),
        edge("outside", "a", "png", "fixed", "document", {
          route_offset: { x: 10, y: 15 },
        }),
      ],
    );

    const { after, plan } = planned(source, makeCardLayer([]), {
      selectedCardIds: new Set(["a", "b"]),
      params: { algorithm },
    });

    expect(plan.bounds).toMatchObject({ x: 200, y: 200 });
    expect(clashes(foreground(after), 1)).toEqual([]);
    expect(after.document.edges[0]?.route_offset).toBeNull();
    expect(after.document.edges[1]?.route_offset).toEqual({ x: 10, y: 15 });
  });
});

it.each([15, 17])(
  "centres Flow on the %i-card join and aligns the spine",
  (count) => {
    const scenario = pageStep(count === 17);

    const { after, plan } = plannedScenario(scenario);

    const first = cardOf(after, scenario.feeds[0]!);
    const last = cardOf(after, scenario.feeds.at(-1)!);
    const prompt = cardOf(after, "prompt");
    const extract = cardOf(after, "extract");
    const check = cardOf(after, "check");
    const middle = (first.row + last.row + last.heightCells) / 2;
    expect(
      Math.abs(prompt.row + prompt.heightCells / 2 - middle),
    ).toBeLessThanOrEqual(2);
    expect(prompt.row + portRow(prompt, "text", "output")).toBe(
      extract.row + portRow(extract, "text"),
    );
    expect(extract.row + portRow(extract, "data")).toBe(
      check.row + portRow(check, "data"),
    );
    expect(plan.bounds!.height).toBeLessThanOrEqual(1750);
  },
);

it.each([15, 17])(
  "packs the %i-card fan-in into a desktop-sized Compact grid",
  (count) => {
    const scenario = pageStep(count === 17);

    const { after, plan } = plannedScenario(scenario, {
      params: { algorithm: "compact" },
    });

    const columns = scenario.feeds.map((id) => cardOf(after, id).col);
    expect(new Set(columns).size).toBe(2);
    const { width, height } = plan.bounds!;
    expect(height).toBeLessThanOrEqual(1400);
    expect(width / height).toBeGreaterThan(1.3);
    expect(width / height).toBeLessThan(2);
  },
);

it("packs ten uneven Library cards while leaving their port cells clear", () => {
  const keys = [
    "filename",
    "index",
    "volume",
    "context",
    "text",
    "next_text",
    "prev_text",
    "hints",
    "retry_error",
    "variables",
  ];
  const source = documentOf(
    [sizedNode("template", "text.template", 1500, 100)],
    [],
    keys.map((key) => origin("origin-" + key, [key], "template", key, MD)),
  );
  const cards = makeCardLayer(
    keys.map((key, i) =>
      cardNode(key, 20, 1800 - i * 180, MD, {
        width: i % 2 ? 375 : 425,
        bodyHeight: i % 3 ? 225 : 325,
      }),
    ),
  );

  const options = {
    selectedCardIds: new Set(["template", ...keys]),
    params: { algorithm: "compact", resizeCards: false },
  } as const;

  const { after, plan } = planned(source, cards, options);
  const again = tidied(after, options).plan;

  expect(again.changed).toBe(false);
  const inputs = keys.map((key) => cardOf(after, key));
  expect(clashes(foreground(after), 1)).toEqual([]);
  expect(
    new Set(inputs.map((card) => card.col + card.widthCells)).size,
  ).toBeGreaterThan(1);
  expect(
    inputs.every(
      (card) => card.col + card.widthCells < cardOf(after, "template").col,
    ),
  ).toBe(true);
  expect(plan.bounds!.height).toBeLessThan(2000);
});

it("keeps uneven parallel branches in distinct swimlanes across a fork and join", () => {
  const source = documentOf(
    [
      sizedNode("source", "json.check_continuity", 100, 500),
      node("top", "json.select", 600, 850, {
        layout: { width: 450, body_height: 600 },
      }),
      sizedNode("top-end", "json.select", 1000, 20),
      sizedNode("bottom", "json.select", 600, 120),
      node("bottom-end", "json.select", 1000, 500, {
        layout: { width: 350, body_height: 500 },
      }),
      sizedNode("join", "text.template", 1500, 500),
      sizedNode("other-source", "test.read_png", 80, 1300),
      sizedNode("other-sink", "test.document_ocr", 600, 1300),
      sizedNode("loose", "test.counter", 400, 1900),
    ],
    [
      edge("upper", "source", "data", "top", "data"),
      edge("lower", "source", "issues", "bottom", "data"),
      edge("a", "top", "data", "top-end", "data"),
      edge("b", "bottom", "data", "bottom-end", "data"),
      edge("a-end", "top-end", "data", "join", "filename"),
      edge("b-end", "bottom-end", "data", "join", "text"),
      edge("other", "other-source", "png", "other-sink", "document"),
    ],
  );

  const { after, plan } = planned(source, makeCardLayer([]), {
    params: { algorithm: "lanes", resizeCards: false },
  });

  const upper = ["top", "top-end"].map((id) => cardOf(after, id));
  const lower = ["bottom", "bottom-end"].map((id) => cardOf(after, id));
  const upperEnd = Math.max(
    ...upper.map((card) => card.row + card.heightCells),
  );
  const lowerStart = Math.min(...lower.map((card) => card.row));
  expect(upperEnd + 2).toBeLessThanOrEqual(lowerStart);
  expect(upper[0]!.row).toBe(upper[1]!.row);
  expect(lower[0]!.row).toBe(lower[1]!.row);
  expect(plan.experimentCount).toBe(2);
  expect(cardOf(after, "loose").row).toBeGreaterThan(
    cardOf(after, "other-sink").row,
  );
  expect(clashes(foreground(after), 1)).toEqual([]);
});

it.each(algorithms)(
  "retains feedback wires and lays each card out once in %s",
  (algorithm) => {
    const source = documentOf(
      ["a", "b", "c"].map((id, i) => sizedNode(id, "json.select", 0, i * 60)),
      [
        edge("one", "a", "data", "b", "data"),
        edge("two", "b", "data", "c", "data"),
        edge("feedback", "c", "data", "a", "data"),
      ],
    );

    const { after, plan } = planned(source, makeCardLayer([]), {
      params: { algorithm },
    });

    expect(plan.affectedCardCount).toBe(3);
    expect(after.document.edges.map((wire) => wire.id)).toEqual([
      "one",
      "two",
      "feedback",
    ]);
    expect(clashes(foreground(after), 1)).toEqual([]);
  },
);
