"""Canonical record identifiers and evidence shared by Review and its queue."""

import hashlib
import json
import math
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass

from grafy_core.table_contracts import TableValue


def record_key(value: TableValue) -> str | None:
    """Use the same identity for an integral number and its integer spelling."""
    if isinstance(value, str):
        return value if value.strip() else None
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float) and math.isfinite(value):
        return str(int(value)) if value.is_integer() else str(value)
    return None


type Row = Mapping[str, TableValue]


def _project(row: Row, ignored: tuple[str, ...]) -> Row:
    if not ignored:
        return row
    return {key: value for key, value in row.items() if key not in ignored}


@dataclass(frozen=True)
class EvidencePolicy:
    """Only resolved IDs and semantic choices enter the snapshot."""

    mode: str
    key_column: str
    lon_column: str | None
    lat_column: str | None
    candidate_source_column: str | None
    candidate_key_column: str | None
    candidate_id_column: str | None
    candidate_lon_column: str | None
    candidate_lat_column: str | None
    ignored_item_columns: tuple[str, ...]
    ignored_candidate_columns: tuple[str, ...]

    def snapshot(self, rows: Sequence[Row], related: Row | None) -> str:
        evidence = {
            "policy": asdict(self),
            "items": [_project(row, self.ignored_item_columns) for row in rows],
            "candidate": _project(related, self.ignored_candidate_columns)
            if related is not None
            else None,
        }
        canonical = json.dumps(
            evidence,
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
            allow_nan=False,
        )
        return hashlib.sha256(canonical.encode()).hexdigest()
