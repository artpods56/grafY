"""Scoring arithmetic that the evaluation nodes of every family share."""

from collections.abc import Sequence


def levenshtein_distance(a: Sequence[object], b: Sequence[object]) -> int:
    if len(a) < len(b):
        a, b = b, a
    previous = list(range(len(b) + 1))
    current = previous.copy()
    for i, left in enumerate(a, start=1):
        current[0] = i
        for j, right in enumerate(b, start=1):
            current[j] = min(
                previous[j] + 1,
                current[j - 1] + 1,
                previous[j - 1] + (left != right),
            )
        previous, current = current, previous
    return previous[-1]


def compute_pr_metrics(tp: int, fp: int, fn: int) -> tuple[float, float, float]:
    if tp == fp == fn == 0:
        return 1.0, 1.0, 1.0
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = (2 * tp) / (2 * tp + fp + fn)
    return precision, recall, f1
