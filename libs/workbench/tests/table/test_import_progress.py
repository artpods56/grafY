"""Spreadsheet imports report the read."""

import csv

import pytest
from pydantic import ValidationError

from grafy_core.artifacts.documents import CsvFile
from grafy_core.nodes import MAX_NODE_ERROR_MESSAGE_LENGTH, UserFacingNodeError
from grafy_workbench.table.import_file import (
    ImportTableNode,
    TableFileImportError,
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


@pytest.mark.asyncio
async def test_spreadsheet_import_error_is_user_facing() -> None:
    reporter = Reporter()
    spreadsheet = CsvFile.from_content(
        b"\xff", content_type="text/csv", filename="invalid.csv"
    )

    with pytest.raises(TableFileImportError) as raised:
        await ImportTableNode().run(
            context_for(reporter),
            TableImportConfig(),
            TableImportInput(file=spreadsheet),
        )

    assert isinstance(raised.value, UserFacingNodeError)
    assert raised.value.__cause__ is not None
    assert str(raised.value) == "CSV files must use UTF-8 encoding"


@pytest.mark.parametrize(
    "content, cause, hint",
    [
        (b"name\n" + b"x" * 131_073, csv.Error, "CSV line 2"),
        (b"x" * 1_025 + b"\nvalue", ValidationError, "column titles"),
    ],
    ids=["oversized-field", "oversized-header"],
)
async def test_spreadsheet_import_wraps_parse_and_validation_errors(
    content: bytes, cause: type[Exception], hint: str
) -> None:
    spreadsheet = CsvFile.from_content(
        content, content_type="text/csv", filename="invalid.csv"
    )
    inputs = TableImportInput(file=spreadsheet)
    config = TableImportConfig(delimiter=",")

    with pytest.raises(TableFileImportError) as raised:
        await ImportTableNode().run(context_for(Reporter()), config, inputs)

    assert isinstance(raised.value.__cause__, cause)
    assert hint in str(raised.value)
    assert len(str(raised.value)) < MAX_NODE_ERROR_MESSAGE_LENGTH
