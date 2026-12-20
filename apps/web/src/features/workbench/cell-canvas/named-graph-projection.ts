import type {
  CellCardSurfaceData,
  CellExecutionAppendixOutput,
} from "./cell-contracts";
import { nearestPlaceableCell, rectsOverlap } from "./cell-group-drag";
import type {
  CellCardModel,
  CellGraph,
  CellPipeModel,
  CellPort,
  CellRect,
} from "./cell-model";

interface GraphGroup {
  readonly id: string;
  readonly kind: "named" | "loose" | "anonymous";
  readonly title: string;
  readonly nodeIds: readonly string[];
  readonly memberIds?: readonly string[];
}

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
  group: GraphGroup,
  cards: Cards,
  surfaces: Surfaces,
  outgoing: ReadonlyMap<string, readonly CellPipeModel[]>,
): NamedGraphSummary {
  const members = new Set(group.memberIds ?? group.nodeIds);
  let steps = 0;
  let completed = 0;
  let failed = 0;
  let working = 0;
  type Result = { text: string; output?: CellExecutionAppendixOutput };
  let external: Result | undefined;
  let terminal: Result | undefined;
  let intermediate: Result | undefined;
  for (const id of group.nodeIds) {
    const card = cards.get(id);
    const surface = surfaces[id];
    if (!card || (surface?.kind === "operator" && surface.isEngine)) continue;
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

/** An input and output can share a name, as can two operators in a group. */
function boundaryId(cardId: string, port: CellPort): string {
  return JSON.stringify([cardId, port.direction, port.id]);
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
  group: GraphGroup,
  summary: NamedGraphSummary,
  cards: Cards,
  boundary: ReadonlySet<string>,
  occupied: readonly CellRect[],
): CellCardModel {
  const ports: CellPort[] = [];
  const nextRow = { input: FIRST_PORT_ROW, output: FIRST_PORT_ROW };
  // Use member and registry order, independent of edge order and fan-out.
  for (const id of group.memberIds ?? group.nodeIds) {
    for (const port of cards.get(id)?.ports ?? []) {
      const key = boundaryId(id, port);
      if (!boundary.has(key)) continue;
      ports.push({ ...port, id: key, rowOffset: nextRow[port.direction]++ });
    }
  }
  const height = Math.max(5, nextRow.input + 1, nextRow.output + 1);
  return {
    ...frame,
    ...capsuleRect(frame, height, occupied),
    title: group.title,
    kind: "annotation",
    status: capsuleStatus(summary),
    ports,
    resizable: false,
    resizeBounds: undefined,
  };
}

/**
 * Project only the displayed scene. The document retains its real endpoints
 * and exact member geometry, so expansion needs no saved layout or inverse edit.
 */
export function projectNamedGraphs(
  graph: CellGraph,
  surfaces: Surfaces,
  groups: readonly GraphGroup[],
  collapsed: ReadonlySet<string>,
): { graph: CellGraph; summaries: ReadonlyMap<string, NamedGraphSummary> } {
  const summaries = new Map<string, NamedGraphSummary>();
  const named = groups.filter((group) => group.kind === "named");
  if (!named.length) return { graph, summaries };
  const cards = new Map(graph.cards.map((card) => [card.id, card]));
  const capsules = new Map<string, GraphGroup>();
  const owner = new Map<string, string>();
  for (const group of named) {
    if (!collapsed.has(group.id) || !cards.has(group.id)) continue;
    capsules.set(group.id, group);
    for (const id of group.memberIds ?? group.nodeIds) owner.set(id, group.id);
  }

  const outgoing = new Map<string, CellPipeModel[]>();
  const boundary = new Set<string>();
  const pipes: CellPipeModel[] = [];
  for (const pipe of graph.pipes) {
    const source = cards.get(pipe.sourceCardId);
    const target = cards.get(pipe.targetCardId);
    if (!source || !target) continue;
    const output = source.ports.find(
      (port) => port.direction === "output" && port.id === pipe.sourcePortId,
    );
    const input = target.ports.find(
      (port) => port.direction === "input" && port.id === pipe.targetPortId,
    );
    if (!output || !input) continue;
    if (pipe.enabled !== false) {
      const wires = outgoing.get(source.id) ?? [];
      wires.push(pipe);
      outgoing.set(source.id, wires);
    }
    if (!capsules.size) continue;
    const from = owner.get(source.id);
    const to = owner.get(target.id);
    if (!from && !to) {
      pipes.push(pipe);
      continue;
    }
    if (from === to) continue;
    const sourcePortId = from ? boundaryId(source.id, output) : output.id;
    const targetPortId = to ? boundaryId(target.id, input) : input.id;
    if (from) boundary.add(sourcePortId);
    if (to) boundary.add(targetPortId);
    pipes.push({
      ...pipe,
      sourceCardId: from ?? source.id,
      sourcePortId,
      targetCardId: to ?? target.id,
      targetPortId,
    });
  }
  for (const group of named) {
    summaries.set(group.id, summarize(group, cards, surfaces, outgoing));
  }
  if (!capsules.size) return { graph, summaries };

  const visible = graph.cards.filter((card) => !owner.has(card.id));
  const occupied = visible.filter((card) => !capsules.has(card.id));
  const projected = visible.map((card) => {
    const group = capsules.get(card.id);
    const summary = summaries.get(card.id);
    if (!group || !summary) return card;
    const capsule = capsuleCard(
      card,
      group,
      summary,
      cards,
      boundary,
      occupied,
    );
    occupied.push(capsule);
    return capsule;
  });
  return { graph: { cards: projected, pipes }, summaries };
}
