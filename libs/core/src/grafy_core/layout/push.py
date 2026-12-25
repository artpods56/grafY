"""Making room for blocks that grew, by moving their neighbours whole."""

from collections import deque
from collections.abc import Sequence

from grafy_core.layout.macro import Block
from grafy_core.layout.model import CellRect, LayoutParams


def push_apart(
    grown: Sequence[Block], neighbours: Sequence[Block], params: LayoutParams
) -> list[Block]:
    """Keep ``grown`` in place and push what is too close to it right or down.

    A pushed block pushes on. Each one moves once, clear of all that settled,
    so this always ends. A pinned neighbour never moves: there the grown block
    gives way.
    """
    gap = params.group_gap_cells
    settled = [block for block in neighbours if block.is_pinned]
    waiting = [block for block in neighbours if not block.is_pinned]
    queue: deque[Block] = deque()
    for block in grown:
        placed = block if block.is_pinned else _pushed_clear(block, settled, gap)
        settled.append(placed)
        queue.append(placed)

    while queue:
        mover = queue.popleft()
        near = [block for block in waiting if _separation(mover, block) < gap]
        near.sort(key=lambda block: _separation(mover, block))
        for block in near:
            waiting.remove(block)
            pushed = _pushed_clear(block, settled, gap)
            settled.append(pushed)
            queue.append(pushed)

    final = {block.id: block for block in [*settled, *waiting]}
    return [final[block.id] for block in [*grown, *neighbours]]


def _separation(a: Block, b: Block) -> int:
    return min(one.separation(other) for one in a.shapes for other in b.shapes)


def _pushed_clear(block: Block, settled: Sequence[Block], gap: int) -> Block:
    """The block moved right or down, whichever is shorter, past all settled."""
    obstacles = [shape for other in settled for shape in other.shapes]
    across = down = 0
    while past := [
        obstacle.right + gap - shape.col
        for shape, obstacle in _too_close(block.moved(across, 0), obstacles, gap)
    ]:
        across += min(past)
    while past := [
        obstacle.bottom + gap - shape.row
        for shape, obstacle in _too_close(block.moved(0, down), obstacles, gap)
    ]:
        down += min(past)
    return block.moved(across, 0) if across <= down else block.moved(0, down)


def _too_close(
    block: Block, obstacles: Sequence[CellRect], gap: int
) -> list[tuple[CellRect, CellRect]]:
    return [
        (shape, obstacle)
        for shape in block.shapes
        for obstacle in obstacles
        if shape.separation(obstacle) < gap
    ]
