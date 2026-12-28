from uuid import uuid4

import pytest
from pydantic import ValidationError

from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.table import Table, TableColumn, TableValueType
from grafy_core.nodes.context import NodeExecutionContext, UserFacingNodeError
from grafy_workbench.table.filter_rows import (
    FilterOperator,
    FilterTableConfig,
    FilterTableInput,
    FilterTableNode,
    TableFilterCondition,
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


def _simple_table() -> Table:
    return _table(
        [("name", TableValueType.TEXT), ("age", TableValueType.INTEGER)],
        [
            {"name": "Alice", "age": 30},
            {"name": "Bob", "age": 25},
            {"name": "Charlie", "age": 35},
            {"name": None, "age": 40},
            {"name": "", "age": 20},
        ],
    )


# --- Config parse-time validation ---


def test_filter_config_rejects_missing_value_for_eq() -> None:
    with pytest.raises(ValidationError, match="requires a value"):
        FilterTableConfig(
            conditions=[TableFilterCondition(column="name", operator="eq")]
        )


def test_filter_config_rejects_empty_values_for_in() -> None:
    with pytest.raises(ValidationError, match="requires at least one value"):
        FilterTableConfig(
            conditions=[TableFilterCondition(column="name", operator="in", values=[])]
        )


def test_filter_config_rejects_non_numeric_value_for_gt() -> None:
    with pytest.raises(ValidationError, match="requires a numeric value"):
        FilterTableConfig(
            conditions=[TableFilterCondition(column="age", operator="gt", value="abc")]
        )


def test_filter_config_rejects_infinite_value_for_gte() -> None:
    with pytest.raises(ValidationError, match="requires a numeric value"):
        FilterTableConfig(
            conditions=[TableFilterCondition(column="age", operator="gte", value="inf")]
        )


def test_filter_config_rejects_empty_conditions() -> None:
    with pytest.raises(ValidationError):
        FilterTableConfig(conditions=[])


def test_filter_config_accepts_is_empty_without_value() -> None:
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="name", operator="is_empty")]
    )
    assert config.conditions[0].value is None


# --- eq / neq ---


async def test_filter_eq_matches_string_rows() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="name", operator="eq", value="Alice")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 1
    assert result.matched.rows[0]["name"] == "Alice"
    assert len(result.rejected.rows) == 4


async def test_filter_neq_matches_none_and_different_values() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="name", operator="neq", value="Alice")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    names = [r["name"] for r in result.matched.rows]
    assert "Alice" not in names
    assert None in names  # None satisfies neq
    assert len(result.matched.rows) == 4


async def test_filter_eq_none_cell_never_matches() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="name", operator="eq", value="")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    # None cell does not match eq "" (None is not a string)
    matched_names = [r["name"] for r in result.matched.rows]
    assert None not in matched_names


async def test_filter_eq_numeric_string_matches_int_cell() -> None:
    table = _table(
        [("age", TableValueType.INTEGER)],
        [{"age": 30}, {"age": 25}, {"age": None}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="age", operator="eq", value="30")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 1
    assert result.matched.rows[0]["age"] == 30


async def test_filter_eq_bool_cell_distinguished_from_int() -> None:
    table = _table(
        [("flag", TableValueType.BOOLEAN), ("num", TableValueType.INTEGER)],
        [{"flag": True, "num": 1}, {"flag": False, "num": 0}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="flag", operator="eq", value="true")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 1
    assert result.matched.rows[0]["flag"] is True


async def test_filter_eq_bool_true_does_not_match_string_1() -> None:
    table = _table(
        [("flag", TableValueType.BOOLEAN)],
        [{"flag": True}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="flag", operator="eq", value="1")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 0


@pytest.mark.parametrize(
    ("operator", "matched"),
    [
        ("eq", [1]),
        ("neq", [0, 2, 3, 4, 5, 6]),
        ("in", [1, 3]),
        ("not_in", [0, 2, 4, 5, 6]),
    ],
)
async def test_filter_strict_text_only_matches_text_cells(
    operator: FilterOperator, matched: list[int]
) -> None:
    table = _table(
        [("k", TableValueType.MIXED)],
        [{"k": k} for k in ("001", "1", 1, "Straße", True, [1], None)],
    )
    condition = TableFilterCondition(
        column="k",
        operator=operator,
        value="1",
        values=["1", "STRASSE", "true", "[1]"],
        strict_text=True,
        case_insensitive=True,
    )
    config = FilterTableConfig(conditions=[condition])

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert result.matched.rows == [table.rows[i] for i in matched]
    assert result.rejected.rows == [
        row for i, row in enumerate(table.rows) if i not in matched
    ]


async def test_filter_strict_text_is_local_to_each_condition() -> None:
    table = _table(
        [("code", TableValueType.TEXT), ("amount", TableValueType.INTEGER)],
        [{"code": "001", "amount": 1}, {"code": "1", "amount": 1}],
    )
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(
                column="code", operator="eq", value="001", strict_text=True
            ),
            TableFilterCondition(column="amount", operator="eq", value="001"),
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert result.matched.rows == [{"code": "001", "amount": 1}]


@pytest.mark.parametrize(("operator", "value"), [("gt", "2"), ("contains", "3")])
async def test_other_filter_operators_ignore_hidden_strict_text(
    operator: FilterOperator, value: str
) -> None:
    table = _table([("k", TableValueType.INTEGER)], [{"k": 3}, {"k": 1}])
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(
                column="k", operator=operator, value=value, strict_text=True
            )
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert result.matched.rows == [{"k": 3}]


# --- case insensitivity ---


async def test_filter_eq_case_insensitive() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(
                column="name", operator="eq", value="alice", case_insensitive=True
            )
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 1
    assert result.matched.rows[0]["name"] == "Alice"


async def test_filter_eq_case_sensitive_by_default() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="name", operator="eq", value="alice")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 0


# --- in / not_in ---


async def test_filter_in_matches_any_listed_value() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(column="name", operator="in", values=["Alice", "Bob"])
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 2


async def test_filter_not_in_includes_none_cells() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(
                column="name", operator="not_in", values=["Alice", "Bob"]
            )
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    names = [r["name"] for r in result.matched.rows]
    assert None in names  # None satisfies not_in
    assert "Alice" not in names
    assert "Bob" not in names


async def test_filter_in_case_insensitive() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(
                column="name",
                operator="in",
                values=["alice", "bob"],
                case_insensitive=True,
            )
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 2


# --- contains / not_contains / starts_with / ends_with ---


async def test_filter_contains_matches_substring() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(column="name", operator="contains", value="li")
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    names = [r["name"] for r in result.matched.rows]
    assert names == ["Alice", "Charlie"]


async def test_filter_not_contains_includes_none() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(column="name", operator="not_contains", value="li")
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    names = [r["name"] for r in result.matched.rows]
    assert None in names  # None satisfies not_contains
    assert "Alice" not in names


async def test_filter_starts_with() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(column="name", operator="starts_with", value="Ch")
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 1
    assert result.matched.rows[0]["name"] == "Charlie"


async def test_filter_ends_with() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(column="name", operator="ends_with", value="ie")
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 1
    assert result.matched.rows[0]["name"] == "Charlie"


async def test_filter_contains_case_insensitive() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(
                column="name",
                operator="contains",
                value="LI",
                case_insensitive=True,
            )
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 2


# --- is_empty / is_not_empty ---


async def test_filter_is_empty_matches_none_and_blank() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="name", operator="is_empty")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 2  # None and ""


async def test_filter_is_not_empty_excludes_none_and_blank() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="name", operator="is_not_empty")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 3  # Alice, Bob, Charlie


async def test_filter_is_empty_whitespace_only_string() -> None:
    table = _table(
        [("name", TableValueType.TEXT)],
        [{"name": "   "}, {"name": "x"}, {"name": None}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="name", operator="is_empty")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 2  # "   " and None


# --- numeric comparisons ---


async def test_filter_gt_matches_numeric_cells() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="age", operator="gt", value="28")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    ages = [r["age"] for r in result.matched.rows]
    assert ages == [30, 35, 40]


async def test_filter_gte_includes_boundary() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="age", operator="gte", value="30")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    ages = [r["age"] for r in result.matched.rows]
    assert ages == [30, 35, 40]


async def test_filter_lt_and_lte() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="age", operator="lt", value="26")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    ages = [r["age"] for r in result.matched.rows]
    assert ages == [25, 20]


async def test_filter_numeric_comparison_skips_none_and_non_numeric() -> None:
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": 10}, {"val": None}, {"val": "abc"}, {"val": 5}, {"val": True}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="val", operator="gt", value="7")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    # Only 10 matches; None, "abc", and True (bool) are all excluded
    assert len(result.matched.rows) == 1
    assert result.matched.rows[0]["val"] == 10


async def test_filter_numeric_comparison_parses_numeric_strings() -> None:
    table = _table(
        [("val", TableValueType.TEXT)],
        [{"val": "10.5"}, {"val": "3"}, {"val": "abc"}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="val", operator="gt", value="5")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 1
    assert result.matched.rows[0]["val"] == "10.5"


# --- match all / any ---


async def test_filter_match_all_requires_every_condition() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        match="all",
        conditions=[
            TableFilterCondition(column="age", operator="gte", value="25"),
            TableFilterCondition(column="age", operator="lte", value="30"),
        ],
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    ages = [r["age"] for r in result.matched.rows]
    assert ages == [30, 25]


async def test_filter_match_any_accepts_any_condition() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        match="any",
        conditions=[
            TableFilterCondition(column="name", operator="eq", value="Alice"),
            TableFilterCondition(column="age", operator="gt", value="38"),
        ],
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 2  # Alice (name) and age=40 (age > 38)


# --- column references ---


async def test_filter_resolves_titles_and_prefers_exact_ids() -> None:
    title = "Area " + "x" * 300
    table = Table(
        columns=[
            TableColumn(id="status", title="State"),
            TableColumn(id="c1", title="status"),
            TableColumn(id="c2", title=title),
        ],
        rows=[
            {"status": "open", "c1": "closed", "c2": 5},
            {"status": "closed", "c1": "open", "c2": 5},
            {"status": "open", "c1": "closed", "c2": 2},
        ],
    )
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(column="status", operator="eq", value="open"),
            TableFilterCondition(column=title, operator="gt", value="3"),
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert result.matched.rows == table.rows[:1]
    assert result.rejected.rows == table.rows[1:]
    assert [condition.column for condition in config.conditions] == ["status", title]


async def test_filter_ambiguous_title_gives_bounded_id_suggestions() -> None:
    title = "x" * 1_024
    table = Table(
        columns=[
            TableColumn(id=f"col{i}_" + "y" * 240, title=title) for i in range(10)
        ],
        rows=[],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column=title, operator="is_empty")]
    )

    with pytest.raises(UserFacingNodeError, match="ambiguous") as error:
        await FilterTableNode().run(_context(), config, FilterTableInput(table=table))

    message = str(error.value)
    assert len(message) <= 1_000
    assert "col0_" in message
    assert "col1_" in message


async def test_filter_missing_column_raises_user_facing_error() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(column="nonexistent", operator="eq", value="x")
        ]
    )

    with pytest.raises(UserFacingNodeError, match="Missing columns"):
        await FilterTableNode().run(_context(), config, FilterTableInput(table=table))


# --- lineage ---


async def test_filter_records_lineage_on_both_outputs() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="age", operator="gt", value="28")]
    )
    context = _context()

    result = await FilterTableNode().run(context, config, FilterTableInput(table=table))

    assert "matched" in context.output_lineage
    assert "rejected" in context.output_lineage

    matched_reg = context.output_lineage["matched"]
    assert matched_reg.output_kind == "row"
    matched_mapping = matched_reg.mappings[0]
    assert isinstance(matched_mapping, PortExplicitLineage)
    assert matched_mapping.input_port == "table"
    assert matched_mapping.item_kind == "row"
    # Ages > 28 are at indices 0 (30), 2 (35), 3 (40)
    assert len(matched_mapping.pairs) == 3

    rejected_reg = context.output_lineage["rejected"]
    rejected_mapping = rejected_reg.mappings[0]
    assert isinstance(rejected_mapping, PortExplicitLineage)
    # Ages <= 28 are at indices 1 (25), 4 (20)
    assert len(rejected_mapping.pairs) == 2

    # Row order is preserved
    assert [r["age"] for r in result.matched.rows] == [30, 35, 40]
    assert [r["age"] for r in result.rejected.rows] == [25, 20]


# --- columns and order preserved ---


async def test_filter_preserves_columns_and_row_order() -> None:
    table = _simple_table()
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="age", operator="gte", value="0")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert [c.id for c in result.matched.columns] == ["name", "age"]
    assert [c.id for c in result.rejected.columns] == ["name", "age"]
    assert len(result.matched.rows) == 5
    assert len(result.rejected.rows) == 0
    # Original order preserved
    assert [r["name"] for r in result.matched.rows] == [
        "Alice",
        "Bob",
        "Charlie",
        None,
        "",
    ]


# --- empty input table ---


async def test_filter_empty_input_produces_empty_outputs() -> None:
    table = _table([("name", TableValueType.TEXT)], [])
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="name", operator="is_not_empty")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 0
    assert len(result.rejected.rows) == 0
    assert [c.id for c in result.matched.columns] == ["name"]


# --- Regression tests for adversarial review blockers ---


async def test_filter_large_int_no_overflow() -> None:
    """Blocker #1: 10**400 must NEVER raise OverflowError."""
    huge = 10**400
    table = _table(
        [("val", TableValueType.INTEGER)],
        [{"val": huge}, {"val": 5}, {"val": huge + 1}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="val", operator="gt", value=str(huge))]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 1
    assert result.matched.rows[0]["val"] == huge + 1


async def test_filter_large_int_eq_no_overflow() -> None:
    """Blocker #1: 10**400 eq comparison must not raise OverflowError."""
    huge = 10**400
    table = _table(
        [("val", TableValueType.INTEGER)],
        [{"val": huge}, {"val": 5}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="val", operator="eq", value=str(huge))]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 1
    assert result.matched.rows[0]["val"] == huge


async def test_filter_2_53_precision_distinct() -> None:
    """Blocker #1: 2**53 and 2**53 + 1 must NEVER compare equal."""
    base = 2**53
    table = _table(
        [("val", TableValueType.INTEGER)],
        [{"val": base}, {"val": base + 1}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="val", operator="eq", value=str(base))]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 1
    assert result.matched.rows[0]["val"] == base


async def test_filter_2_53_float_precision_distinct() -> None:
    """Blocker #1: float(2**53) and float(2**53+1) are the same float, but
    the int values 2**53 and 2**53+1 must be distinguished from each other
    and from the string form."""
    base = 2**53
    table = _table(
        [("val", TableValueType.INTEGER)],
        [{"val": base}, {"val": base + 1}],
    )
    # String target for base+1 should match only base+1, not base
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(column="val", operator="eq", value=str(base + 1))
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 1
    assert result.matched.rows[0]["val"] == base + 1


async def test_filter_non_finite_float_never_matches_inf_string() -> None:
    """Blocker #3: float('inf') must NEVER match the literal string 'inf'."""
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": float("inf")}, {"val": float("nan")}, {"val": float("-inf")}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="val", operator="eq", value="inf")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 0


async def test_filter_non_finite_float_never_matches_nan_string() -> None:
    """Blocker #3: float('nan') must NEVER match the literal string 'nan'."""
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": float("nan")}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="val", operator="eq", value="nan")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 0


async def test_filter_non_finite_float_contains_never_matches() -> None:
    """Blocker #3: float('inf') must not match 'inf' via contains."""
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": float("inf")}],
    )
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(column="val", operator="contains", value="inf")
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 0


async def test_filter_non_finite_float_numeric_comparison_is_false() -> None:
    """Blocker #3: non-finite floats evaluate to False for gt/gte/lt/lte."""
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": float("inf")}, {"val": float("nan")}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="val", operator="gt", value="0")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 0


async def test_filter_missing_columns_bounded_message() -> None:
    """Blocker #4: 4+ missing 255-char column IDs must not raise raw ValueError."""
    table = _table([("a", TableValueType.TEXT)], [{"a": "x"}])
    long_names = [("x" * 254) + str(i) for i in range(6)]
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(column=name, operator="is_empty")
            for name in long_names
        ],
    )

    with pytest.raises(UserFacingNodeError) as exc_info:
        await FilterTableNode().run(_context(), config, FilterTableInput(table=table))

    # Must be a UserFacingNodeError, not a raw ValueError from message length
    assert len(str(exc_info.value)) <= 1000
    assert "Missing columns" in str(exc_info.value)


async def test_filter_json_cell_eq_canonical() -> None:
    """Blocker #3: JSON cells compare by canonical form (key-order independent)."""
    table = _table(
        [("val", TableValueType.JSON)],
        [{"val": {"a": 1, "b": 2}}, {"val": {"b": 2, "a": 1}}, {"val": {"a": 1}}],
    )
    config = FilterTableConfig(
        conditions=[
            TableFilterCondition(column="val", operator="eq", value='{"a":1,"b":2}')
        ]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    # Both orderings of {a:1, b:2} match the canonical form
    assert len(result.matched.rows) == 2


# --- Round 3 regression tests ---


def test_filter_extreme_exponent_rejected_at_parse_time() -> None:
    """Blocker #1: '1e99999999' is rejected at config parse time."""
    with pytest.raises(ValidationError, match="numeric"):
        FilterTableConfig(
            conditions=[
                TableFilterCondition(column="val", operator="gt", value="1e99999999")
            ]
        )


def test_filter_extreme_negative_exponent_rejected_at_parse_time() -> None:
    """Blocker #1: '1e-99999999' is rejected at config parse time."""
    with pytest.raises(ValidationError, match="numeric"):
        FilterTableConfig(
            conditions=[
                TableFilterCondition(column="val", operator="lt", value="1e-99999999")
            ]
        )


async def test_filter_float_0_1_matches_string_target() -> None:
    """Blocker #3: 0.1 (float cell) matches '0.1' (string target)."""
    table = _table(
        [("val", TableValueType.NUMBER)],
        [{"val": 0.1}, {"val": 0.2}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="val", operator="eq", value="0.1")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 1
    assert result.matched.rows[0]["val"] == 0.1


async def test_filter_int_float_string_equality() -> None:
    """Blocker #3: 1 (int), 1.0 (float), '1' (string) all match target '1'."""
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": 1}, {"val": 1.0}, {"val": "1"}, {"val": 2}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="val", operator="eq", value="1")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    assert len(result.matched.rows) == 3


async def test_filter_bool_true_does_not_match_int_one() -> None:
    """Blocker #3: True (bool) does NOT match 1 (int) or '1' (string)."""
    table = _table(
        [("val", TableValueType.MIXED)],
        [{"val": True}, {"val": 1}, {"val": "1"}],
    )
    config = FilterTableConfig(
        conditions=[TableFilterCondition(column="val", operator="eq", value="1")]
    )

    result = await FilterTableNode().run(
        _context(), config, FilterTableInput(table=table)
    )

    # True is ("bool", True), distinct from ("num", Fraction(1)).
    # Use `is` for the bool check since Python's `True == 1`.
    matched_vals = [r["val"] for r in result.matched.rows]
    assert len(matched_vals) == 2
    assert not any(v is True for v in matched_vals)
    assert any(
        isinstance(v, int) and not isinstance(v, bool) and v == 1 for v in matched_vals
    )
    assert any(isinstance(v, str) and v == "1" for v in matched_vals)
