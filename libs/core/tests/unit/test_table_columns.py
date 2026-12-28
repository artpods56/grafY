import pytest

from grafy_core.contracts.table import (
    TableColumn,
    TableColumnLookupError,
    resolve_lineage_column,
    resolve_table_column,
)

COLUMNS = [
    TableColumn(id="column_1", title="name"),
    TableColumn(id="name", title="Name in the source"),
    TableColumn(id="column_3", title="wkt"),
    TableColumn(id="column_4", title="note"),
    TableColumn(id="column_5", title="note"),
]


def test_an_exact_id_wins_over_another_columns_title() -> None:
    assert resolve_table_column(COLUMNS, "name") == "name"
    assert resolve_table_column(COLUMNS, "column_4") == "column_4"


def test_a_unique_title_names_its_column() -> None:
    assert resolve_table_column(COLUMNS, "wkt") == "column_3"


def test_titles_match_exactly() -> None:
    with pytest.raises(TableColumnLookupError, match="no column id or title 'WKT'"):
        resolve_table_column(COLUMNS, "WKT")


def test_a_shared_title_is_refused_and_names_the_ids_to_use() -> None:
    with pytest.raises(
        TableColumnLookupError,
        match=r"'note' is ambiguous; use one of the column ids \['column_4', 'column_5'\]",
    ):
        resolve_table_column(COLUMNS, "note")


@pytest.mark.parametrize(
    ("reference", "expected"), [("wkt", "column_3"), ("column_4", "column_4")]
)
def test_python_lineage_accepts_an_unambiguous_title_or_id(
    reference: str, expected: str
) -> None:
    resolved = resolve_lineage_column(COLUMNS, reference)

    assert resolved == expected


def test_python_lineage_counts_a_column_with_its_own_title_only_once() -> None:
    columns = [TableColumn(id="nr", title="nr")]

    resolved = resolve_lineage_column(columns, "nr")

    assert resolved == "nr"


@pytest.mark.parametrize(
    ("reference", "choices"),
    [("name", ["column_1", "name"]), ("note", ["column_4", "column_5"])],
)
def test_python_lineage_rejects_conflicting_references(
    reference: str, choices: list[str]
) -> None:
    with pytest.raises(TableColumnLookupError, match="ambiguous") as error:
        resolve_lineage_column(COLUMNS, reference)

    assert "lineage.column_id" in str(error.value)
    assert str(choices) in str(error.value)


def test_python_can_target_an_id_shadowed_by_a_title() -> None:
    resolved = resolve_lineage_column(COLUMNS, "name", explicit_id=True)

    assert resolved == "name"


def test_python_explicit_id_never_falls_back_to_a_title() -> None:
    with pytest.raises(TableColumnLookupError, match="no column id 'wkt'"):
        resolve_lineage_column(COLUMNS, "wkt", explicit_id=True)


def test_long_repeated_titles_leave_room_for_the_column_ids() -> None:
    title = "ą" * 1024
    columns = [TableColumn(id=key, title=title) for key in ("first", "last")]

    with pytest.raises(TableColumnLookupError) as error:
        resolve_lineage_column(columns, title)

    assert str(error.value).index("['first', 'last']") < 300
