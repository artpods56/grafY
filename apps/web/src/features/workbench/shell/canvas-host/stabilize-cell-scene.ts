import type { buildWorkbenchCellScene } from "../workbench-cell-canvas";

export type WorkbenchCellScene = ReturnType<typeof buildWorkbenchCellScene>;

// Scene data is shallow and acyclic. Fall back to the new value for opaque
// objects, React elements or unexpectedly deep (including cyclic) input.
function equalValue(left: unknown, right: unknown, depth = 0): boolean {
  if (Object.is(left, right)) return true;
  if (
    left === null ||
    right === null ||
    typeof left !== "object" ||
    typeof right !== "object" ||
    depth >= 32
  ) {
    return false;
  }

  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      if (!equalValue(left[i], right[i], depth + 1)) return false;
    }
    return true;
  }
  if (left instanceof Set) {
    if (!(right instanceof Set) || left.size !== right.size) return false;
    for (const member of left) {
      if (!right.has(member)) return false;
    }
    return true;
  }
  if (left instanceof Map) {
    if (!(right instanceof Map) || left.size !== right.size) return false;
    for (const [key, value] of left) {
      if (!right.has(key) || !equalValue(value, right.get(key), depth + 1)) {
        return false;
      }
    }
    return true;
  }

  const prototype = Object.getPrototypeOf(left);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    prototype !== Object.getPrototypeOf(right) ||
    "$$typeof" in left ||
    "$$typeof" in right
  ) {
    return false;
  }
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  for (const key of keys) {
    if (!Object.hasOwn(b, key) || !equalValue(a[key], b[key], depth + 1)) {
      return false;
    }
  }
  return true;
}

function stabilizeById<T extends { id: string }>(
  previous: readonly T[],
  next: readonly T[],
): readonly T[] {
  if (previous === next) return previous;
  // Preview updates usually preserve order. Build the index only if an
  // insertion, removal or reorder breaks the positional match.
  let byId: Map<string, T> | undefined;
  let items: T[] | undefined;
  for (const [index, item] of next.entries()) {
    let prior = previous[index];
    if (prior?.id !== item.id) {
      byId ??= new Map(previous.map((entry) => [entry.id, entry]));
      prior = byId.get(item.id);
    }
    const shared = prior && equalValue(prior, item) ? prior : item;
    if (shared !== previous[index]) {
      items ??= previous.slice(0, index);
    }
    items?.push(shared);
  }
  if (items) return items;
  return previous.length === next.length
    ? previous
    : previous.slice(0, next.length);
}

type Surfaces = WorkbenchCellScene["surfaceById"];

function stabilizeSurfaces(previous: Surfaces, next: Surfaces): Surfaces {
  if (previous === next) return previous;
  const ids = Object.keys(next);
  let unchanged = ids.length === Object.keys(previous).length;
  const surfaces = { ...next };
  for (const id of ids) {
    const prior = previous[id];
    if (prior && equalValue(prior, next[id])) surfaces[id] = prior;
    else unchanged = false;
  }
  return unchanged ? previous : surfaces;
}

/** Preserve memoized card props independently of changes elsewhere in the scene. */
export function stabilizeCellScene(
  previous: WorkbenchCellScene | null,
  next: WorkbenchCellScene,
): WorkbenchCellScene {
  if (!previous || previous === next) return next;
  const cards = stabilizeById(previous.graph.cards, next.graph.cards);
  const pipes = stabilizeById(previous.graph.pipes, next.graph.pipes);
  const graph =
    cards === previous.graph.cards && pipes === previous.graph.pipes
      ? previous.graph
      : { cards, pipes };
  const surfaceById = stabilizeSurfaces(previous.surfaceById, next.surfaceById);
  if (graph === previous.graph && surfaceById === previous.surfaceById) {
    return previous;
  }
  return { graph, surfaceById };
}
