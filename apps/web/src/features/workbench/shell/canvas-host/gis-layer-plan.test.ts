import { describe, expect, it } from "vitest";

import type {
  ArtifactConversionSpec,
  ArtifactRef,
  NodeRegistry,
  Port,
} from "@/lib/api";

import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import type { WorkflowEdge } from "../../authoring/types";
import type { CellRect } from "../../cell-canvas/cell-model";
import type {
  GisLayerTab,
  MapTarget,
  WfsFormState,
  WmsFormState,
} from "../dialogs/gis-layer/gis-layer-reducer";
import {
  planGisLayer,
  type GisLayerPlanInput,
  type GisLayerPlanNode,
} from "./gis-layer-plan";

// --- Fixtures ---------------------------------------------------------------

function inputPort(
  name: string,
  artifactType: string,
  options: Partial<Port> = {},
): Port {
  return artifactPortFixture({
    name,
    direction: "input",
    artifact_type: { id: artifactType, schema_version: 1 },
    ...options,
  });
}

function outputPort(name: string, artifactType: string): Port {
  return artifactPortFixture({
    name,
    direction: "output",
    artifact_type: { id: artifactType, schema_version: 1 },
  });
}

const vectorLayerSpec = nodeSpecFixture({
  operator_id: "gis.map.vector_layer",
  operator_version: 1,
  title: "Vector layer",
  inputs: [inputPort("features", "geo.feature_collection")],
  outputs: [outputPort("layer", "geo.map_layer")],
  config_schema: {
    properties: { title: { type: "string", default: "Vector layer" } },
  },
});

const gpkgReadSpec = nodeSpecFixture({
  operator_id: "gis.gpkg.read",
  operator_version: 1,
  title: "Read GeoPackage layer",
  inputs: [inputPort("file", "file.gpkg")],
  outputs: [outputPort("features", "geo.feature_collection")],
  config_schema: {
    properties: {
      layer_name: { type: "string", default: null },
      source_name: { type: "string", default: null },
    },
  },
});

const rasterLayerSpec = nodeSpecFixture({
  operator_id: "gis.map.raster_layer",
  operator_version: 1,
  title: "Raster layer",
  inputs: [inputPort("raster", "file.tiff")],
  outputs: [outputPort("layer", "geo.map_layer")],
  config_schema: {
    properties: { title: { type: "string", default: "Raster layer" } },
  },
});

const wmsLayerSpec = nodeSpecFixture({
  operator_id: "gis.map.wms_layer",
  operator_version: 1,
  title: "WMS layer",
  inputs: [],
  outputs: [outputPort("layer", "geo.map_layer")],
  config_schema: {
    properties: {
      title: { type: "string", default: "WMS layer" },
      url: { type: "string" },
      layer: { type: "string" },
      bounds: { type: "array" },
      attribution: { type: "string" },
      version: { type: "string" },
      format: { type: "string" },
      style_name: { type: "string" },
    },
  },
});

const wfsImportSpec = nodeSpecFixture({
  operator_id: "gis.wfs.import",
  operator_version: 1,
  title: "Import WFS features",
  inputs: [],
  outputs: [outputPort("features", "geo.feature_collection")],
  config_schema: {
    properties: {
      service_url: { type: "string" },
      type_name: { type: "string" },
      source_name: { type: "string" },
      bbox: { type: "array" },
      max_features: { type: "integer" },
    },
  },
});

const composeSpec = nodeSpecFixture({
  operator_id: "gis.map.compose",
  operator_version: 2,
  title: "Map",
  inputs: [
    inputPort("layers", "geo.map_layer", {
      instance_plugs: true,
      required: true,
      shape: "many",
      accepted_shapes: ["many"],
    }),
  ],
  outputs: [outputPort("map", "geo.map_document")],
  config_schema: { properties: {} },
});

const geojsonConversion: ArtifactConversionSpec = {
  key: { id: "builtin.file.geojson_to_feature_collection", version: 1 },
  source_artifact_type: { id: "file.geojson", schema_version: 1 },
  target_artifact_type: { id: "geo.feature_collection", schema_version: 1 },
  title: "GeoJSON to feature collection",
};

function registry(overrides: Partial<NodeRegistry> = {}): NodeRegistry {
  return {
    areas: [],
    artifact_conversions: [geojsonConversion],
    artifact_types: [],
    nodes: [
      vectorLayerSpec,
      gpkgReadSpec,
      rasterLayerSpec,
      wmsLayerSpec,
      wfsImportSpec,
      composeSpec,
    ],
    packs: [],
    plugins: [],
    service_contracts: [],
    tasks: [],
    ...overrides,
  };
}

const EMPTY_WMS: WmsFormState = {
  url: "https://example.com/wms",
  layer: "parcels",
  west: "14",
  south: "49",
  east: "15",
  north: "50",
  attribution: "GUGiK",
  version: "",
  format: "",
  styleName: "",
  showAdvanced: false,
};

const EMPTY_WFS: WfsFormState = {
  url: "https://example.com/wfs",
  typeName: "parcels",
  west: "",
  south: "",
  east: "",
  north: "",
  maxFeatures: "",
  showAdvanced: false,
};

function fileRef(type: string): ArtifactRef {
  return {
    artifact_id: "00000000-0000-4000-8000-000000000001",
    artifact_type: type,
    schema_version: 1,
  };
}

let idCounter = 0;
function makeId(): string {
  idCounter += 1;
  return `id-${idCounter}`;
}

function resetIds(): void {
  idCounter = 0;
}

function input(overrides: Partial<GisLayerPlanInput> = {}): GisLayerPlanInput {
  return {
    tab: "geojson",
    title: "roads",
    fileRef: fileRef("file.geojson"),
    fileName: "roads.geojson",
    gpkgLayerName: null,
    wms: EMPTY_WMS,
    wfs: EMPTY_WFS,
    mapTarget: { kind: "none" },
    registry: registry(),
    nodes: [],
    edges: [],
    origins: [],
    cards: [],
    graphId: null,
    anchor: { x: 600, y: 280 },
    makeId,
    ...overrides,
  };
}

/** A compose node already on the graph, with `plugCount` layers plugs. */
function existingCompose(
  nodeId: string,
  plugCount: number,
  position = { x: 1200, y: 280 },
): GisLayerPlanNode {
  return {
    id: nodeId,
    position,
    inputPlugs: Array.from({ length: plugCount }, (_, i) => ({
      id: `plug-${i}`,
      port: "layers",
    })),
  };
}

/** An edge occupying a plug on the existing compose node. */
function edgeIntoPlug(
  targetNodeId: string,
  plugId: string,
  enabled = true,
): WorkflowEdge {
  return {
    id: `edge-into-${plugId}`,
    source: "other-node",
    sourcePort: "layer",
    target: targetNodeId,
    targetPort: "layers",
    targetPlug: plugId,
    data: { enabled, collectionMode: "direct" },
  };
}

// --- Tests ------------------------------------------------------------------

describe("planGisLayer — all tabs × map targets", () => {
  const tabs: {
    tab: GisLayerTab;
    fileRef: ArtifactRef | null;
    fileName: string;
    gpkgLayerName: string | null;
    expectedNodes: number;
    expectCard: boolean;
  }[] = [
    {
      tab: "geojson",
      fileRef: fileRef("file.geojson"),
      fileName: "roads.geojson",
      gpkgLayerName: null,
      expectedNodes: 1,
      expectCard: true,
    },
    {
      tab: "gpkg",
      fileRef: fileRef("file.gpkg"),
      fileName: "parcels.gpkg",
      gpkgLayerName: "parcels",
      expectedNodes: 2,
      expectCard: true,
    },
    {
      tab: "raster",
      fileRef: fileRef("file.tiff"),
      fileName: "ortho.tiff",
      gpkgLayerName: null,
      expectedNodes: 1,
      expectCard: true,
    },
    {
      tab: "wms",
      fileRef: null,
      fileName: "",
      gpkgLayerName: null,
      expectedNodes: 1,
      expectCard: false,
    },
    {
      tab: "wfs",
      fileRef: null,
      fileName: "",
      gpkgLayerName: null,
      expectedNodes: 2,
      expectCard: false,
    },
  ];

  const targets: { label: string; mapTarget: MapTarget; extraNodes: number }[] =
    [
      { label: "none", mapTarget: { kind: "none" }, extraNodes: 0 },
      { label: "new", mapTarget: { kind: "new" }, extraNodes: 1 },
      {
        label: "existing",
        mapTarget: { kind: "existing", nodeId: "compose-1" },
        extraNodes: 0,
      },
    ];

  for (const {
    tab,
    fileRef: ref,
    fileName,
    gpkgLayerName,
    expectedNodes,
    expectCard,
  } of tabs) {
    for (const { label, mapTarget, extraNodes } of targets) {
      it(`${tab} × ${label}`, () => {
        resetIds();
        const nodes =
          mapTarget.kind === "existing"
            ? [existingCompose("compose-1", 1)]
            : [];
        const plan = planGisLayer(
          input({
            tab,
            fileRef: ref,
            fileName,
            gpkgLayerName,
            mapTarget,
            nodes,
          }),
        );
        expect(plan).not.toBeNull();
        if (!plan) return;

        // Node count: tab nodes + compose (when new).
        expect(plan.nodeIds).toHaveLength(expectedNodes + extraNodes);

        // Card presence.
        if (expectCard) {
          expect(plan.card).not.toBeNull();
          expect(plan.card?.id).toMatch(/^card-/);
        } else {
          expect(plan.card).toBeNull();
        }

        // Commands include add_node for each new node.
        const addNodes = plan.commands.filter((c) => c.kind === "add_node");
        expect(addNodes).toHaveLength(expectedNodes + extraNodes);

        // Map target wiring.
        const addEdges = plan.commands.filter((c) => c.kind === "add_edge");
        if (mapTarget.kind === "none") {
          // Only internal edges (gpkg/wfs have one).
          const expectedInternal = tab === "gpkg" || tab === "wfs" ? 1 : 0;
          expect(addEdges).toHaveLength(expectedInternal);
        } else {
          // Internal edges + one edge to the compose node.
          const expectedInternal = tab === "gpkg" || tab === "wfs" ? 1 : 0;
          expect(addEdges).toHaveLength(expectedInternal + 1);
        }
      });
    }
  }
});

describe("planGisLayer — geojson conversion", () => {
  it("picks the canonical GeoJSON conversion via artifactDropCommands", () => {
    resetIds();
    const plan = planGisLayer(input({ tab: "geojson" }));
    expect(plan).not.toBeNull();
    if (!plan) return;
    const addOrigin = plan.commands.find((c) => c.kind === "add_origin");
    expect(addOrigin).toBeDefined();
    if (addOrigin?.kind !== "add_origin") return;
    expect(addOrigin.origin.conversion_path).toEqual([
      { id: "builtin.file.geojson_to_feature_collection", version: 1 },
    ]);
    expect(addOrigin.origin.to_port).toBe("features");
    expect(addOrigin.origin.source_card_ids).toEqual([plan.card?.id]);
  });

  it("accepts geo.feature_collection@1 directly without conversion", () => {
    resetIds();
    const plan = planGisLayer(
      input({ tab: "geojson", fileRef: fileRef("geo.feature_collection") }),
    );
    expect(plan).not.toBeNull();
    if (!plan) return;
    const addOrigin = plan.commands.find((c) => c.kind === "add_origin");
    if (addOrigin?.kind !== "add_origin") return;
    expect(addOrigin.origin.conversion_path).toEqual([]);
  });

  it("returns null when artifactDropCommands refuses the drop", () => {
    resetIds();
    // A type with no conversion path to geo.feature_collection.
    const plan = planGisLayer(
      input({ tab: "geojson", fileRef: fileRef("file.pdf") }),
    );
    expect(plan).toBeNull();
  });
});

describe("planGisLayer — gpkg chain", () => {
  it("wires card → gpkg.read.file → vector_layer.features", () => {
    resetIds();
    const plan = planGisLayer(
      input({
        tab: "gpkg",
        fileRef: fileRef("file.gpkg"),
        fileName: "parcels.gpkg",
        gpkgLayerName: "parcels",
        title: "Cadastral parcels",
      }),
    );
    expect(plan).not.toBeNull();
    if (!plan) return;

    const addNodes = plan.commands.filter((c) => c.kind === "add_node");
    expect(addNodes).toHaveLength(2);

    // gpkg.read config carries layer_name and source_name.
    const readNode = addNodes[0];
    if (readNode?.kind !== "add_node") return;
    expect(readNode.node.operator_id).toBe("gis.gpkg.read");
    expect(readNode.node.config).toMatchObject({
      layer_name: "parcels",
      source_name: "Cadastral parcels",
    });

    // vector_layer config carries title.
    const vectorNode = addNodes[1];
    if (vectorNode?.kind !== "add_node") return;
    expect(vectorNode.node.operator_id).toBe("gis.map.vector_layer");
    expect(vectorNode.node.config).toMatchObject({
      title: "Cadastral parcels",
    });

    // Card → gpkg.read.file origin.
    const addOrigin = plan.commands.find((c) => c.kind === "add_origin");
    if (addOrigin?.kind !== "add_origin") return;
    expect(addOrigin.origin.to_port).toBe("file");

    // gpkg.read.features → vector_layer.features edge.
    const addEdge = plan.commands.find((c) => c.kind === "add_edge");
    if (addEdge?.kind !== "add_edge") return;
    expect(addEdge.edge.from_port).toBe("features");
    expect(addEdge.edge.to_port).toBe("features");
  });
});

describe("planGisLayer — WMS config", () => {
  it("includes optional fields only when set", () => {
    resetIds();
    const plan = planGisLayer(
      input({
        tab: "wms",
        fileRef: null,
        wms: {
          ...EMPTY_WMS,
          version: "1.3.0",
          format: "image/png",
          styleName: "default",
        },
      }),
    );
    expect(plan).not.toBeNull();
    if (!plan) return;
    const addNode = plan.commands.find((c) => c.kind === "add_node");
    if (addNode?.kind !== "add_node") return;
    expect(addNode.node.config).toMatchObject({
      url: "https://example.com/wms",
      layer: "parcels",
      bounds: [14, 49, 15, 50],
      attribution: "GUGiK",
      version: "1.3.0",
      format: "image/png",
      style_name: "default",
    });
  });

  it("omits optional fields when empty", () => {
    resetIds();
    const plan = planGisLayer(input({ tab: "wms", fileRef: null }));
    expect(plan).not.toBeNull();
    if (!plan) return;
    const addNode = plan.commands.find((c) => c.kind === "add_node");
    if (addNode?.kind !== "add_node") return;
    expect(addNode.node.config).not.toHaveProperty("version");
    expect(addNode.node.config).not.toHaveProperty("format");
    expect(addNode.node.config).not.toHaveProperty("style_name");
  });

  it("returns null when bounds are invalid", () => {
    resetIds();
    const plan = planGisLayer(
      input({
        tab: "wms",
        fileRef: null,
        wms: { ...EMPTY_WMS, west: "not-a-number" },
      }),
    );
    expect(plan).toBeNull();
  });
});

describe("planGisLayer — WFS config", () => {
  it("includes bbox and max_features when set", () => {
    resetIds();
    const plan = planGisLayer(
      input({
        tab: "wfs",
        fileRef: null,
        wfs: {
          ...EMPTY_WFS,
          west: "14",
          south: "49",
          east: "15",
          north: "50",
          maxFeatures: "1000",
        },
      }),
    );
    expect(plan).not.toBeNull();
    if (!plan) return;
    const addNode = plan.commands.find((c) => c.kind === "add_node");
    if (addNode?.kind !== "add_node") return;
    expect(addNode.node.operator_id).toBe("gis.wfs.import");
    expect(addNode.node.config).toMatchObject({
      service_url: "https://example.com/wfs",
      type_name: "parcels",
      bbox: [14, 49, 15, 50],
      max_features: 1000,
    });
  });

  it("omits bbox and max_features when empty", () => {
    resetIds();
    const plan = planGisLayer(input({ tab: "wfs", fileRef: null }));
    expect(plan).not.toBeNull();
    if (!plan) return;
    const addNode = plan.commands.find((c) => c.kind === "add_node");
    if (addNode?.kind !== "add_node") return;
    expect(addNode.node.config).not.toHaveProperty("bbox");
    expect(addNode.node.config).not.toHaveProperty("max_features");
  });
});

describe("planGisLayer — existing map target", () => {
  it("reuses a free layers plug", () => {
    resetIds();
    const plan = planGisLayer(
      input({
        tab: "geojson",
        mapTarget: { kind: "existing", nodeId: "compose-1" },
        nodes: [existingCompose("compose-1", 2)],
        edges: [edgeIntoPlug("compose-1", "plug-0")],
      }),
    );
    expect(plan).not.toBeNull();
    if (!plan) return;
    // No add_input_plug: plug-1 is free.
    const addPlug = plan.commands.find((c) => c.kind === "add_input_plug");
    expect(addPlug).toBeUndefined();
    // The edge targets plug-1.
    const mapEdge = plan.commands.find(
      (c) => c.kind === "add_edge" && c.edge.to_port === "layers",
    );
    if (mapEdge?.kind !== "add_edge") return;
    expect(mapEdge.edge.to_node).toBe("compose-1");
    expect(mapEdge.edge.to_plug).toBe("plug-1");
  });

  it("skips disabled edges when finding a free plug", () => {
    resetIds();
    const plan = planGisLayer(
      input({
        tab: "geojson",
        mapTarget: { kind: "existing", nodeId: "compose-1" },
        nodes: [existingCompose("compose-1", 2)],
        edges: [edgeIntoPlug("compose-1", "plug-0", false)],
      }),
    );
    expect(plan).not.toBeNull();
    if (!plan) return;
    // Disabled edge still occupies the plug: plug-1 is used.
    const mapEdge = plan.commands.find(
      (c) => c.kind === "add_edge" && c.edge.to_port === "layers",
    );
    if (mapEdge?.kind !== "add_edge") return;
    expect(mapEdge.edge.to_plug).toBe("plug-1");
  });

  it("emits add_input_plug + edge in one batch when all plugs are taken", () => {
    resetIds();
    const plan = planGisLayer(
      input({
        tab: "geojson",
        mapTarget: { kind: "existing", nodeId: "compose-1" },
        nodes: [existingCompose("compose-1", 1)],
        edges: [edgeIntoPlug("compose-1", "plug-0")],
      }),
    );
    expect(plan).not.toBeNull();
    if (!plan) return;
    const kinds = plan.commands.map((c) => c.kind);
    // add_node (vector_layer), add_origin (card), add_input_plug, add_edge.
    expect(kinds).toContain("add_input_plug");
    const plugIndex = kinds.indexOf("add_input_plug");
    const edgeIndex = kinds.findIndex(
      (k, i) => k === "add_edge" && i > plugIndex,
    );
    expect(edgeIndex).toBeGreaterThan(plugIndex);
    // The edge targets the new plug.
    const addPlug = plan.commands[plugIndex];
    const mapEdge = plan.commands[edgeIndex];
    if (addPlug?.kind !== "add_input_plug") return;
    if (mapEdge?.kind !== "add_edge") return;
    expect(mapEdge.edge.to_plug).toBe(addPlug.plug.id);
  });

  it("returns null when the existing compose node is gone", () => {
    resetIds();
    const plan = planGisLayer(
      input({
        tab: "geojson",
        mapTarget: { kind: "existing", nodeId: "ghost" },
        nodes: [],
      }),
    );
    expect(plan).toBeNull();
  });
});

describe("planGisLayer — new map target", () => {
  it("creates a compose node and wires layer → first layers plug", () => {
    resetIds();
    const plan = planGisLayer(
      input({ tab: "geojson", mapTarget: { kind: "new" } }),
    );
    expect(plan).not.toBeNull();
    if (!plan) return;

    const addNodes = plan.commands.filter((c) => c.kind === "add_node");
    expect(addNodes).toHaveLength(2); // vector_layer + compose

    const composeNode = addNodes.find(
      (c) => c.kind === "add_node" && c.node.operator_id === "gis.map.compose",
    );
    expect(composeNode).toBeDefined();
    if (composeNode?.kind !== "add_node") return;
    expect(composeNode.node.operator_version).toBe(2);

    // The edge goes from vector_layer.layer to compose.layers@firstPlug.
    const mapEdge = plan.commands.find(
      (c) => c.kind === "add_edge" && c.edge.to_port === "layers",
    );
    if (mapEdge?.kind !== "add_edge") return;
    expect(mapEdge.edge.from_port).toBe("layer");
    expect(mapEdge.edge.to_node).toBe(composeNode.node.id);
    expect(mapEdge.edge.to_plug).not.toBeNull();
  });
});

describe("planGisLayer — missing operators", () => {
  it("returns null when vector_layer is missing", () => {
    resetIds();
    const reg = registry({
      nodes: registry().nodes.filter(
        (n) => n.operator_id !== "gis.map.vector_layer",
      ),
    });
    expect(planGisLayer(input({ tab: "geojson", registry: reg }))).toBeNull();
  });

  it("returns null when gpkg.read is missing", () => {
    resetIds();
    const reg = registry({
      nodes: registry().nodes.filter((n) => n.operator_id !== "gis.gpkg.read"),
    });
    expect(
      planGisLayer(
        input({ tab: "gpkg", fileRef: fileRef("file.gpkg"), registry: reg }),
      ),
    ).toBeNull();
  });

  it("returns null when raster_layer is missing", () => {
    resetIds();
    const reg = registry({
      nodes: registry().nodes.filter(
        (n) => n.operator_id !== "gis.map.raster_layer",
      ),
    });
    expect(
      planGisLayer(
        input({ tab: "raster", fileRef: fileRef("file.tiff"), registry: reg }),
      ),
    ).toBeNull();
  });

  it("returns null when wms_layer is missing", () => {
    resetIds();
    const reg = registry({
      nodes: registry().nodes.filter(
        (n) => n.operator_id !== "gis.map.wms_layer",
      ),
    });
    expect(
      planGisLayer(input({ tab: "wms", fileRef: null, registry: reg })),
    ).toBeNull();
  });

  it("returns null when wfs.import is missing", () => {
    resetIds();
    const reg = registry({
      nodes: registry().nodes.filter((n) => n.operator_id !== "gis.wfs.import"),
    });
    expect(
      planGisLayer(input({ tab: "wfs", fileRef: null, registry: reg })),
    ).toBeNull();
  });

  it("returns null when compose is missing and target is new", () => {
    resetIds();
    const reg = registry({
      nodes: registry().nodes.filter(
        (n) => n.operator_id !== "gis.map.compose",
      ),
    });
    expect(
      planGisLayer(
        input({ tab: "geojson", mapTarget: { kind: "new" }, registry: reg }),
      ),
    ).toBeNull();
  });

  it("still plans when compose is missing and target is none", () => {
    resetIds();
    const reg = registry({
      nodes: registry().nodes.filter(
        (n) => n.operator_id !== "gis.map.compose",
      ),
    });
    const plan = planGisLayer(
      input({ tab: "geojson", mapTarget: { kind: "none" }, registry: reg }),
    );
    expect(plan).not.toBeNull();
  });
});

describe("planGisLayer — placement", () => {
  it("places boxes left to right, two cells apart", () => {
    resetIds();
    const plan = planGisLayer(
      input({
        tab: "gpkg",
        fileRef: fileRef("file.gpkg"),
        mapTarget: { kind: "new" },
        anchor: { x: 0, y: 0 },
        cards: [],
      }),
    );
    expect(plan).not.toBeNull();
    if (!plan) return;

    // Card + gpkg.read + vector_layer + compose = 4 boxes.
    // All on one row (same y), left to right.
    const addNodes = plan.commands.filter((c) => c.kind === "add_node");
    const positions = addNodes.map((c) =>
      c.kind === "add_node" ? c.node.position : null,
    );
    // Node x positions must be strictly increasing.
    for (let i = 1; i < positions.length; i += 1) {
      const prev = positions[i - 1];
      const curr = positions[i];
      if (!prev || !curr) continue;
      expect(curr.x).toBeGreaterThan(prev.x);
    }
    // All on the same row.
    const ys = positions.map((p) => p?.y);
    expect(new Set(ys).size).toBe(1);
  });

  it("shifts the row onto free cells when the anchor overlaps existing cards", () => {
    resetIds();
    // Occupy the cells around the anchor.
    const blockingCards: CellRect[] = [
      { col: 20, row: 8, widthCells: 30, heightCells: 20 },
    ];
    const plan = planGisLayer(
      input({
        tab: "geojson",
        anchor: { x: 600, y: 280 },
        cards: blockingCards,
      }),
    );
    expect(plan).not.toBeNull();
    if (!plan) return;
    // The plan's bounds must not overlap the blocking card.
    const blockX = 20 * 25;
    const blockY = 8 * 25;
    const blockW = 30 * 25;
    const blockH = 20 * 25;
    const b = plan.bounds;
    const overlaps =
      b.x < blockX + blockW &&
      blockX < b.x + b.width &&
      b.y < blockY + blockH &&
      blockY < b.y + b.height;
    expect(overlaps).toBe(false);
  });

  it("places left of an existing compose node", () => {
    resetIds();
    const composePos = { x: 2000, y: 500 };
    const plan = planGisLayer(
      input({
        tab: "geojson",
        mapTarget: { kind: "existing", nodeId: "compose-1" },
        nodes: [existingCompose("compose-1", 1, composePos)],
        cards: [],
      }),
    );
    expect(plan).not.toBeNull();
    if (!plan) return;
    // Everything must be left of the compose node.
    expect(plan.bounds.x + plan.bounds.width).toBeLessThanOrEqual(composePos.x);
  });

  it("returns bounds covering all added boxes", () => {
    resetIds();
    const plan = planGisLayer(
      input({
        tab: "gpkg",
        fileRef: fileRef("file.gpkg"),
        mapTarget: { kind: "new" },
      }),
    );
    expect(plan).not.toBeNull();
    if (!plan) return;
    expect(plan.bounds.width).toBeGreaterThan(0);
    expect(plan.bounds.height).toBeGreaterThan(0);
  });
});

describe("planGisLayer — deterministic ids", () => {
  it("uses the injected makeId for all ids", () => {
    resetIds();
    const plan = planGisLayer(input({ tab: "geojson" }));
    expect(plan).not.toBeNull();
    if (!plan) return;
    // planTabNodes runs first (node-id-1), then the card id (card-id-2).
    expect(plan.nodeIds[0]).toBe("node-id-1");
    expect(plan.card?.id).toBe("card-id-2");
    for (const command of plan.commands) {
      if (command.kind === "add_edge") {
        expect(command.edge.id).toMatch(/^edge-id-/);
      }
      if (command.kind === "add_origin") {
        expect(command.origin.id).toMatch(/^origin-/);
      }
    }
  });
});
