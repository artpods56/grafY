import type { CellRect } from "../cell-model";
import type { LayoutSettings } from "./contract";
import {
  buildLayers,
  orderLayers,
  type Vertex,
  type LayoutCard,
  type FlowEdge,
  type Link,
} from "./layers";

export interface Placement {
  col: number;
  row: number;
}

interface Tile {
  node: Vertex;
  across: number;
  along: number;
}

interface Block {
  tiles: Tile[];
  span: number;
  depth: number;
}

function gap(a: Block, b: Block, settings: LayoutSettings) {
  const upper = a.tiles[0]!.node;
  const lower = b.tiles[0]!.node;
  if (!upper.card || !lower.card) return upper.card || lower.card ? 1 : 0;
  if (
    upper.tucked &&
    lower.tucked &&
    upper.after[0]?.other !== lower.after[0]?.other
  ) {
    const link = lower.after[0]!;
    return (
      settings.laneGapCells +
      Math.max(
        0,
        offset(link.other, link.otherPort, settings) -
          offset(lower, link.ownPort, settings),
      )
    );
  }
  if (lower.tucked) return settings.stackGapCells;
  return settings.laneGapCells;
}

function single(node: Vertex): Block {
  return {
    tiles: [{ node, across: 0, along: 0 }],
    span: node.span,
    depth: node.depth,
  };
}

/**
 * Fold a run of sibling inputs into rows in target-port order. The outside
 * card feeds through the clear row above its neighbour, so a second column
 * does not simply put another wall in front of the output ports.
 */
function grid(
  leaves: Vertex[],
  settings: LayoutSettings,
  pipelineWidth: number,
): Block[] {
  const columnGap = Math.max(2, settings.columnGapCells - 1);
  const pitch = Math.max(...leaves.map((v) => v.depth)) + columnGap;
  const rowSize =
    Math.max(...leaves.map((v) => v.span)) + settings.laneGapCells;
  // Estimate the whole experiment, not just the input group. A short
  // pipeline can afford more columns. Include two rows per staggered exit.
  let columns = 2;
  let best = Infinity;
  for (let n = 2; n <= Math.ceil(Math.sqrt(leaves.length)) + 1; n++) {
    const width = pipelineWidth + (n - 1) * pitch;
    const height = Math.ceil(leaves.length / n) * (rowSize + 2 * (n - 1));
    const score = Math.abs(Math.log(width / height / (16 / 9)));
    if (score < best) {
      columns = n;
      best = score;
    }
  }
  const blocks: Block[] = [];
  for (let i = 0; i < leaves.length; i += columns) {
    const row = leaves.slice(i, i + columns);
    // Bottom-corner exits clear an inner card more cheaply below it.
    // Reverse the column order on these rows to keep port order intact.
    const bottom = row[0]!.after[0]!.ownPort > row[0]!.span / 2;
    const tiles: Tile[] = [];
    let span = 0;
    let lastPort = -1;
    for (const [j, node] of row.entries()) {
      const col = bottom ? columns - 1 - j : columns - row.length + j;
      const along = (col + 1) * pitch - columnGap - node.depth;
      const port = node.after[0]!.ownPort;
      const across = bottom ? Math.max(0, span - port) : lastPort + 1;
      tiles.push({ node, along, across });
      lastPort = across + port;
      span = Math.max(span, across + node.span);
    }
    blocks.push({ tiles, span, depth: columns * pitch - columnGap });
  }
  return blocks;
}

function blocksFor(
  layer: Vertex[],
  settings: LayoutSettings,
  pipelineWidth: number,
) {
  if (settings.algorithm !== "compact") return layer.map(single);
  const blocks: Block[] = [];
  let leaves: Vertex[] = [];
  const flush = () => {
    blocks.push(
      ...(leaves.length >= 4
        ? grid(leaves, settings, pipelineWidth)
        : leaves.map(single)),
    );
    leaves = [];
  };
  for (const node of layer) {
    if (node.card && !node.before.length && !node.tucked && node.after.length) {
      leaves.push(node);
    } else {
      flush();
      blocks.push(single(node));
    }
  }
  flush();
  return blocks;
}

/**
 * A grid leaves two possible paths for each outside wire. Keep both its
 * exit and its entry row clear through the inside columns. Resolve in
 * reading order so making space cannot stack a card on its next neighbour.
 */
function clearGridRows(blocks: Block[], settings: LayoutSettings) {
  if (!blocks.some((block) => block.tiles.length > 1)) return;
  const tiles = blocks.flatMap((block) => block.tiles);
  const corridors = tiles
    .flatMap(({ node, along }) =>
      node.after.flatMap((link) => [
        { edge: along + node.depth, row: node.position + link.ownPort },
        { edge: along + node.depth, row: link.other.position + link.otherPort },
      ]),
    )
    .sort((a, b) => a.row - b.row);
  let previous = -Infinity;
  const occupied: { left: number; right: number; bottom: number }[] = [];
  for (const { node, along } of tiles) {
    const end = along + node.depth;
    node.position = Math.max(node.position, previous);
    for (const rect of occupied) {
      if (rect.left < end + 2 && rect.right + 2 > along)
        node.position = Math.max(
          node.position,
          rect.bottom + settings.laneGapCells,
        );
    }
    for (const corridor of corridors) {
      if (corridor.row >= node.position + node.span) break;
      if (corridor.edge <= along && corridor.row >= node.position)
        node.position = corridor.row + 1;
    }
    occupied.push({
      left: along,
      right: end,
      bottom: node.position + node.span,
    });
    previous = node.position + 1;
  }
}

function position(block: Block, start: number) {
  for (const tile of block.tiles) tile.node.position = start + tile.across;
}

function offset(node: Vertex, port: number, settings: LayoutSettings) {
  if (settings.algorithm === "vertical") return node.span / 2;
  return settings.alignPorts ? port : 0;
}

interface Preference {
  at: number;
  weight: number;
}

function preference(
  node: Vertex,
  link: Link,
  incoming: boolean,
  settings: LayoutSettings,
): Preference {
  const source = incoming ? link.other : node;
  const target = incoming ? node : link.other;
  // A bottom-corner preview exit would staircase a whole chain of previews.
  const baseline =
    settings.algorithm !== "vertical" && source.card?.kind === "artifact";
  const delta = baseline
    ? 0
    : offset(link.other, link.otherPort, settings) -
      offset(node, link.ownPort, settings);
  const spine = source.before.length && source.card && target.card;
  // Reserve the long wire's entry track ahead of cards. Prefer the
  // through path over a leaf and move a service before disturbing either.
  let weight = link.weight;
  if (spine) weight = 8;
  if (source.tucked) weight = 0.125;
  if (incoming && !node.card) weight = 128;
  return { at: link.other.position + delta, weight };
}

function desired(
  block: Block,
  incoming: boolean,
  settings: LayoutSettings,
): Preference {
  const choices: Preference[] = [];
  // When one preview feeds several readers, its bottom exit cannot set a
  // common baseline. Line up the first reader with the preview and each
  // further reader with its own provider below the preceding stack.
  const head = block.tiles[0]!.node;
  if (
    incoming &&
    settings.algorithm !== "vertical" &&
    block.tiles.length === 1
  ) {
    const primary = head.before.filter((link) => !link.other.tucked);
    const preview = primary[0]?.other;
    if (primary.length === 1 && preview?.card?.kind === "artifact") {
      let at = preview.position;
      for (const sibling of preview.after) {
        const reader = sibling.other;
        const provider = reader.before.find((link) => link.other.tucked);
        if (reader === head) {
          if (provider && at > preview.position)
            at = Math.max(at, preference(head, provider, true, settings).at);
          return { at, weight: 1 };
        }
        at = Math.max(
          at,
          preview.position + preview.span,
          reader.position + reader.span,
        );
        if (provider)
          at = Math.max(at, provider.other.position + provider.other.span);
        at += settings.laneGapCells;
      }
    }
  }
  for (const tile of block.tiles) {
    const node = tile.node;
    const links = incoming ? node.before : node.after;
    for (const link of links) {
      const choice = preference(node, link, incoming, settings);
      choices.push({ ...choice, at: choice.at - tile.across });
    }
  }
  if (!choices.length)
    return { at: block.tiles[0]!.node.position, weight: 0.01 };
  choices.sort((a, b) => a.at - b.at);
  const weight = choices.reduce((sum, c) => sum + c.weight, 0);
  let balance = weight / 2;
  for (const [i, choice] of choices.entries()) {
    balance -= choice.weight;
    if (balance === 0)
      return { at: (choice.at + choices[i + 1]!.at) / 2, weight };
    if (balance < 0) return { at: choice.at, weight };
  }
  return choices[0]!;
}

/**
 * Project preferred port positions onto all separation constraints at once.
 * Subtracting the packed prefix converts them into monotone coordinates.
 * Pooling adjacent violations lets both sides move, including above zero.
 */
function compact(blocks: Block[], settings: LayoutSettings, incoming: boolean) {
  const pools: { start: number; sum: number; weight: number }[] = [];
  const prefix: number[] = [];
  let cursor = 0;
  for (const [i, block] of blocks.entries()) {
    if (i) cursor += gap(blocks[i - 1]!, block, settings);
    prefix.push(cursor);
    const { at, weight } = desired(block, incoming, settings);
    const pool = { start: i, sum: (at - cursor) * weight, weight };
    while (pools.length) {
      const prev = pools[pools.length - 1]!;
      if (prev.sum / prev.weight <= pool.sum / pool.weight) break;
      pools.pop();
      pool.start = prev.start;
      pool.sum += prev.sum;
      pool.weight += prev.weight;
    }
    pools.push(pool);
    cursor += block.span;
  }
  for (const [i, pool] of pools.entries()) {
    const end = pools[i + 1]?.start ?? blocks.length;
    const at = Math.round(pool.sum / pool.weight);
    for (let j = pool.start; j < end; j++)
      position(blocks[j]!, at + prefix[j]!);
  }
}

/** Match adjacent steps to a band. Distinct parallel steps never share
 * one, but after a join a new fork can reuse a finished branch's band. */
function swimlanes(layers: Vertex[][], settings: LayoutSettings) {
  const count = Math.max(...layers.map((layer) => layer.length));
  const bands = Array.from({ length: count }, () => [] as Vertex[]);
  const bandOf = new Map<Vertex, number>();
  for (const layer of layers) {
    let previous = -1;
    for (const [index, node] of layer.entries()) {
      const parents = node.before.filter(
        (link) => link.other.card && !link.other.tucked,
      );
      const preferred =
        parents.find((link) => link.other.before.length) ??
        parents[Math.floor((parents.length - 1) / 2)];
      const target = preferred ? bandOf.get(preferred.other)! : previous + 1;
      const slot = Math.max(
        previous + 1,
        Math.min(target, count - layer.length + index),
      );
      bands[slot]!.push(node);
      bandOf.set(node, slot);
      previous = slot;
      node.position =
        preferred && slot === target
          ? preference(node, preferred, true, settings).at
          : 0;
    }
  }
  let cursor = 0;
  for (const band of bands) {
    const top = Math.min(...band.map((node) => node.position));
    for (const node of band) node.position += cursor - top;
    cursor =
      Math.max(...band.map((node) => node.position + node.span)) +
      settings.laneGapCells;
  }
}

function align(
  layers: Vertex[][],
  blocks: Block[][],
  settings: LayoutSettings,
) {
  if (settings.algorithm === "lanes") {
    swimlanes(layers, settings);
    return;
  }
  for (const column of blocks) {
    let cursor = 0;
    for (const [i, block] of column.entries()) {
      if (i) cursor += gap(column[i - 1]!, block, settings);
      position(block, cursor);
      cursor += block.span;
    }
    for (const block of column)
      position(block, block.tiles[0]!.node.position - Math.floor(cursor / 2));
  }
  const reversed = [...blocks].reverse();
  for (let pass = 0; pass < 6; pass++) {
    for (const column of blocks) compact(column, settings, true);
    for (const column of reversed) compact(column, settings, false);
  }
  for (const column of blocks) compact(column, settings, true);
  for (const column of reversed) clearGridRows(column, settings);
}

/** In a waterfall every input still enters from the left. Keep secondary
 * sources in the same rank below the last horizontal run into a join. */
function waterfallDepth(layer: Block[], depth: number) {
  let clearance = 0;
  let sourceDepth = 0;
  for (const block of layer) {
    const node = block.tiles[0]!.node;
    if (!node.card) continue;
    if (!node.before.length) sourceDepth = Math.max(sourceDepth, node.depth);
    for (const link of node.before) {
      clearance = Math.max(clearance, depth - node.depth + link.ownPort + 1);
    }
  }
  return Math.max(depth, clearance + sourceDepth);
}

export function arrangeExperiments(
  components: LayoutCard[][],
  edges: FlowEdge[],
  settings: LayoutSettings,
  startCol: number,
  startRow: number,
) {
  const vertical = settings.algorithm === "vertical";
  const outgoing = new Map<string, FlowEdge[]>();
  for (const edge of edges) {
    const list = outgoing.get(edge.source) ?? [];
    list.push(edge);
    outgoing.set(edge.source, list);
  }
  const widths: number[] = [];
  const experiments = components.map((cards) => {
    const layers = buildLayers(
      cards,
      cards.flatMap((card) => outgoing.get(card.id) ?? []),
      settings,
    );
    orderLayers(layers);
    const pipelineWidth = layers.reduce(
      (sum, layer) =>
        sum +
        Math.max(...layer.map((node) => node.depth)) +
        settings.columnGapCells,
      -settings.columnGapCells,
    );
    const blocks = layers.map((layer) =>
      blocksFor(layer, settings, pipelineWidth),
    );
    align(layers, blocks, settings);
    const depths = blocks.map((layer) =>
      Math.max(...layer.map((block) => block.depth)),
    );
    depths.forEach((depth, i) => (widths[i] = Math.max(widths[i] ?? 0, depth)));
    return { blocks, depths };
  });
  const placements = new Map<string, Placement>();
  let row = startRow;
  for (const { blocks, depths } of experiments) {
    const occupied = blocks.flat().filter((block) => block.tiles[0]!.node.card);
    const min = Math.min(
      ...occupied.map((block) => block.tiles[0]!.node.position),
    );
    const max = Math.max(
      ...occupied.map((block) => block.tiles[0]!.node.position + block.span),
    );
    let along = 0;
    let bottom = row;
    for (const [rank, layer] of blocks.entries()) {
      const depth =
        settings.algorithm === "lanes" ? widths[rank]! : depths[rank]!;
      const fullDepth = vertical ? waterfallDepth(layer, depth) : depth;
      for (const block of layer) {
        for (const { node, along: inset } of block.tiles) {
          if (!node.card) continue;
          // Ports stay on the left and right when ranks turn vertical.
          // Enter the topmost left-facing plug from the rightmost source.
          const across = vertical
            ? max - node.position - node.span
            : node.position - min;
          const end = vertical && !node.before.length ? fullDepth : depth;
          const offset =
            along + inset + (node.tucked || vertical ? end - block.depth : 0);
          let col = startCol + (vertical ? across : offset);
          const top = row + (vertical ? offset : across);
          for (const card of [node.card, ...node.companions]) {
            placements.set(card.id, { col, row: top });
            bottom = Math.max(bottom, top + card.heightCells);
            col += card.widthCells + 2;
          }
        }
      }
      const tracks = layer
        .flatMap((block) => block.tiles)
        .reduce((sum, tile) => sum + tile.node.after.length, 0);
      const gutter =
        settings.algorithm === "compact"
          ? Math.max(2, settings.columnGapCells - (tracks > 2 ? 1 : 2))
          : settings.columnGapCells;
      along += fullDepth + gutter;
    }
    row = bottom + settings.experimentGapCells;
  }
  return { placements, nextRow: row };
}

/**
 * Final clearance check on the actual rectangles, including tucked providers,
 * comparisons, parked cards and fixed obstacles outside a selection. Slide
 * along the cross axis so a repair cannot invert the flow. Once a card has
 * cleared an obstacle it never needs to visit that obstacle again.
 */
export function resolveCollisions(
  placements: Map<string, Placement>,
  cards: ReadonlyMap<string, LayoutCard>,
  fixed: readonly CellRect[],
  settings: LayoutSettings,
  anchor: Placement,
) {
  if (!placements.size) return;
  const vertical = settings.algorithm === "vertical";
  const padding = Math.min(2, settings.laneGapCells, settings.stackGapCells);
  const rectangle = (card: CellRect) => ({
    along: vertical ? card.row : card.col,
    depth: vertical ? card.heightCells : card.widthCells,
    across: vertical ? card.col : card.row,
    span: vertical ? card.widthCells : card.heightCells,
  });
  // A compact grid can start with an inset if its first column is narrow.
  // Align the actual bounds to the anchor so that inset cannot accumulate.
  const positions = [...placements.values()];
  const dx = anchor.col - Math.min(...positions.map((point) => point.col));
  const dy = anchor.row - Math.min(...positions.map((point) => point.row));
  const obstacles = fixed.map(rectangle).sort((a, b) => a.across - b.across);
  const items = Array.from(placements, ([id, position]) => {
    const { widthCells, heightCells } = cards.get(id)!;
    position.col += dx;
    position.row += dy;
    return { position, ...rectangle({ ...position, widthCells, heightCells }) };
  }).sort((a, b) => a.across - b.across);

  function clearAcross(item: ReturnType<typeof rectangle>) {
    let across = item.across;
    for (const obstacle of obstacles) {
      if (obstacle.across >= across + item.span + padding) break;
      if (
        item.along >= obstacle.along + obstacle.depth + padding ||
        obstacle.along >= item.along + item.depth + padding
      )
        continue;
      across = Math.max(across, obstacle.across + obstacle.span + padding);
    }
    return across;
  }

  // If every leading card is blocked, move the anchor to the first free
  // slot before repairing individual collisions. That is the corner a
  // subsequent cleanup of this selection will measure.
  const first = items[0]!.across;
  const leading = items.filter((item) => item.across === first);
  const shift = Math.min(...leading.map(clearAcross)) - first;
  for (const item of items) {
    item.across += shift;
    item.across = clearAcross(item);
    if (vertical) item.position.col = item.across;
    else item.position.row = item.across;
    let index = obstacles.length;
    while (index > 0 && obstacles[index - 1]!.across > item.across) index--;
    obstacles.splice(index, 0, item);
  }
}
