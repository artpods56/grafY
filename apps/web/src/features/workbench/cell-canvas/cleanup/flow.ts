/**
 * One connected flow in columns, left to right.
 *
 * The same routine lays out the cards inside a frame and the frames themselves,
 * so the caller chooses the spacing: rank, reduce crossings, then pull ports
 * level without letting two boxes in a column touch. Columns never share a cell,
 * so the result cannot overlap.
 */
import { alignNeighbors } from "./align-neighbors";
import { cellOf, type LayoutPoint } from "./model";
import { rankFlow } from "./ranking";

const COMPANION_GAP = 2;
const TRACK_WEIGHT = 0.25;

export interface FlowBox {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly isCard?: boolean;
  readonly serviceProvider?: boolean;
}

export interface FlowLink {
  readonly source: string;
  readonly target: string;
  readonly sourceRow: number;
  readonly targetRow: number;
  readonly companion?: boolean;
}

export interface FlowSpacing {
  readonly columnGap: number;
  readonly laneGap: number;
  readonly stackGap: number;
  readonly tuckProviders: boolean;
}

interface Link {
  readonly other: Vertex;
  readonly ownPort: number;
  readonly otherPort: number;
  readonly weight: number;
}

/** A box, or with `box` unset the track of a wire passing this column. */
interface Vertex {
  readonly box: FlowBox | null;
  height: number;
  width: number;
  position: number;
  tucked: boolean;
  readonly before: Link[];
  readonly after: Link[];
  readonly companions: FlowBox[];
}

function vertexOf(box: FlowBox | null): Vertex {
  return {
    box,
    height: box?.height ?? 1,
    width: box?.width ?? 0,
    position: 0,
    tucked: false,
    before: [],
    after: [],
    companions: [],
  };
}

function ordinate(link: Link): number {
  return link.other.position + link.otherPort;
}

function byOrdinate(a: Link, b: Link): number {
  return ordinate(a) - ordinate(b);
}

/** Cells of every box, with the topmost box in row 0 and the first in col 0. */
export function layOutFlow(
  boxes: readonly FlowBox[],
  links: readonly FlowLink[],
  spacing: FlowSpacing,
): Map<string, LayoutPoint> {
  const layers = buildLayers(boxes, links, spacing);
  orderLayers(layers);
  align(layers, spacing);
  alignNeighbors(
    layers,
    spacing.laneGap,
    (vertex) => vertex.box,
    (vertex) => vertex.height,
    (above, below) => clearance(above, below, spacing),
  );

  const top = Math.min(
    ...layers.flat().flatMap((vertex) => (vertex.box ? [vertex.position] : [])),
  );
  const points = new Map<string, LayoutPoint>();
  let along = 0;
  for (const layer of layers) {
    const depth = Math.max(...layer.map((vertex) => vertex.width));
    for (const vertex of layer) {
      if (!vertex.box) continue;
      const row = vertex.position - top;
      let col = along + (vertex.tucked ? depth - vertex.width : 0);
      for (const box of [vertex.box, ...vertex.companions]) {
        points.set(box.id, { col, row });
        col += box.width + COMPANION_GAP;
      }
    }
    along += depth + spacing.columnGap;
  }
  return points;
}

// --- Columns -----------------------------------------------------------------

function connect(
  source: Vertex,
  target: Vertex,
  sourceRow: number,
  targetRow: number,
  weight: number,
): void {
  source.after.push({
    other: target,
    ownPort: sourceRow,
    otherPort: targetRow,
    weight,
  });
  target.before.push({
    other: source,
    ownPort: targetRow,
    otherPort: sourceRow,
    weight,
  });
}

function buildLayers(
  boxes: readonly FlowBox[],
  links: readonly FlowLink[],
  spacing: FlowSpacing,
): Vertex[][] {
  const vertices = new Map(boxes.map((box) => [box.id, vertexOf(box)]));
  const flow = links.filter((link) => !link.companion);
  const wired = new Set(flow.flatMap((link) => [link.source, link.target]));
  for (const link of links) {
    // A comparison is part of its owner's footprint, unless wires need it to
    // stand in a column of its own.
    if (!link.companion || wired.has(link.target)) continue;
    const companion = vertices.get(link.target);
    vertices.delete(link.target);
    const owner = vertices.get(link.source);
    if (!companion?.box) continue;
    if (!owner || companion.companions.length) {
      vertices.set(link.target, companion);
      continue;
    }
    owner.companions.push(companion.box);
    owner.width += companion.width + COMPANION_GAP;
    owner.height = Math.max(owner.height, companion.height);
  }

  const { ranks, forward } = rankFlow(
    [...vertices.keys()],
    flow.map((link) => [link.source, link.target] as const),
  );
  let layers: Vertex[][] = Array.from(
    { length: Math.max(...ranks.values()) + 1 },
    () => [],
  );
  for (const [id, vertex] of vertices) layers[cellOf(ranks, id)]!.push(vertex);
  for (const index of forward) {
    const link = flow[index]!;
    let source = cellOf(vertices, link.source);
    const target = cellOf(vertices, link.target);
    const first = cellOf(ranks, link.source);
    const last = cellOf(ranks, link.target);
    let sourceRow = link.sourceRow;
    // A wire that skips columns reserves a row in each one it crosses.
    for (let rank = first + 1; rank < last; rank += 1) {
      const track = vertexOf(null);
      layers[rank]!.push(track);
      connect(source, track, sourceRow, 0, TRACK_WEIGHT);
      source = track;
      sourceRow = 0;
    }
    const weight = last > first + 1 ? TRACK_WEIGHT : 1;
    connect(source, target, sourceRow, link.targetRow, weight);
  }

  layers = layers.filter((layer) => layer.length > 0);
  if (spacing.tuckProviders) {
    for (const vertex of vertices.values())
      vertex.tucked = servesOneReader(vertex);
  }
  return layers;
}

function servesOneReader(vertex: Vertex): boolean {
  if (!vertex.box?.serviceProvider || vertex.before.length) return false;
  const reader = vertex.after[0]?.other;
  if (!reader || vertex.after.some((link) => link.other !== reader))
    return false;
  return reader.before.some((link) => !link.other.box?.serviceProvider);
}

// --- Crossings ---------------------------------------------------------------

/** Spread the ports of a column out, so no two share an ordinate. */
function reindex(layer: readonly Vertex[]): void {
  let index = 0;
  for (const vertex of layer) {
    vertex.position = index;
    index += (vertex.box?.height ?? 1) + 1;
  }
}

function median(values: readonly number[]): number {
  const ordered = [...values].sort((a, b) => a - b);
  const lower = ordered[Math.floor((ordered.length - 1) / 2)]!;
  const upper = ordered[Math.floor(ordered.length / 2)]!;
  return (lower + upper) / 2;
}

function untucked(links: readonly Link[]): Link[] {
  return links.filter((link) => !link.other.tucked);
}

function crossingsSaved(
  upper: readonly Link[],
  lower: readonly Link[],
): number {
  let saved = 0;
  for (const a of upper) {
    for (const b of lower)
      saved += Math.sign(ordinate(a) - ordinate(b)) * a.weight * b.weight;
  }
  return saved;
}

function orderLayers(layers: readonly Vertex[][]): void {
  for (const layer of layers) reindex(layer);
  const reversed = [...layers].reverse();
  for (let sweep = 0; sweep < 6; sweep += 1) {
    const backward = sweep % 2 === 1;
    const useMean = sweep % 4 < 2;
    for (const layer of backward ? reversed : layers) {
      if (layer.length < 2) continue;
      sortByLinks(layer, backward, useMean);
      swapNeighbours(layer);
      reindex(layer);
    }
  }
  for (const layer of layers) {
    placeTracks(layer);
    reindex(layer);
  }
}

function sortByLinks(
  layer: Vertex[],
  backward: boolean,
  useMean: boolean,
): void {
  const scores = new Map<Vertex, number>();
  for (const vertex of layer) {
    const links = backward ? vertex.after : untucked(vertex.before);
    if (!links.length) continue;
    const nearest = links.filter((link) => link.weight === 1);
    const ports = (nearest.length ? nearest : links).map(ordinate);
    scores.set(
      vertex,
      useMean
        ? ports.reduce((sum, port) => sum + port, 0) / ports.length
        : median(ports),
    );
  }
  // A box without links on this side keeps its slot until the other sweep.
  const ordered = [...scores.keys()].sort(
    (a, b) => scores.get(a)! - scores.get(b)!,
  );
  let next = 0;
  for (const [index, vertex] of layer.entries()) {
    if (!scores.has(vertex)) continue;
    layer[index] = ordered[next]!;
    next += 1;
  }
}

function swapNeighbours(layer: Vertex[]): void {
  for (let start = 1; start < layer.length; start += 1) {
    for (let index = start; index > 0; index -= 1) {
      const upper = layer[index - 1]!;
      const lower = layer[index]!;
      const saved =
        crossingsSaved(untucked(upper.before), untucked(lower.before)) +
        crossingsSaved(upper.after, lower.after);
      if (saved <= 0) break;
      layer[index - 1] = lower;
      layer[index] = upper;
    }
  }
}

/** Boxes in order, each tucked provider after its reader's last input. */
function withProvidersAttached(layer: readonly Vertex[]): Vertex[] {
  const attached = new Map<Vertex, Vertex[]>();
  const loose: Vertex[] = [];
  for (const vertex of layer) {
    if (!vertex.tucked) continue;
    let last: Vertex | null = null;
    for (const { other } of untucked(vertex.after[0]!.other.before)) {
      if (!other.box || !layer.includes(other)) continue;
      if (!last || other.position > last.position) last = other;
    }
    if (!last) {
      loose.push(vertex);
      continue;
    }
    attached.set(last, [...(attached.get(last) ?? []), vertex]);
  }
  const ordered = layer.flatMap((vertex) =>
    vertex.box && !vertex.tucked
      ? [vertex, ...(attached.get(vertex) ?? [])]
      : [],
  );
  return [...ordered, ...loose];
}

/** Keep a passing wire on its own side of the boxes it crosses. */
function placeTracks(layer: Vertex[]): void {
  const start = (track: Vertex) => ordinate(track.before[0]!);
  const tracks = layer
    .filter((vertex) => !vertex.box)
    .sort((a, b) => start(a) - start(b));
  const ordered: Vertex[] = [];
  let cursor = 0;
  for (const vertex of withProvidersAttached(layer)) {
    if (vertex.before.length) {
      const centre = median(vertex.before.map(ordinate));
      while (cursor < tracks.length && start(tracks[cursor]!) <= centre) {
        ordered.push(tracks[cursor]!);
        cursor += 1;
      }
    }
    ordered.push(vertex);
  }
  layer.splice(0, layer.length, ...ordered, ...tracks.slice(cursor));
}

// --- Rows --------------------------------------------------------------------

interface Preference {
  readonly at: number;
  readonly weight: number;
}

function clearance(upper: Vertex, lower: Vertex, spacing: FlowSpacing): number {
  if (!upper.box && !lower.box) return 0;
  // Two boxes around one wire stay at least a full lane apart.
  if (!upper.box || !lower.box) return Math.ceil(spacing.laneGap / 2);
  if (!lower.tucked) return spacing.laneGap;
  const link = lower.after[0]!;
  if (upper.tucked && upper.after[0]!.other !== link.other)
    return spacing.laneGap + Math.max(0, link.otherPort - link.ownPort);
  return spacing.stackGap;
}

function preference(vertex: Vertex, link: Link, incoming: boolean): Preference {
  const source = incoming ? link.other : vertex;
  const target = incoming ? vertex : link.other;
  // Keep the preview level with its reader even at a secondary input.
  const drop = source.box?.isCard ? 0 : link.otherPort - link.ownPort;
  let weight = link.weight;
  if (source.before.length && source.box && target.box) weight = 8;
  if (source.tucked) weight = 0.125;
  if (incoming && !vertex.box) weight = 128;
  return { at: link.other.position + drop, weight };
}

/**
 * Where a reader stands when one card feeds several.
 *
 * The first reader is level with the card. Each further one goes below the
 * readers before it, or below their providers.
 */
function besideSharedCard(
  vertex: Vertex,
  spacing: FlowSpacing,
): Preference | null {
  const inputs = untucked(vertex.before);
  const card = inputs[0]?.other;
  if (inputs.length !== 1 || !card?.box?.isCard) return null;
  let at = card.position;
  // A passing wire keeps its track after earlier readers, but never opens
  // a new lane. Counting it as a reader pushes the card down on every sweep.
  for (const link of card.after) {
    const reader = link.other;
    if (!reader.box && reader !== vertex) continue;
    const provider = reader.before.find((link) => link.other.tucked);
    if (reader === vertex) {
      if (provider && at > card.position)
        at = Math.max(at, preference(vertex, provider, true).at);
      return { at, weight: link.weight };
    }
    at = Math.max(
      at,
      card.position + card.height,
      reader.position + reader.height,
    );
    if (provider)
      at = Math.max(at, provider.other.position + provider.other.height);
    at += spacing.laneGap;
  }
  return null;
}

function preferredRow(
  vertex: Vertex,
  spacing: FlowSpacing,
  incoming: boolean,
): Preference {
  if (incoming) {
    const shared = besideSharedCard(vertex, spacing);
    if (shared) return shared;
  }
  const links = incoming ? vertex.before : vertex.after;
  if (!links.length) return { at: vertex.position, weight: 0.01 };
  const choices = links
    .map((link) => preference(vertex, link, incoming))
    .sort((a, b) => a.at - b.at);
  const weight = choices.reduce((sum, choice) => sum + choice.weight, 0);
  let remaining = weight / 2;
  for (const [index, choice] of choices.entries()) {
    remaining -= choice.weight;
    if (remaining === 0)
      return { at: (choice.at + choices[index + 1]!.at) / 2, weight };
    if (remaining < 0) return { at: choice.at, weight };
  }
  return { at: choices.at(-1)!.at, weight };
}

interface Pool {
  readonly start: number;
  readonly total: number;
  readonly weight: number;
}

function meanOf(pool: Pool): number {
  return pool.total / pool.weight;
}

/**
 * Move a column as near to its preferred rows as its gaps allow.
 *
 * Taking the packed offset away turns every gap into "not above the box before".
 * Pooling the boxes that break that solves the column at once.
 */
function compact(
  layer: readonly Vertex[],
  spacing: FlowSpacing,
  incoming: boolean,
): void {
  const pools: Pool[] = [];
  const packed: number[] = [];
  let cursor = 0;
  for (const [index, vertex] of layer.entries()) {
    if (index) cursor += clearance(layer[index - 1]!, vertex, spacing);
    packed.push(cursor);
    const wanted = preferredRow(vertex, spacing, incoming);
    let pool: Pool = {
      start: index,
      total: (wanted.at - cursor) * wanted.weight,
      weight: wanted.weight,
    };
    while (pools.length && meanOf(pools.at(-1)!) > meanOf(pool)) {
      const previous = pools.pop()!;
      pool = {
        start: previous.start,
        total: previous.total + pool.total,
        weight: previous.weight + pool.weight,
      };
    }
    pools.push(pool);
    cursor += vertex.height;
  }
  for (const [index, pool] of pools.entries()) {
    const end = pools[index + 1]?.start ?? layer.length;
    const at = Math.floor(meanOf(pool) + 0.5);
    for (let place = pool.start; place < end; place += 1)
      layer[place]!.position = at + packed[place]!;
  }
}

function align(layers: readonly Vertex[][], spacing: FlowSpacing): void {
  for (const layer of layers) {
    for (const vertex of layer) vertex.before.sort(byOrdinate);
    for (const vertex of layer) vertex.after.sort(byOrdinate);
  }
  for (const layer of layers) {
    let cursor = 0;
    for (const [index, vertex] of layer.entries()) {
      if (index) cursor += clearance(layer[index - 1]!, vertex, spacing);
      vertex.position = cursor;
      cursor += vertex.height;
    }
    for (const vertex of layer) vertex.position -= Math.floor(cursor / 2);
  }
  const reversed = [...layers].reverse();
  for (let pass = 0; pass < 6; pass += 1) {
    for (const layer of layers) compact(layer, spacing, true);
    for (const layer of reversed) compact(layer, spacing, false);
  }
  for (const layer of layers) compact(layer, spacing, true);
}
