import { readFileSync } from "node:fs";
import * as path from "node:path";
import { assert, describe, expect, it } from "vitest";

import type { NodeRegistry, NodeSpec, Port } from "@/lib/api";

import { COLLECTION_OPERATOR_ID } from "../authoring/collection-spec";
import {
  applyGraphCommandNormalized,
  authoredGraphDocument,
  createCanvasDraft,
  emptyCanvasDocument,
  type AuthoredGraphDocument,
  type AuthoredGraphNode,
  type GraphCommand,
} from "../authoring/graph-document";
import {
  CELL_SIZE,
  type CellCardKind,
  type CellCardModel,
  type CellResizeBounds,
} from "./cell-model";
import { computeCellResize } from "./cell-group-drag";
import {
  cellArtifactImageCells,
  cellGraphFromAuthoredDocument,
  graphCommandsFromCellResize,
  graphCommandsFromCellResizeForDocument,
} from "./cell-document-adapter";

/**
 * The cell canvas resizes cards, and a resize is only legal while the pixels it
 * writes back sit inside the schema the API validates them against. Those
 * numbers are read from the committed OpenAPI document here, rather than from a
 * second copy of the limits that someone has to remember to keep in step.
 */

interface SchemaProperty {
  type?: string;
  minimum?: number;
  maximum?: number;
  anyOf?: readonly SchemaProperty[];
}

interface OpenApiDocument {
  components: {
    schemas: Record<
      string,
      {
        properties?: Record<string, SchemaProperty>;
      }
    >;
  };
}

const OPENAPI_PATH = path.resolve(__dirname, "../../../../openapi/grafy.json");
const openapi = JSON.parse(
  readFileSync(OPENAPI_PATH, "utf8"),
) as OpenApiDocument;

function numericBounds(
  schemaName: string,
  propertyName: string,
): { minimum: number; maximum: number } {
  const prop =
    openapi.components.schemas[schemaName]?.properties?.[propertyName];
  if (!prop) {
    throw new Error(`Missing schema property ${schemaName}.${propertyName}`);
  }
  const branch =
    prop.anyOf?.find((candidate) => candidate.type === "number") ?? prop;
  if (
    typeof branch.minimum !== "number" ||
    typeof branch.maximum !== "number"
  ) {
    throw new Error(`Missing numeric bounds on ${schemaName}.${propertyName}`);
  }
  return { minimum: branch.minimum, maximum: branch.maximum };
}

function expectWithin(
  value: number,
  bounds: { minimum: number; maximum: number },
): void {
  expect(value).toBeGreaterThanOrEqual(bounds.minimum);
  expect(value).toBeLessThanOrEqual(bounds.maximum);
}

/**
 * Which schema validates the layout each card kind writes back. A Graph's frame
 * and a direct input label have no stored size.
 */
type SizedCardKind = Exclude<CellCardKind, "graph" | "origin">;

const KIND_SCHEMA: Record<
  SizedCardKind,
  { schema: string; width: string; height: string }
> = {
  operator: {
    schema: "GraphNodeLayout",
    width: "width",
    height: "body_height",
  },
  collection: {
    schema: "GraphNodeLayout",
    width: "width",
    height: "body_height",
  },
  artifact: {
    schema: "GraphPresentationCardLayout",
    width: "width",
    height: "body_height",
  },
  annotation: {
    schema: "GraphAnnotationLayout",
    width: "width",
    height: "height",
  },
};

const CARD_KINDS = Object.keys(KIND_SCHEMA) as SizedCardKind[];

/** Commits a drag can hand over at the edges of its travel, and past them. */
const OUT_OF_RANGE_CELLS = [
  { widthCells: 0, heightCells: 0 },
  { widthCells: 1, heightCells: 1 },
  { widthCells: 8, heightCells: 3 },
  { widthCells: 999, heightCells: 999 },
];

function commitsWithin(bounds: CellResizeBounds) {
  return [
    ...OUT_OF_RANGE_CELLS,
    { widthCells: bounds.minWidthCells, heightCells: bounds.minHeightCells },
    {
      widthCells: bounds.maxWidthCells ?? bounds.minWidthCells,
      heightCells: bounds.maxHeightCells ?? bounds.minHeightCells,
    },
  ];
}

const textType = { id: "scalar.text", schema_version: 2 };

function port(name: string, overrides: Partial<Port> = {}): Port {
  return {
    name,
    kind: "artifact",
    accepted_shapes: ["one"],
    artifact_type: textType,
    direction: "input",
    instance_plugs: false,
    required: true,
    shape: "one",
    variadic: false,
    ...overrides,
  };
}

const operatorSpec: NodeSpec = {
  pack_slugs: [],
  task_slugs: [],
  role: "operator",
  operator_id: "test.source",
  operator_version: 1,
  title: "Source",
  description: "",
  plugin_slug: "test",
  catalog_visible: true,
  origin: "builtin",
  runnable: true,
  input_schema: {},
  output_schema: {},
  inputs: [port("trigger")],
  outputs: [port("result", { direction: "output" })],
  config_schema: {},
};
const collectionSpec: NodeSpec = {
  ...operatorSpec,
  operator_id: COLLECTION_OPERATOR_ID,
  title: "Collect",
  inputs: [port("items", { instance_plugs: true, required: false })],
  outputs: [port("sequence", { direction: "output", shape: "many" })],
};
const registry: NodeRegistry = {
  areas: [],
  tasks: [],
  packs: [],
  nodes: [operatorSpec, collectionSpec],
  artifact_types: [],
  artifact_conversions: [],
  plugins: [],
};

function node(
  id: string,
  operatorId: string,
  layout: AuthoredGraphNode["layout"],
  inputPlugs: { id: string; port: string }[] = [],
): AuthoredGraphNode {
  return {
    id,
    kind: "builtin",
    operator_id: operatorId,
    operator_version: 1,
    position: { x: 0, y: 0 },
    layout,
    artifact_type_bindings: [],
    input_plugs: inputPlugs,
    config: {},
    refresh_generation: 0,
  };
}

/** One card of every kind, so every contract is read off the same scene. */
function scene(): AuthoredGraphDocument {
  return authoredGraphDocument(
    createCanvasDraft({
      ...emptyCanvasDocument(),
      name: "Bounds",
      nodes: [
        // appendix_height 101 sits under the schema floor on purpose: a resize
        // has to carry it back up, not repeat it.
        node("node", "test.source", {
          width: 300,
          body_height: 200,
          appendix_height: 101,
        }),
        node("collection", COLLECTION_OPERATOR_ID, null, [
          { id: "one", port: "items" },
        ]),
      ],
      cards: [
        {
          id: "card",
          position: { x: 400, y: 0 },
          layout: { width: 250, body_height: 150, appendix_height: null },
          mode: "artifact",
          source: {
            kind: "artifact",
            artifact_ref: {
              artifact_id: "a1",
              artifact_type: textType.id,
              schema_version: textType.schema_version,
            },
          },
        },
      ],
      notes: [
        {
          id: "note",
          position: { x: 0, y: 400 },
          layout: { width: 200, height: 150 },
          text: "",
          color: "#475569",
        },
      ],
    }),
  );
}

function readScene(document: AuthoredGraphDocument) {
  return cellGraphFromAuthoredDocument(document, registry).graph;
}

function cardOfKind(document: AuthoredGraphDocument, kind: CellCardKind) {
  const card = readScene(document).cards.find(
    (candidate) => candidate.kind === kind,
  );
  assert(card, `the scene has no ${kind} card`);
  return card;
}

function cardById(graphCards: readonly CellCardModel[], id: string) {
  const card = graphCards.find((candidate) => candidate.id === id);
  assert(card, `the scene has no card ${id}`);
  return card;
}

function resizeCommands(
  document: AuthoredGraphDocument,
  commit: { cardId: string; widthCells: number; heightCells: number },
): GraphCommand[] {
  const existingLayout = document.nodes.find(
    (candidate) => candidate.id === commit.cardId,
  )?.layout;
  // Both doors the canvas uses to resize a node have to land in the same place.
  const direct = graphCommandsFromCellResize(commit, existingLayout);
  const viaDocument = graphCommandsFromCellResizeForDocument(document, commit);
  expect(viaDocument).toEqual(direct);
  return direct;
}

/** A card box the canvas can hold: whole cells, at least one of each. */
function expectRealCells(card: { widthCells: number; heightCells: number }) {
  expect(Number.isFinite(card.widthCells)).toBe(true);
  expect(Number.isFinite(card.heightCells)).toBe(true);
  expect(card.widthCells).toBeGreaterThan(0);
  expect(card.heightCells).toBeGreaterThan(0);
}

/** For a card whose box *is* the layout the schema validates. */
function expectBoxWithinSchema(kind: SizedCardKind, card: CellCardModel): void {
  const { schema, width, height } = KIND_SCHEMA[kind];
  expectRealCells(card);
  expectWithin(card.widthCells * CELL_SIZE, numericBounds(schema, width));
  expectWithin(card.heightCells * CELL_SIZE, numericBounds(schema, height));
}

describe("cell adapter resize bounds match OpenAPI layout contracts", () => {
  it("bounds every card kind inside the schema that validates its layout", () => {
    const document = scene();
    expect(CARD_KINDS).toHaveLength(4);
    for (const kind of CARD_KINDS) {
      const bounds = cardOfKind(document, kind).resizeBounds;
      assert(bounds, `the ${kind} card offers no resize bounds`);
      expect(bounds.maxWidthCells).toBeDefined();
      expect(bounds.maxHeightCells).toBeDefined();
      const { schema, width, height } = KIND_SCHEMA[kind];
      expectWithin(
        bounds.minWidthCells * CELL_SIZE,
        numericBounds(schema, width),
      );
      expectWithin(
        bounds.maxWidthCells! * CELL_SIZE,
        numericBounds(schema, width),
      );
      expectWithin(
        bounds.minHeightCells * CELL_SIZE,
        numericBounds(schema, height),
      );
      expectWithin(
        bounds.maxHeightCells! * CELL_SIZE,
        numericBounds(schema, height),
      );
    }
  });

  it.each(["operator", "collection"] as const)(
    "clamps an extreme %s resize into GraphNodeLayout and back",
    (kind) => {
      const document = scene();
      const cardId = kind === "operator" ? "node" : "collection";
      const bounds = cardOfKind(document, kind).resizeBounds;
      assert(bounds);
      const appendixBounds = numericBounds(
        "GraphNodeLayout",
        "appendix_height",
      );

      for (const cells of commitsWithin(bounds)) {
        const commands = resizeCommands(document, { cardId, ...cells });
        const [command]: GraphCommand[] = commands;
        assert(command?.kind === "update_node_layout");
        const layout = command.layout;
        assert(layout);
        expectWithin(layout.width!, numericBounds("GraphNodeLayout", "width"));
        expectWithin(
          layout.body_height!,
          numericBounds("GraphNodeLayout", "body_height"),
        );
        if (kind === "operator") {
          expect(layout.appendix_height).toBe(120);
          expectWithin(layout.appendix_height!, appendixBounds);
        } else {
          expect(layout.appendix_height).toBeNull();
        }

        const roundTripped = cardOfKind(
          commands.reduce(applyGraphCommandNormalized, document),
          kind,
        );
        expect(roundTripped.id).toBe(cardId);
        expectRealCells(roundTripped);
        // A resize never leaves a card under the floor the canvas offered it.
        expect(roundTripped.widthCells).toBeGreaterThanOrEqual(
          bounds.minWidthCells,
        );
        expect(roundTripped.heightCells).toBeGreaterThanOrEqual(
          bounds.minHeightCells,
        );
      }
    },
  );

  it.each(["artifact", "annotation"] as const)(
    "keeps every %s resize inside its schema, and draws it as it was dragged",
    (kind) => {
      const document = scene();
      const cardId = kind === "artifact" ? "card" : "note";
      const { schema, width, height } = KIND_SCHEMA[kind];
      const bounds = cardOfKind(document, kind).resizeBounds;
      assert(bounds);

      for (const cells of commitsWithin(bounds)) {
        const commands = graphCommandsFromCellResizeForDocument(document, {
          cardId,
          ...cells,
        });

        const resized = commands.reduce(applyGraphCommandNormalized, document);
        const layout: Record<string, unknown> | null | undefined =
          kind === "artifact"
            ? resized.cards[0]?.layout
            : resized.notes[0]?.layout;
        assert(layout);
        expect(commands).toHaveLength(1);
        expectWithin(Number(layout[width]), numericBounds(schema, width));
        expectWithin(Number(layout[height]), numericBounds(schema, height));
      }

      for (const cells of [
        {
          widthCells: bounds.minWidthCells,
          heightCells: bounds.minHeightCells,
        },
        {
          widthCells: bounds.maxWidthCells!,
          heightCells: bounds.maxHeightCells!,
        },
      ]) {
        const commands = graphCommandsFromCellResizeForDocument(document, {
          cardId,
          ...cells,
        });

        const card = cardOfKind(
          commands.reduce(applyGraphCommandNormalized, document),
          kind,
        );

        expectBoxWithinSchema(kind, card);
        expect(card).toMatchObject(cells);
      }
    },
  );

  it("preserves large saved note sizes on zero-movement grip release", () => {
    const document = scene();
    const large = {
      ...document,
      notes: document.notes.map((note) => ({
        ...note,
        layout: { width: 1500, height: 1600 },
      })),
    };
    const note = cardById(readScene(large).cards, "note");

    expect(
      computeCellResize(note, "se", { x: 0, y: 0 }, { x: 0, y: 0 }),
    ).toEqual({
      cardId: "note",
      widthCells: 60,
      heightCells: 64,
    });
  });

  it("preserves valid saved dimensions on non-finite resize commits and keeps non-positive appendix_height null", () => {
    for (const nonFinite of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      const [nodeCommand] = graphCommandsFromCellResize(
        { cardId: "node", widthCells: nonFinite, heightCells: 12 },
        { width: 650, body_height: 325, appendix_height: 0 },
      );
      assert(nodeCommand?.kind === "update_node_layout");
      expect(nodeCommand.layout).toEqual({
        width: 650,
        body_height: 300,
        appendix_height: null,
      });

      const [negativeAppendixCommand] = graphCommandsFromCellResize(
        { cardId: "node", widthCells: 12, heightCells: 12 },
        { width: 650, body_height: 325, appendix_height: -10 },
      );
      assert(negativeAppendixCommand?.kind === "update_node_layout");
      expect(negativeAppendixCommand.layout?.appendix_height).toBeNull();
    }
  });

  it("keeps a measured image footprint inside GraphPresentationCardLayout", () => {
    const widthBounds = numericBounds("GraphPresentationCardLayout", "width");
    const bodyBounds = numericBounds(
      "GraphPresentationCardLayout",
      "body_height",
    );
    const naturals = [
      null,
      { width: 1, height: 1 },
      { width: 1, height: 100_000 },
      { width: 100_000, height: 1 },
      { width: 1920, height: 1080 },
      { width: 1200, height: 1600 },
    ];
    const layouts = [
      null,
      { width: 0, body_height: 0 },
      { width: 1, body_height: 1 },
      { width: 999_999, body_height: 999_999 },
      { width: 1200, body_height: null },
      { width: null, body_height: 1200 },
    ];

    for (const natural of naturals) {
      for (const layout of layouts) {
        const cells = cellArtifactImageCells(natural, layout);
        expectRealCells(cells);
        expectWithin(cells.widthCells * CELL_SIZE, widthBounds);
        expectWithin(cells.heightCells * CELL_SIZE, bodyBounds);
      }
    }
  });
});
