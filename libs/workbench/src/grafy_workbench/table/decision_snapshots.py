"""Review snapshots shared by the queue API and table.apply_decisions."""

import hashlib
import json
import math
from collections.abc import Mapping, Sequence
from decimal import Decimal
from typing import Any, cast


def _property_order(key: str) -> tuple[int, bytes]:
    # JSON.stringify enumerates array-index properties first, even on a
    # sorted object. The remaining names compare as JavaScript UTF-16 strings.
    if len(key) <= 10 and key.isascii() and key.isdigit():
        index = int(key)
        if str(index) == key and index < 2**32 - 1:
            return index, b""
    return 2**32, key.encode("utf-16-be")


def _number(value: float) -> str:
    if not math.isfinite(value):
        return "null"
    if value == 0:
        return "0"
    # Both runtimes choose the shortest round-tripping decimal, but switch
    # to exponent notation at different magnitudes.
    text = repr(value)
    if 1e-6 <= abs(value) < 1e21:
        return format(Decimal(text), "f").removesuffix(".0")
    return text.replace("e-0", "e-")


def _canonical_json(value: Any) -> str:
    if isinstance(value, dict):
        obj = cast(dict[str, Any], value)
        return (
            "{"
            + ",".join(
                json.dumps(key, ensure_ascii=False) + ":" + _canonical_json(obj[key])
                for key in sorted(obj, key=_property_order)
            )
            + "}"
        )
    if isinstance(value, list):
        return "[" + ",".join(_canonical_json(v) for v in cast(list[Any], value)) + "]"
    if isinstance(value, float):
        return _number(value)
    if isinstance(value, int) and abs(value) > 2**53 - 1:
        return _number(float(value))
    return json.dumps(value, ensure_ascii=False, allow_nan=False)


def compute_row_snapshot_hash(rows: Sequence[Mapping[str, Any]]) -> str:
    """Match the web client's computeRowSnapshotHash, including group order."""
    return hashlib.sha256(_canonical_json(list(rows)).encode("utf-8")).hexdigest()


def _snapshot_row(row: Mapping[str, Any], key_column: str) -> Mapping[str, Any]:
    # Match places numbers its output rows afresh on every run. Only that
    # ordinal is immaterial when Review uses the stable reference key.
    ordinal = row.get("match_id")
    if (
        key_column == "reference_id"
        and isinstance(ordinal, int | float)
        and not isinstance(ordinal, bool)
        and ordinal.is_integer()
        and 1 <= ordinal <= 2**53 - 1
        and {
            "reference_id",
            "candidate_id",
            "candidate_rank",
            "match_score",
            "match_status",
        }
        <= row.keys()
    ):
        return {key: value for key, value in row.items() if key != "match_id"}
    return row


def decision_snapshot_hash(
    rows: Sequence[Mapping[str, Any]],
    key_column: str,
    related: Mapping[str, Any] | None = None,
) -> str:
    snapshot = [_snapshot_row(row, key_column) for row in rows]
    if related is not None:
        snapshot.append(_snapshot_row(related, key_column))
        return "related:" + compute_row_snapshot_hash(snapshot)
    return compute_row_snapshot_hash(snapshot)
