/**
 * Graph frames: the named parts of the one canvas (ADR 0041).
 *
 * A frame is drawn around its members and has no size of its own, so this module
 * reads who belongs to a Graph, who calls it, and what a call of it would take
 * and hand back. `authoring/graph-interface.ts` owns those last answers.
 */
import type { NodeRegistry, Port } from "@/lib/api";

import type { AuthoredGraphDocument } from "../authoring/graph-document";
import { graphMemberIds } from "../authoring/graph-frames";
import {
  CALLABILITY_REASONS,
  CanvasInterfaces,
  portStepKey,
  type InterfacePort,
} from "../authoring/graph-interface";
import { graphCallers } from "../authoring/project-graphs";

import { annotationColor } from "./annotation-palette";
import {
  cellOriginFromWorld,
  servicePortContractLabel,
} from "./cell-adapter-shared";
import type { GraphFramePort, GraphFrameSurfaceData } from "./cell-contracts";
import type { CellCardModel, CellPort } from "./cell-model";
import { EMPTY_FRAME_SIZE, frameCardId } from "./graph-frame-cards";

type Direction = CellPort["direction"];

function interfaceCellPort(
  port: Port,
  direction: Direction,
  registry: NodeRegistry,
): CellPort {
  const service = port.kind === "service";
  return {
    id: port.name,
    name: port.title || port.name,
    direction,
    rowOffset: 0,
    artifactTypeId: service
      ? (port.service_contracts?.[0]?.id ?? "service")
      : (port.artifact_type?.id ?? port.artifact_type_variable ?? "artifact"),
    ...(port.artifact_type
      ? { artifactSchemaVersion: port.artifact_type.schema_version }
      : {}),
    shape: port.shape,
    required: port.required,
    ...(service
      ? {
          kind: "service" as const,
          serviceContractLabel: servicePortContractLabel(
            port,
            registry.service_contracts,
          ),
        }
      : {}),
  };
}

/** The frames of every Graph, as cards that still have to be drawn round. */
export function buildGraphFrameCards(
  document: AuthoredGraphDocument,
  registry: NodeRegistry,
  stepTitle: (nodeId: string) => string,
): { cards: CellCardModel[]; surfaces: Map<string, GraphFrameSurfaceData> } {
  const cards: CellCardModel[] = [];
  const surfaces = new Map<string, GraphFrameSurfaceData>();
  if (!document.graphs.length) return { cards, surfaces };

  const interfaces = new CanvasInterfaces(document, registry);
  const nodes = new Map(document.nodes.map((node) => [node.id, node]));

  /** What the member step itself calls a port that the Graph leaves open. */
  const memberPort = (
    { nodeId, source }: InterfacePort,
    side: "inputs" | "outputs",
  ): string => {
    const node = nodes.get(nodeId);
    if (node?.kind !== "call") return source.port;
    const inner = portStepKey({
      ...source,
      callPath: source.callPath.slice(1),
    });
    const own = interfaces
      .interface(node.operator_id)
      [side].find(
        (entry) =>
          entry.source.port === source.port &&
          portStepKey(entry.source) === inner,
      );
    return own?.port.name ?? source.port;
  };

  for (const graph of document.graphs) {
    const face = interfaces.interface(graph.id);
    const portsOf = (
      side: "inputs" | "outputs",
      direction: Direction,
    ): GraphFramePort[] =>
      face[side].map((entry) => ({
        memberId: entry.nodeId,
        memberPort: memberPort(entry, side),
        port: interfaceCellPort(entry.port, direction, registry),
      }));
    const id = frameCardId(graph.id);
    cards.push({
      id,
      kind: "graph",
      title: graph.name,
      subtitle: "",
      ...cellOriginFromWorld(graph.empty_position ?? { x: 0, y: 0 }),
      ...EMPTY_FRAME_SIZE,
      ports: [],
      resizable: false,
    });
    surfaces.set(id, {
      kind: "graph",
      graphId: graph.id,
      name: graph.name,
      color: annotationColor(graph.color),
      memberIds: graphMemberIds(document, graph.id),
      callerCount: graphCallers(document, graph.id).length,
      callability: interfaces.issues(graph.id).map(({ kind, nodeId }) => ({
        kind,
        nodeId,
        stepTitle: stepTitle(nodeId),
        reason: CALLABILITY_REASONS[kind],
      })),
      ports: [...portsOf("inputs", "input"), ...portsOf("outputs", "output")],
    });
  }
  return { cards, surfaces };
}
