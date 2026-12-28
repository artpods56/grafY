import csv
from io import BytesIO, StringIO
from uuid import uuid4

import pytest
from openpyxl import Workbook

from grafy_core.artifacts.documents import CsvFile, XlsxFile
from grafy_core.contracts.table import (
    MAX_TABLE_COLUMNS,
    TableColumnLookupError,
    resolve_table_column,
)
from grafy_core.nodes import NodeExecutionContext
from grafy_workbench.table.import_file import (
    ImportTableNode,
    TableFileImportError,
    TableImportConfig,
    TableImportInput,
)


def _spreadsheet(kind: str, *rows: list[str]) -> TableImportInput:
    if kind == "csv":
        text = StringIO()
        csv.writer(text).writerows(rows)
        file = CsvFile.from_content(
            text.getvalue().encode(),
            content_type=CsvFile.media_type,
            filename="data.csv",
        )
    else:
        workbook = Workbook()
        sheet = workbook.active
        assert sheet is not None
        for row in rows:
            sheet.append(row)
        buffer = BytesIO()
        workbook.save(buffer)
        workbook.close()
        file = XlsxFile.from_content(
            buffer.getvalue(), content_type=XlsxFile.media_type, filename="data.xlsx"
        )
    return TableImportInput(file=file)


@pytest.mark.parametrize("kind", ["csv", "xlsx"])
class TestSpreadsheetColumns:
    async def test_duplicate_and_missing_headers_keep_every_value(
        self, kind: str
    ) -> None:
        context = NodeExecutionContext(workspace_id=uuid4())
        config = TableImportConfig()
        inputs = _spreadsheet(kind, [" City ", "City", " "], ["A", "B", "C", "D"])

        result = await ImportTableNode().run(context, config, inputs)

        assert [column.title for column in result.table.columns] == [
            "City",
            "City",
            "Column 3",
            "Column 4",
        ]
        assert result.table.rows == [
            {"City__1": "A", "City__2": "B", "Column 3": "C", "Column 4": "D"}
        ]

    async def test_header_ids_follow_the_same_values_after_reordering(
        self, kind: str
    ) -> None:
        context = NodeExecutionContext(workspace_id=uuid4())
        config = TableImportConfig(header_row=2, delimiter=",")
        node = ImportTableNode()
        original = _spreadsheet(
            kind, ["Notes"], [" Site / Łódź ", "id", "ID"], ["A", "x", "y"]
        )
        reordered = _spreadsheet(
            kind, ["Notes"], ["ID", "Site / Łódź", " id "], ["y", "A", "x"]
        )

        before = await node.run(context, config, original)
        after = await node.run(context, config, reordered)

        assert [column.id for column in before.table.columns] == [
            "Site / Łódź",
            "id",
            "ID",
        ]
        assert [column.id for column in after.table.columns] == [
            "ID",
            "Site / Łódź",
            "id",
        ]
        assert all(column.id == column.title for column in after.table.columns)
        assert (
            before.table.rows
            == after.table.rows
            == [{"Site / Łódź": "A", "id": "x", "ID": "y"}]
        )

    async def test_generated_ids_never_shadow_a_real_header(self, kind: str) -> None:
        context = NodeExecutionContext(workspace_id=uuid4())
        inputs = _spreadsheet(kind, ["City", "City", "City__1"], ["A", "B", "C"])

        result = await ImportTableNode().run(context, TableImportConfig(), inputs)

        assert result.table.rows == [{"City__2": "A", "City__3": "B", "City__1": "C"}]
        with pytest.raises(TableColumnLookupError, match="ambiguous"):
            resolve_table_column(result.table.columns, "City")

    async def test_long_headers_with_a_common_prefix_survive_reordering(
        self, kind: str
    ) -> None:
        context = NodeExecutionContext(workspace_id=uuid4())
        node = ImportTableNode()
        config = TableImportConfig()
        first, second = "x" * 1023 + "a", "x" * 1023 + "b"
        original = _spreadsheet(kind, [first, second], ["A", "B"])
        reordered = _spreadsheet(kind, [second, first], ["B", "A"])

        before = await node.run(context, config, original)
        after = await node.run(context, config, reordered)

        assert [c.title for c in before.table.columns] == [first, second]
        assert before.table.rows == after.table.rows

    async def test_missing_header_row_identifies_the_requested_row(
        self, kind: str
    ) -> None:
        context = NodeExecutionContext(workspace_id=uuid4())
        config = TableImportConfig(header_row=2)
        inputs = _spreadsheet(kind, ["Notes"])

        with pytest.raises(TableFileImportError, match="Header row 2 is outside"):
            await ImportTableNode().run(context, config, inputs)


@pytest.mark.parametrize(
    ("title", "value"), [("Name", "Rome"), ("First name", "Anna Maria")]
)
async def test_csv_detection_keeps_single_column_header_ids(
    title: str, value: str
) -> None:
    context = NodeExecutionContext(workspace_id=uuid4())
    config = TableImportConfig()
    inputs = _spreadsheet("csv", [title], [value])

    result = await ImportTableNode().run(context, config, inputs)

    assert result.table.rows == [{title: value}]


async def test_csv_header_ids_respect_an_explicit_space_delimiter() -> None:
    context = NodeExecutionContext(workspace_id=uuid4())
    config = TableImportConfig(delimiter=" ")
    inputs = _spreadsheet("csv", ["First Last"], ["Anna Smith"])

    result = await ImportTableNode().run(context, config, inputs)

    assert result.table.rows == [{"First": "Anna", "Last": "Smith"}]


async def test_import_rejects_more_columns_than_a_table_can_hold() -> None:
    context = NodeExecutionContext(workspace_id=uuid4())
    config = TableImportConfig(delimiter=",")
    inputs = _spreadsheet("csv", [str(i) for i in range(MAX_TABLE_COLUMNS + 1)])

    with pytest.raises(
        TableFileImportError, match=f"limit of {MAX_TABLE_COLUMNS} columns"
    ):
        await ImportTableNode().run(context, config, inputs)
