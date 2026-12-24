"""Shared point-matching helpers for the geodesic scorer and the eval operator."""

import math
from collections.abc import Sequence

from grafy_core.contracts.eval import GeoPointRecord
from pyproj import Geod

_GEOD = Geod(ellps="WGS84")


def distance_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """WGS84 ellipsoid geodesic distance in kilometres."""

    _forward_azimuth, _back_azimuth, meters = _GEOD.inv(lon1, lat1, lon2, lat2)
    distance = float(meters) / 1000.0
    if distance < 0.0:
        return 0.0
    return distance


def names_match(left: str | None, right: str | None, *, case_sensitive: bool) -> bool:
    if left is None or right is None:
        return False
    left_text = left.strip()
    right_text = right.strip()
    if left_text == "" or right_text == "":
        return False
    if not case_sensitive:
        left_text = left_text.casefold()
        right_text = right_text.casefold()
    return left_text == right_text


def _hungarian_min(cost: list[list[float]]) -> list[int]:
    """Column assigned to each row of a square minimum-cost matrix."""

    size = len(cost)
    row_potential = [0.0] * (size + 1)
    column_potential = [0.0] * (size + 1)
    assigned_row = [0] * (size + 1)
    predecessor = [0] * (size + 1)
    for row in range(1, size + 1):
        assigned_row[0] = row
        column = 0
        minimum_slack = [math.inf] * (size + 1)
        used = [False] * (size + 1)
        while True:
            used[column] = True
            current_row = assigned_row[column]
            delta = math.inf
            next_column = 0
            for candidate in range(1, size + 1):
                if used[candidate]:
                    continue
                slack = (
                    cost[current_row - 1][candidate - 1]
                    - row_potential[current_row]
                    - column_potential[candidate]
                )
                if slack < minimum_slack[candidate]:
                    minimum_slack[candidate] = slack
                    predecessor[candidate] = column
                if minimum_slack[candidate] < delta:
                    delta = minimum_slack[candidate]
                    next_column = candidate
            for index in range(size + 1):
                if used[index]:
                    row_potential[assigned_row[index]] += delta
                    column_potential[index] -= delta
                else:
                    minimum_slack[index] -= delta
            column = next_column
            if assigned_row[column] == 0:
                break
        while True:
            previous = predecessor[column]
            assigned_row[column] = assigned_row[previous]
            column = previous
            if column == 0:
                break
    assignment = [-1] * size
    for column in range(1, size + 1):
        row = assigned_row[column]
        if row != 0:
            assignment[row - 1] = column - 1
    return assignment


def optimal_point_assignment(
    distances: Sequence[Sequence[float]],
    eligible: Sequence[Sequence[bool]],
    tolerance_km: float,
) -> list[tuple[int, int]]:
    """Maximum-cardinality minimum-distance 1:1 assignment.

    Eligible pairs get weight ``bonus - distance`` and ineligible pairs get
    ``0``. ``bonus`` is ``tolerance * n + 1``, larger than every distance
    change in the matrix, so one extra match beats any closer assignment.
    ``tolerance + 1 - distance`` does not: one perfect match can outscore two
    matches that sit near the tolerance.
    """

    row_count = len(distances)
    column_count = len(distances[0]) if row_count else 0
    if row_count == 0 or column_count == 0:
        return []
    size = max(row_count, column_count)
    bonus = tolerance_km * size + 1.0
    cost = [[0.0] * size for _ in range(size)]
    for row in range(row_count):
        for column in range(column_count):
            if eligible[row][column]:
                cost[row][column] = distances[row][column] - bonus
    assigned = _hungarian_min(cost)
    pairs: list[tuple[int, int]] = []
    for row, column in enumerate(assigned):
        if row >= row_count or column < 0 or column >= column_count:
            continue
        if not eligible[row][column]:
            continue
        pairs.append((row, column))
    return pairs


def greedy_point_assignment(
    distances: Sequence[Sequence[float]],
    eligible: Sequence[Sequence[bool]],
) -> list[tuple[int, int]]:
    """Closest-first 1:1 assignment of eligible pairs."""

    candidates: list[tuple[float, int, int]] = []
    for row, row_eligible in enumerate(eligible):
        for column, is_eligible in enumerate(row_eligible):
            if is_eligible:
                candidates.append((distances[row][column], row, column))
    candidates.sort()
    used_rows: set[int] = set()
    used_columns: set[int] = set()
    pairs: list[tuple[int, int]] = []
    for _distance, row, column in candidates:
        if row in used_rows or column in used_columns:
            continue
        used_rows.add(row)
        used_columns.add(column)
        pairs.append((row, column))
    return pairs


def pair_matrices(
    predicted: Sequence[GeoPointRecord],
    reference: Sequence[GeoPointRecord],
    *,
    tolerance_km: float,
    require_name_match: bool,
    case_sensitive_names: bool,
) -> tuple[list[list[float]], list[list[bool]]]:
    distances: list[list[float]] = []
    eligible: list[list[bool]] = []
    for pred in predicted:
        distance_row: list[float] = []
        eligible_row: list[bool] = []
        for gold in reference:
            distance = distance_km(
                pred.longitude, pred.latitude, gold.longitude, gold.latitude
            )
            names_ok = not require_name_match or names_match(
                pred.name, gold.name, case_sensitive=case_sensitive_names
            )
            distance_row.append(distance)
            eligible_row.append(distance <= tolerance_km and names_ok)
        distances.append(distance_row)
        eligible.append(eligible_row)
    return distances, eligible


def pr_metrics(tp: int, fp: int, fn: int) -> tuple[float, float, float]:
    if tp == fp == fn == 0:
        return 1.0, 1.0, 1.0
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = (2 * tp) / (2 * tp + fp + fn)
    return precision, recall, f1
