/** Graph order: connected parts, cycles, and the column of every box. */

export type Arc = readonly [source: string, target: string];

function indexOf(ids: readonly string[]): ReadonlyMap<string, number> {
  return new Map(ids.map((id, index) => [id, index]));
}

function listsFor(ids: readonly string[]): Map<string, string[]> {
  return new Map(ids.map((id) => [id, []]));
}

function inOrder(
  ids: readonly string[],
  order: ReadonlyMap<string, number>,
): string[] {
  return [...ids].sort((a, b) => order.get(a)! - order.get(b)!);
}

/** Weakly connected parts, both levels in the order of `ids`. */
export function connectedComponents(
  ids: readonly string[],
  arcs: readonly Arc[],
): string[][] {
  const neighbours = listsFor(ids);
  for (const [source, target] of arcs) {
    neighbours.get(source)!.push(target);
    neighbours.get(target)!.push(source);
  }
  const order = indexOf(ids);
  const seen = new Set<string>();
  const components: string[][] = [];
  for (const start of ids) {
    if (seen.has(start)) continue;
    seen.add(start);
    const component = [start];
    // The list grows while it is read.
    for (const id of component) {
      for (const neighbour of neighbours.get(id)!) {
        if (seen.has(neighbour)) continue;
        seen.add(neighbour);
        component.push(neighbour);
      }
    }
    components.push(inOrder(component, order));
  }
  return components;
}

/**
 * Tarjan's algorithm, with its own stack so a long chain cannot overflow.
 *
 * Every component is a set of boxes that reach each other. Components come in
 * the order of their first box in `ids`, and so do their members.
 */
export function stronglyConnectedComponents(
  ids: readonly string[],
  arcs: readonly Arc[],
): string[][] {
  const outgoing = listsFor(ids);
  for (const [source, target] of arcs) outgoing.get(source)!.push(target);
  const order = indexOf(ids);
  const found = new Map<string, number>();
  const low = new Map<string, number>();
  const openIds: string[] = [];
  const isOpen = new Set<string>();
  const components: string[][] = [];
  const lower = (id: string, value: number) =>
    low.set(id, Math.min(low.get(id)!, value));

  for (const root of ids) {
    if (found.has(root)) continue;
    const work: { id: string; cursor: number }[] = [{ id: root, cursor: 0 }];
    while (work.length) {
      const { id, cursor } = work.pop()!;
      const targets = outgoing.get(id)!;
      if (cursor === 0) {
        low.set(id, found.size);
        found.set(id, found.size);
        openIds.push(id);
        isOpen.add(id);
      } else {
        lower(id, low.get(targets[cursor - 1]!)!);
      }
      let descended = false;
      for (let index = cursor; index < targets.length; index += 1) {
        const target = targets[index]!;
        if (!found.has(target)) {
          work.push({ id, cursor: index + 1 }, { id: target, cursor: 0 });
          descended = true;
          break;
        }
        if (isOpen.has(target)) lower(id, found.get(target)!);
      }
      if (descended || low.get(id) !== found.get(id)) continue;
      const component: string[] = [];
      for (;;) {
        const member = openIds.pop()!;
        isOpen.delete(member);
        component.push(member);
        if (member === id) break;
      }
      components.push(inOrder(component, order));
    }
  }
  return components.sort((a, b) => order.get(a[0]!)! - order.get(b[0]!)!);
}

/**
 * The column of each box, and the indices of the arcs that run forward.
 *
 * A box stands one column after its furthest input. A short side chain is then
 * pulled right to meet its first reader. Arcs that close a cycle do not count,
 * so any wiring has a ranking.
 */
export function rankFlow(
  ids: readonly string[],
  arcs: readonly Arc[],
): { readonly ranks: ReadonlyMap<string, number>; readonly forward: number[] } {
  const outgoing = new Map<string, number[]>(ids.map((id) => [id, []]));
  const hasInput = new Set<string>();
  for (const [index, [source, target]] of arcs.entries()) {
    outgoing.get(source)!.push(index);
    hasInput.add(target);
  }

  // Descendants finish before what leads to them.
  const finished = new Set<string>();
  const forward: number[] = [];
  const roots = ids.filter((id) => !hasInput.has(id));
  for (const root of [...roots, ...ids]) {
    if (finished.has(root)) continue;
    const onPath = new Set([root]);
    const work: { id: string; cursor: number }[] = [{ id: root, cursor: 0 }];
    while (work.length) {
      const { id, cursor } = work.pop()!;
      const index = outgoing.get(id)![cursor];
      if (index === undefined) {
        onPath.delete(id);
        finished.add(id);
        continue;
      }
      work.push({ id, cursor: cursor + 1 });
      const target = arcs[index]![1];
      if (onPath.has(target)) continue;
      forward.push(index);
      if (finished.has(target)) continue;
      onPath.add(target);
      work.push({ id: target, cursor: 0 });
    }
  }

  const children = listsFor(ids);
  for (const index of forward) {
    const [source, target] = arcs[index]!;
    children.get(source)!.push(target);
  }
  const ranks = new Map(ids.map((id) => [id, 0]));
  for (const id of [...finished].reverse()) {
    for (const child of children.get(id)!)
      ranks.set(child, Math.max(ranks.get(child)!, ranks.get(id)! + 1));
  }
  for (const id of finished) {
    const readers = children.get(id)!;
    if (!readers.length) continue;
    const latest = Math.min(...readers.map((child) => ranks.get(child)! - 1));
    ranks.set(
      id,
      hasInput.has(id) ? Math.ceil((ranks.get(id)! + latest) / 2) : latest,
    );
  }
  return { ranks, forward };
}
