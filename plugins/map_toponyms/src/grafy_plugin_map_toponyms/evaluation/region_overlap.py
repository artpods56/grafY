from grafy_core.contracts.ocr import TextRegion
from shapely import (
    Polygon,
    STRtree,
    make_valid,  # pyright: ignore[reportUnknownVariableType]
)
from shapely.geometry.base import BaseGeometry

__all__ = [
    "_greedy_assignment",
    "_optimal_assignment",
    "_overlap",
    "_overlap_matrix",
    "_polygon",
]


def _optimal_assignment(weights: list[list[float]]) -> list[tuple[int, int]]:
    """Maximize matched pairs, then total IoU, by rectangular Hungarian assignment."""
    if not weights or not weights[0]:
        return []
    eligible = [
        (i, j)
        for i, row in enumerate(weights)
        for j, weight in enumerate(row)
        if weight > 0
    ]
    active_rows = sorted({i for i, _ in eligible})
    active_cols = sorted({j for _, j in eligible})
    if len(active_rows) == len(active_cols) == len(eligible):
        return eligible
    rows, cols = len(weights), len(weights[0])
    if len(active_rows) < rows or len(active_cols) < cols:
        compact = [[weights[i][j] for j in active_cols] for i in active_rows]
        return [
            (active_rows[i], active_cols[j]) for i, j in _optimal_assignment(compact)
        ]
    if rows > cols:
        return sorted(
            (g, p)
            for p, g in _optimal_assignment(
                [list(col) for col in zip(*weights, strict=True)]
            )
        )
    # Each eligible edge outweighs the total possible IoU gain across all rows.
    cardinality_bonus = rows + 1
    # Column zero represents the unmatched row at the root of each search.
    row_price = [0.0] * (rows + 1)
    col_price = [0.0] * (cols + 1)
    owner = [0] * (cols + 1)
    for row in range(1, rows + 1):
        owner[0] = row
        col = 0
        visited = {0}
        slack = [float("inf")] * (cols + 1)
        parent = [0] * (cols + 1)
        while owner[col]:
            visited.add(col)
            current = owner[col]
            for j in range(1, cols + 1):
                if j in visited:
                    continue
                weight = weights[current - 1][j - 1]
                if weight > 0:
                    weight += cardinality_bonus
                cost = -weight - row_price[current] - col_price[j]
                if cost < slack[j]:
                    slack[j], parent[j] = cost, col
            col = min(
                (j for j in range(1, cols + 1) if j not in visited),
                key=slack.__getitem__,
            )
            delta = slack[col]
            for j in range(cols + 1):
                if j in visited:
                    row_price[owner[j]] += delta
                    col_price[j] -= delta
                else:
                    slack[j] -= delta
        while col:
            owner[col] = owner[parent[col]]
            col = parent[col]
    return sorted(
        (r - 1, c - 1)
        for c, r in enumerate(owner[1:], 1)
        if r and weights[r - 1][c - 1] > 0
    )


def _greedy_assignment(
    weights: list[list[float]], threshold: float
) -> list[tuple[int, int]]:
    candidates = sorted(
        (-v, p, g)
        for p, row in enumerate(weights)
        for g, v in enumerate(row)
        if v >= threshold and v > 0
    )
    used_p: set[int] = set()
    used_g: set[int] = set()
    pairs: list[tuple[int, int]] = []
    for _, p, g in candidates:
        if p not in used_p and g not in used_g:
            pairs.append((p, g))
            used_p.add(p)
            used_g.add(g)
    return pairs


def _polygon(region: TextRegion, oriented: bool) -> BaseGeometry:
    poly = make_valid(Polygon(region.polygon))
    return poly.minimum_rotated_rectangle if oriented and poly.area > 0 else poly


def _overlap(pred: BaseGeometry, gold: BaseGeometry) -> tuple[float, float, float]:
    inter = min(pred.intersection(gold).area, pred.area, gold.area)
    union = pred.area + gold.area - inter
    return (
        inter / union if union else 0.0,
        inter / pred.area if pred.area else 0.0,
        inter / gold.area if gold.area else 0.0,
    )


def _overlap_matrix(
    predictions: list[BaseGeometry], references: list[BaseGeometry]
) -> list[list[tuple[float, float, float]]]:
    tree = STRtree(references)
    rows: list[list[tuple[float, float, float]]] = []
    for prediction in predictions:
        row = [(0.0, 0.0, 0.0)] * len(references)
        for index in tree.query(prediction):
            j = int(index)
            row[j] = _overlap(prediction, references[j])
        rows.append(row)
    return rows
