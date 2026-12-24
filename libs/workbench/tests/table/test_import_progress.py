"""Spreadsheet imports report the read."""

from grafy_core.artifacts.documents import CsvFile
from grafy_workbench.table.import_file import (
    ImportTableNode,
    TableImportConfig,
    TableImportInput,
)
from grafy_testkit.fakes.progress import Reporter, context_for, messages_of


async def test_spreadsheet_import_reports_the_read() -> None:
    reporter = Reporter()
    spreadsheet = CsvFile.from_content(
        b"name,score\nAlpha,1\n",
        content_type="text/csv",
        filename="scores.csv",
    )
    output = await ImportTableNode().run(
        context_for(reporter),
        TableImportConfig(),
        TableImportInput(file=spreadsheet),
    )
    assert output.table.rows[0]["column_1"] == "Alpha"
    assert messages_of(reporter) == ["Reading spreadsheet…"]
