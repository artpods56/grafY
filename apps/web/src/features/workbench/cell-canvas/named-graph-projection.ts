import { t } from "@/lib/i18n";

import { PLUG_SEPARATOR } from "./cell-adapter-shared";
import type {
  CellCardSurfaceData,
  CellExecutionAppendixOutput,
  GraphFrameSurfaceData,
} from "./cell-contracts";
import { nearestPlaceableCell, rectsOverlap } from "./cell-group-drag";
import type {
  CellCardModel,
  CellGraph,
  CellPipeModel,
  CellPort,
  CellRect,
} from "./cell-model";

export interface NamedGraphSummary {
  readonly steps: number;
  readonly completed: number;
  readonly failed: number;
  readonly working: number;
  readonly result: string | null;
  readonly resultOutput?: CellExecutionAppendixOutput;
}

type Surfaces = Readonly<Record<string, CellCardSurfaceData>>;
type Cards = ReadonlyMap<string, CellCardModel>;

const CAPSULE_WIDTH = 16;
const FIRST_PORT_ROW = 3;

function resultLabel(output: CellExecutionAppendixOutput): string {
  const type = output.typeLabel?.trim();
  const name = output.label.trim() || type;
  if (!name) return "";
  if (output.kind === "sequence" || output.count > 1)
    return `${name} · ${output.count}`;
  if (type && (type.toLowerCase() === name.toLowerCase() || name === "result"))
    return type;
  return type ? `${name} · ${type}` : name;
}

function capsuleStatus(summary: NamedGraphSummary): CellCardModel["status"] {
  if (summary.failed) return "error";
  if (summary.working) return "working";
  if (summary.steps && summary.completed === summary.steps) return "done";
  return "idle";
}

function summarize(
  memberIds: readonly string[],
  cards: Cards,
  surfaces: Surfaces,
  outgoing: ReadonlyMap<string, readonly CellPipeModel[]>,
): NamedGraphSummary {
  const members = new Set(memberIds);
  let steps = 0;
  let completed = 0;
  let failed = 0;
  let working = 0;
  type Result = { text: string; output?: CellExecutionAppendixOutput };
  let external: Result | undefined;
  let terminal: Result | undefined;
  let intermediate: Result | undefined;
  for (const id of memberIds) {
    const card = cards.get(id);
    const surface = surfaces[id];
    const isStep =
      surface?.kind === "collection" ||
      (surface?.kind === "operator" && !surface.isEngine);
    if (!card || !isStep) continue;
    steps++;
    if (card.status === "done") completed++;
    if (card.status === "working") working++;
    if (card.status === "error") {
      failed++;
      continue;
    }

    if (surface?.kind !== "operator") continue;
    const appendix = surface.appendix;
    if (!appendix || appendix.kind === "error") continue;
    const wires = outgoing.get(id) ?? [];
    const exported = wires.filter((wire) => !members.has(wire.targetCardId));
    const boundary = appendix.outputs?.find((output) =>
      exported.some((wire) => wire.sourcePortId === output.port),
    );
    const output = boundary ?? appendix.outputs?.[0];
    const text =
      (output && resultLabel(output)) ||
      appendix.previewLines?.[0]?.trim() ||
      appendix.summaryText.trim();
    if (!text) continue;
    const result = { text, output };
    if (boundary || (exported.length && !output)) external ??= result;
    else if (!wires.length) terminal ??= result;
    else intermediate ??= result;
  }
  const result = external ?? terminal ?? intermediate;
  return {
    steps,
    completed,
    failed,
    working,
    result: result?.text ?? null,
    ...(result?.output?.preview && { resultOutput: result.output }),
  };
}

/** An input and output can share a name, as can two steps in a Graph. */
function boundaryId(
  cardId: string,
  direction: CellPort["direction"],
  portId: string,
): string {
  return JSON.stringify([cardId, direction, portId]);
}

/** A plug belongs to the one port a call shows for all of its plugs. */
function withoutPlug(portId: string): string {
  const separator = portId.indexOf(PLUG_SEPARATOR);
  return separator < 0 ? portId : portId.slice(0, separator);
}

/**
 * The sockets of a folded Graph: what a call of it takes and hands back, then one
 * for each remaining wire that crosses the frame, so that no wire loses its end.
 */
function capsulePorts(
  { ports, memberIds }: GraphFrameSurfaceData,
  cards: Cards,
  crossed: ReadonlySet<string>,
): CellPort[] {
  const nextRow = { input: FIRST_PORT_ROW, output: FIRST_PORT_ROW };
  const placed = (port: CellPort): CellPort => ({
    ...port,
    rowOffset: nextRow[port.direction]++,
  });
  const sockets = ports.map(({ port }) => placed(port));
  // Use member and registry order, independent of edge order and fan-out.
  for (const id of memberIds) {
    for (const port of cards.get(id)?.ports ?? []) {
      const key = boundaryId(id, port.direction, port.id);
      if (!crossed.has(key)) continue;
      sockets.push(
        placed({
          ...port,
          id: key,
          helperCaption: t(
            port.kind === "service" && port.direction === "input"
              ? "canvas.graph.port.sharedEngine"
              : "canvas.graph.port.canvasOnly",
          ),
        }),
      );
    }
  }
  return sockets;
}

function capsuleRect(
  frame: CellCardModel,
  heightCells: number,
  occupied: readonly CellRect[],
): CellRect {
  const col = frame.col + Math.floor((frame.widthCells - CAPSULE_WIDTH) / 2);
  const row = frame.row + Math.floor((frame.heightCells - heightCells) / 2);
  const position = nearestPlaceableCell({ col, row }, (x, y) => {
    // Keep a free gutter for each column of sockets.
    const rect = {
      col: x - 1,
      row: y,
      widthCells: CAPSULE_WIDTH + 2,
      heightCells,
    };
    return !occupied.some((other) => rectsOverlap(rect, other));
  });
  if (position) return { ...position, widthCells: CAPSULE_WIDTH, heightCells };
  // A very large neighbor can cover the entire local search radius.
  // Walk past blockers on this row without jumping over distant cards.
  const slot = {
    col: col - 1,
    row,
    widthCells: CAPSULE_WIDTH + 2,
    heightCells,
  };
  for (const card of [...occupied].sort((a, b) => a.col - b.col)) {
    if (rectsOverlap(slot, card)) slot.col = card.col + card.widthCells;
  }
  return { col: slot.col + 1, row, widthCells: CAPSULE_WIDTH, heightCells };
}

function capsuleCard(
  frame: CellCardModel,
  ports: readonly CellPort[],
  summary: NamedGraphSummary,
  occupied: readonly CellRect[],
): CellCardModel {
  const lastRow = Math.max(
    FIRST_PORT_ROW - 1,
    ...ports.map((port) => port.rowOffset),
  );
  return {
    ...frame,
    ...capsuleRect(frame, Math.max(5, lastRow + 2), occupied),
    status: capsuleStatus(summary),
    ports,
  };
}

interface Capsule {
  readonly surface: GraphFrameSurfaceData;
  /** The public port behind a member's own one. */
  readonly publicPorts: ReadonlyMap<string, string>;
}

function capsuleOf(surface: GraphFrameSurfaceData): Capsule {
  return {
    surface,
    publicPorts: new Map(
      surface.ports.map(({ memberId, memberPort, port }) => [
        boundaryId(memberId, port.direction, memberPort),
        port.id,
      ]),
    ),
  };
}

/**
 * Fold the Graphs in `collapsed` (Graph ids) into capsules, and sum up every
 * Graph.
 *
 * Only the displayed scene changes. The document retains its real endpoints and
 * exact member geometry, so expansion needs no saved layout or inverse edit.
 */
export function projectNamedGraphs(
  graph: CellGraph,
  surfaces: Surfaces,
  collapsed: ReadonlySet<string>,
): {
  graph: CellGraph;
  /** By Graph id. */
  summaries: ReadonlyMap<string, NamedGraphSummary>;
} {
  const summaries = new Map<string, NamedGraphSummary>();
  const cards = new Map(graph.cards.map((card) => [card.id, card]));
  const frames: GraphFrameSurfaceData[] = [];
  const capsules = new Map<string, Capsule>();
  /** The folded frame each hidden card is in. */
  const owner = new Map<string, string>();
  for (const { id } of graph.cards) {
    const surface = surfaces[id];
    if (surface?.kind !== "graph") continue;
    frames.push(surface);
    if (!collapsed.has(surface.graphId)) continue;
    capsules.set(id, capsuleOf(surface));
    for (const member of surface.memberIds) owner.set(member, id);
  }
  if (!frames.length) return { graph, summaries };

  const outgoing = new Map<string, CellPipeModel[]>();
  const crossed = new Set<string>();
  /** Where a pipe ends on the displayed scene. */
  const endOn = (card: CellCardModel, port: CellPort) => {
    const frameId = owner.get(card.id);
    const capsule = frameId === undefined ? undefined : capsules.get(frameId);
    if (frameId === undefined || !capsule)
      return { cardId: card.id, portId: port.id };
    const publicPort = capsule.publicPorts.get(
      boundaryId(card.id, port.direction, withoutPlug(port.id)),
    );
    if (publicPort !== undefined)
      return { cardId: frameId, portId: publicPort };
    const portId = boundaryId(card.id, port.direction, port.id);
    crossed.add(portId);
    return { cardId: frameId, portId };
  };
  const pipes: CellPipeModel[] = [];
  for (const pipe of graph.pipes) {
    const source = cards.get(pipe.sourceCardId);
    const target = cards.get(pipe.targetCardId);
    const output = source?.ports.find(
      (port) => port.direction === "output" && port.id === pipe.sourcePortId,
    );
    const input = target?.ports.find(
      (port) => port.direction === "input" && port.id === pipe.targetPortId,
    );
    if (!source || !target || !output || !input) continue;
    if (pipe.enabled !== false) {
      const wires = outgoing.get(source.id) ?? [];
      wires.push(pipe);
      outgoing.set(source.id, wires);
    }
    if (!capsules.size) continue;
    const from = owner.get(source.id);
    const to = owner.get(target.id);
    if (from === undefined && to === undefined) {
      pipes.push(pipe);
      continue;
    }
    if (from === to) continue;
    const start = endOn(source, output);
    const end = endOn(target, input);
    pipes.push({
      ...pipe,
      sourceCardId: start.cardId,
      sourcePortId: start.portId,
      targetCardId: end.cardId,
      targetPortId: end.portId,
    });
  }
  for (const { graphId, memberIds } of frames)
    summaries.set(graphId, summarize(memberIds, cards, surfaces, outgoing));
  if (!capsules.size) return { graph, summaries };

  const visible = graph.cards.filter((card) => !owner.has(card.id));
  const occupied: CellRect[] = visible.filter((card) => !capsules.has(card.id));
  const projected = visible.map((card) => {
    const surface = capsules.get(card.id)?.surface;
    const summary = surface && summaries.get(surface.graphId);
    if (!surface || !summary) return card;
    const ports = capsulePorts(surface, cards, crossed);
    const capsule = capsuleCard(card, ports, summary, occupied);
    occupied.push(capsule);
    return capsule;
  });
  return { graph: { cards: projected, pipes }, summaries };
}
