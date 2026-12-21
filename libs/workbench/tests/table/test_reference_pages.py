"""Compatibility with the unmodified v0.4.0 experiment when available locally.

The RunService test also carries a self-contained schema and prompt fixture.
"""

import hashlib
import json
from pathlib import Path
from uuid import uuid4

import pytest

from grafy_core.contracts.schema import JsonData
from grafy_core.contracts.table import Table, TableValueType
from grafy_core.nodes import NodeExecutionContext
from grafy_workbench.extract.continuity import check_continuity, id_pattern
from grafy_workbench.extract.page_prompt import page_prompt
from grafy_workbench.extract.sequence import ExtractSequenceConfig
from grafy_workbench.extract.sequence_config import ContinuityFieldMatch
from grafy_workbench.schema.import_schema import (
    ImportSchemaConfig,
    ImportSchemaInput,
    ImportSchemaNode,
)
from grafy_workbench.table.expand_abbreviations import (
    AbbreviationRule,
    ExpandAbbreviationsConfig,
    ExpandAbbreviationsInput,
    ExpandAbbreviationsNode,
)
from grafy_workbench.table.from_structured import (
    MakeTableConfig,
    MakeTableInput,
    MakeTableNode,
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


@pytest.fixture
def experiment() -> Path:
    root = Path.home() / "Downloads" / "chwalewik-agent-experiment"
    if not root.is_dir():
        pytest.skip("Local v0.4.0 experiment unavailable")
    return root


async def test_real_pages_continuity_projection_and_assembly(experiment: Path) -> None:
    raw = (experiment / "schema.json").read_text()
    context = NodeExecutionContext(workspace_id=uuid4())
    schema = await ImportSchemaNode().run(
        context,
        ImportSchemaConfig(schema_text=raw),
        ImportSchemaInput(),
    )
    config = ExtractSequenceConfig(
        check_continuity=True,
        volume_number=1,
        match_fields=(
            ContinuityFieldMatch(context_field="open_record_name", record_field="name"),
            ContinuityFieldMatch(
                context_field="open_record_category", record_field="category"
            ),
            ContinuityFieldMatch(
                context_field="open_record_owner_name", record_field="owner_name"
            ),
        ),
        new_id_prefix_template=r"^t{volume}:{filename}#(\d+)$",
    )
    projection = MakeTableConfig(
        explode_field="records", repeat_fields=["page", "context"]
    )
    previous = None
    tables: list[Table] = []

    for page in ("page-01", "page-02", "page-03"):
        data = JsonData(
            value=json.loads(
                (experiment / "outputs/pages" / f"{page}.json").read_text()
            )
        )

        issues = check_continuity(
            config, data.value, previous, id_pattern(config, f"{page}.png")
        )
        projected = await MakeTableNode().run(
            context,
            projection,
            MakeTableInput(data=data, json_schema=schema.json_schema),
        )

        assert issues == []
        assert projected.table.rows[0]["page.image_filename"] == f"{page}.png"
        types = {c.id: c.value_type for c in projected.table.columns}
        assert (
            types["context.open_record_category"]
            == types["category"]
            == TableValueType.TEXT
        )
        assert types["page.volume_number"] == TableValueType.INTEGER
        assert types["contents"] == TableValueType.JSON
        previous = JsonData.model_validate({"value": data.value["context"]}).value
        tables.append(projected.table)

    combined = Table(
        columns=tables[0].columns, rows=[row for table in tables for row in table.rows]
    )
    merged = await MergeByKeyNode().run(
        context,
        MergeByKeyConfig(
            key_column="record_id",
            column_strategies=(
                ColumnStrategyRule(column="source_page", strategy="page_range"),
                ColumnStrategyRule(column="source_text", strategy="join_text"),
            ),
            consistency_columns=["name", "category", "owner_name"],
        ),
        MergeByKeyInput(table=combined),
    )

    assert json.loads(schema.json_schema.value) == json.loads(raw)
    assert [len(t.rows) for t in tables] == [6, 7, 8]
    assert len(merged.table.rows) == 19
    assert merged.table.rows[5]["source_page"] == "338–339"
    assert merged.table.rows[5]["_fragment_count"] == 2
    assert merged.table.rows[11]["source_page"] == "339–340"
    assert merged.issues.rows == []

    expanded = await ExpandAbbreviationsNode().run(
        context,
        ExpandAbbreviationsConfig(
            columns=["name", "source_text"],
            inline_rules=(
                AbbreviationRule(abbreviation="Bibl.", expansion="Biblioteka"),
                AbbreviationRule(abbreviation="ks.", ambiguous=True),
            ),
        ),
        ExpandAbbreviationsInput(table=merged.table),
    )

    assert expanded.table.rows[9]["name_raw"] == "Bibl. miejska"
    assert expanded.table.rows[9]["name"] == "Biblioteka miejska"
    inventory = {
        str(r["abbreviation"]): r["status"] for r in expanded.abbreviations.rows
    }
    assert inventory["ks."] == "ambiguous"

    split = await SplitRecordsNode().run(
        context,
        SplitRecordsConfig(
            rules=[
                SplitSubcategoryRule(subcategory="library", pattern="^Bibljoteka"),
                SplitSubcategoryRule(subcategory="art", pattern="^Obrazy"),
            ]
        ),
        SplitRecordsInput(table=expanded.table),
    )

    parts = [row for row in split.table.rows if row["group_id"] == "t1:page-03.png#3"]
    assert [row["subcategory"] for row in parts] == [
        "library",
        "art",
        "private_collection",
    ]
    assert all(row["owner_name"] == "Lipski Wojciech" for row in parts)


# SHA-256 of the UTF-8 output of Jinja 3.1.6 Template.render, including whitespace.
@pytest.mark.parametrize(
    ("number", "digest"),
    [
        (1, "babb2fbd2142df9649ee54d246684c4416250a82808bf029b0d7881bc85b3ae9"),
        (2, "9a2937f7429072adc70d1ae862bef93b99aae605f56027bd28da1c255733370f"),
    ],
)
def test_real_prompt_matches_jinja(experiment: Path, number: int, digest: str) -> None:
    template = (experiment / "prompts/user.jinja2").read_text()
    previous = None
    if number == 2:
        previous = json.loads((experiment / "outputs/pages/page-01.json").read_text())[
            "context"
        ]

    result = page_prompt(
        template,
        filename=f"page-{number:02}.png",
        index=number - 1,
        volume=1,
        previous=previous,
        text="Archiwum Łódź" if previous else None,
        next_text="Następna karta" if previous else None,
        prev_text=None,
        retry_error=None,
    )

    assert hashlib.sha256(result.encode()).hexdigest() == digest
