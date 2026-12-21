from uuid import uuid4

import pytest

from grafy_core.artifacts.lineage import PortExplicitLineage, PortIdentityLineage
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType
from grafy_core.nodes import NodeExecutionContext, UserFacingNodeError
from grafy_workbench.table.expand_abbreviations import (
    AbbreviationRule,
    ExpandAbbreviationsConfig,
    ExpandAbbreviationsInput,
    ExpandAbbreviationsNode,
)
from grafy_workbench.table.merge_by_key import (
    ColumnStrategyRule,
    MergeByKeyConfig,
    MergeByKeyInput,
    MergeByKeyNode,
)
from grafy_workbench.table.split_records import (
    SplitRecordsConfig,
    SplitRecordsInput,
    SplitRecordsNode,
    SplitSubcategoryRule,
)


def _table(rows: list[dict[str, TableValue]]) -> Table:
    columns: list[TableColumn] = []
    for key in rows[0]:
        kind = TableValueType.TEXT
        if any(isinstance(row[key], list) for row in rows):
            kind = TableValueType.JSON
        elif any(isinstance(row[key], bool) for row in rows):
            kind = TableValueType.BOOLEAN
        columns.append(TableColumn(id=key, title=key, value_type=kind))
    return Table(columns=columns, rows=rows)


async def test_merge_assembles_fragments_and_keeps_source_order() -> None:
    context = NodeExecutionContext(workspace_id=uuid4())
    table = _table(
        [
            dict(
                id="L2",
                name="Arch. Lublin",
                page="1",
                source="printed",
                text="A",
                items=["books"],
                tags="a",
                end="x",
            ),
            dict(
                id="L2",
                name="Arch. Lublin",
                page="2",
                source="handwritten",
                text="B",
                items=["maps"],
                tags="a",
                end="y",
            ),
            dict(
                id="L2",
                name="Arch. Lublin",
                page="3",
                source="printed",
                text="C",
                items=[],
                tags="b",
                end="z",
            ),
            dict(
                id="L1",
                name="Bibl. Lublin",
                page="3",
                source="printed",
                text="D",
                items=[],
                tags="a",
                end="z",
            ),
        ]
    )
    config = MergeByKeyConfig(
        key_column="id",
        column_strategies=(
            ColumnStrategyRule(column="text", strategy="join_text"),
            ColumnStrategyRule(column="page", strategy="page_range"),
            ColumnStrategyRule(column="source", strategy="mixed_source_kind"),
            ColumnStrategyRule(column="tags", strategy="join_unique"),
            ColumnStrategyRule(column="end", strategy="last"),
        ),
        consistency_columns=["name"],
    )

    result = await MergeByKeyNode().run(context, config, MergeByKeyInput(table=table))

    merged, single = result.table.rows
    assert merged == dict(
        id="L2",
        name="Arch. Lublin",
        page="1–3",
        source="mixed",
        text="A\nB\nC",
        items=["books", "maps"],
        tags="a; b",
        end="z",
        _fragment_count=3,
        _boundary_status="merged",
        _needs_review=False,
        _continuity_issues="",
    )
    assert single["id"] == "L1"
    assert single["_boundary_status"] == "complete"
    assert result.issues.rows == []
    assert context.output_lineage["table"].mappings == (
        PortExplicitLineage(
            input_port="table", item_kind="row", pairs=((0, 0), (0, 1), (0, 2), (1, 3))
        ),
    )


async def test_review_issues_across_non_adjacent_fragments() -> None:
    context = NodeExecutionContext(workspace_id=uuid4())
    table = _table(
        [
            dict(id="L", name="A", note=None),
            dict(id="M", name="B", note=""),
            dict(id="L", name="C", note="Check name"),
        ]
    )
    config = MergeByKeyConfig(
        key_column="id", note_column="note", consistency_columns=["name"]
    )

    result = await MergeByKeyNode().run(context, config, MergeByKeyInput(table=table))

    assert [row["issue_code"] for row in result.issues.rows] == [
        "non_contiguous",
        "inconsistent",
        "note",
    ]
    assert [row["_needs_review"] for row in result.table.rows] == [True, False]
    assert "Check name" in str(result.table.rows[0]["_continuity_issues"])
    assert context.output_lineage["issues"].mappings == (
        PortExplicitLineage(
            input_port="table",
            item_kind="row",
            pairs=((0, 0), (0, 2), (1, 0), (1, 2), (2, 2)),
        ),
    )
    assert context.output_lineage["table"].mappings == (
        PortExplicitLineage(
            input_port="table", item_kind="row", pairs=((0, 0), (0, 2), (1, 1))
        ),
    )


async def test_abbreviation_inventory_preserves_raw_and_flags_ambiguity() -> None:
    context = NodeExecutionContext(workspace_id=uuid4())
    source = "  Bibl. T-wa w. Lublinie ks. D. O. K. rzym.-kat.  "
    table = _table(
        [dict(name=source), dict(name="Arch. T-wa OO. Uniw."), dict(name=None)]
    )
    dictionary = _table(
        [
            dict(abbreviation="Bibl.", expansion="Biblioteka", ambiguous=False),
            dict(abbreviation="ks.", expansion="ksiądz", ambiguous=True),
            dict(abbreviation="Arch.", expansion="Archiwum", ambiguous=False),
        ]
    )
    config = ExpandAbbreviationsConfig(
        columns=["name"],
        dictionary_ambiguous_column="ambiguous",
        inline_rules=(
            AbbreviationRule(abbreviation="Bibl.", expansion="Bibljoteka"),
            AbbreviationRule(abbreviation="T-wa", expansion="Towarzystwa"),
        ),
    )

    result = await ExpandAbbreviationsNode().run(
        context, config, ExpandAbbreviationsInput(table=table, dictionary=dictionary)
    )

    first, second, third = result.table.rows
    assert first["name_raw"] == table.rows[0]["name"] == source
    assert (
        first["name"]
        == "  Bibljoteka Towarzystwa w. Lublinie ks. D. O. K. rzym.-kat.  "
    )
    assert first["_unknown_abbreviations"] == ["ks.", "D. O. K.", "rzym.-kat."]
    assert second["name"] == "Archiwum Towarzystwa OO. Uniw."
    assert second["_unknown_abbreviations"] == ["OO.", "Uniw."]
    assert third["name"] is third["name_raw"] is None
    assert result.abbreviations.rows[0]["abbreviation"] == "T-wa"
    assert result.abbreviations.rows[0]["count"] == 2
    mapping = context.output_lineage["abbreviations"].mappings[0]
    assert isinstance(mapping, PortExplicitLineage)
    assert mapping.pairs[:2] == ((0, 0), (0, 1))
    statuses = {str(r["abbreviation"]): r["status"] for r in result.abbreviations.rows}
    assert statuses["ks."] == "ambiguous"
    assert statuses["D. O. K."] == "unknown"
    assert statuses["Bibl."] == "expanded"
    assert "w." not in statuses
    assert context.output_lineage["table"].mappings == (
        PortIdentityLineage(input_port="table", item_kind="row", count=3),
    )


@pytest.mark.parametrize(
    "rule",
    [
        AbbreviationRule(abbreviation="ks.", expansion="ksiądz", ambiguous=True),
        AbbreviationRule(abbreviation="ks."),
        AbbreviationRule(abbreviation="ks.", expansion="  "),
    ],
)
async def test_ambiguous_inline_rules_preserve_the_token_for_review(
    rule: AbbreviationRule,
) -> None:
    config = ExpandAbbreviationsConfig(columns=["name"], inline_rules=(rule,))
    inputs = ExpandAbbreviationsInput(table=_table([dict(name="ks. Jan")]))

    result = await ExpandAbbreviationsNode().run(
        NodeExecutionContext(workspace_id=uuid4()), config, inputs
    )

    assert result.table.rows[0]["name"] == "ks. Jan"
    assert result.table.rows[0]["_unknown_abbreviations"] == ["ks."]
    assert result.abbreviations.rows[0]["status"] == "ambiguous"


async def test_empty_suffix_writes_normalized_column_without_recursive_replacement() -> (
    None
):
    table = _table([dict(name="Arch. SuperArch.")])
    config = ExpandAbbreviationsConfig(
        columns=["name"],
        raw_suffix="",
        inline_rules=(
            AbbreviationRule(abbreviation="Arch.", expansion="Bibl."),
            AbbreviationRule(abbreviation="Bibl.", expansion="Biblioteka"),
        ),
        detect_pattern=r"\bArch\.",
    )

    result = await ExpandAbbreviationsNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        config,
        ExpandAbbreviationsInput(table=table),
    )

    assert result.table.rows == [
        {
            "name": "Arch. SuperArch.",
            "name_normalized": "Bibl. SuperArch.",
            "_unknown_abbreviations": [],
        }
    ]


_RULES = [
    SplitSubcategoryRule(subcategory="archive", pattern=r"\b(?:archiwum|arch\.)"),
    SplitSubcategoryRule(
        subcategory="library",
        pattern=r"\b(?:bibljotek\w*|bibliotek\w*|bibl\.|księgozbi\w*)",
    ),
]


async def test_split_group_and_item_buckets_share_owner_without_repeating_history() -> (
    None
):
    context = NodeExecutionContext(workspace_id=uuid4())
    table = _table(
        [
            dict(
                record_id="A",
                category="private_collection",
                place="Lulińce",
                name="Jakubowski",
                owner_name=None,
                contents=[
                    {"label": "Archiwum", "items": ["Akta"]},
                    {
                        "label": None,
                        "items": ["Bibljoteka 500 tomów", "Portrety", "Arch. listy"],
                    },
                ],
                history=["H"],
                losses=["L"],
                bibliography=["B"],
            ),
            dict(
                record_id="B",
                category="private_collection",
                place="Lubostroń",
                name="Dwór",
                owner_name="Skórzewscy",
                contents=[{"label": "Biblioteka", "items": ["Tomy"]}],
                history=[],
                losses=[],
                bibliography=[],
            ),
            dict(
                record_id="C",
                category="museum",
                place="Lublin",
                name="Muzeum",
                owner_name=None,
                contents=[],
                history=[],
                losses=[],
                bibliography=[],
            ),
        ]
    )

    result = await SplitRecordsNode().run(
        context, SplitRecordsConfig(rules=_RULES), SplitRecordsInput(table=table)
    )

    archive, library, art, other, museum = result.table.rows
    assert [r["record_id"] for r in result.table.rows] == [
        "A::archive",
        "A::library",
        "A::private_collection",
        "B",
        "C",
    ]
    assert archive["contents"] == [
        {"label": "Archiwum", "items": ["Akta"]},
        {"label": None, "items": ["Arch. listy"]},
    ]
    assert library["contents"] == [{"label": None, "items": ["Bibljoteka 500 tomów"]}]
    assert art["contents"] == [{"label": None, "items": ["Portrety"]}]
    for row in (archive, library, art):
        assert row["owner_name"] == "Jakubowski" and row["name"] is None
        assert row["group_id"] == "A" and row["place"] == "Lulińce"
    for column in ("history", "losses", "bibliography"):
        assert archive[column] == table.rows[0][column]
        assert library[column] == art[column] == []
    assert other == dict(table.rows[1], group_id="B", subcategory="library")
    assert museum == dict(table.rows[2], group_id=None, subcategory=None)
    assert context.output_lineage["table"].mappings == (
        PortExplicitLineage(
            input_port="table",
            item_kind="row",
            pairs=((0, 0), (1, 0), (2, 0), (3, 1), (4, 2)),
        ),
    )


@pytest.mark.parametrize(
    ("contents", "expected"),
    [
        (
            ["Biblioteka", "Archiwum", "Sztuka"],
            [["Biblioteka"], ["Archiwum"], ["Sztuka"]],
        ),
        ("Biblioteka | Archiwum | Sztuka", ["Biblioteka", "Archiwum", "Sztuka"]),
    ],
)
async def test_split_plain_holdings(
    contents: TableValue, expected: list[TableValue]
) -> None:
    table = _table(
        [
            dict(
                record_id="B",
                category="private_collection",
                name="Skórzewscy",
                owner_name="",
                contents=contents,
            )
        ]
    )

    result = await SplitRecordsNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        SplitRecordsConfig(rules=_RULES),
        SplitRecordsInput(table=table),
    )

    assert [row["contents"] for row in result.table.rows] == expected
    assert [row["subcategory"] for row in result.table.rows] == [
        "library",
        "archive",
        "private_collection",
    ]


async def test_split_distinguishes_numeric_keys_from_text_keys() -> None:
    table = Table(
        columns=[
            TableColumn(id="record_id", title="ID", value_type=TableValueType.MIXED),
            TableColumn(id="category", title="Category"),
            TableColumn(id="contents", title="Contents"),
        ],
        rows=[
            dict(record_id=1, category="private_collection", contents="Books"),
            dict(record_id="1", category="private_collection", contents="Maps"),
        ],
    )
    config = SplitRecordsConfig(move_name_to_owner_when_empty=False)

    result = await SplitRecordsNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        config,
        SplitRecordsInput(table=table),
    )

    assert [row["record_id"] for row in result.table.rows] == [1, "1"]


async def test_split_rejects_incompatible_name_and_owner_columns() -> None:
    table = Table(
        columns=[
            TableColumn(id="record_id", title="ID"),
            TableColumn(id="category", title="Category"),
            TableColumn(id="contents", title="Contents"),
            TableColumn(id="name", title="Name", value_type=TableValueType.TEXT),
            TableColumn(
                id="owner_name", title="Owner", value_type=TableValueType.INTEGER
            ),
        ],
        rows=[
            dict(
                record_id=1,
                category="private_collection",
                contents="Books",
                name="Jan",
                owner_name=None,
            )
        ],
    )

    with pytest.raises(UserFacingNodeError, match="name.*text.*owner_name.*integer"):
        await SplitRecordsNode().run(
            NodeExecutionContext(workspace_id=uuid4()),
            SplitRecordsConfig(),
            SplitRecordsInput(table=table),
        )


async def test_split_rejects_generated_id_collision() -> None:
    table = _table(
        [
            dict(
                record_id="A",
                category="private_collection",
                contents="Archiwum | Portrety",
            ),
            dict(record_id="A::archive", category="archive", contents="Akta"),
        ]
    )
    config = SplitRecordsConfig(move_name_to_owner_when_empty=False, rules=_RULES)

    with pytest.raises(UserFacingNodeError, match="Duplicate output key"):
        await SplitRecordsNode().run(
            NodeExecutionContext(workspace_id=uuid4()),
            config,
            SplitRecordsInput(table=table),
        )
