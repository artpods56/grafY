"""Finding a free cell among boxes that stay where they are."""

from collections.abc import Callable, Sequence

from grafy_core.layout.model import CellPoint, CellRect


def free_row(
    rect: CellRect, obstacles: Sequence[CellRect], *, gap: int
) -> tuple[int, int]:
    """The nearest free rows at and above, then at and below, the box's own row."""
    column = [
        obstacle
        for obstacle in obstacles
        if obstacle.col < rect.right + gap and rect.col < obstacle.right + gap
    ]
    above = rect.row
    for obstacle in sorted(column, key=lambda box: box.bottom, reverse=True):
        if obstacle.row < above + rect.height + gap and above < obstacle.bottom + gap:
            above = obstacle.row - gap - rect.height
    below = rect.row
    for obstacle in sorted(column, key=lambda box: box.row):
        if obstacle.row < below + rect.height + gap and below < obstacle.bottom + gap:
            below = obstacle.bottom + gap
    return above, below


def nearest_free_spot(
    rect: CellRect,
    obstacles: Sequence[CellRect],
    *,
    gap: int,
    keeps_gap: bool = False,
    min_col: int | None = None,
    max_col: int | None = None,
) -> CellPoint:
    """The free cell closest to where ``rect`` stands.

    A box that covers nothing stays, even closer than ``gap``, unless
    ``keeps_gap`` asks for the distance there too. A tie goes down first, then
    right.
    """
    spot = find_free_spot(
        rect,
        obstacles,
        gap=gap,
        accept=lambda _corner: True,
        keeps_gap=keeps_gap,
        min_col=min_col,
        max_col=max_col,
    )
    if spot is None:
        raise ValueError("No column lies between the two limits")
    return spot


def find_free_spot(
    rect: CellRect,
    obstacles: Sequence[CellRect],
    *,
    gap: int,
    accept: Callable[[CellPoint], bool],
    keeps_gap: bool = False,
    min_col: int | None = None,
    max_col: int | None = None,
) -> CellPoint | None:
    """Like ``nearest_free_spot``, among the cells that ``accept`` allows."""

    def allowed(col: int) -> bool:
        return (min_col is None or col >= min_col) and (
            max_col is None or col <= max_col
        )

    clear = gap if keeps_gap else 0
    if (
        all(rect.separation(obstacle) >= clear for obstacle in obstacles)
        and allowed(rect.col)
        and accept(rect.corner)
    ):
        return rect.corner

    cols = {rect.col}
    for obstacle in obstacles:
        cols |= {obstacle.right + gap, obstacle.col - gap - rect.width}
    best: tuple[int, bool, bool, int, int] | None = None
    for col in cols:
        across = abs(col - rect.col)
        if not allowed(col) or (best is not None and across > best[0]):
            continue
        candidate = CellRect(col, rect.row, rect.width, rect.height)
        for row in free_row(candidate, obstacles, gap=gap):
            down = row - rect.row
            score = (across + abs(down), down < 0, col < rect.col, col, row)
            if (best is None or score < best) and accept(CellPoint(col, row)):
                best = score
    return None if best is None else CellPoint(best[3], best[4])
