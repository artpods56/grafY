from uuid import uuid4

import pytest
from grafy_api.bootstrap.families import build_application_registry
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.table import Table, TableColumn, TableValueType
from grafy_core.nodes.context import NodeExecutionContext, UserFacingNodeError
from grafy_plugin_map_toponyms.places.match_places import (
    MatchPlacesConfig,
    MatchPlacesInput,
    MatchPlacesNode,
    score_place_name,
)


@pytest.mark.parametrize(
    ("reference", "candidate", "min_expected"),
    [
        ("м. Кричевъ", "CUECmEKO KPUE8", 0.78),
        ("м. Пропойскъ", "mестесноропойси", 0.72),
        ("м. Рясна", "pяcHa", 0.95),
        ("с. Рассохи", "paccox", 0.85),
        ("м. Родня", "СЕродня", 0.95),
        ("г. Чауссы", "ЧАУСЬ", 0.80),
        ("м. Дубровна", "ПiДуоровн", 0.75),
    ],
)
def test_score_place_name_handles_homoglyphs_and_prefixes(
    reference: str, candidate: str, min_expected: float
) -> None:
    assert score_place_name(reference, candidate) >= min_expected


async def test_match_places_joins_geometry_and_prefers_expected_scope() -> None:
    reference = Table(
        columns=[
            TableColumn(id="seat_name", title="Seat", value_type=TableValueType.TEXT),
            TableColumn(
                id="expected_sheets",
                title="Expected sheets",
                value_type=TableValueType.TEXT,
            ),
        ],
        rows=[
            {"seat_name": "Корма", "expected_sheets": "336.tif,27.tif"},
            {"seat_name": "Кричевъ", "expected_sheets": "176.tif,432.tif"},
            {"seat_name": "Несуществующее", "expected_sheets": "245.tif"},
        ],
    )
    candidates = Table(
        columns=[
            TableColumn(id="name", title="OCR Name", value_type=TableValueType.TEXT),
            TableColumn(
                id="source_tiff", title="Source TIFF", value_type=TableValueType.TEXT
            ),
            TableColumn(
                id="geometry_wkt", title="Geometry", value_type=TableValueType.TEXT
            ),
        ],
        rows=[
            {
                "name": "Корма",
                "source_tiff": "16.tif",
                "geometry_wkt": "POINT (30.5 54.8)",
            },
            {
                "name": "Корма",
                "source_tiff": "336.tif",
                "geometry_wkt": "POINT (30.8 53.1)",
            },
            {
                "name": "CUECmEKO KPUE8",
                "source_tiff": "176.tif",
                "geometry_wkt": "POINT (31.7 53.7)",
            },
        ],
    )
    result = await MatchPlacesNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        MatchPlacesConfig(
            reference_column="seat_name",
            candidate_column="name",
            reference_scope_column="expected_sheets",
            candidate_scope_column="source_tiff",
        ),
        MatchPlacesInput(reference=reference, candidates=candidates),
    )

    rows = result.matched.rows
    assert len(rows) == 3
    assert rows[0]["match_id"] == 1
    assert rows[0]["match_status"] == "matched"
    assert rows[0]["ocr_source_tiff"] == "336.tif"
    assert rows[0]["in_expected_scope"] is True
    assert rows[0]["match_margin"] == 0.1
    assert rows[0]["rank_score"] == 1.1
    assert result.alternatives.rows[1]["ocr_source_tiff"] == "16.tif"
    assert result.alternatives.rows[1]["match_score"] == 1
    assert rows[0]["geometry_wkt"] == "POINT (30.8 53.1)"

    assert rows[1]["match_id"] == 2
    assert rows[1]["match_status"] == "matched"
    assert rows[1]["ocr_name"] == "CUECmEKO KPUE8"
    assert rows[1]["geometry_wkt"] == "POINT (31.7 53.7)"

    assert rows[2]["match_id"] == 3
    assert rows[2]["match_status"] == "unmatched"
    assert rows[2]["geometry_wkt"] is None


async def test_match_places_rejects_missing_columns() -> None:
    empty = Table(columns=[TableColumn(id="other", title="Other")], rows=[])
    with pytest.raises(UserFacingNodeError, match="Reference column"):
        await MatchPlacesNode().run(
            NodeExecutionContext(workspace_id=uuid4()),
            MatchPlacesConfig(),
            MatchPlacesInput(reference=empty, candidates=empty),
        )


async def test_match_places_sorts_by_score_hoists_key_columns_and_passes_point_wkt() -> (
    None
):
    reference = Table(
        columns=[
            TableColumn(
                id="col_1", title="gubernia_no", value_type=TableValueType.INTEGER
            ),
            TableColumn(id="col_2", title="seat_name", value_type=TableValueType.TEXT),
        ],
        rows=[
            {"col_1": 1, "col_2": "Несуществующее"},
            {"col_1": 2, "col_2": "м. Корма"},
            {"col_1": 3, "col_2": "м. Кричевъ"},
        ],
    )
    candidates = Table(
        columns=[
            TableColumn(
                id="col_1", title="source_tiff", value_type=TableValueType.TEXT
            ),
            TableColumn(id="col_2", title="name", value_type=TableValueType.TEXT),
            TableColumn(id="col_3", title="point_wkt", value_type=TableValueType.TEXT),
        ],
        rows=[
            {
                "col_1": "176.tif",
                "col_2": "CUECmEKO KPUE8",
                "col_3": "POINT (31.7 53.7)",
            },
            {"col_1": "336.tif", "col_2": "Корма", "col_3": "POINT (30.8 53.1)"},
        ],
    )
    result = await MatchPlacesNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        MatchPlacesConfig(
            reference_column="seat_name",
            candidate_column="name",
            candidate_scope_column="source_tiff",
            sort_by="score_desc",
        ),
        MatchPlacesInput(reference=reference, candidates=candidates),
    )

    col_ids = [col.id for col in result.matched.columns]
    assert col_ids[:6] == [
        "match_id",
        "match_status",
        "match_score",
        "seat_name",
        "ocr_name",
        "ocr_source_tiff",
    ]
    assert "point_wkt" in col_ids

    rows = result.matched.rows
    assert [row["match_id"] for row in rows] == [1, 2, 3]
    assert [row["seat_name"] for row in rows] == [
        "м. Корма",
        "м. Кричевъ",
        "Несуществующее",
    ]
    assert [row["match_status"] for row in rows] == ["matched", "matched", "unmatched"]
    assert rows[0]["point_wkt"] == "POINT (30.8 53.1)"
    assert rows[2]["point_wkt"] is None


async def test_ranked_alternatives_keep_ties_and_identify_shared_suggestions() -> None:
    reference = Table(
        columns=[TableColumn(id="seat_name", title="Seat")],
        rows=[{"seat_name": "Городище"}, {"seat_name": "Городище"}],
    )
    candidates = Table(
        columns=[
            TableColumn(id="name", title="Name"),
            TableColumn(id="sheet", title="Sheet"),
        ],
        rows=[
            {"name": "Городище", "sheet": "A"},
            {"name": "Городище", "sheet": "B"},
            {"name": "Корма", "sheet": "C"},
        ],
    )
    context = NodeExecutionContext(workspace_id=uuid4())
    result = await MatchPlacesNode().run(
        context,
        MatchPlacesConfig(candidate_limit=1),
        MatchPlacesInput(reference=reference, candidates=candidates),
    )
    rows = result.alternatives.rows
    assert [row["candidate_rank"] for row in rows] == [1, 2, 1, 2]
    assert [row["shared_match_count"] for row in rows] == [2, 0, 2, 0]
    assert all(row["match_margin"] == 0 for row in rows)
    assert rows[0]["reference_id"] != rows[2]["reference_id"]
    assert rows[0]["candidate_id"] == rows[2]["candidate_id"]
    assert rows[0]["candidate_id"] != rows[1]["candidate_id"]
    assert result.matched.rows == [rows[0], rows[2]]
    ref, cand = context.output_lineage["alternatives"].mappings
    assert isinstance(ref, PortExplicitLineage)
    assert isinstance(cand, PortExplicitLineage)
    assert ref.pairs == ((0, 0), (1, 0), (2, 1), (3, 1))
    assert cand.pairs == ((0, 0), (1, 1), (2, 0), (3, 1))


async def test_review_can_pick_below_threshold_after_reordering_inputs() -> None:
    reference = Table(
        columns=[TableColumn(id="seat_name", title="Seat")],
        rows=[{"seat_name": "Городище"}, {"seat_name": "Корма"}],
    )
    candidates = Table(
        columns=[
            TableColumn(id="name", title="Name"),
            TableColumn(id="geometry_wkt", title="Geometry"),
        ],
        rows=[
            {"name": "Городища", "geometry_wkt": "POINT (30 55)"},
            {"name": "Корма", "geometry_wkt": "POINT (31 56)"},
        ],
    )
    config = MatchPlacesConfig(min_score=1, strong_score=1, candidate_limit=1)
    ctx = NodeExecutionContext(workspace_id=uuid4())
    result = await MatchPlacesNode().run(
        ctx, config, MatchPlacesInput(reference=reference, candidates=candidates)
    )
    assert result.matched.rows[0]["geometry_wkt"] is None
    alt = result.alternatives.rows[0]
    assert alt["match_status"] == "unmatched"
    assert alt["ocr_name"] == "Городища"
    rerun = await MatchPlacesNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        config,
        MatchPlacesInput(
            reference=Table(columns=reference.columns, rows=reference.rows[::-1]),
            candidates=Table(columns=candidates.columns, rows=candidates.rows[::-1]),
        ),
    )
    registry = build_application_registry()
    apply_decisions = registry.node_registration("table.apply_decisions", 1).node_class
    review = apply_decisions.config_contract.model(
        key_column="reference_id",
        ignored_item_columns=["match_id"],
        ignored_candidate_columns=["match_id"],
    )
    decisions = Table(
        columns=[
            TableColumn(id=key, title=key)
            for key in (
                "record_key",
                "picked_candidate",
                "picked_candidate_source",
                "decision_status",
                "based_on_hash",
            )
        ],
        rows=[
            {
                "record_key": alt["reference_id"],
                "picked_candidate": alt["candidate_id"],
                "picked_candidate_source": "related",
                # Saved Review snapshot for the original item and its related candidate.
                "based_on_hash": "f95312e9492587ccb461e48491de1be0f0914b094d1a98d18a6c7af1d70dd0bb",
                "decision_status": "picked",
            }
        ],
    )

    reviewed = await apply_decisions().run(
        ctx,
        review,
        apply_decisions.input_contract.model(
            items=rerun.matched, candidates=rerun.alternatives, decisions=decisions
        ),
    )

    assert reviewed.resolved.rows[0]["decision_status"] == "pending"
    assert reviewed.decisions.rows == [reviewed.resolved.rows[1]]
    assert reviewed.decisions.rows[0]["geometry_wkt"] == "POINT (30 55)"
    assert reviewed.decisions.rows[0]["ocr_name"] == "Городища"
    assert reviewed.decisions.rows[0]["match_id"] == 2
    for port, index in [("resolved", 1), ("decisions", 0)]:
        mapping = ctx.output_lineage[port].mappings[-1]
        assert isinstance(mapping, PortExplicitLineage)
        assert mapping.input_port == "candidates"
        assert mapping.pairs == ((index, 1),)


async def test_hidden_unmatched_record_still_has_inspectable_candidates() -> None:
    result = await MatchPlacesNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        MatchPlacesConfig(include_unmatched=False, min_score=1, strong_score=1),
        MatchPlacesInput(
            reference=Table(
                columns=[TableColumn(id="seat_name", title="Seat")],
                rows=[{"seat_name": "Городище"}, {"seat_name": "ab"}],
            ),
            candidates=Table(
                columns=[TableColumn(id="name", title="Name")],
                rows=[{"name": "Городища"}],
            ),
        ),
    )
    assert result.matched.rows == []
    assert len(result.alternatives.rows) == 1
    row = result.alternatives.rows[0]
    assert row["seat_name"] == "Городище"
    assert row["match_id"] is None
    assert row["match_margin"] is None
    assert row["shared_match_count"] == 0
