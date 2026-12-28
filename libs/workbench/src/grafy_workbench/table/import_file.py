import asyncio
import csv
from collections import Counter
from datetime import date, datetime
from decimal import Decimal
from hashlib import sha256
from io import BytesIO, StringIO
from typing import Annotated, cast, final, override

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ui import field_ui, when_port_artifact_type
from grafy_core.artifacts.documents import CsvFile, XlsxFile
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.plugins import NodeCachePolicy
from grafy_core.contracts.table import (
    MAX_TABLE_COLUMNS,
    Table,
    TableColumn,
    TableValue,
    TableValueType,
)

from openpyxl import load_workbook
from pydantic import (
    Field,
    StrictBool,
    StrictInt,
    StrictStr,
    ValidationError,
    field_validator,
)

from grafy_workbench.table.declaration import TABLES
from grafy_workbench.table.relational_helpers import MAX_COLUMN_ID_LENGTH


class TableFileImportError(UserFacingNodeError):
    pass


_HANDLE_READ_LIMIT = 256 * 1024 * 1024


def _table_value(value: object) -> TableValue:
    if value is None or isinstance(value, str | bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return value
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, datetime | date):
        return value.isoformat()
    return str(value)


def _inferred_table_value_type(values: list[TableValue]) -> TableValueType:
    observed: set[TableValueType] = set()
    for value in values:
        if value is None:
            continue
        if isinstance(value, bool):
            observed.add(TableValueType.BOOLEAN)
        elif isinstance(value, int):
            observed.add(TableValueType.INTEGER)
        elif isinstance(value, float):
            observed.add(TableValueType.NUMBER)
        elif isinstance(value, str):
            observed.add(TableValueType.TEXT)
        else:
            observed.add(TableValueType.JSON)
    if not observed:
        return TableValueType.UNKNOWN
    if observed <= {TableValueType.INTEGER, TableValueType.NUMBER}:
        return (
            TableValueType.INTEGER
            if observed == {TableValueType.INTEGER}
            else TableValueType.NUMBER
        )
    return next(iter(observed)) if len(observed) == 1 else TableValueType.MIXED


def _import_columns(header: list[object], column_count: int) -> list[TableColumn]:
    if column_count > MAX_TABLE_COLUMNS:
        raise TableFileImportError(
            f"The imported file exceeds the limit of {MAX_TABLE_COLUMNS} columns."
        )

    titles = ["" if cell is None else str(cell).strip() for cell in header]
    titles.extend([""] * (column_count - len(header)))
    titles = [title or f"Column {i}" for i, title in enumerate(titles, 1)]
    counts = Counter(titles)
    # Reserve every title first so generated IDs never shadow a real header.
    taken = set(titles)
    suffix_budget = len(f"__{column_count}")
    next_index: Counter[str] = Counter()
    columns: list[TableColumn] = []
    for title in titles:
        column_id = title
        if counts[title] > 1 or len(title) > MAX_COLUMN_ID_LENGTH:
            base = title
            if len(base) > MAX_COLUMN_ID_LENGTH - suffix_budget:
                base = f"column_{sha256(title.encode()).hexdigest()[:16]}"
            while True:
                next_index[base] += 1
                column_id = f"{base}__{next_index[base]}"
                if column_id not in taken:
                    break
            taken.add(column_id)
        columns.append(TableColumn(id=column_id, title=title))
    return columns


def _table_from_matrix(matrix: list[list[object]], config: TableImportConfig) -> Table:
    header_index = config.header_row - 1
    if header_index >= len(matrix):
        raise TableFileImportError(
            f"Header row {config.header_row} is outside the imported file."
        )
    data_rows = matrix[header_index + 1 :]
    column_count = max(
        [len(matrix[header_index]), *(len(row) for row in data_rows)],
        default=0,
    )
    if column_count == 0:
        raise TableFileImportError("The imported file does not contain any columns")

    columns = _import_columns(matrix[header_index], column_count)
    rows: list[dict[str, TableValue]] = []
    for raw_row in data_rows:
        values = [
            _table_value(raw_row[column_index] if column_index < len(raw_row) else None)
            for column_index in range(column_count)
        ]
        if config.skip_empty_rows and all(
            value is None or value == "" for value in values
        ):
            continue
        rows.append(
            {column.id: value for column, value in zip(columns, values, strict=True)}
        )

    typed_columns = [
        column.model_copy(
            update={
                "value_type": _inferred_table_value_type(
                    [row[column.id] for row in rows]
                )
            }
        )
        for column in columns
    ]
    return Table(columns=typed_columns, rows=rows)


def _csv_matrix(content: bytes, config: TableImportConfig) -> list[list[object]]:
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise TableFileImportError("CSV files must use UTF-8 encoding") from exc
    delimiter = config.delimiter
    if delimiter is None:
        try:
            delimiter = csv.Sniffer().sniff(text[:16_384]).delimiter
            # Sniffer can split a single column on a shared letter or space.
            if delimiter.isalnum() or delimiter == " ":
                delimiter = ","
        except csv.Error:
            delimiter = ","
    reader = csv.reader(StringIO(text), delimiter=delimiter)
    try:
        return [cast(list[object], row) for row in reader]
    except csv.Error as exc:
        raise TableFileImportError(
            f"Could not read CSV line {reader.line_num}. Check the delimiter and field lengths."
        ) from exc


def _xlsx_matrix(
    content: bytes,
    *,
    sheet_name: str | None,
) -> list[list[object]]:
    try:
        workbook = load_workbook(
            filename=BytesIO(content),
            read_only=True,
            data_only=True,
        )
    except Exception as exc:
        raise TableFileImportError("The file is not a readable XLSX workbook") from exc
    try:
        if sheet_name is not None:
            if sheet_name not in workbook.sheetnames:
                raise TableFileImportError(
                    "The workbook has no worksheet with the requested name"
                )
            worksheet = workbook[sheet_name]
        else:
            worksheet = workbook.active
        if worksheet is None:
            raise TableFileImportError("The workbook does not have an active worksheet")
        return [
            [cast(object, value) for value in row]
            for row in worksheet.iter_rows(values_only=True)
        ]
    finally:
        workbook.close()


class TableImportConfig(NodeConfig):
    delimiter: StrictStr | None = Field(
        default=None,
        min_length=1,
        max_length=1,
        description=(
            "CSV delimiter. Leave empty to detect it from the file. "
            "Set a space, letter or digit explicitly if it separates columns."
        ),
        json_schema_extra=field_ui(
            advanced=True,
            visible_when=when_port_artifact_type("file", not_in=("file.xlsx@1",)),
        ),
    )
    header_row: StrictInt = Field(
        default=1,
        ge=1,
        description=(
            "One-based header row. Unique titles become column IDs. "
            "Repeated titles get numbered IDs."
        ),
    )
    sheet_name: StrictStr | None = Field(
        default=None,
        min_length=1,
        max_length=255,
        description="XLSX worksheet name. Leave empty to use the active sheet.",
        json_schema_extra=field_ui(
            visible_when=when_port_artifact_type("file", not_in=("file.csv@1",))
        ),
    )
    skip_empty_rows: StrictBool = Field(
        default=True, json_schema_extra=field_ui(advanced=True, widget="switch")
    )

    @field_validator("sheet_name")
    @classmethod
    def validate_sheet_name(cls, value: str | None) -> str | None:
        if value is not None and value != value.strip():
            raise ValueError("sheet_name must not have surrounding whitespace")
        return value


class TableImportInput(NodeInput):
    file: Annotated[
        CsvFile | XlsxFile,
        Field(title="Spreadsheet", description="A CSV or Excel file."),
    ]


class TableImportOutput(NodeOutput):
    table: Annotated[
        Table,
        Field(
            title="Table",
            description="The rows and columns from that file.",
        ),
    ]


def _read_table(content: bytes, config: TableImportConfig, *, is_csv: bool) -> Table:
    if is_csv:
        matrix = _csv_matrix(content, config)
    else:
        matrix = _xlsx_matrix(content, sheet_name=config.sheet_name)
    try:
        return _table_from_matrix(matrix, config)
    except ValidationError as exc:
        raise TableFileImportError(
            "Invalid spreadsheet data. Check column titles (at most 1,024 characters) and table dimensions."
        ) from exc


@TABLES.node(
    operator_id="table.import",
    version=1,
    title="Read a spreadsheet",
    cache_policy=NodeCachePolicy.NEVER,
)
@final
class ImportTableNode(Node[TableImportConfig, TableImportInput, TableImportOutput]):
    """Reads a CSV or Excel file into a table."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: TableImportConfig,
        inputs: TableImportInput,
        /,
    ) -> TableImportOutput:
        await context.progress("Reading spreadsheet…")
        content = await inputs.file.read(max_bytes=_HANDLE_READ_LIMIT)
        table = await asyncio.to_thread(
            _read_table, content, config, is_csv=isinstance(inputs.file, CsvFile)
        )
        return TableImportOutput(table=table)
