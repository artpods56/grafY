import type { Port } from "@/lib/api";

import type { Point } from "../../../cell-canvas/pipe-path";
import type {
  AssemblyPart,
  TaskAssembly,
} from "../../../authoring/task-assembly";

/**
 * Where a Task's assembly sits in the Nodes tab, in canvas units: cards
 * stacked top to bottom, ports punched in from their edges as on the canvas,
 * and each pipe leaving its output to the right, running down the right
 * gutter, back across the gap over its target and down the left gutter into
 * the input. Pipes that would lie on one another take different lanes and
 * depths, the way the canvas stacks crossing pipes.
 */

/** Room either side of the cards for the pipes' lanes. */
export const CLUSTER_GUTTER = 34;
/** The title strip inside a card's plate. */
export const CLUSTER_HEADER = 30;
/** One port row: a canvas cell. */
export const CLUSTER_ROW = 25;
const CLUSTER_BOTTOM = 8;
/** Gap between two cards, where pipes cross back to the left. */
export const CLUSTER_GAP = 34;
/** A hole's centre, in from the plate's side (the canvas's 22 less its 4px inset). */
export const CLUSTER_PORT_INSET = 18;
/** Under an engine: the line naming the engines it could swap for. */
export const CLUSTER_SWAP_LINE = 24;
const LANE_STEP = 8;
const FIRST_LANE = 12;
/** Pipe depths cycle through the stage's three planes. */
const DEPTHS = 3;

export interface ClusterPort {
  readonly port: Port;
  readonly centre: Point;
  readonly connected: boolean;
}

export interface ClusterCard {
  readonly part: AssemblyPart;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly inputs: readonly ClusterPort[];
  readonly outputs: readonly ClusterPort[];
  /** Where the swap line sits, under an engine with alternatives. */
  readonly swapY: number | null;
}

export interface ClusterPipe {
  readonly id: string;
  readonly points: readonly Point[];
  readonly source: Port;
  readonly depth: number;
}

export interface ClusterLayout {
  readonly width: number;
  readonly height: number;
  readonly cards: readonly ClusterCard[];
  readonly pipes: readonly ClusterPipe[];
}

/** Ports a card shows: what can be wired. A node's config ports stay on its card. */
function shownPorts(ports: readonly Port[]): readonly Port[] {
  return ports.filter(
    (port) => port.kind === "service" || port.kind === "artifact",
  );
}

export function clusterLayout(
  assembly: TaskAssembly,
  width: number,
): ClusterLayout {
  const connected = new Set<string>();
  for (const wire of assembly.wires) {
    connected.add(`${wire.source}:out:${wire.sourcePort}`);
    connected.add(`${wire.target}:in:${wire.targetPort}`);
  }
  const cardX = CLUSTER_GUTTER;
  const cardWidth = Math.max(160, width - CLUSTER_GUTTER * 2);
  const cards: ClusterCard[] = [];
  let y = CLUSTER_GAP / 2;
  for (const part of assembly.parts) {
    const inputs = shownPorts(part.inputs);
    const outputs = shownPorts(part.outputs);
    const rows = Math.max(inputs.length, outputs.length, 1);
    const height = CLUSTER_HEADER + rows * CLUSTER_ROW + CLUSTER_BOTTOM;
    const place = (port: Port, index: number, side: "in" | "out") => ({
      port,
      connected: connected.has(`${part.key}:${side}:${port.name}`),
      centre: {
        x:
          side === "in"
            ? cardX + CLUSTER_PORT_INSET
            : cardX + cardWidth - CLUSTER_PORT_INSET,
        y: y + CLUSTER_HEADER + (index + 0.5) * CLUSTER_ROW,
      },
    });
    const swap = part.kind === "engine" && part.alternatives.length > 0;
    cards.push({
      part,
      x: cardX,
      y,
      width: cardWidth,
      height,
      inputs: inputs.map((port, index) => place(port, index, "in")),
      outputs: outputs.map((port, index) => place(port, index, "out")),
      swapY: swap ? y + height + 4 : null,
    });
    y += height + (swap ? CLUSTER_SWAP_LINE : 0) + CLUSTER_GAP;
  }
  const height = y - CLUSTER_GAP / 2;

  const byKey = new Map(cards.map((card) => [card.part.key, card]));
  const pipes = assembly.wires.flatMap((wire, index): ClusterPipe[] => {
    const from = byKey
      .get(wire.source)
      ?.outputs.find((entry) => entry.port.name === wire.sourcePort);
    const target = byKey.get(wire.target);
    const to = target?.inputs.find(
      (entry) => entry.port.name === wire.targetPort,
    );
    if (!from || !target || !to) return [];
    const lane = index % DEPTHS;
    const right = cardX + cardWidth + FIRST_LANE + lane * LANE_STEP;
    const left = cardX - FIRST_LANE - lane * LANE_STEP;
    const across = target.y - 10 - lane * LANE_STEP;
    return [
      {
        id: `${wire.source}:${wire.sourcePort}->${wire.target}:${wire.targetPort}`,
        source: from.port,
        depth: lane,
        points: [
          from.centre,
          { x: right, y: from.centre.y },
          { x: right, y: across },
          { x: left, y: across },
          { x: left, y: to.centre.y },
          to.centre,
        ],
      },
    ];
  });
  return { width, height, cards, pipes };
}
