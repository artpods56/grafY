from typing import Literal
from uuid import uuid4

import math

import pytest
from pydantic import ValidationError

from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.table import Table, TableColumn, TableValueType
from grafy_core.nodes.context import NodeExecutionContext, UserFacingNodeError
from grafy_workbench.table.aggregate_rows import (
    AggregateTableConfig,
    AggregateTableInput,
    AggregateTableNode,
    TableAggregationSpec,
)


def _context() -> NodeExecutionContext:
    return NodeExecutionContext(workspace_id=uuid4())


def _table(
    columns: list[tuple[str, TableValueType]],
    rows: list[dict[str, object]],
) -> Table:
    return Table(
        columns=[TableColumn(id=cid, title=cid, value_type=vt) for cid, vt in columns],
        rows=rows,  # type: ignore[arg-type]
    )


def _sales_table() -> Table:
    return _table(
        [
            ("region", TableValueType.TEXT),
            ("product", TableValueType.TEXT),
            ("amount", TableValueType.NUMBER),
            ("quantity", TableValueType.INTEGER),
        ],
        [
            {"region": "North", "product": "A", "amount": 100.0, "quantity": 2},
            {"region": "North", "product": "B", "amount": 200.0, "quantity": 3},
            {"region": "South", "product": "A", "amount": 150.0, "quantity": 1},
            {"region": "South", "product": "B", "amount": None, "quantity": 5},
            {"region": "North", "product": "A", "amount": 50.0, "quantity": 1},
        ],
    )


# --- Config parse-time validation ---


def test_aggregate_rejects_duplicate_group_by() -> None:
    with pytest.raises(ValidationError, match="distinct"):
        AggregateTableConfig(
            group_by=["region", "region"],
            aggregations=[TableAggregationSpec(operation="count", output_column="n")],
        )


def test_aggregate_rejects_duplicate_agg_output_columns() -> None:
    with pytest.raises(ValidationError, match="unique"):
        AggregateTableConfig(
            aggregations=[
                TableAggregationSpec(operation="count", output_column="n"),
                TableAggregationSpec(operation="count", output_column="n"),
            ],
        )


def test_aggregate_rejects_missing_column_for_non_count() -> None:
    with pytest.raises(ValidationError, match="requires a source column"):
        TableAggregationSpec(operation="sum", output_column="total")


def test_aggregate_accepts_missing_column_for_count() -> None:
    spec = TableAggregationSpec(operation="count", output_column="n")
    assert spec.column is None


def test_aggregate_rejects_invalid_sort_by() -> None:
    with pytest.raises(ValidationError, match="not one of the output columns"):
        AggregateTableConfig(
            aggregations=[TableAggregationSpec(operation="count", output_column="n")],
            sort_by="nonexistent",
        )


def test_aggregate_rejects_empty_aggregations() -> None:
    with pytest.raises(ValidationError):
        AggregateTableConfig(aggregations=[])


# --- Whole-table aggregation (no group_by) ---


async def test_aggregate_whole_table_count() -> None:
    config = AggregateTableConfig(
        aggregations=[TableAggregationSpec(operation="count", output_column="n")]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=_sales_table())
    )

    assert len(result.table.rows) == 1
    assert result.table.rows[0]["n"] == 5
    assert result.table.columns[0].value_type == TableValueType.INTEGER


async def test_aggregate_whole_table_sum() -> None:
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(
                operation="sum", column="amount", output_column="total"
            )
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=_sales_table())
    )

    assert len(result.table.rows) == 1
    assert result.table.rows[0]["total"] == 500.0


async def test_aggregate_whole_table_sum_preserves_int() -> None:
    table = _table(
        [("val", TableValueType.INTEGER)],
        [{"val": 1}, {"val": 2}, {"val": 3}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="sum", column="val", output_column="total")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows[0]["total"] == 6
    assert isinstance(result.table.rows[0]["total"], int)
    assert result.table.columns[0].value_type == TableValueType.INTEGER


async def test_aggregate_whole_table_mean() -> None:
    table = _table(
        [("val", TableValueType.NUMBER)],
        [{"val": 10.0}, {"val": 20.0}, {"val": 30.0}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="mean", column="val", output_column="avg")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows[0]["avg"] == 20.0
    assert result.table.columns[0].value_type == TableValueType.NUMBER


async def test_aggregate_sum_ignores_none_and_non_numeric() -> None:
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": 10}, {"val": None}, {"val": "abc"}, {"val": 5}, {"val": True}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="sum", column="val", output_column="total")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    # Only 10 and 5 are numeric; None, "abc", and True are ignored
    assert result.table.rows[0]["total"] == 15


async def test_aggregate_sum_parses_numeric_strings() -> None:
    table = _table(
        [("val", TableValueType.TEXT)],
        [{"val": "10.5"}, {"val": "3"}, {"val": "abc"}, {"val": ""}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="sum", column="val", output_column="total")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows[0]["total"] == 13.5


async def test_aggregate_sum_returns_none_when_no_numeric_values() -> None:
    table = _table(
        [("val", TableValueType.TEXT)],
        [{"val": "abc"}, {"val": None}, {"val": ""}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="sum", column="val", output_column="total")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows[0]["total"] is None


# --- count_non_empty / distinct_count ---


async def test_aggregate_count_non_empty() -> None:
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(
                operation="count_non_empty",
                column="amount",
                output_column="non_empty",
            )
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=_sales_table())
    )

    # 4 non-empty amounts (one is None)
    assert result.table.rows[0]["non_empty"] == 4


async def test_aggregate_distinct_count() -> None:
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(
                operation="distinct_count",
                column="product",
                output_column="distinct_products",
            )
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=_sales_table())
    )

    assert result.table.rows[0]["distinct_products"] == 2  # A and B


async def test_aggregate_distinct_count_distinguishes_boolean_number_and_text() -> None:
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": True}, {"val": 1}, {"val": "1"}, {"val": True}, {"val": None}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(
                operation="distinct_count", column="val", output_column="distinct"
            )
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows[0]["distinct"] == 3


@pytest.mark.parametrize(("strict_text", "expected"), [(False, 1), (True, 3)])
async def test_distinct_count_preserves_text_keys_in_strict_mode(
    strict_text: bool, expected: int
) -> None:
    table = _table(
        [("k", TableValueType.MIXED)],
        [{"k": k} for k in ("001", "1", 1, 1.0, "001", " ", None)],
    )
    config = AggregateTableConfig(
        strict_text=strict_text,
        aggregations=[
            TableAggregationSpec(
                operation="distinct_count", column="k", output_column="n"
            )
        ],
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows == [{"n": expected}]


async def test_strict_text_keeps_numeric_aggregations_numeric() -> None:
    table = _table(
        [("v", TableValueType.MIXED)],
        [{"v": "002"}, {"v": "10"}, {"v": 3}],
    )
    config = AggregateTableConfig(
        strict_text=True,
        aggregations=[
            TableAggregationSpec(operation="sum", column="v", output_column="sum"),
            TableAggregationSpec(operation="mean", column="v", output_column="mean"),
            TableAggregationSpec(operation="min", column="v", output_column="min"),
            TableAggregationSpec(operation="max", column="v", output_column="max"),
        ],
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows == [{"sum": 15, "mean": 5, "min": 2, "max": 10}]


# --- min / max / first ---


async def test_aggregate_min_max_numeric() -> None:
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(
                operation="min", column="amount", output_column="min_amt"
            ),
            TableAggregationSpec(
                operation="max", column="amount", output_column="max_amt"
            ),
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=_sales_table())
    )

    assert result.table.rows[0]["min_amt"] == 50.0
    assert result.table.rows[0]["max_amt"] == 200.0


async def test_aggregate_min_max_mixed_types_no_type_error() -> None:
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": 5}, {"val": "abc"}, {"val": 3.0}, {"val": None}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="min", column="val", output_column="mn"),
            TableAggregationSpec(operation="max", column="val", output_column="mx"),
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    # Mixed types compare as strings: "3.0" < "5" < "abc"
    assert result.table.rows[0]["mn"] == 3.0
    assert result.table.rows[0]["mx"] == "abc"


async def test_aggregate_min_max_all_strings() -> None:
    table = _table(
        [("val", TableValueType.TEXT)],
        [{"val": "banana"}, {"val": "apple"}, {"val": "cherry"}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="min", column="val", output_column="mn"),
            TableAggregationSpec(operation="max", column="val", output_column="mx"),
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows[0]["mn"] == "apple"
    assert result.table.rows[0]["mx"] == "cherry"


async def test_aggregate_first_returns_first_non_empty() -> None:
    table = _table(
        [("val", TableValueType.TEXT)],
        [{"val": None}, {"val": ""}, {"val": "first"}, {"val": "second"}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(
                operation="first", column="val", output_column="first_val"
            )
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows[0]["first_val"] == "first"


async def test_aggregate_first_returns_none_when_all_empty() -> None:
    table = _table(
        [("val", TableValueType.TEXT)],
        [{"val": None}, {"val": ""}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(
                operation="first", column="val", output_column="first_val"
            )
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows[0]["first_val"] is None


# --- Grouped aggregation ---


@pytest.mark.parametrize(
    ("group_by", "sort_by", "expected"),
    [
        ("Area", "region", ["A", "B"]),
        ("region", "Area", ["A", "B"]),
        ("Area", "Area", ["A", "B"]),
        ("Area", "Revenue", ["B", "A"]),
    ],
)
async def test_aggregate_resolves_group_keys_and_sorts_by_output_ids_or_titles(
    group_by: str, sort_by: str, expected: list[str]
) -> None:
    table = Table(
        columns=[
            TableColumn(id="region", title="Area", identity_hint="natural_key"),
            TableColumn(id="amount", title="Sale"),
        ],
        rows=[
            {"region": "B", "amount": 1},
            {"region": "A", "amount": 7},
            {"region": "B", "amount": 2},
        ],
    )
    config = AggregateTableConfig(
        group_by=[group_by],
        aggregations=[
            TableAggregationSpec(
                operation="sum",
                column="Sale",
                output_column="total",
                output_title="Revenue",
            )
        ],
        sort_by=sort_by,
    )
    original_config = config.model_dump()

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert [row["region"] for row in result.table.rows] == expected
    assert {row["region"]: row["total"] for row in result.table.rows} == {
        "A": 7,
        "B": 3,
    }
    assert result.table.columns[0] == table.columns[0]
    assert config.model_dump() == original_config


@pytest.mark.parametrize("group_by", ["region", "n"])
async def test_aggregate_sort_prefers_an_output_id_over_a_group_title(
    group_by: str,
) -> None:
    table = Table(
        columns=[TableColumn(id="region", title="n")],
        rows=[{"region": "A"}, {"region": "B"}, {"region": "A"}],
    )
    config = AggregateTableConfig(
        group_by=[group_by],
        aggregations=[TableAggregationSpec(operation="count", output_column="n")],
        sort_by="n",
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows == [{"region": "B", "n": 1}, {"region": "A", "n": 2}]


@pytest.mark.parametrize(
    ("group_by", "output_id", "error"),
    [
        (["region", "Area"], "n", "Group-by columns must be distinct"),
        (["region"], "region", "Output column.*region.*group-by"),
        (["Area"], "region", "Output column.*region.*group-by"),
    ],
)
async def test_aggregate_rejects_collisions_after_resolving_group_titles(
    group_by: list[str], output_id: str, error: str
) -> None:
    table = Table(columns=[TableColumn(id="region", title="Area")], rows=[])
    config = AggregateTableConfig(
        group_by=group_by,
        aggregations=[TableAggregationSpec(operation="count", output_column=output_id)],
    )

    with pytest.raises(UserFacingNodeError, match=error):
        await AggregateTableNode().run(
            _context(), config, AggregateTableInput(table=table)
        )


@pytest.mark.parametrize(
    ("sort_by", "error"),
    [("Area", "ambiguous"), ("Sale", "Missing columns")],
)
async def test_aggregate_validates_sort_against_the_output_even_without_rows(
    sort_by: str, error: str
) -> None:
    table = Table(
        columns=[
            TableColumn(id="region", title="Area"),
            TableColumn(id="amount", title="Sale"),
        ],
        rows=[],
    )
    config = AggregateTableConfig(
        group_by=["region"],
        aggregations=[
            TableAggregationSpec(
                operation="count", output_column="n", output_title="Area"
            )
        ],
        sort_by=sort_by,
    )

    with pytest.raises(UserFacingNodeError, match=error):
        await AggregateTableNode().run(
            _context(), config, AggregateTableInput(table=table)
        )


async def test_aggregate_group_by_single_column() -> None:
    config = AggregateTableConfig(
        group_by=["region"],
        aggregations=[
            TableAggregationSpec(operation="count", output_column="n"),
            TableAggregationSpec(
                operation="sum", column="amount", output_column="total"
            ),
        ],
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=_sales_table())
    )

    assert len(result.table.rows) == 2
    # First-seen order: North, South
    assert result.table.rows[0]["region"] == "North"
    assert result.table.rows[0]["n"] == 3
    assert result.table.rows[0]["total"] == 350.0
    assert result.table.rows[1]["region"] == "South"
    assert result.table.rows[1]["n"] == 2
    assert result.table.rows[1]["total"] == 150.0


async def test_aggregate_group_by_multiple_columns() -> None:
    config = AggregateTableConfig(
        group_by=["region", "product"],
        aggregations=[TableAggregationSpec(operation="count", output_column="n")],
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=_sales_table())
    )

    assert len(result.table.rows) == 4
    combos = [(r["region"], r["product"]) for r in result.table.rows]
    assert combos == [
        ("North", "A"),
        ("North", "B"),
        ("South", "A"),
        ("South", "B"),
    ]


async def test_aggregate_group_by_preserves_first_seen_order() -> None:
    table = _table(
        [("cat", TableValueType.TEXT), ("val", TableValueType.INTEGER)],
        [
            {"cat": "B", "val": 1},
            {"cat": "A", "val": 2},
            {"cat": "B", "val": 3},
            {"cat": "C", "val": 4},
        ],
    )
    config = AggregateTableConfig(
        group_by=["cat"],
        aggregations=[TableAggregationSpec(operation="count", output_column="n")],
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    cats = [r["cat"] for r in result.table.rows]
    assert cats == ["B", "A", "C"]


# --- Empty input handling ---


async def test_aggregate_empty_input_no_group_by_produces_one_row() -> None:
    table = _table([("val", TableValueType.NUMBER)], [])
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="count", output_column="n"),
            TableAggregationSpec(
                operation="count_non_empty", column="val", output_column="ne"
            ),
            TableAggregationSpec(
                operation="distinct_count", column="val", output_column="dc"
            ),
            TableAggregationSpec(operation="sum", column="val", output_column="total"),
            TableAggregationSpec(operation="mean", column="val", output_column="avg"),
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert len(result.table.rows) == 1
    row = result.table.rows[0]
    assert row["n"] == 0
    assert row["ne"] == 0
    assert row["dc"] == 0
    assert row["total"] is None
    assert row["avg"] is None


async def test_aggregate_empty_input_with_group_by_produces_zero_rows() -> None:
    table = _table(
        [("cat", TableValueType.TEXT), ("val", TableValueType.NUMBER)],
        [],
    )
    config = AggregateTableConfig(
        group_by=["cat"],
        aggregations=[TableAggregationSpec(operation="count", output_column="n")],
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert len(result.table.rows) == 0
    # Schema is still declared
    assert [c.id for c in result.table.columns] == ["cat", "n"]


# --- sort_by ---


async def test_aggregate_sort_by_ascending() -> None:
    config = AggregateTableConfig(
        group_by=["region"],
        aggregations=[
            TableAggregationSpec(
                operation="sum", column="amount", output_column="total"
            )
        ],
        sort_by="total",
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=_sales_table())
    )

    totals = [r["total"] for r in result.table.rows]
    assert totals == [150.0, 350.0]


async def test_aggregate_sort_by_descending() -> None:
    config = AggregateTableConfig(
        group_by=["region"],
        aggregations=[
            TableAggregationSpec(
                operation="sum", column="amount", output_column="total"
            )
        ],
        sort_by="total",
        sort_descending=True,
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=_sales_table())
    )

    totals = [r["total"] for r in result.table.rows]
    assert totals == [350.0, 150.0]


async def test_aggregate_sort_by_places_none_last() -> None:
    table = _table(
        [("cat", TableValueType.TEXT), ("val", TableValueType.NUMBER)],
        [
            {"cat": "A", "val": 10.0},
            {"cat": "B", "val": None},
            {"cat": "C", "val": 5.0},
        ],
    )
    config = AggregateTableConfig(
        group_by=["cat"],
        aggregations=[
            TableAggregationSpec(operation="sum", column="val", output_column="total")
        ],
        sort_by="total",
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    cats = [r["cat"] for r in result.table.rows]
    # C (5.0), A (10.0), B (None last)
    assert cats == ["C", "A", "B"]


async def test_aggregate_sort_descending_still_places_none_last() -> None:
    table = _table(
        [("cat", TableValueType.TEXT), ("val", TableValueType.NUMBER)],
        [
            {"cat": "A", "val": 10.0},
            {"cat": "B", "val": None},
            {"cat": "C", "val": 5.0},
        ],
    )
    config = AggregateTableConfig(
        group_by=["cat"],
        aggregations=[
            TableAggregationSpec(operation="sum", column="val", output_column="total")
        ],
        sort_by="total",
        sort_descending=True,
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    cats = [r["cat"] for r in result.table.rows]
    # A (10.0), C (5.0), B (None last even in descending)
    assert cats == ["A", "C", "B"]


# --- output_title ---


async def test_aggregate_output_title_overrides_column_title() -> None:
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(
                operation="count",
                output_column="n",
                output_title="Row Count",
            )
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=_sales_table())
    )

    assert result.table.columns[0].title == "Row Count"


async def test_aggregate_default_title_uses_output_column_id() -> None:
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="count", output_column="row_count")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=_sales_table())
    )

    assert result.table.columns[0].title == "row_count"


# --- missing column error ---


async def test_aggregate_missing_column_raises() -> None:
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(
                operation="sum", column="nonexistent", output_column="total"
            )
        ]
    )

    with pytest.raises(UserFacingNodeError, match="Missing columns"):
        await AggregateTableNode().run(
            _context(), config, AggregateTableInput(table=_sales_table())
        )


async def test_aggregate_missing_group_by_column_raises() -> None:
    config = AggregateTableConfig(
        group_by=["nonexistent"],
        aggregations=[TableAggregationSpec(operation="count", output_column="n")],
    )

    with pytest.raises(UserFacingNodeError, match="Missing columns"):
        await AggregateTableNode().run(
            _context(), config, AggregateTableInput(table=_sales_table())
        )


# --- lineage ---


async def test_aggregate_records_lineage_for_all_source_rows() -> None:
    config = AggregateTableConfig(
        group_by=["region"],
        aggregations=[TableAggregationSpec(operation="count", output_column="n")],
    )
    context = _context()

    await AggregateTableNode().run(
        context, config, AggregateTableInput(table=_sales_table())
    )

    assert "table" in context.output_lineage
    registration = context.output_lineage["table"]
    assert registration.output_kind == "row"
    mapping = registration.mappings[0]
    assert isinstance(mapping, PortExplicitLineage)
    assert mapping.input_port == "table"
    assert mapping.item_kind == "row"
    # 5 input rows, each mapped to its group's output row
    assert len(mapping.pairs) == 5


async def test_aggregate_whole_table_lineage_maps_all_rows_to_one() -> None:
    config = AggregateTableConfig(
        aggregations=[TableAggregationSpec(operation="count", output_column="n")]
    )
    context = _context()

    await AggregateTableNode().run(
        context, config, AggregateTableInput(table=_sales_table())
    )

    registration = context.output_lineage["table"]
    mapping = registration.mappings[0]
    assert isinstance(mapping, PortExplicitLineage)
    # All 5 input rows map to output row 0
    assert all(out == 0 for out, _src in mapping.pairs)
    assert len(mapping.pairs) == 5


# --- group key type distinction ---


@pytest.mark.parametrize(
    ("strict_text", "expected"),
    [
        (False, [{"k": "001", "n": 5}]),
        (True, [{"k": "001", "n": 2}, {"k": "1", "n": 1}, {"k": 1, "n": 2}]),
    ],
)
async def test_group_by_preserves_text_keys_in_strict_mode(
    strict_text: bool, expected: list[dict[str, str | int]]
) -> None:
    table = _table(
        [("k", TableValueType.MIXED)],
        [{"k": k} for k in ("001", "1", 1, 1.0, "001")],
    )
    config = AggregateTableConfig(
        strict_text=strict_text,
        group_by=["k"],
        aggregations=[TableAggregationSpec(operation="count", output_column="n")],
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows == expected


async def test_aggregate_group_by_distinguishes_bool_from_int() -> None:
    table = _table(
        [("k", TableValueType.MIXED), ("v", TableValueType.INTEGER)],
        [
            {"k": True, "v": 1},
            {"k": 1, "v": 2},
            {"k": True, "v": 3},
        ],
    )
    config = AggregateTableConfig(
        group_by=["k"],
        aggregations=[TableAggregationSpec(operation="count", output_column="n")],
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    # True and 1 are separate groups
    assert len(result.table.rows) == 2


async def test_aggregate_group_by_none_forms_own_group() -> None:
    table = _table(
        [("k", TableValueType.TEXT), ("v", TableValueType.INTEGER)],
        [
            {"k": None, "v": 1},
            {"k": "a", "v": 2},
            {"k": None, "v": 3},
        ],
    )
    config = AggregateTableConfig(
        group_by=["k"],
        aggregations=[TableAggregationSpec(operation="count", output_column="n")],
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert len(result.table.rows) == 2
    none_group = [r for r in result.table.rows if r["k"] is None]
    assert len(none_group) == 1
    assert none_group[0]["n"] == 2


# --- Regression tests for adversarial review blockers ---


async def test_aggregate_large_int_sum_no_overflow() -> None:
    """Blocker #1: sum of 10**400 values must NEVER raise OverflowError."""
    huge = 10**400
    table = _table(
        [("val", TableValueType.INTEGER)],
        [{"val": huge}, {"val": huge}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="sum", column="val", output_column="total")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    # All-int sum returns exact int (arbitrary precision)
    assert result.table.rows[0]["total"] == 2 * huge
    assert isinstance(result.table.rows[0]["total"], int)


async def test_aggregate_2_53_group_by_distinct() -> None:
    """Blocker #1: 2**53 and 2**53 + 1 must NEVER group together."""
    base = 2**53
    table = _table(
        [("k", TableValueType.INTEGER), ("v", TableValueType.INTEGER)],
        [{"k": base, "v": 1}, {"k": base + 1, "v": 2}],
    )
    config = AggregateTableConfig(
        group_by=["k"],
        aggregations=[TableAggregationSpec(operation="count", output_column="n")],
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert len(result.table.rows) == 2


async def test_aggregate_2_53_distinct_count_distinct() -> None:
    """Blocker #1: 2**53 and 2**53 + 1 count as 2 distinct values."""
    base = 2**53
    table = _table(
        [("val", TableValueType.INTEGER)],
        [{"val": base}, {"val": base + 1}, {"val": base}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(
                operation="distinct_count", column="val", output_column="dc"
            )
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows[0]["dc"] == 2


async def test_aggregate_sum_1e308_no_inf() -> None:
    """Blocker #2: [1e308, 1e308] sum must NOT produce inf."""
    table = _table(
        [("val", TableValueType.NUMBER)],
        [{"val": 1e308}, {"val": 1e308}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="sum", column="val", output_column="total")
        ]
    )

    # 1e308 + 1e308 = 2e308 which exceeds float max -> must raise, not emit inf
    with pytest.raises(UserFacingNodeError, match="too large|not finite"):
        await AggregateTableNode().run(
            _context(), config, AggregateTableInput(table=table)
        )


async def test_aggregate_mean_1e308_no_inf() -> None:
    """Blocker #2: mean of [1e308, 1e308] must NOT produce inf."""
    table = _table(
        [("val", TableValueType.NUMBER)],
        [{"val": 1e308}, {"val": 1e308}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="mean", column="val", output_column="avg")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    # mean of [1e308, 1e308] = 1e308 (finite)
    avg = result.table.rows[0]["avg"]
    assert isinstance(avg, float)
    assert math.isfinite(avg)
    assert avg == 1e308


async def test_aggregate_mean_large_values_no_overflow() -> None:
    """Blocker #2: mean computed without intermediate overflow."""
    table = _table(
        [("val", TableValueType.NUMBER)],
        [{"val": 1e308}, {"val": 1e308}, {"val": 1e308}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="mean", column="val", output_column="avg")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    avg = result.table.rows[0]["avg"]
    assert isinstance(avg, float)
    assert math.isfinite(avg)


async def test_aggregate_json_group_key_canonical() -> None:
    """Blocker #3: {"a":1,"b":2} and {"b":2,"a":1} MUST group together."""
    table = _table(
        [("k", TableValueType.JSON), ("v", TableValueType.INTEGER)],
        [
            {"k": {"a": 1, "b": 2}, "v": 1},
            {"k": {"b": 2, "a": 1}, "v": 2},
            {"k": {"a": 1}, "v": 3},
        ],
    )
    config = AggregateTableConfig(
        group_by=["k"],
        aggregations=[TableAggregationSpec(operation="count", output_column="n")],
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    # {a:1,b:2} and {b:2,a:1} are the same group; {a:1} is separate
    assert len(result.table.rows) == 2


async def test_aggregate_json_distinct_count_canonical() -> None:
    """Blocker #3: JSON objects with different key order count as 1 distinct."""
    table = _table(
        [("val", TableValueType.JSON)],
        [
            {"val": {"a": 1, "b": 2}},
            {"val": {"b": 2, "a": 1}},
            {"val": {"a": 1}},
        ],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(
                operation="distinct_count", column="val", output_column="dc"
            )
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows[0]["dc"] == 2


async def test_aggregate_non_finite_float_distinct_from_string() -> None:
    """Blocker #3: float('inf') and string 'inf' are distinct values."""
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": float("inf")}, {"val": "inf"}, {"val": float("nan")}, {"val": "nan"}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(
                operation="distinct_count", column="val", output_column="dc"
            )
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    # inf (float), "inf" (str), nan (float), "nan" (str) = 4 distinct values
    assert result.table.rows[0]["dc"] == 4


async def test_aggregate_count_ignores_stale_column() -> None:
    """Blocker #8: count with a stale missing column must NOT fail."""
    table = _table(
        [("region", TableValueType.TEXT)],
        [{"region": "North"}, {"region": "South"}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(
                operation="count",
                column="nonexistent_stale_column",
                output_column="n",
            )
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert len(result.table.rows) == 1
    assert result.table.rows[0]["n"] == 2


async def test_aggregate_count_with_group_by_ignores_stale_column() -> None:
    """Blocker #8: count with stale column and group_by must NOT fail."""
    table = _table(
        [("region", TableValueType.TEXT)],
        [{"region": "North"}, {"region": "South"}, {"region": "North"}],
    )
    config = AggregateTableConfig(
        group_by=["region"],
        aggregations=[
            TableAggregationSpec(
                operation="count",
                column="nonexistent_stale_column",
                output_column="n",
            )
        ],
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert len(result.table.rows) == 2


async def test_aggregate_missing_columns_bounded_message() -> None:
    """Blocker #4: 4+ missing 255-char column IDs must not raise raw ValueError."""
    table = _table([("a", TableValueType.TEXT)], [{"a": "x"}])
    long_names = [("x" * 254) + str(i) for i in range(6)]
    config = AggregateTableConfig(
        group_by=long_names[:3],
        aggregations=[
            TableAggregationSpec(
                operation="sum", column=long_names[3], output_column="s"
            ),
            TableAggregationSpec(
                operation="mean", column=long_names[4], output_column="m"
            ),
            TableAggregationSpec(
                operation="min", column=long_names[5], output_column="mn"
            ),
        ],
    )

    with pytest.raises(UserFacingNodeError) as exc_info:
        await AggregateTableNode().run(
            _context(), config, AggregateTableInput(table=table)
        )

    assert len(str(exc_info.value)) <= 1000
    assert "Missing columns" in str(exc_info.value)


# --- Round 3 regression tests ---


async def test_aggregate_sum_exact_cancellation_float() -> None:
    """Blocker #1: [1e308, -1e308] sum == 0.0 (Fraction exact IEEE-754)."""
    table = _table(
        [("val", TableValueType.NUMBER)],
        [{"val": 1e308}, {"val": -1e308}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="sum", column="val", output_column="total")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows[0]["total"] == 0.0


async def test_aggregate_mean_exact_cancellation_float() -> None:
    """Blocker #1: [1e308, -1e308] mean == 0.0."""
    table = _table(
        [("val", TableValueType.NUMBER)],
        [{"val": 1e308}, {"val": -1e308}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="mean", column="val", output_column="avg")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows[0]["avg"] == 0.0


async def test_aggregate_sum_pure_int_exact() -> None:
    """Blocker #1: [10**30 + 1, -10**30] sum == 1 (exact Python int)."""
    big = 10**30
    table = _table(
        [("val", TableValueType.INTEGER)],
        [{"val": big + 1}, {"val": -big}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="sum", column="val", output_column="total")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows[0]["total"] == 1
    assert isinstance(result.table.rows[0]["total"], int)


async def test_aggregate_mean_1e308_pair_finite() -> None:
    """Blocker #1: mean of [1e308, 1e308] == 1e308 (finite, no overflow)."""
    table = _table(
        [("val", TableValueType.NUMBER)],
        [{"val": 1e308}, {"val": 1e308}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="mean", column="val", output_column="avg")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    avg = result.table.rows[0]["avg"]
    assert isinstance(avg, float)
    assert math.isfinite(avg)
    assert avg == 1e308


async def test_aggregate_sum_1e308_pair_raises() -> None:
    """Blocker #1: sum of [1e308, 1e308] raises UserFacingNodeError (never inf)."""
    table = _table(
        [("val", TableValueType.NUMBER)],
        [{"val": 1e308}, {"val": 1e308}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="sum", column="val", output_column="total")
        ]
    )

    with pytest.raises(UserFacingNodeError, match="too large|not finite"):
        await AggregateTableNode().run(
            _context(), config, AggregateTableInput(table=table)
        )


async def test_aggregate_extreme_exponent_string_rejected() -> None:
    """Blocker #1: '1e99999999' is rejected as non-numeric (no decimal.Overflow)."""
    table = _table(
        [("val", TableValueType.TEXT)],
        [{"val": "1e99999999"}, {"val": "5"}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="sum", column="val", output_column="total")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    # "1e99999999" is treated as non-numeric; only "5" contributes
    assert result.table.rows[0]["total"] == 5.0


async def test_aggregate_min_excludes_non_finite_float() -> None:
    """Blocker #2: min of [float('inf'), 'a'] never returns inf."""
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": float("inf")}, {"val": "a"}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="min", column="val", output_column="mn")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    val = result.table.rows[0]["mn"]
    assert val != float("inf")
    assert not (isinstance(val, float) and not math.isfinite(val))


async def test_aggregate_max_excludes_non_finite_float() -> None:
    """Blocker #2: max of [float('-inf'), 'a'] never returns -inf."""
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": float("-inf")}, {"val": "a"}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="max", column="val", output_column="mx")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    val = result.table.rows[0]["mx"]
    assert val != float("-inf")
    assert not (isinstance(val, float) and not math.isfinite(val))


async def test_aggregate_min_excludes_nan() -> None:
    """Blocker #2: min of [float('nan'), 1] never returns nan."""
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": float("nan")}, {"val": 1}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="min", column="val", output_column="mn")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    val = result.table.rows[0]["mn"]
    assert not (isinstance(val, float) and math.isnan(val))


async def test_aggregate_max_excludes_nan() -> None:
    """Blocker #2: max of [float('nan'), 1] never returns nan."""
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": float("nan")}, {"val": 1}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="max", column="val", output_column="mx")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    val = result.table.rows[0]["mx"]
    assert not (isinstance(val, float) and math.isnan(val))


async def test_aggregate_min_all_non_finite_returns_none() -> None:
    """Blocker #2: min of only non-finite floats returns None."""
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": float("inf")}, {"val": float("nan")}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation="min", column="val", output_column="mn")
        ]
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert result.table.rows[0]["mn"] is None


async def test_aggregate_nested_json_non_finite_group_key() -> None:
    """Blocker #3: nested non-finite JSON groups by canonical structural key."""
    table = _table(
        [("k", TableValueType.JSON), ("v", TableValueType.INTEGER)],
        [
            {"k": {"a": float("nan"), "b": 1}, "v": 1},
            {"k": {"b": 1, "a": float("nan")}, "v": 2},
            {"k": {"a": 1, "b": 2}, "v": 3},
        ],
    )
    config = AggregateTableConfig(
        group_by=["k"],
        aggregations=[TableAggregationSpec(operation="count", output_column="n")],
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    # {"a": nan, "b": 1} and {"b": 1, "a": nan} are the same group
    assert len(result.table.rows) == 2


async def test_numeric_grouping_matches_float_with_its_decimal_string() -> None:
    table = _table(
        [("k", TableValueType.MIXED), ("v", TableValueType.INTEGER)],
        [{"k": 0.1, "v": 1}, {"k": "0.1", "v": 2}],
    )
    config = AggregateTableConfig(
        group_by=["k"],
        strict_text=False,
        aggregations=[TableAggregationSpec(operation="count", output_column="n")],
    )

    result = await AggregateTableNode().run(
        _context(), config, AggregateTableInput(table=table)
    )

    assert len(result.table.rows) == 1
    assert result.table.rows[0]["n"] == 2


@pytest.mark.parametrize(
    ("operation", "raw"),
    [
        ("max", "1e309"),
        ("min", "-1e309"),
        ("max", "1" + "0" * 1000),
    ],
)
async def test_aggregate_min_max_rejects_overflowing_numeric_strings(
    operation: Literal["min", "max"], raw: str
) -> None:
    """min/max must not emit inf/-inf from numeric strings exceeding float64."""
    table = _table(
        [("val", TableValueType.TEXT)],
        [{"val": raw}],
    )
    config = AggregateTableConfig(
        aggregations=[
            TableAggregationSpec(operation=operation, column="val", output_column="res")
        ]
    )

    with pytest.raises(UserFacingNodeError, match="too large|not finite"):
        await AggregateTableNode().run(
            _context(), config, AggregateTableInput(table=table)
        )
