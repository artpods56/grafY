from grafy_core.contracts.table import Table, TableColumn
from grafy_workbench.table.decisions import ApplyTableDecisionsConfig, ReviewEvidence

from grafy_api.features.reviews.contracts import ReviewDecisionRecord
from grafy_api.features.reviews.table_page import effective_review_row


def test_related_pick_and_explicit_clear_replace_source_cells_for_rendering() -> None:
    columns = [
        TableColumn(id="id", title="ID"),
        TableColumn(id="place", title="Place"),
        TableColumn(id="county", title="County"),
    ]
    items = Table(columns=columns, rows=[{"id": "a", "place": "Old", "county": "X"}])
    candidates = Table(
        columns=[*columns, TableColumn(id="candidate_id", title="Candidate")],
        rows=[{"id": "a", "candidate_id": "c", "place": "New", "county": "Y"}],
    )
    evidence = ReviewEvidence(
        ApplyTableDecisionsConfig(key_column="id"), items, candidates
    )
    decision = ReviewDecisionRecord(
        record_key="a",
        picked_candidate="c",
        picked_candidate_source="related",
        decision_status="picked",
        based_on_hash="a" * 64,
        field_overrides={"county": None},
    )

    index, cells = effective_review_row(evidence, "a", decision)

    assert index == 0
    assert cells == {"id": "a", "place": "New", "county": None}
    assert items.rows[0] == {"id": "a", "place": "Old", "county": "X"}
