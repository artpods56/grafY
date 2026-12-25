import type {
  ArtifactRef,
  NodeRegistry,
  NodeSpec,
  Port,
  CanvasOrigin,
} from "@/lib/api";

import {
  DEFAULT_ARTIFACT_CARD_WIDTH,
  type ArtifactCardValue,
} from "../../artifacts/artifact-card";
import {
  artifactDropCommands,
  type ArtifactDropPayload,
} from "../../artifacts/artifact-drop";
import type { GraphCommand } from "../../authoring/graph-document";
import {
  addEdgeCommand,
  addNodeCommand,
} from "../../authoring/graph-document-adapter";
import {
  createWorkflowNodeData,
  GIS_COMPOSE_MAP_OPERATOR_ID,
  type WorkflowEdge,
  type WorkflowNodeData,
  type XYPosition,
} from "../../authoring/types";
import { createUuid } from "../../authoring/uuid";
import { CELL_SIZE, type CellRect } from "../../cell-canvas/cell-model";
import { freshOperatorCardSize } from "../../cell-canvas/cell-operator-adapter";
import type {
  GisLayerTab,
  MapTarget,
  WfsFormState,
  WmsFormState,
} from "../dialogs/gis-layer/gis-layer-reducer";
import { shiftOntoFreeCells, type PlannedBox } from "./placement";

/**
 * Add map layer (§3.3), pure: the cards, nodes, edges and origins one submit
 * means, with their canvas positions. Zero React: the placement hook commits
 * the plan and owns the camera.
 */

export const GIS_VECTOR_LAYER_OPERATOR_ID = "gis.map.vector_layer";
export const GIS_GPKG_READ_OPERATOR_ID = "gis.gpkg.read";
export const GIS_RASTER_LAYER_OPERATOR_ID = "gis.map.raster_layer";
export const GIS_WMS_LAYER_OPERATOR_ID = "gis.map.wms_layer";
export const GIS_WFS_IMPORT_OPERATOR_ID = "gis.wfs.import";
export const GIS_COMPOSE_OPERATOR_VERSION = 2;

/** Canvas pixels between the boxes a plan places side by side: two cells. */
const ROW_GAP = 2 * CELL_SIZE;

/** Default height for a fresh artifact card when no preview kind is known. */
const DEFAULT_CARD_HEIGHT = 150;

/** The part of an existing graph node the planner reads. */
export interface GisLayerPlanNode {
  readonly id: string;
  readonly position: XYPosition;
  readonly inputPlugs: readonly {
    readonly id: string;
    readonly port: string;
  }[];
}

export interface GisLayerPlanInput {
  readonly tab: GisLayerTab;
  /** The resolved layer title (override, file stem, or layer name). */
  readonly title: string;
  /** The uploaded or Library-picked file, for the file tabs. */
  readonly fileRef: ArtifactRef | null;
  readonly fileName: string;
  /** The chosen GeoPackage layer name, when the gpkg tab has one. */
  readonly gpkgLayerName: string | null;
  readonly wms: WmsFormState;
  readonly wfs: WfsFormState;
  readonly mapTarget: MapTarget;
  readonly registry: NodeRegistry;
  /** The graph as it stands, for existing-map wiring and placement. */
  readonly nodes: readonly GisLayerPlanNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly CanvasOrigin[];
  /** Every card on the canvas, in cells, for free-cell placement. */
  readonly cards: readonly CellRect[];
  /** The Graph everything the plan adds belongs to. */
  readonly graphId: string | null;
  /** The visible canvas centre, in world coordinates. */
  readonly anchor: XYPosition;
  /** Injected for deterministic tests; defaults to `createUuid`. */
  readonly makeId?: () => string;
}

export interface GisLayerPlan {
  /** The artifact card the file tabs add, with its canvas position. */
  readonly card: {
    readonly id: string;
    readonly value: ArtifactCardValue;
    readonly position: XYPosition;
  } | null;
  /** Every graph command, in commit order, as one batch. */
  readonly commands: readonly GraphCommand[];
  /** The new node ids, for selection. */
  readonly nodeIds: readonly string[];
  /** The bounding box of everything the plan adds, for `fitBounds`. */
  readonly bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}

function findSpec(
  registry: NodeRegistry,
  operatorId: string,
  version: number,
): NodeSpec | null {
  return (
    registry.nodes.find(
      (node) =>
        node.operator_id === operatorId && node.operator_version === version,
    ) ?? null
  );
}

function findInputPort(spec: NodeSpec, name: string): Port | null {
  return spec.inputs.find((port) => port.name === name) ?? null;
}

function findOutputPort(spec: NodeSpec, name: string): Port | null {
  return spec.outputs.find((port) => port.name === name) ?? null;
}

/** Parse a bound field; null when empty or not a finite number. */
function parseBound(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

/** `[w, s, e, n]` when all four bounds parse, else null. */
function parseBounds(form: {
  readonly west: string;
  readonly south: string;
  readonly east: string;
  readonly north: string;
}): [number, number, number, number] | null {
  const west = parseBound(form.west);
  const south = parseBound(form.south);
  const east = parseBound(form.east);
  const north = parseBound(form.north);
  if (west === null || south === null || east === null || north === null) {
    return null;
  }
  return [west, south, east, north];
}

interface NodePlacement {
  readonly id: string;
  readonly data: WorkflowNodeData;
  readonly size: { readonly width: number; readonly height: number };
}

interface TabPlan {
  /** Nodes in left-to-right order. The last one carries the `layer` output. */
  readonly nodes: readonly NodePlacement[];
  /** Which node the artifact card feeds, and through which input port. */
  readonly cardTarget: {
    readonly nodeIndex: number;
    readonly portName: string;
  } | null;
}

/**
 * The nodes a tab adds, in left-to-right order, with their configs applied
 * over `createWorkflowNodeData` defaults. Returns null when a required
 * operator spec or port is missing from the registry.
 */
function planTabNodes(
  input: GisLayerPlanInput,
  makeId: () => string,
): TabPlan | null {
  const { registry, tab, title } = input;
  const nodes: NodePlacement[] = [];
  let cardTarget: TabPlan["cardTarget"] = null;

  const addNode = (spec: NodeSpec, config: Record<string, unknown>): number => {
    const data = createWorkflowNodeData(spec);
    data.config = { ...data.config, ...config };
    const size = freshOperatorCardSize(spec, registry);
    nodes.push({ id: `node-${makeId()}`, data, size });
    return nodes.length - 1;
  };

  switch (tab) {
    case "geojson": {
      const spec = findSpec(registry, GIS_VECTOR_LAYER_OPERATOR_ID, 1);
      if (!spec) return null;
      if (!findInputPort(spec, "features")) return null;
      if (!findOutputPort(spec, "layer")) return null;
      const index = addNode(spec, { title });
      cardTarget = { nodeIndex: index, portName: "features" };
      break;
    }
    case "gpkg": {
      const readSpec = findSpec(registry, GIS_GPKG_READ_OPERATOR_ID, 1);
      const vectorSpec = findSpec(registry, GIS_VECTOR_LAYER_OPERATOR_ID, 1);
      if (!readSpec || !vectorSpec) return null;
      if (!findInputPort(readSpec, "file")) return null;
      if (!findOutputPort(readSpec, "features")) return null;
      if (!findInputPort(vectorSpec, "features")) return null;
      if (!findOutputPort(vectorSpec, "layer")) return null;
      const readIndex = addNode(readSpec, {
        layer_name: input.gpkgLayerName,
        source_name: title,
      });
      addNode(vectorSpec, { title });
      cardTarget = { nodeIndex: readIndex, portName: "file" };
      break;
    }
    case "raster": {
      const spec = findSpec(registry, GIS_RASTER_LAYER_OPERATOR_ID, 1);
      if (!spec) return null;
      if (!findInputPort(spec, "raster")) return null;
      if (!findOutputPort(spec, "layer")) return null;
      const index = addNode(spec, { title });
      cardTarget = { nodeIndex: index, portName: "raster" };
      break;
    }
    case "wms": {
      const spec = findSpec(registry, GIS_WMS_LAYER_OPERATOR_ID, 1);
      if (!spec) return null;
      if (!findOutputPort(spec, "layer")) return null;
      const bounds = parseBounds(input.wms);
      if (!bounds) return null;
      const config: Record<string, unknown> = {
        title,
        url: input.wms.url.trim(),
        layer: input.wms.layer.trim(),
        bounds,
        attribution: input.wms.attribution.trim(),
      };
      const version = input.wms.version.trim();
      if (version) config.version = version;
      const format = input.wms.format.trim();
      if (format) config.format = format;
      const styleName = input.wms.styleName.trim();
      if (styleName) config.style_name = styleName;
      addNode(spec, config);
      break;
    }
    case "wfs": {
      const importSpec = findSpec(registry, GIS_WFS_IMPORT_OPERATOR_ID, 1);
      const vectorSpec = findSpec(registry, GIS_VECTOR_LAYER_OPERATOR_ID, 1);
      if (!importSpec || !vectorSpec) return null;
      if (!findOutputPort(importSpec, "features")) return null;
      if (!findInputPort(vectorSpec, "features")) return null;
      if (!findOutputPort(vectorSpec, "layer")) return null;
      const config: Record<string, unknown> = {
        service_url: input.wfs.url.trim(),
        type_name: input.wfs.typeName.trim(),
        source_name: title,
      };
      const bbox = parseBounds(input.wfs);
      if (bbox) config.bbox = bbox;
      const maxRaw = input.wfs.maxFeatures.trim();
      if (maxRaw) {
        const max = Number(maxRaw);
        if (Number.isInteger(max) && max >= 1) config.max_features = max;
      }
      addNode(importSpec, config);
      addNode(vectorSpec, { title });
      break;
    }
  }
  return { nodes, cardTarget };
}

/**
 * Wire the internal node→node edges a tab needs (gpkg read → vector layer,
 * WFS import → vector layer).
 */
function internalEdgeCommands(
  tab: GisLayerTab,
  nodes: readonly NodePlacement[],
  makeId: () => string,
): GraphCommand[] {
  if (nodes.length < 2) return [];
  if (tab !== "gpkg" && tab !== "wfs") return [];
  const source = nodes[0];
  const target = nodes[1];
  if (!source || !target) return [];
  return [
    addEdgeCommand(
      {
        source: source.id,
        sourcePort: "features",
        target: target.id,
        targetPort: "features",
        targetPlug: null,
      },
      { enabled: true, collectionMode: "direct" },
      `edge-${makeId()}`,
    ),
  ];
}

interface MapTargetPlan {
  readonly commands: readonly GraphCommand[];
  /** The new compose node, when the target is "new". Position set later. */
  readonly composeNode: NodePlacement | null;
}

/**
 * The commands that connect the layer node's `layer` output to the map
 * target's `layers` input. Returns null when the target cannot be wired.
 */
function planMapTarget(
  input: GisLayerPlanInput,
  layerNodeId: string,
  makeId: () => string,
): MapTargetPlan | null {
  const { mapTarget, registry, nodes, edges, origins } = input;
  if (mapTarget.kind === "none") {
    return { commands: [], composeNode: null };
  }

  const composeSpec = findSpec(
    registry,
    GIS_COMPOSE_MAP_OPERATOR_ID,
    GIS_COMPOSE_OPERATOR_VERSION,
  );
  if (!composeSpec) return null;
  if (!findInputPort(composeSpec, "layers")) return null;

  if (mapTarget.kind === "new") {
    const data = createWorkflowNodeData(composeSpec);
    const firstPlug = data.inputPlugs.find(
      (plug) => plug.portName === "layers",
    );
    if (!firstPlug) return null;
    const composeNode: NodePlacement = {
      id: `node-${makeId()}`,
      data,
      size: freshOperatorCardSize(composeSpec, registry),
    };
    const edge = addEdgeCommand(
      {
        source: layerNodeId,
        sourcePort: "layer",
        target: composeNode.id,
        targetPort: "layers",
        targetPlug: firstPlug.id,
      },
      { enabled: true, collectionMode: "direct" },
      `edge-${makeId()}`,
    );
    return { commands: [edge], composeNode };
  }

  // existing: find the compose node and a free `layers` plug.
  const targetNodeId = mapTarget.nodeId;
  const existing = nodes.find((node) => node.id === targetNodeId);
  if (!existing) return null;

  const isPlugTaken = (plugId: string): boolean =>
    edges.some(
      (edge) =>
        edge.target === targetNodeId &&
        edge.targetPort === "layers" &&
        (edge.targetPlug ?? null) === plugId,
    ) ||
    origins.some(
      (origin) =>
        origin.to_node === targetNodeId &&
        origin.to_port === "layers" &&
        (origin.to_plug ?? null) === plugId,
    );

  const nodePlugs = existing.inputPlugs.filter(
    (plug) => plug.port === "layers",
  );
  const freePlug = nodePlugs.find((plug) => !isPlugTaken(plug.id));

  if (freePlug) {
    const edge = addEdgeCommand(
      {
        source: layerNodeId,
        sourcePort: "layer",
        target: targetNodeId,
        targetPort: "layers",
        targetPlug: freePlug.id,
      },
      { enabled: true, collectionMode: "direct" },
      `edge-${makeId()}`,
    );
    return { commands: [edge], composeNode: null };
  }

  // No free plug: add one in the same batch, then connect to it.
  const newPlugId = makeId();
  const addPlug: GraphCommand = {
    kind: "add_input_plug",
    node_id: targetNodeId,
    plug: { id: newPlugId, port: "layers" },
  };
  const edge = addEdgeCommand(
    {
      source: layerNodeId,
      sourcePort: "layer",
      target: targetNodeId,
      targetPort: "layers",
      targetPlug: newPlugId,
    },
    { enabled: true, collectionMode: "direct" },
    `edge-${makeId()}`,
  );
  return { commands: [addPlug, edge], composeNode: null };
}

/**
 * Plan one "Add map layer" submit: the card, the nodes, every edge and
 * origin, and where they land on the canvas. Returns null when a required
 * operator is missing from the registry or the graph changed under the dialog.
 */
export function planGisLayer(input: GisLayerPlanInput): GisLayerPlan | null {
  const makeId = input.makeId ?? createUuid;
  const { tab, registry } = input;

  const tabPlan = planTabNodes(input, makeId);
  if (!tabPlan) return null;
  const { nodes: tabNodes, cardTarget } = tabPlan;
  if (tabNodes.length === 0) return null;

  // The layer node is the last in the chain: it carries the `layer` output.
  const layerNode = tabNodes[tabNodes.length - 1];
  if (!layerNode) return null;

  // Map target wiring (may add a compose node).
  const targetPlan = planMapTarget(input, layerNode.id, makeId);
  if (!targetPlan) return null;

  // Assemble the full node list (tab nodes + optional new compose node).
  const allNodes: NodePlacement[] = [...tabNodes];
  if (targetPlan.composeNode) {
    allNodes.push(targetPlan.composeNode);
  }

  // Card for the file tabs.
  const needsCard = tab === "geojson" || tab === "gpkg" || tab === "raster";
  let cardValue: ArtifactCardValue | null = null;
  const cardId = `card-${makeId()}`;
  if (needsCard) {
    if (!input.fileRef || !cardTarget) return null;
    cardValue = input.fileRef;
  }

  // Placement: left to right in one row, two cells apart.
  const boxes: PlannedBox[] = [];
  if (cardValue) {
    boxes.push({
      x: 0,
      y: 0,
      width: DEFAULT_ARTIFACT_CARD_WIDTH,
      height: DEFAULT_CARD_HEIGHT,
    });
  }
  for (const node of allNodes) {
    boxes.push({
      x: 0,
      y: 0,
      width: node.size.width,
      height: node.size.height,
    });
  }

  // Lay out left to right with ROW_GAP between boxes, all on one row.
  let cursorX = 0;
  for (const box of boxes) {
    box.x = cursorX;
    box.y = 0;
    cursorX += box.width + ROW_GAP;
  }
  const totalWidth = cursorX - ROW_GAP;
  const maxHeight = Math.max(...boxes.map((box) => box.height));

  // Starting position: left of an existing compose node, else centred on anchor.
  let originX: number;
  let originY: number;
  if (input.mapTarget.kind === "existing") {
    const targetNodeId = input.mapTarget.nodeId;
    const composeNode = input.nodes.find((node) => node.id === targetNodeId);
    if (composeNode) {
      originX = composeNode.position.x - totalWidth - ROW_GAP;
      originY = composeNode.position.y;
    } else {
      originX = input.anchor.x - totalWidth / 2;
      originY = input.anchor.y - maxHeight / 2;
    }
  } else {
    originX = input.anchor.x - totalWidth / 2;
    originY = input.anchor.y - maxHeight / 2;
  }

  // Shift every box by the origin, then move the row as a unit onto free cells.
  const positioned = boxes.map((box) => ({
    ...box,
    x: box.x + originX,
    y: box.y + originY,
  }));
  const shifted = shiftOntoFreeCells(positioned, input.cards);

  // Assign shifted positions back.
  let boxIndex = 0;
  let cardPosition: XYPosition = { x: 0, y: 0 };
  if (cardValue) {
    const pos = shifted[boxIndex];
    if (pos) cardPosition = { x: pos.x, y: pos.y };
    boxIndex += 1;
  }
  const nodePositions: XYPosition[] = [];
  for (let i = 0; i < allNodes.length; i += 1) {
    const pos = shifted[boxIndex];
    nodePositions.push(pos ? { x: pos.x, y: pos.y } : { x: 0, y: 0 });
    boxIndex += 1;
  }

  // Build commands in commit order.
  const commands: GraphCommand[] = [];

  // 1. Add tab nodes (the compose node, when new, is added below with its position).
  for (let i = 0; i < tabNodes.length; i += 1) {
    const node = tabNodes[i];
    const pos = nodePositions[i];
    if (!node || !pos) continue;
    commands.push(addNodeCommand(node.id, node.data, pos, input.graphId));
  }

  // 2. Card → first node (file tabs), via artifactDropCommands.
  if (cardValue && cardTarget && input.fileRef) {
    const targetNode = tabNodes[cardTarget.nodeIndex];
    if (!targetNode) return null;
    const port = findInputPort(targetNode.data.spec, cardTarget.portName);
    if (!port) return null;
    const payload: ArtifactDropPayload = {
      value: input.fileRef,
      shape: "one",
    };
    const dropCommands = artifactDropCommands(
      payload,
      { nodeId: targetNode.id, portName: cardTarget.portName, plugId: null },
      port,
      targetNode.data.artifactTypeBindings,
      {
        edges: input.edges,
        origins: input.origins,
        conversions: registry.artifact_conversions,
      },
      cardId,
    );
    if (!dropCommands) return null;
    commands.push(...dropCommands);
  }

  // 3. Internal node→node edges (gpkg, wfs).
  commands.push(...internalEdgeCommands(tab, tabNodes, makeId));

  // 4. Map target: add the compose node (when new) at its position, then wire.
  if (targetPlan.composeNode) {
    const composeIndex = allNodes.findIndex(
      (node) => node.id === targetPlan.composeNode?.id,
    );
    const composePos = nodePositions[composeIndex];
    if (composePos) {
      commands.push(
        addNodeCommand(
          targetPlan.composeNode.id,
          targetPlan.composeNode.data,
          composePos,
          input.graphId,
        ),
      );
    }
  }
  commands.push(...targetPlan.commands);

  // Bounds over everything the plan adds.
  const allBoxes = shifted.map((pos, index) => ({
    x: pos.x,
    y: pos.y,
    width: boxes[index]?.width ?? 0,
    height: boxes[index]?.height ?? 0,
  }));
  const minX = Math.min(...allBoxes.map((b) => b.x));
  const minY = Math.min(...allBoxes.map((b) => b.y));
  const maxX = Math.max(...allBoxes.map((b) => b.x + b.width));
  const maxY = Math.max(...allBoxes.map((b) => b.y + b.height));

  return {
    card: cardValue
      ? { id: cardId, value: cardValue, position: cardPosition }
      : null,
    commands,
    nodeIds: allNodes.map((node) => node.id),
    bounds: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
  };
}
