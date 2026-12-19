"""Re-run the same review against fresh Match places outputs."""

from uuid import uuid4

import pytest

from grafy_core.node_context import NodeExecutionContext
from grafy_core.table_contracts import Table, TableColumn, TableValue
from grafy_plugin_map_toponyms.place_matching import (
    MatchPlacesConfig,
    MatchPlacesInput,
    MatchPlacesNode,
    MatchPlacesOutput,
)
from grafy_workbench.table.decisions import (
    ApplyTableDecisionsConfig,
    ApplyTableDecisionsInput,
    ApplyTableDecisionsNode,
    ReviewEvidence,
)


def _table(rows: list[dict[str, TableValue]]) -> Table:
    return Table(columns=[TableColumn(id=k, title=k) for k in rows[0]], rows=rows)


async def _match(change: str) -> MatchPlacesOutput:
    references: list[dict[str, TableValue]] = [
        {"seat_id": "a", "seat_name": "Маслаки", "label": "alpha"},
        {"seat_id": "b", "seat_name": "Корма", "label": "beta"},
    ]
    candidates: list[dict[str, TableValue]] = [
        {"name": "Маслаки", "longitude": 30.25, "latitude": 54.1},
        {"name": "Корма", "longitude": 31.5, "latitude": 54.3},
    ]
    if change == "order":
        references.reverse()
    if change in {"longitude", "manual pin"}:
        candidates[0]["longitude"] = 32.75
    if change == "label":
        references[0]["label"] = "alpha fixed"
    if change == "ocr":
        candidates[0]["name"] = "Маслакии"
    return await MatchPlacesNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        MatchPlacesConfig(reference_key_column="seat_id"),
        MatchPlacesInput(reference=_table(references), candidates=_table(candidates)),
    )


async def test_user_defined_match_ids_stay_in_the_review_snapshot() -> None:
    # This producer happens to use all the same IDs, including an integer
    # business identifier. The schema alone cannot opt out of evidence.
    row = (await _match("none")).matched.rows[0]
    original = _table([{**row, "match_id": 1}])
    changed = _table([{**row, "match_id": 2}])
    config = ApplyTableDecisionsConfig(key_column="reference_id")
    saved = _table(
        [
            {
                "record_key": "a",
                "decision_status": "approved",
                "based_on_hash": ReviewEvidence(config, original).snapshot("a"),
            }
        ]
    )
    output = await ApplyTableDecisionsNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        config,
        ApplyTableDecisionsInput(items=changed, decisions=saved),
    )
    assert output.resolved.rows[0]["decision_status"] == "stale"
    assert output.decisions.rows == []


@pytest.mark.parametrize(
    ("change", "expected_status", "longitude"),
    [
        ("none", "approved", 30.25),
        ("order", "approved", 30.25),
        ("longitude", "stale", 32.75),
        ("label", "stale", 30.25),
        ("ocr", "stale", 30.25),
        ("manual pin", "manual_pin", 30.4),
    ],
)
async def test_review_survives_only_unchanged_evidence_or_an_independent_pin(
    change: str, expected_status: str, longitude: float
) -> None:
    first = await _match("none")
    original = first.matched.rows[0]
    config = ApplyTableDecisionsConfig(
        key_column="reference_id",
        lon_column="longitude",
        lat_column="latitude",
        ignored_item_columns=["match_id"],
        ignored_candidate_columns=["match_id"],
    )
    evidence = ReviewEvidence(config, first.matched, first.alternatives)
    manual = change == "manual pin"
    saved = _table(
        [
            {
                "record_key": original["reference_id"],
                "decision_status": "manual_pin" if manual else "approved",
                "decision_lon": 30.4 if manual else None,
                "decision_lat": 54.0 if manual else None,
                "based_on_hash": evidence.snapshot("a"),
                "decision_note": "Checked against sheet 336",
            }
        ]
    )
    before = saved.model_dump()
    fresh = await _match(change)
    result = await ApplyTableDecisionsNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        config,
        ApplyTableDecisionsInput(
            items=fresh.matched, candidates=fresh.alternatives, decisions=saved
        ),
    )
    rows = {
        r["seat_name"]: r
        for r in result.resolved.rows
        if isinstance(r["seat_name"], str)
    }
    row = rows["Маслаки"]
    assert row["decision_status"] == expected_status
    assert row["longitude"] == longitude
    assert row["latitude"] == (54.0 if manual else 54.1)
    assert rows["Корма"]["decision_status"] == "pending"
    assert row["reference_id"] == original["reference_id"] == "a"
    assert row["decision_note"] == "Checked against sheet 336"
    if change == "ocr":
        assert row["ocr_name"] == "Маслакии"
    assert result.decisions.rows == (
        [row] if expected_status in {"approved", "manual_pin"} else []
    )
    assert saved.model_dump() == before
