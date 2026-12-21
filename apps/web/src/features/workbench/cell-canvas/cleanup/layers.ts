import type { CellCardKind } from "../cell-model";

import type { LayoutSettings } from "./contract";

export interface LayoutCard {
  readonly id: string;
  readonly widthCells: number;
  readonly heightCells: number;
  readonly serviceProvider: boolean;
  readonly kind: CellCardKind;
}

export interface FlowEdge {
  readonly source: string;
  readonly target: string;
  readonly sourceRowOffset: number;
  readonly targetRowOffset: number;
  readonly companion: boolean;
}

export interface Link {
  other: Vertex;
  ownPort: number;
  otherPort: number;
  weight: number;
}

export interface Vertex {
  /** A missing card reserves a track for a wire passing through this rank. */
  card?: LayoutCard;
  before: Link[];
  after: Link[];
  rank: number;
  /** Start and extent perpendicular to the flow, then extent along it. */
  position: number;
  span: number;
  depth: number;
  tucked: boolean;
  companions: LayoutCard[];
}

function vertex(card: LayoutCard | undefined, vertical: boolean): Vertex {
  return {
    card,
    before: [],
    after: [],
    rank: 0,
    position: 0,
    span: card ? (vertical ? card.widthCells : card.heightCells) : 1,
    depth: card ? (vertical ? card.heightCells : card.widthCells) : 0,
    tucked: false,
    companions: [],
  };
}

/**
 * Finish descendants before ancestors. Ignore only the feedback arcs for
 * ranking, keeping every actual pipe (including parallel ports) in the scene.
 * The explicit stack also handles chains longer than the JS call stack.
 */
function rankDag(
  vertices: Vertex[],
  edges: FlowEdge[],
  byId: Map<string, Vertex>,
) {
  const outgoing = new Map<Vertex, FlowEdge[]>();
  const targets = new Set<string>();
  for (const edge of edges) {
    const source = byId.get(edge.source)!;
    const list = outgoing.get(source) ?? [];
    list.push(edge);
    outgoing.set(source, list);
    targets.add(edge.target);
  }
  const visiting = new Set<Vertex>();
  const done = new Set<Vertex>();
  const forward: FlowEdge[] = [];
  const roots = vertices.filter((v) => !targets.has(v.card!.id));
  for (const root of [...roots, ...vertices]) {
    if (done.has(root)) continue;
    const stack = [{ node: root, next: 0 }];
    while (stack.length) {
      const current = stack[stack.length - 1]!;
      const node = current.node;
      visiting.add(node);
      const edge = outgoing.get(node)?.[current.next++];
      if (!edge) {
        visiting.delete(node);
        done.add(node);
        stack.pop();
        continue;
      }
      const child = byId.get(edge.target)!;
      if (visiting.has(child)) continue;
      forward.push(edge);
      if (!done.has(child)) stack.push({ node: child, next: 0 });
    }
  }

  // Earliest feasible ranks. Then tighten from the sinks back, so a short
  // side chain moves as a whole to meet its first consumer.
  const children = new Map<Vertex, Vertex[]>();
  for (const edge of forward) {
    const source = byId.get(edge.source)!;
    const list = children.get(source) ?? [];
    list.push(byId.get(edge.target)!);
    children.set(source, list);
  }
  for (const node of [...done].reverse()) {
    for (const child of children.get(node) ?? [])
      child.rank = Math.max(child.rank, node.rank + 1);
  }
  for (const node of done) {
    const next = children.get(node);
    if (!next) continue;
    const latest = Math.min(...next.map((child) => child.rank - 1));
    node.rank = targets.has(node.card!.id)
      ? Math.ceil((node.rank + latest) / 2)
      : latest;
  }
  return forward;
}

function connect(
  source: Vertex,
  target: Vertex,
  from: number,
  to: number,
  weight: number,
) {
  source.after.push({ other: target, ownPort: from, otherPort: to, weight });
  target.before.push({ other: source, ownPort: to, otherPort: from, weight });
}

export function buildLayers(
  cards: LayoutCard[],
  edges: FlowEdge[],
  settings: LayoutSettings,
): Vertex[][] {
  const vertical = settings.algorithm === "vertical";
  const byId = new Map(cards.map((card) => [card.id, vertex(card, vertical)]));
  // A comparison is part of its owner's footprint in every orientation.
  for (const edge of edges) {
    if (!edge.companion) continue;
    const owner = byId.get(edge.source)!;
    const companion = byId.get(edge.target)!.card!;
    owner.companions.push(companion);
    if (vertical) {
      owner.span += companion.widthCells + 2;
      owner.depth = Math.max(owner.depth, companion.heightCells);
    } else {
      owner.depth += companion.widthCells + 2;
      owner.span = Math.max(owner.span, companion.heightCells);
    }
    byId.delete(companion.id);
  }
  const vertices = [...byId.values()];
  const forward = rankDag(
    vertices,
    edges.filter((edge) => !edge.companion),
    byId,
  );
  const layers: Vertex[][] = [];
  for (const node of vertices) (layers[node.rank] ??= []).push(node);
  for (const edge of forward) {
    let source = byId.get(edge.source)!;
    const target = byId.get(edge.target)!;
    const long = target.rank > source.rank + 1;
    let port = edge.sourceRowOffset;
    // Subdivide skip edges. These vertices participate in crossing reduction
    // and reserve empty rows through the intervening cards during compaction.
    while (source.rank + 1 < target.rank) {
      const track = vertex(undefined, vertical);
      track.rank = source.rank + 1;
      layers[track.rank]!.push(track);
      connect(source, track, port, 0, 0.25);
      source = track;
      port = 0;
    }
    connect(source, target, port, edge.targetRowOffset, long ? 0.25 : 1);
  }
  if (settings.tuckProviders) {
    for (const node of vertices) {
      if (!node.card?.serviceProvider || node.before.length) continue;
      const consumer = node.after[0]?.other;
      if (!consumer || !node.after.every((link) => link.other === consumer))
        continue;
      node.tucked = consumer.before.some(
        (link) => !link.other.card?.serviceProvider,
      );
    }
  }
  return layers;
}

/** Give each port a distinct ordinate, even on nodes of unequal heights. */
function reindex(layer: Vertex[]) {
  let index = 0;
  for (const node of layer) {
    node.position = index;
    index += (node.card?.heightCells ?? 1) + 1;
  }
}

function median(values: number[]) {
  values.sort((a, b) => a - b);
  return (
    (values[Math.floor((values.length - 1) / 2)]! +
      values[Math.floor(values.length / 2)]!) /
    2
  );
}

function ordinate(link: Link) {
  return link.other.position + link.otherPort;
}

/** Signed crossing improvement from exchanging a pair of adjacent cards. */
function improvement(upper: Link[], lower: Link[]) {
  let delta = 0;
  for (const a of upper)
    for (const b of lower) {
      delta += Math.sign(ordinate(a) - ordinate(b)) * a.weight * b.weight;
    }
  return delta;
}

/** Attach a provider after the last input of its own consumer. Pushing
 * every provider to the foot of the rank would split unrelated branches. */
function tuckProviders(layer: Vertex[]) {
  const ordinary = layer.filter((node) => node.card && !node.tucked);
  const byInput = new Map<Vertex, Vertex[]>();
  const loose: Vertex[] = [];
  for (const node of layer) {
    if (!node.tucked) continue;
    const consumer = node.after[0]!.other;
    const inputs = consumer.before
      .map((link) => link.other)
      .filter((input) => input.card && !input.tucked);
    const anchor = inputs.sort((a, b) => a.position - b.position).at(-1);
    if (!anchor) {
      loose.push(node);
      continue;
    }
    const group = byInput.get(anchor) ?? [];
    group.push(node);
    byInput.set(anchor, group);
  }
  return [
    ...ordinary.flatMap((node) => [node, ...(byInput.get(node) ?? [])]),
    ...loose,
  ];
}

/** Alternate both directions. Each sort sees the actual opposite ports,
 * then a local swap must improve the two neighbouring seams together. */
export function orderLayers(layers: Vertex[][]) {
  for (const layer of layers) reindex(layer);
  const reversed = [...layers].reverse();
  for (let pass = 0; pass < 6; pass++) {
    const backward = pass % 2 === 1;
    for (const layer of backward ? reversed : layers) {
      if (layer.length < 2) continue;
      const scores = new Map<Vertex, number>();
      for (const node of layer) {
        const links = backward
          ? node.after
          : node.before.filter((link) => !link.other.tucked);
        if (!links.length) continue;
        const nearest = links.filter((link) => link.weight === 1);
        const ports = (nearest.length ? nearest : links).map(ordinate);
        scores.set(
          node,
          pass % 4 < 2
            ? ports.reduce((a, b) => a + b, 0) / ports.length
            : median(ports),
        );
      }
      // Loose ends keep their relative slots until the opposite sweep.
      const sorted = layer
        .filter((node) => scores.has(node))
        .sort((a, b) => scores.get(a)! - scores.get(b)!);
      let cursor = 0;
      for (let i = 0; i < layer.length; i++)
        if (scores.has(layer[i]!)) layer[i] = sorted[cursor++]!;
      for (let i = 1; i < layer.length; i++) {
        for (let j = i; j > 0; j--) {
          const a = layer[j - 1]!,
            b = layer[j]!;
          const gain =
            improvement(
              a.before.filter((link) => !link.other.tucked),
              b.before.filter((link) => !link.other.tucked),
            ) + improvement(a.after, b.after);
          if (gain <= 0) break;
          layer[j - 1] = b;
          layer[j] = a;
        }
      }
      reindex(layer);
    }
  }

  // Carry skip edges along their source side of the main path. Otherwise
  // a wire from the upper half of a join can cut through its entire body.
  for (const layer of layers) {
    const tracks = layer.filter((node) => !node.card);
    const real = tuckProviders(layer);
    tracks.sort((a, b) => ordinate(a.before[0]!) - ordinate(b.before[0]!));
    let cursor = 0;
    layer.length = 0;
    for (const node of real) {
      if (node.before.length && cursor < tracks.length) {
        const centre = median(node.before.map(ordinate));
        while (
          cursor < tracks.length &&
          ordinate(tracks[cursor]!.before[0]!) <= centre
        ) {
          layer.push(tracks[cursor++]!);
        }
      }
      layer.push(node);
    }
    layer.push(...tracks.slice(cursor));
    reindex(layer);
  }
  for (const layer of layers) {
    for (const node of layer) {
      node.before.sort((a, b) => ordinate(a) - ordinate(b));
      node.after.sort((a, b) => ordinate(a) - ordinate(b));
    }
  }
}
