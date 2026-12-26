// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NodeRegistry } from "@/lib/api";

import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import type { GraphCommand } from "../../authoring/graph-document";
import { renderHook } from "../../test/renderHook";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import {
  gisLayerReducer,
  initialGisLayerState,
  type GisLayerState,
} from "../dialogs/gis-layer/gis-layer-reducer";
import {
  useGisLayerPlacement,
  type UseGisLayerPlacementInput,
} from "./useGisLayerPlacement";

function port(
  name: string,
  direction: "input" | "output",
  artifactType: string,
) {
  return artifactPortFixture({
    name,
    direction,
    artifact_type: { id: artifactType, schema_version: 1 },
  });
}

const registry: NodeRegistry = {
  areas: [],
  artifact_conversions: [],
  artifact_types: [],
  nodes: [
    nodeSpecFixture({
      operator_id: "gis.map.vector_layer",
      title: "Vector layer",
      inputs: [port("features", "input", "geo.feature_collection")],
      outputs: [port("layer", "output", "geo.map_layer")],
    }),
    nodeSpecFixture({
      operator_id: "gis.map.wms_layer",
      title: "WMS layer",
      inputs: [],
      outputs: [port("layer", "output", "geo.map_layer")],
    }),
  ],
  packs: [],
  plugins: [],
  service_contracts: [],
  tasks: [],
};

/** A GeoJSON tab with a ready file that is not added to any map. */
function geojsonState(): GisLayerState {
  const ready = gisLayerReducer(initialGisLayerState(), {
    type: "file-upload-success",
    tab: "geojson",
    name: "roads.geojson",
    ref: {
      artifact_id: "a1",
      artifact_type: "geo.feature_collection",
      schema_version: 1,
    },
  });
  return { ...ready, mapTarget: { kind: "none" } };
}

function wmsState(): GisLayerState {
  return {
    ...initialGisLayerState(),
    tab: "wms",
    mapTarget: { kind: "none" },
    wms: {
      ...initialGisLayerState().wms,
      url: "https://example.com/wms",
      layer: "parcels",
      west: "14",
      south: "49",
      east: "15",
      north: "50",
      attribution: "Survey",
    },
  };
}

function harness(overrides: Partial<UseGisLayerPlacementInput> = {}) {
  const calls: string[] = [];
  let cards: ArtifactCardCanvasState = {
    views: [],
    nodes: [],
    bindings: [],
    edges: [],
    notes: [],
  };
  const commitCardLayer = vi.fn(
    (update: (current: ArtifactCardCanvasState) => ArtifactCardCanvasState) => {
      calls.push("commitCardLayer");
      cards = update(cards);
      return true;
    },
  );
  const applyAuthoringCommands = vi.fn(
    // The signature lets the test read the batch back.
    (_commands: readonly GraphCommand[]) => {
      calls.push("applyAuthoringCommands");
    },
  );
  const selectOnly = vi.fn(() => {
    calls.push("selectOnly");
  });
  const fitBounds = vi.fn(() => {
    calls.push("fitBounds");
  });
  const input: UseGisLayerPlacementInput = {
    registry,
    localAuthoringEnabledRef: { current: true },
    nodesRef: { current: [] },
    edgesRef: { current: [] },
    authoredDocumentRef: {
      current: {
        name: "Graph",
        graphs: [],
        nodes: [],
        edges: [],
        origins: [],
        cards: [],
        bindings: [],
        notes: [],
        views: [],
      },
    },
    cellScene: null,
    graphAtPoint: () => null,
    applyAuthoringCommands,
    commitCardLayer,
    canvasSelection: { selectOnly, clearWorkflowSelection: vi.fn() },
    cellCanvasHandle: {
      viewportHandle: { fitBounds },
    } as unknown as UseGisLayerPlacementInput["cellCanvasHandle"],
    visibleCanvasPoint: () => ({ x: 600, y: 280 }),
    ...overrides,
  };
  return {
    input,
    calls,
    cards: () => cards,
    commitCardLayer,
    applyAuthoringCommands,
    selectOnly,
    fitBounds,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useGisLayerPlacement.addGisLayer", () => {
  it("commits the card, then one command batch, then selects and frames them", async () => {
    const spies = harness();
    const { result } = await renderHook(useGisLayerPlacement, spies.input);

    const added = result.current.addGisLayer(geojsonState(), null);

    expect(added).toBe(true);
    expect(spies.calls).toEqual([
      "commitCardLayer",
      "applyAuthoringCommands",
      "selectOnly",
      "fitBounds",
    ]);
    const [card] = spies.cards().nodes;
    expect(card).toMatchObject({
      selected: true,
      data: { artifactRef: { artifact_id: "a1" } },
    });
    const commands = spies.applyAuthoringCommands.mock.calls[0]![0];
    const step = commands.find((command) => command.kind === "add_node")!;
    expect(spies.selectOnly).toHaveBeenCalledWith({
      nodeIds: [step.node.id],
      cardIds: [card!.id],
    });
    expect(spies.fitBounds).toHaveBeenCalledWith(
      expect.objectContaining({ width: expect.any(Number) }),
      0.2,
      1,
    );
  });

  it("adds a service layer without a card, around the point asked for", async () => {
    const spies = harness();
    const { result } = await renderHook(useGisLayerPlacement, spies.input);

    result.current.addGisLayer(wmsState(), { x: 2000, y: 1000 });

    expect(spies.commitCardLayer).not.toHaveBeenCalled();
    const [step] = spies.applyAuthoringCommands.mock.calls[0]![0];
    expect(step).toMatchObject({ kind: "add_node" });
    expect(step).not.toMatchObject({ node: { position: { x: 600 } } });
    expect(spies.selectOnly).toHaveBeenCalledWith(
      expect.objectContaining({ cardIds: [] }),
    );
  });

  it("puts the file and its steps in the Graph around the point", async () => {
    const spies = harness({ graphAtPoint: () => "maps" });
    const { result } = await renderHook(useGisLayerPlacement, spies.input);

    result.current.addGisLayer(geojsonState(), { x: 2000, y: 1000 });

    expect(spies.cards().nodes[0]?.graphId).toBe("maps");
    const steps = spies.applyAuthoringCommands.mock.calls[0]![0].flatMap(
      (command) => (command.kind === "add_node" ? command.node : []),
    );
    expect(steps.map((step) => step.graph_id)).toEqual(steps.map(() => "maps"));
  });

  it("changes nothing when the chosen map is gone", async () => {
    const spies = harness();
    const { result } = await renderHook(useGisLayerPlacement, spies.input);
    const state: GisLayerState = {
      ...geojsonState(),
      mapTarget: { kind: "existing", nodeId: "gone" },
    };

    const added = result.current.addGisLayer(state, null);

    expect(added).toBe(false);
    expect(spies.calls).toEqual([]);
  });

  it("changes nothing when authoring turned off under the dialog", async () => {
    const spies = harness({ localAuthoringEnabledRef: { current: false } });
    const { result } = await renderHook(useGisLayerPlacement, spies.input);

    const added = result.current.addGisLayer(geojsonState(), null);

    expect(added).toBe(false);
    expect(spies.calls).toEqual([]);
  });

  it("adds no steps when the card is refused", async () => {
    const commitCardLayer = vi.fn(() => false);
    const spies = harness({ commitCardLayer });
    const { result } = await renderHook(useGisLayerPlacement, spies.input);

    const added = result.current.addGisLayer(geojsonState(), null);

    expect(added).toBe(false);
    expect(spies.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(spies.selectOnly).not.toHaveBeenCalled();
  });
});
