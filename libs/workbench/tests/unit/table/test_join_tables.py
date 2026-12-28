from pathlib import Path
from uuid import uuid4

import pytest
from pydantic import ValidationError

from grafy_core.artifacts import ArtifactObject
from grafy_core.artifacts.documents import JpegFile
from grafy_core.artifacts.lineage import PortExplicitLineage, PortIdentityLineage
from grafy_core.contracts.table import Table, TableColumn, TableValueType
from grafy_core.nodes import RefSequence
from grafy_core.nodes.context import NodeExecutionContext, UserFacingNodeError
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_storage import LocalFileObjectStore
from grafy_workbench.table.join_tables import (
    JoinKey,
    JoinTablesConfig,
    JoinTablesInput,
    JoinTablesNode,
)
from grafy_workbench.table.row_matching import match_rows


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


def _left_table() -> Table:
    return _table(
        [("id", TableValueType.INTEGER), ("name", TableValueType.TEXT)],
        [
            {"id": 1, "name": "Alice"},
            {"id": 2, "name": "Bob"},
            {"id": 3, "name": "Charlie"},
            {"id": None, "name": "NoId"},
        ],
    )


def _right_table() -> Table:
    return _table(
        [("id", TableValueType.INTEGER), ("score", TableValueType.INTEGER)],
        [
            {"id": 1, "score": 100},
            {"id": 2, "score": 200},
            {"id": 2, "score": 250},
            {"id": 5, "score": 500},
        ],
    )


# --- inner join ---


async def test_join_inner_matches_only_common_keys() -> None:
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="id", right="id"),))

    result = await JoinTablesNode().run(
        _context(),
        config,
        JoinTablesInput(left=_left_table(), right=_right_table()),
    )

    # id=1 matches once, id=2 matches twice (duplicate right keys)
    assert len(result.table.rows) == 3
    assert [c.id for c in result.table.columns] == ["id", "name", "score"]


async def test_join_inner_duplicate_right_keys_produce_multiple_rows() -> None:
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="id", right="id"),))

    result = await JoinTablesNode().run(
        _context(),
        config,
        JoinTablesInput(left=_left_table(), right=_right_table()),
    )

    bob_rows = [r for r in result.table.rows if r["name"] == "Bob"]
    assert len(bob_rows) == 2
    scores = [r["score"] for r in bob_rows]
    assert sorted(scores, key=str) == [200, 250]


# --- left join ---


async def test_join_left_keeps_unmatched_left_rows() -> None:
    config = JoinTablesConfig(how="left", keys=(JoinKey(left="id", right="id"),))

    result = await JoinTablesNode().run(
        _context(),
        config,
        JoinTablesInput(left=_left_table(), right=_right_table()),
    )

    # id=1 (1 match), id=2 (2 matches), id=3 (no match), None (no match)
    assert len(result.table.rows) == 5
    charlie = [r for r in result.table.rows if r["name"] == "Charlie"]
    assert len(charlie) == 1
    assert charlie[0]["score"] is None
    no_id = [r for r in result.table.rows if r["name"] == "NoId"]
    assert len(no_id) == 1
    assert no_id[0]["score"] is None


# --- right join ---


async def test_join_right_keeps_unmatched_right_rows() -> None:
    config = JoinTablesConfig(how="right", keys=(JoinKey(left="id", right="id"),))

    result = await JoinTablesNode().run(
        _context(),
        config,
        JoinTablesInput(left=_left_table(), right=_right_table()),
    )

    # id=1 (1), id=2 (2), id=5 (unmatched right)
    assert len(result.table.rows) == 4
    orphan = [r for r in result.table.rows if r["score"] == 500]
    assert len(orphan) == 1
    assert orphan[0]["name"] is None
    assert orphan[0]["id"] is None


# --- full outer join ---


async def test_join_full_keeps_all_rows_from_both_sides() -> None:
    config = JoinTablesConfig(how="full", keys=(JoinKey(left="id", right="id"),))

    result = await JoinTablesNode().run(
        _context(),
        config,
        JoinTablesInput(left=_left_table(), right=_right_table()),
    )

    # id=1 (1), id=2 (2), id=3 (left only), None (left only), id=5 (right only)
    assert len(result.table.rows) == 6


# --- left anti / left semi ---


async def test_join_left_anti_returns_unmatched_left_rows_only() -> None:
    config = JoinTablesConfig(how="left_anti", keys=(JoinKey(left="id", right="id"),))

    result = await JoinTablesNode().run(
        _context(),
        config,
        JoinTablesInput(left=_left_table(), right=_right_table()),
    )

    # id=3 and None are unmatched
    assert len(result.table.rows) == 2
    names = [r["name"] for r in result.table.rows]
    assert names == ["Charlie", "NoId"]
    # Only left columns
    assert [c.id for c in result.table.columns] == ["id", "name"]


async def test_join_left_semi_returns_matched_left_rows_once_each() -> None:
    config = JoinTablesConfig(how="left_semi", keys=(JoinKey(left="id", right="id"),))

    result = await JoinTablesNode().run(
        _context(),
        config,
        JoinTablesInput(left=_left_table(), right=_right_table()),
    )

    # id=1 and id=2 match (id=2 matches twice on right but appears once here)
    assert len(result.table.rows) == 2
    names = [r["name"] for r in result.table.rows]
    assert names == ["Alice", "Bob"]
    assert [c.id for c in result.table.columns] == ["id", "name"]


# --- None and empty key handling ---


async def test_join_none_keys_never_match() -> None:
    left = _table(
        [("k", TableValueType.TEXT)],
        [{"k": None}, {"k": "a"}],
    )
    right = _table(
        [("k", TableValueType.TEXT)],
        [{"k": None}, {"k": "a"}],
    )
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    # None != None (SQL semantics), only "a" matches
    assert len(result.table.rows) == 1


async def test_join_empty_string_keys_skipped_by_default() -> None:
    left = _table(
        [("k", TableValueType.TEXT)],
        [{"k": ""}, {"k": "  "}, {"k": "a"}],
    )
    right = _table(
        [("k", TableValueType.TEXT)],
        [{"k": ""}, {"k": "a"}],
    )
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    # Empty strings don't match by default; only "a" matches
    assert len(result.table.rows) == 1


async def test_join_match_empty_keys_allows_empty_string_matching() -> None:
    left = _table(
        [("k", TableValueType.TEXT)],
        [{"k": ""}, {"k": "a"}],
    )
    right = _table(
        [("k", TableValueType.TEXT)],
        [{"k": ""}, {"k": "a"}],
    )
    config = JoinTablesConfig(
        how="inner", keys=(JoinKey(left="k", right="k"),), match_empty_keys=True
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 2


async def test_join_none_still_never_matches_with_match_empty_keys() -> None:
    left = _table([("k", TableValueType.TEXT)], [{"k": None}])
    right = _table([("k", TableValueType.TEXT)], [{"k": None}])
    config = JoinTablesConfig(
        how="inner", keys=(JoinKey(left="k", right="k"),), match_empty_keys=True
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 0


# --- trim_whitespace / case_insensitive ---


async def test_join_trim_whitespace_normalizes_keys() -> None:
    left = _table([("k", TableValueType.TEXT)], [{"k": "  abc  "}])
    right = _table([("k", TableValueType.TEXT)], [{"k": "abc"}])
    config = JoinTablesConfig(
        how="inner", keys=(JoinKey(left="k", right="k"),), trim_whitespace=True
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 1


async def test_join_no_trim_whitespace_keeps_keys_distinct() -> None:
    left = _table([("k", TableValueType.TEXT)], [{"k": "  abc  "}])
    right = _table([("k", TableValueType.TEXT)], [{"k": "abc"}])
    config = JoinTablesConfig(
        how="inner", keys=(JoinKey(left="k", right="k"),), trim_whitespace=False
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 0


async def test_join_case_insensitive_matches_different_cases() -> None:
    left = _table([("k", TableValueType.TEXT)], [{"k": "ABC"}])
    right = _table([("k", TableValueType.TEXT)], [{"k": "abc"}])
    config = JoinTablesConfig(
        how="inner", keys=(JoinKey(left="k", right="k"),), case_insensitive=True
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 1


async def test_join_case_sensitive_by_default() -> None:
    left = _table([("k", TableValueType.TEXT)], [{"k": "ABC"}])
    right = _table([("k", TableValueType.TEXT)], [{"k": "abc"}])
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 0


# --- bool vs int key distinction ---


async def test_join_bool_key_distinguished_from_int() -> None:
    left = _table(
        [("k", TableValueType.MIXED)],
        [{"k": True}, {"k": 1}],
    )
    right = _table(
        [("k", TableValueType.MIXED)],
        [{"k": 1}, {"k": True}],
    )
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    # True matches True, 1 matches 1, but True != 1
    assert len(result.table.rows) == 2


async def test_join_int_and_float_keys_match_numerically() -> None:
    left = _table([("k", TableValueType.INTEGER)], [{"k": 1}])
    right = _table([("k", TableValueType.NUMBER)], [{"k": 1.0}])
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 1


# --- column disambiguation ---


async def test_join_colliding_right_columns_get_prefixed() -> None:
    left = _table(
        [("id", TableValueType.INTEGER), ("value", TableValueType.TEXT)],
        [{"id": 1, "value": "left"}],
    )
    right = _table(
        [("id", TableValueType.INTEGER), ("value", TableValueType.TEXT)],
        [{"id": 1, "value": "right"}],
    )
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="id", right="id"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    col_ids = [c.id for c in result.table.columns]
    assert "value" in col_ids
    assert "right_value" in col_ids
    row = result.table.rows[0]
    assert row["value"] == "left"
    assert row["right_value"] == "right"


async def test_join_custom_right_prefix() -> None:
    left = _table(
        [("id", TableValueType.INTEGER), ("value", TableValueType.TEXT)],
        [{"id": 1, "value": "left"}],
    )
    right = _table(
        [("id", TableValueType.INTEGER), ("value", TableValueType.TEXT)],
        [{"id": 1, "value": "right"}],
    )
    config = JoinTablesConfig(
        how="inner", keys=(JoinKey(left="id", right="id"),), right_prefix="r_"
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    col_ids = [c.id for c in result.table.columns]
    assert "r_value" in col_ids


async def test_join_keep_right_key_includes_right_key_column() -> None:
    left = _table(
        [("id", TableValueType.INTEGER), ("name", TableValueType.TEXT)],
        [{"id": 1, "name": "Alice"}],
    )
    right = _table(
        [("id", TableValueType.INTEGER), ("score", TableValueType.INTEGER)],
        [{"id": 1, "score": 100}],
    )
    config = JoinTablesConfig(
        how="inner", keys=(JoinKey(left="id", right="id"),), keep_right_key=True
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    col_ids = [c.id for c in result.table.columns]
    # Right key collides with left key, so it gets prefixed
    assert "right_id" in col_ids
    assert result.table.rows[0]["right_id"] == 1


async def test_join_right_key_excluded_by_default() -> None:
    left = _table(
        [("id", TableValueType.INTEGER), ("name", TableValueType.TEXT)],
        [{"id": 1, "name": "Alice"}],
    )
    right = _table(
        [("id", TableValueType.INTEGER), ("score", TableValueType.INTEGER)],
        [{"id": 1, "score": 100}],
    )
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="id", right="id"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    col_ids = [c.id for c in result.table.columns]
    assert col_ids == ["id", "name", "score"]


# --- missing column errors ---


async def test_join_missing_left_key_raises() -> None:
    config = JoinTablesConfig(
        how="inner", keys=(JoinKey(left="nonexistent", right="id"),)
    )

    with pytest.raises(UserFacingNodeError, match="Missing columns"):
        await JoinTablesNode().run(
            _context(),
            config,
            JoinTablesInput(left=_left_table(), right=_right_table()),
        )


async def test_join_missing_right_key_raises() -> None:
    config = JoinTablesConfig(
        how="inner", keys=(JoinKey(left="id", right="nonexistent"),)
    )

    with pytest.raises(UserFacingNodeError, match="Missing columns"):
        await JoinTablesNode().run(
            _context(),
            config,
            JoinTablesInput(left=_left_table(), right=_right_table()),
        )


# --- OOM guard ---


async def test_join_oom_guard_raises_on_cartesian_explosion() -> None:
    # 400 left rows x 400 right rows all with the same key = 160,000 output rows
    left = _table(
        [("k", TableValueType.INTEGER)],
        [{"k": 1} for _ in range(400)],
    )
    right = _table(
        [("k", TableValueType.INTEGER)],
        [{"k": 1} for _ in range(400)],
    )
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    with pytest.raises(UserFacingNodeError, match="exceeds the limit"):
        await JoinTablesNode().run(
            _context(), config, JoinTablesInput(left=left, right=right)
        )


async def test_join_under_oom_limit_succeeds() -> None:
    left = _table(
        [("k", TableValueType.INTEGER)],
        [{"k": i} for i in range(100)],
    )
    right = _table(
        [("k", TableValueType.INTEGER)],
        [{"k": i} for i in range(100)],
    )
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 100


# --- empty tables ---


async def test_join_empty_left_table() -> None:
    left = _table([("id", TableValueType.INTEGER)], [])
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="id", right="id"),))

    result = await JoinTablesNode().run(
        _context(),
        config,
        JoinTablesInput(left=left, right=_right_table()),
    )

    assert len(result.table.rows) == 0


async def test_join_empty_right_table_left_join() -> None:
    right = _table([("id", TableValueType.INTEGER)], [])
    config = JoinTablesConfig(how="left", keys=(JoinKey(left="id", right="id"),))

    result = await JoinTablesNode().run(
        _context(),
        config,
        JoinTablesInput(left=_left_table(), right=right),
    )

    # All left rows kept with None for right columns
    assert len(result.table.rows) == 4


async def test_join_empty_right_table_inner_join() -> None:
    right = _table([("id", TableValueType.INTEGER)], [])
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="id", right="id"),))

    result = await JoinTablesNode().run(
        _context(),
        config,
        JoinTablesInput(left=_left_table(), right=right),
    )

    assert len(result.table.rows) == 0


# --- lineage ---


async def test_join_records_lineage_for_both_inputs() -> None:
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="id", right="id"),))
    context = _context()

    await JoinTablesNode().run(
        context,
        config,
        JoinTablesInput(left=_left_table(), right=_right_table()),
    )

    assert "table" in context.output_lineage
    registration = context.output_lineage["table"]
    assert registration.output_kind == "row"

    ports = {m.input_port for m in registration.mappings}
    assert ports == {"left", "right"}


async def test_join_left_semi_records_only_left_lineage() -> None:
    config = JoinTablesConfig(how="left_semi", keys=(JoinKey(left="id", right="id"),))
    context = _context()

    await JoinTablesNode().run(
        context,
        config,
        JoinTablesInput(left=_left_table(), right=_right_table()),
    )

    registration = context.output_lineage["table"]
    ports = {m.input_port for m in registration.mappings}
    assert ports == {"left"}


async def test_join_left_anti_records_only_left_lineage() -> None:
    config = JoinTablesConfig(how="left_anti", keys=(JoinKey(left="id", right="id"),))
    context = _context()

    await JoinTablesNode().run(
        context,
        config,
        JoinTablesInput(left=_left_table(), right=_right_table()),
    )

    registration = context.output_lineage["table"]
    ports = {m.input_port for m in registration.mappings}
    assert ports == {"left"}


# --- composite keys, attached lineage, and durable links ---


@pytest.mark.parametrize("keep_right_key", [False, True])
async def test_join_resolves_composite_titles_before_selecting_right_columns(
    keep_right_key: bool,
) -> None:
    left = Table(
        columns=[
            TableColumn(id="id", title="Name"),
            TableColumn(id="area", title="Area"),
        ],
        rows=[{"id": "Nowa", "area": "B"}],
    )
    right = Table(
        columns=[
            TableColumn(id="key", title="Place"),
            TableColumn(id="county", title="County"),
            TableColumn(id="id", title="Code"),
        ],
        rows=[
            {"key": "Nowa", "county": "A", "id": 1},
            {"key": "Nowa", "county": "B", "id": 2},
        ],
    )
    config = JoinTablesConfig(
        keys=(
            JoinKey(left="Name", right="Place"),
            JoinKey(left="Area", right="County"),
        ),
        keep_right_key=keep_right_key,
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    right_keys = {"key": "Nowa", "county": "B"} if keep_right_key else {}
    assert result.table.rows == [
        {"id": "Nowa", "area": "B", **right_keys, "right_id": 2}
    ]
    assert config.keys == (
        JoinKey(left="Name", right="Place"),
        JoinKey(left="Area", right="County"),
    )


async def test_join_rejects_repeated_pair_named_by_title_and_id() -> None:
    table = Table(columns=[TableColumn(id="id", title="Code")], rows=[])
    config = JoinTablesConfig(
        keys=(
            JoinKey(left="Code", right="id"),
            JoinKey(left="id", right="Code"),
        )
    )

    with pytest.raises(UserFacingNodeError, match="distinct"):
        await JoinTablesNode().run(
            _context(), config, JoinTablesInput(left=table, right=table)
        )


async def test_join_identifies_which_table_has_an_ambiguous_title() -> None:
    left = Table(columns=[TableColumn(id="id", title="Code")], rows=[])
    right = Table(
        columns=[TableColumn(id="a", title="Code"), TableColumn(id="b", title="Code")],
        rows=[],
    )
    config = JoinTablesConfig(keys=(JoinKey(left="Code", right="Code"),))

    with pytest.raises(UserFacingNodeError, match="Right table.*ambiguous.*'a'.*'b'"):
        await JoinTablesNode().run(
            _context(), config, JoinTablesInput(left=left, right=right)
        )


@pytest.mark.parametrize(("strict_text", "expected"), [(False, [0, 1, 2]), (True, [1])])
async def test_join_strict_text_preserves_leading_zeros_and_text_type(
    strict_text: bool, expected: list[int]
) -> None:
    left = Table(columns=[TableColumn(id="k", title="Code")], rows=[{"k": "001"}])
    right = Table(
        columns=left.columns,
        rows=[{"k": 1}, {"k": "001"}, {"k": "1"}],
    )
    config = JoinTablesConfig(
        how="links_only",
        keys=(JoinKey(left="Code", right="Code"),),
        strict_text=strict_text,
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert result.table.rows == [{"left_row": 0, "right_row": i} for i in expected]


async def test_join_preserves_leading_zeros_by_default() -> None:
    left = Table(columns=[TableColumn(id="k", title="Code")], rows=[{"k": "001"}])
    right = Table(
        columns=left.columns,
        rows=[{"k": 1}, {"k": "001"}, {"k": "1"}],
    )
    config = JoinTablesConfig(
        how="links_only",
        keys=(JoinKey(left="Code", right="Code"),),
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert config.strict_text is True
    assert result.table.rows == [{"left_row": 0, "right_row": 1}]


def test_match_rows_requires_ids_even_when_the_title_is_unique() -> None:
    table = Table(columns=[TableColumn(id="id", title="Code")], rows=[])

    with pytest.raises(UserFacingNodeError, match="Missing columns.*Code"):
        list(match_rows(table, table, on=[("id", "Code")]))


@pytest.mark.parametrize(
    ("trim", "ignore_case", "text_matches"),
    [(True, True, [0]), (True, False, []), (False, True, [])],
)
def test_strict_text_respects_normalization_and_cardinality(
    trim: bool, ignore_case: bool, text_matches: list[int]
) -> None:
    left = Table(
        columns=[TableColumn(id="k", title="Key")],
        rows=[{"k": " Straße "}, {"k": "1"}, {"k": 1}],
    )
    right = Table(
        columns=left.columns,
        rows=[{"k": "STRASSE"}, {"k": 1.0}, {"k": "1"}],
    )

    matches = match_rows(
        left,
        right,
        on=[("k", "k")],
        strict_text=True,
        trim_whitespace=trim,
        case_insensitive=ignore_case,
        cardinality="one_to_one",
    )
    indices = [(index, list(right_indices)) for index, right_indices in matches]

    assert indices == [(0, text_matches), (1, [2]), (2, [1])]


async def test_join_matches_all_columns_of_a_composite_key() -> None:
    left = _table(
        [
            ("name", TableValueType.TEXT),
            ("district", TableValueType.TEXT),
            ("left_value", TableValueType.TEXT),
        ],
        [
            {"name": "Nowa", "district": "A", "left_value": "left A"},
            {"name": "Nowa", "district": "B", "left_value": "left B"},
        ],
    )
    right = _table(
        [
            ("place", TableValueType.TEXT),
            ("county", TableValueType.TEXT),
            ("right_value", TableValueType.TEXT),
        ],
        [
            {"place": "Nowa", "county": "B", "right_value": "matched"},
            {"place": "Nowa", "county": "C", "right_value": "wrong county"},
        ],
    )
    config = JoinTablesConfig(
        how="left",
        keys=(
            JoinKey(left="name", right="place"),
            JoinKey(left="district", right="county"),
        ),
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert result.table.rows == [
        {
            "name": "Nowa",
            "district": "A",
            "left_value": "left A",
            "right_value": None,
        },
        {
            "name": "Nowa",
            "district": "B",
            "left_value": "left B",
            "right_value": "matched",
        },
    ]
    assert [column.id for column in result.table.columns] == [
        "name",
        "district",
        "left_value",
        "right_value",
    ]


def test_join_key_matching_requires_at_least_one_pair() -> None:
    with pytest.raises(ValidationError, match="Choose at least one key column pair"):
        JoinTablesConfig()


def test_join_parses_canonical_key_list() -> None:
    config = JoinTablesConfig.model_validate(
        {"keys": [{"left": "name", "right": "site"}]}
    )

    assert config.keys == (JoinKey(left="name", right="site"),)


def test_join_rejects_more_than_sixteen_key_pairs() -> None:
    keys = tuple(
        JoinKey(left=f"left_{index}", right=f"right_{index}") for index in range(17)
    )

    with pytest.raises(ValidationError, match="at most 16 items"):
        JoinTablesConfig(keys=keys)


def test_join_rejects_legacy_scalar_key_fields() -> None:
    with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
        JoinTablesConfig.model_validate({"left_key": "name", "right_key": "site"})


async def test_attach_by_position_registers_two_compact_identity_mappings() -> None:
    config = JoinTablesConfig(how="attach_lineage", match_by="position")
    context = _context()
    inputs = JoinTablesInput(left=_left_table(), right=_right_table())

    result = await JoinTablesNode().run(context, config, inputs)

    assert result.table == inputs.left
    assert context.output_lineage["table"].mappings == (
        PortIdentityLineage(input_port="left", item_kind="row", count=4, role="left"),
        PortIdentityLineage(input_port="right", item_kind="row", count=4, role="right"),
    )


@pytest.mark.parametrize(
    "keys", [(), (JoinKey(left="old", right="id"),)], ids=["no-keys", "hidden-keys"]
)
async def test_position_matching_uses_only_row_order(keys: tuple[JoinKey, ...]) -> None:
    config = JoinTablesConfig(how="left", match_by="position", keys=keys)
    inputs = JoinTablesInput(left=_left_table(), right=_right_table())

    result = await JoinTablesNode().run(_context(), config, inputs)

    assert [row["right_id"] for row in result.table.rows] == [1, 2, 2, 5]
    assert [row["score"] for row in result.table.rows] == [100, 200, 250, 500]


async def test_position_matching_rejects_an_unequal_row_count() -> None:
    config = JoinTablesConfig(how="links_only", match_by="position")
    inputs = JoinTablesInput(left=_left_table(), right=Table(columns=[], rows=[]))

    with pytest.raises(UserFacingNodeError, match="equal row counts"):
        await JoinTablesNode().run(_context(), config, inputs)


def test_join_rejects_duplicate_composite_key_pairs_in_config() -> None:
    with pytest.raises(ValidationError, match="must be unique"):
        JoinTablesConfig(
            how="inner",
            keys=(
                JoinKey(left="name", right="place"),
                JoinKey(left="name", right="place"),
            ),
        )


async def test_join_attach_lineage_keeps_left_rows_once_and_maps_all_matches() -> None:
    config = JoinTablesConfig(
        how="attach_lineage",
        keys=(JoinKey(left="id", right="id"),),
    )
    context = _context()

    result = await JoinTablesNode().run(
        context,
        config,
        JoinTablesInput(left=_left_table(), right=_right_table()),
    )

    assert result.table == _left_table()
    registration = context.output_lineage["table"]
    assert registration.relation is False
    assert len(registration.mappings) == 2
    left_mapping, right_mapping = registration.mappings
    assert isinstance(left_mapping, PortIdentityLineage)
    assert left_mapping.count == 4
    assert left_mapping.role == "left"
    assert isinstance(right_mapping, PortExplicitLineage)
    assert right_mapping.pairs == ((0, 0), (1, 1), (1, 2))
    assert right_mapping.role == "right"


async def test_join_attach_lineage_bounds_matched_pairs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    left = _table([("id", TableValueType.INTEGER)], [{"id": 1}])
    right = _table(
        [("id", TableValueType.INTEGER)],
        [{"id": 1}, {"id": 1}, {"id": 1}],
    )
    monkeypatch.setattr("grafy_workbench.table.join_tables.MAX_JOIN_OUTPUT_ROWS", 2)

    with pytest.raises(UserFacingNodeError, match="lineage exceeds the limit"):
        await JoinTablesNode().run(
            _context(),
            JoinTablesConfig(
                how="attach_lineage",
                keys=(JoinKey(left="id", right="id"),),
            ),
            JoinTablesInput(left=left, right=right),
        )


async def test_join_links_only_materializes_pairs_and_marks_relation() -> None:
    config = JoinTablesConfig(how="links_only", keys=(JoinKey(left="id", right="id"),))
    context = _context()

    result = await JoinTablesNode().run(
        context,
        config,
        JoinTablesInput(left=_left_table(), right=_right_table()),
    )

    assert [column.id for column in result.table.columns] == [
        "left_row",
        "right_row",
    ]
    assert result.table.rows == [
        {"left_row": 0, "right_row": 0},
        {"left_row": 1, "right_row": 1},
        {"left_row": 1, "right_row": 2},
    ]
    registration = context.output_lineage["table"]
    assert registration.relation is True
    mappings = registration.mappings
    assert all(isinstance(mapping, PortExplicitLineage) for mapping in mappings)
    assert [
        mapping.pairs
        for mapping in mappings
        if isinstance(mapping, PortExplicitLineage)
    ] == [
        ((0, 0), (1, 1), (2, 1)),
        ((0, 0), (1, 1), (2, 2)),
    ]


async def test_join_links_only_records_empty_relation() -> None:
    left = _table([("id", TableValueType.INTEGER)], [{"id": 1}])
    right = _table([("id", TableValueType.INTEGER)], [{"id": 2}])
    context = _context()

    result = await JoinTablesNode().run(
        context,
        JoinTablesConfig(how="links_only", keys=(JoinKey(left="id", right="id"),)),
        JoinTablesInput(left=left, right=right),
    )

    assert result.table.rows == []
    registration = context.output_lineage["table"]
    assert registration.relation is True
    assert len(registration.mappings) == 2
    assert all(
        isinstance(mapping, PortExplicitLineage) and mapping.pairs == ()
        for mapping in registration.mappings
    )


@pytest.mark.parametrize("cardinality", ["many_to_one", "one_to_one"])
async def test_join_rejects_duplicate_right_keys_for_declared_cardinality(
    cardinality: str,
) -> None:
    config = JoinTablesConfig(
        how="attach_lineage",
        keys=(JoinKey(left="id", right="id"),),
        cardinality=cardinality,  # type: ignore[arg-type]
    )

    with pytest.raises(UserFacingNodeError, match="Duplicate right key"):
        await JoinTablesNode().run(
            _context(),
            config,
            JoinTablesInput(left=_left_table(), right=_right_table()),
        )


async def test_join_rejects_duplicate_left_keys_for_one_to_many() -> None:
    left = _table(
        [("id", TableValueType.INTEGER)],
        [{"id": 1}, {"id": 1}],
    )
    right = _table(
        [("id", TableValueType.INTEGER)],
        [{"id": 1}, {"id": 1}],
    )
    config = JoinTablesConfig(
        how="links_only",
        keys=(JoinKey(left="id", right="id"),),
        cardinality="one_to_many",
    )

    with pytest.raises(UserFacingNodeError, match="Duplicate left key"):
        await JoinTablesNode().run(
            _context(), config, JoinTablesInput(left=left, right=right)
        )


# --- Regression tests for adversarial review blockers ---


async def test_join_large_int_keys_no_overflow() -> None:
    """Blocker #1: 10**400 join keys must NEVER raise OverflowError."""
    huge = 10**400
    left = _table([("k", TableValueType.INTEGER)], [{"k": huge}, {"k": 1}])
    right = _table([("k", TableValueType.INTEGER)], [{"k": huge}, {"k": 2}])
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 1


async def test_join_2_53_precision_distinct() -> None:
    """Blocker #1: 2**53 and 2**53 + 1 must NEVER join together."""
    base = 2**53
    left = _table([("k", TableValueType.INTEGER)], [{"k": base}, {"k": base + 1}])
    right = _table([("k", TableValueType.INTEGER)], [{"k": base}, {"k": base + 1}])
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    # Each key matches only itself: 2 rows, not 4 (no cross-matching)
    assert len(result.table.rows) == 2


async def test_join_json_key_canonical_order_independent() -> None:
    """Blocker #3: {"a":1,"b":2} and {"b":2,"a":1} MUST match in join."""
    left = _table(
        [("k", TableValueType.JSON)],
        [{"k": {"a": 1, "b": 2}}],
    )
    right = _table(
        [("k", TableValueType.JSON)],
        [{"k": {"b": 2, "a": 1}}],
    )
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 1


async def test_join_non_finite_float_never_matches_inf_string() -> None:
    """Blocker #3: float('inf') must NEVER match the string 'inf' in join."""
    left = _table(
        [("k", TableValueType.MIXED)],
        [{"k": float("inf")}],
    )
    right = _table(
        [("k", TableValueType.TEXT)],
        [{"k": "inf"}],
    )
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 0


async def test_join_non_finite_float_never_matches_nan_string() -> None:
    """Blocker #3: float('nan') must NEVER match the string 'nan' in join."""
    left = _table(
        [("k", TableValueType.MIXED)],
        [{"k": float("nan")}],
    )
    right = _table(
        [("k", TableValueType.TEXT)],
        [{"k": "nan"}],
    )
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 0


async def test_join_255_char_colliding_columns_with_keep_right_key() -> None:
    """Blocker #5: 255-char colliding column IDs must not raise ValidationError."""
    long_id = "x" * 255
    left = _table(
        [(long_id, TableValueType.INTEGER), ("v", TableValueType.TEXT)],
        [{long_id: 1, "v": "left"}],
    )
    right = _table(
        [(long_id, TableValueType.INTEGER), ("v", TableValueType.TEXT)],
        [{long_id: 1, "v": "right"}],
    )
    config = JoinTablesConfig(
        how="inner",
        keys=(JoinKey(left=long_id, right=long_id),),
        keep_right_key=True,
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    # All column IDs must be <= 255 chars and unique
    col_ids = [c.id for c in result.table.columns]
    assert all(len(cid) <= 255 for cid in col_ids)
    assert len(col_ids) == len(set(col_ids))


async def test_join_255_char_colliding_non_key_columns() -> None:
    """Blocker #5: 255-char non-key column collisions must not raise."""
    long_id = "y" * 255
    left = _table(
        [("id", TableValueType.INTEGER), (long_id, TableValueType.TEXT)],
        [{"id": 1, long_id: "left"}],
    )
    right = _table(
        [("id", TableValueType.INTEGER), (long_id, TableValueType.TEXT)],
        [{"id": 1, long_id: "right"}],
    )
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="id", right="id"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    col_ids = [c.id for c in result.table.columns]
    assert all(len(cid) <= 255 for cid in col_ids)
    assert len(col_ids) == len(set(col_ids))


async def test_join_semi_enforces_max_rows() -> None:
    """Blocker #6: left_semi must enforce MAX_JOIN_OUTPUT_ROWS."""
    from grafy_workbench.table.join_tables import MAX_JOIN_OUTPUT_ROWS

    big_left = _table(
        [("k", TableValueType.INTEGER)],
        [{"k": i} for i in range(MAX_JOIN_OUTPUT_ROWS + 1)],
    )
    big_right = _table(
        [("k", TableValueType.INTEGER)],
        [{"k": i} for i in range(MAX_JOIN_OUTPUT_ROWS + 1)],
    )
    config = JoinTablesConfig(how="left_semi", keys=(JoinKey(left="k", right="k"),))

    with pytest.raises(UserFacingNodeError, match="exceeds the limit"):
        await JoinTablesNode().run(
            _context(), config, JoinTablesInput(left=big_left, right=big_right)
        )


async def test_join_anti_enforces_max_rows() -> None:
    """Blocker #6: left_anti must enforce MAX_JOIN_OUTPUT_ROWS."""
    from grafy_workbench.table.join_tables import MAX_JOIN_OUTPUT_ROWS

    big_left = _table(
        [("k", TableValueType.INTEGER)],
        [{"k": i} for i in range(MAX_JOIN_OUTPUT_ROWS + 1)],
    )
    empty_right = _table([("k", TableValueType.INTEGER)], [])
    config = JoinTablesConfig(how="left_anti", keys=(JoinKey(left="k", right="k"),))

    with pytest.raises(UserFacingNodeError, match="exceeds the limit"):
        await JoinTablesNode().run(
            _context(), config, JoinTablesInput(left=big_left, right=empty_right)
        )


async def test_join_cell_budget_enforced() -> None:
    """Blocker #6: MAX_JOIN_OUTPUT_CELLS prevents billion-cell allocation."""
    num_cols = 100
    cols = [(f"c{i}", TableValueType.INTEGER) for i in range(num_cols)]
    left_rows: list[dict[str, object]] = [
        {**{f"c{i}": 1 for i in range(num_cols)}, "k": 1} for _ in range(300)
    ]
    right_rows: list[dict[str, object]] = [
        {**{f"c{i}": 2 for i in range(num_cols)}, "k": 1} for _ in range(300)
    ]
    left = _table([*cols, ("k", TableValueType.INTEGER)], left_rows)
    right = _table([*cols, ("k", TableValueType.INTEGER)], right_rows)
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    # 300 x 300 = 90,000 rows x ~200 columns = 18M cells > 2M limit
    with pytest.raises(UserFacingNodeError, match="cells"):
        await JoinTablesNode().run(
            _context(), config, JoinTablesInput(left=left, right=right)
        )


async def test_join_missing_columns_bounded_message() -> None:
    """Blocker #4: 4+ missing 255-char column IDs must not raise raw ValueError."""
    left = _table([("a", TableValueType.TEXT)], [{"a": "x"}])
    right = _table([("b", TableValueType.TEXT)], [{"b": "y"}])
    long_name = "z" * 255
    config = JoinTablesConfig(
        how="inner", keys=(JoinKey(left=long_name, right=long_name),)
    )

    with pytest.raises(UserFacingNodeError) as exc_info:
        await JoinTablesNode().run(
            _context(), config, JoinTablesInput(left=left, right=right)
        )

    assert len(str(exc_info.value)) <= 1000
    assert "Missing columns" in str(exc_info.value)


# --- Round 3 regression tests ---


async def test_join_no_trim_whitespace_space_padded_no_match() -> None:
    """Blocker #3: ' 1 ' does NOT match '1' when trim_whitespace=False."""
    left = _table([("k", TableValueType.TEXT)], [{"k": " 1 "}])
    right = _table([("k", TableValueType.TEXT)], [{"k": "1"}])
    config = JoinTablesConfig(
        how="inner", keys=(JoinKey(left="k", right="k"),), trim_whitespace=False
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 0


async def test_join_trim_whitespace_space_padded_matches() -> None:
    """Blocker #3: ' 1 ' matches '1' when trim_whitespace=True (default)."""
    left = _table([("k", TableValueType.TEXT)], [{"k": " 1 "}])
    right = _table([("k", TableValueType.TEXT)], [{"k": "1"}])
    config = JoinTablesConfig(
        how="inner", keys=(JoinKey(left="k", right="k"),), trim_whitespace=True
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 1


async def test_join_float_0_1_matches_string_0_1() -> None:
    """Blocker #3: 0.1 (float) matches '0.1' (string) via Decimal(str(x))."""
    left = _table([("k", TableValueType.NUMBER)], [{"k": 0.1}])
    right = _table([("k", TableValueType.TEXT)], [{"k": "0.1"}])
    config = JoinTablesConfig(
        how="inner",
        keys=(JoinKey(left="k", right="k"),),
        strict_text=False,
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 1


async def test_join_int_float_string_all_match() -> None:
    """Blocker #3: 1 (int) matches 1.0 (float) matches '1' (string)."""
    left = _table([("k", TableValueType.INTEGER)], [{"k": 1}])
    right = _table([("k", TableValueType.NUMBER)], [{"k": 1.0}])
    config = JoinTablesConfig(
        how="inner",
        keys=(JoinKey(left="k", right="k"),),
        strict_text=False,
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 1

    left2 = _table([("k", TableValueType.INTEGER)], [{"k": 1}])
    right2 = _table([("k", TableValueType.TEXT)], [{"k": "1"}])
    result2 = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left2, right=right2)
    )

    assert len(result2.table.rows) == 1


async def test_join_nested_json_non_finite_keys_match() -> None:
    """Blocker #3: nested non-finite JSON keys match regardless of key order."""
    left = _table(
        [("k", TableValueType.JSON)],
        [{"k": {"a": float("nan"), "b": 1}}],
    )
    right = _table(
        [("k", TableValueType.JSON)],
        [{"k": {"b": 1, "a": float("nan")}}],
    )
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 1


async def test_join_nested_json_non_finite_never_matches_string() -> None:
    """Blocker #3: {'a': float('nan')} never matches the string 'nan'."""
    left = _table(
        [("k", TableValueType.JSON)],
        [{"k": {"a": float("nan")}}],
    )
    right = _table(
        [("k", TableValueType.TEXT)],
        [{"k": "nan"}],
    )
    config = JoinTablesConfig(how="inner", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    assert len(result.table.rows) == 0


async def test_join_semi_budget_check_after_qualification() -> None:
    """Blocker #5: 100,000 qualifying rows + excluded rows succeed cleanly."""
    from grafy_workbench.table.join_tables import MAX_JOIN_OUTPUT_ROWS

    # MAX_JOIN_OUTPUT_ROWS qualifying rows, then more non-qualifying rows
    qualifying = _table(
        [("k", TableValueType.INTEGER)],
        [{"k": i} for i in range(MAX_JOIN_OUTPUT_ROWS)],
    )
    # Right table has all keys, so all left rows qualify for left_semi
    right_all = _table(
        [("k", TableValueType.INTEGER)],
        [{"k": i} for i in range(MAX_JOIN_OUTPUT_ROWS + 100)],
    )
    config = JoinTablesConfig(how="left_semi", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=qualifying, right=right_all)
    )

    assert len(result.table.rows) == MAX_JOIN_OUTPUT_ROWS


async def test_join_anti_budget_check_after_qualification() -> None:
    """Blocker #5: left_anti with many excluded rows then qualifying rows."""
    from grafy_workbench.table.join_tables import MAX_JOIN_OUTPUT_ROWS

    # Right table is empty, so ALL left rows qualify for left_anti.
    # Use exactly MAX_JOIN_OUTPUT_ROWS rows — should succeed.
    left_exact = _table(
        [("k", TableValueType.INTEGER)],
        [{"k": i} for i in range(MAX_JOIN_OUTPUT_ROWS)],
    )
    empty_right = _table([("k", TableValueType.INTEGER)], [])
    config = JoinTablesConfig(how="left_anti", keys=(JoinKey(left="k", right="k"),))

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left_exact, right=empty_right)
    )

    assert len(result.table.rows) == MAX_JOIN_OUTPUT_ROWS


async def test_join_safe_column_id_strips_trailing_whitespace() -> None:
    """Blocker #4: truncated column ID with internal space is stripped."""
    # Create a 255-char ID where the truncation point lands on a space
    base = "a" * 200 + " " + "b" * 54  # 255 chars, space at position 200
    left = _table(
        [("id", TableValueType.INTEGER), (base, TableValueType.TEXT)],
        [{"id": 1, base: "left"}],
    )
    right = _table(
        [("id", TableValueType.INTEGER), (base, TableValueType.TEXT)],
        [{"id": 1, base: "right"}],
    )
    config = JoinTablesConfig(
        how="inner", keys=(JoinKey(left="id", right="id"),), right_prefix="r_"
    )

    result = await JoinTablesNode().run(
        _context(), config, JoinTablesInput(left=left, right=right)
    )

    col_ids = [c.id for c in result.table.columns]
    # All IDs must be valid (no trailing whitespace, <= 255 chars, unique)
    for cid in col_ids:
        assert len(cid) <= 255
        assert cid == cid.strip(), f"Column ID {cid!r} has trailing whitespace"
    assert len(col_ids) == len(set(col_ids))


@pytest.mark.parametrize("both", [False, True])
async def test_join_requires_one_right_source(both: bool) -> None:
    scans = RefSequence[JpegFile](
        artifact_type="file.jpeg", schema_version=1, item_refs=[]
    )
    inputs = JoinTablesInput(
        left=_left_table(),
        right=_right_table() if both else None,
        scans=scans if both else None,
    )

    with pytest.raises(UserFacingNodeError, match="exactly one"):
        await JoinTablesNode().run(
            _context(), JoinTablesConfig(match_by="position"), inputs
        )


async def test_join_matches_original_filename_and_keeps_scan_identity(
    tmp_path: Path,
) -> None:
    context = _context()
    uow = InMemoryUnitOfWork()
    values = ArtifactValues(
        (),
        uow=uow,
        storage=LocalFileObjectStore(tmp_path),
        bucket="test",
        storage_backend="local",
    )
    scan = ArtifactObject(
        workspace_id=context.workspace_id,
        artifact_type="file.jpeg",
        schema_version=1,
        content_type="image/jpeg",
        metadata={"original_filename": "folder/section-a.jpg"},
    )
    async with uow:
        await uow.artifacts.add(scan)
        await uow.commit()
    scans = RefSequence[JpegFile].from_key(key=scan.ref().key(), item_refs=[scan.ref()])
    left = _table(
        [("file", TableValueType.TEXT)],
        [{"file": "other.jpg"}, {"file": "section-a.jpg"}],
    )

    result = await JoinTablesNode(values).run(
        context,
        JoinTablesConfig(how="left", keys=(JoinKey(left="file", right="filename"),)),
        JoinTablesInput(left=left, scans=scans),
    )

    assert [row["position"] for row in result.table.rows] == [None, 1]
    assert context.output_lineage["table"].mappings[-1] == PortExplicitLineage(
        input_port="scans",
        input_index=0,
        item_kind="item",
        pairs=((1, 0),),
        role="right",
    )
