"""Graph order: connected parts, cycles, and the column of every box."""

import math
from collections import defaultdict
from collections.abc import Sequence

type Arc = tuple[str, str]


def connected_components(ids: Sequence[str], arcs: Sequence[Arc]) -> list[list[str]]:
    """Weakly connected parts, both levels in the order of ``ids``."""
    neighbours: dict[str, list[str]] = {item: [] for item in ids}
    for source, target in arcs:
        neighbours[source].append(target)
        neighbours[target].append(source)
    order = {item: index for index, item in enumerate(ids)}
    seen: set[str] = set()
    components: list[list[str]] = []
    for start in ids:
        if start in seen:
            continue
        seen.add(start)
        component = [start]
        for item in component:
            for neighbour in neighbours[item]:
                if neighbour not in seen:
                    seen.add(neighbour)
                    component.append(neighbour)
        components.append(sorted(component, key=order.__getitem__))
    return components


def strongly_connected_components(
    ids: Sequence[str], arcs: Sequence[Arc]
) -> list[list[str]]:
    """Tarjan's algorithm, with its own stack so a long chain cannot overflow.

    Every component is a set of boxes that reach each other. Components come
    in the order of their first box in ``ids``, and so do their members.
    """
    outgoing: dict[str, list[str]] = {item: [] for item in ids}
    for source, target in arcs:
        outgoing[source].append(target)
    order = {item: index for index, item in enumerate(ids)}
    found: dict[str, int] = {}
    low: dict[str, int] = {}
    open_items: list[str] = []
    is_open: set[str] = set()
    components: list[list[str]] = []
    for root in ids:
        if root in found:
            continue
        work = [(root, 0)]
        while work:
            item, cursor = work.pop()
            if cursor == 0:
                found[item] = low[item] = len(found)
                open_items.append(item)
                is_open.add(item)
            else:
                low[item] = min(low[item], low[outgoing[item][cursor - 1]])
            descended = False
            for index in range(cursor, len(outgoing[item])):
                target = outgoing[item][index]
                if target not in found:
                    work.append((item, index + 1))
                    work.append((target, 0))
                    descended = True
                    break
                if target in is_open:
                    low[item] = min(low[item], found[target])
            if descended or low[item] != found[item]:
                continue
            component: list[str] = []
            while True:
                member = open_items.pop()
                is_open.discard(member)
                component.append(member)
                if member == item:
                    break
            components.append(sorted(component, key=order.__getitem__))
    return sorted(components, key=lambda component: order[component[0]])


def rank_flow(
    ids: Sequence[str], arcs: Sequence[Arc]
) -> tuple[dict[str, int], list[int]]:
    """The column of each box, and the indices of the arcs that run forward.

    A box stands one column after its furthest input. A short side chain is
    then pulled right to meet its first reader. Arcs that close a cycle do not
    count, so any wiring has a ranking.
    """
    outgoing: dict[str, list[int]] = defaultdict(list)
    has_input: set[str] = set()
    for index, (source, target) in enumerate(arcs):
        outgoing[source].append(index)
        has_input.add(target)

    finished: dict[str, None] = {}
    forward: list[int] = []
    roots = [item for item in ids if item not in has_input]
    for root in [*roots, *ids]:
        if root in finished:
            continue
        on_path = {root}
        work = [(root, 0)]
        while work:
            item, cursor = work.pop()
            if cursor == len(outgoing[item]):
                on_path.discard(item)
                finished[item] = None
                continue
            work.append((item, cursor + 1))
            index = outgoing[item][cursor]
            target = arcs[index][1]
            if target in on_path:
                continue
            forward.append(index)
            if target not in finished:
                on_path.add(target)
                work.append((target, 0))

    children: dict[str, list[str]] = defaultdict(list)
    for index in forward:
        source, target = arcs[index]
        children[source].append(target)
    ranks = dict.fromkeys(ids, 0)
    for item in reversed(finished):
        for child in children[item]:
            ranks[child] = max(ranks[child], ranks[item] + 1)
    for item in finished:
        if not children[item]:
            continue
        latest = min(ranks[child] - 1 for child in children[item])
        if item in has_input:
            ranks[item] = math.ceil((ranks[item] + latest) / 2)
        else:
            ranks[item] = latest
    return ranks, forward
