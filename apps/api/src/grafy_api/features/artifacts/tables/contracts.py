import json
from dataclasses import dataclass
from typing import Annotated, Literal

from grafy_core.artifacts import ArtifactRef
from grafy_core.contracts.value_filters import MAX_VALUE_FILTERS
from grafy_core.contracts.table import TableIdentityHint, TablePage, TableValueType
from pydantic import BaseModel, ConfigDict, Field, StrictInt

from grafy_api.features.artifacts.contracts import (
    ArtifactExactMatchRow,
    ArtifactValueFilter,
)
from grafy_api.shared.http_models import ApiResponse


class TableColumnResponse(ApiResponse):
    id: str
    title: str
    value_type: TableValueType
    identity_hint: TableIdentityHint | None = None


class TableSchemaResponse(ApiResponse):
    columns: list[TableColumnResponse]
    total_rows: int = Field(ge=0)


class TableCellPreviewResponse(ApiResponse):
    display: str | float | bool | None
    truncated: bool
    original_length: int | None = Field(default=None, ge=0)

    @classmethod
    def from_value(
        cls,
        value: object,
        *,
        max_cell_characters: int,
    ) -> "TableCellPreviewResponse":
        if isinstance(value, int) and not isinstance(value, bool):
            display: str | float | bool | None = str(value)
        elif value is None or isinstance(value, str | float | bool):
            display = value
        else:
            display = json.dumps(
                value,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            )
        if not isinstance(display, str) or len(display) <= max_cell_characters:
            return cls(display=display, truncated=False)
        return cls(
            display=display[:max_cell_characters] + "…",
            truncated=True,
            original_length=len(display),
        )


class TablePageResponse(ApiResponse):
    columns: list[TableColumnResponse]
    rows: list[dict[str, TableCellPreviewResponse]]
    row_indices: list[int] = Field(default_factory=list)
    highlighted_row_indices: list[int] = Field(default_factory=list)
    offset: int = Field(ge=0)
    limit: int = Field(ge=1)
    total_rows: int = Field(ge=0)
    column_offset: int = Field(ge=0)
    column_limit: int = Field(ge=1)
    total_columns: int = Field(ge=0)

    @classmethod
    def from_page(
        cls,
        page: TablePage,
        *,
        limit: int,
        column_offset: int,
        column_limit: int,
        column_ids: list[str] | None = None,
        max_cell_characters: int,
        row_indices: list[int] | None = None,
        highlighted_row_indices: list[int] | None = None,
    ) -> "TablePageResponse":
        if column_ids is None:
            effective_column_offset = min(column_offset, len(page.columns))
            visible_columns = page.columns[
                effective_column_offset : effective_column_offset + column_limit
            ]
        else:
            columns_by_id = {column.id: column for column in page.columns}
            missing_column_ids = [
                column_id for column_id in column_ids if column_id not in columns_by_id
            ]
            if missing_column_ids:
                raise ValueError(f"Table has no column(s) {missing_column_ids!r}")
            effective_column_offset = 0
            visible_columns = [columns_by_id[column_id] for column_id in column_ids]
        return cls(
            columns=[
                TableColumnResponse(
                    id=column.id,
                    title=column.title,
                    value_type=column.value_type,
                    identity_hint=column.identity_hint,
                )
                for column in visible_columns
            ],
            rows=[
                {
                    column.id: TableCellPreviewResponse.from_value(
                        row[column.id],
                        max_cell_characters=max_cell_characters,
                    )
                    for column in visible_columns
                }
                for row in page.rows
            ],
            row_indices=(
                row_indices
                if row_indices is not None
                else list(range(page.offset, page.offset + len(page.rows)))
            ),
            highlighted_row_indices=highlighted_row_indices or [],
            offset=page.offset,
            limit=limit,
            total_rows=page.total_rows,
            column_offset=effective_column_offset,
            column_limit=len(visible_columns) if column_ids else column_limit,
            total_columns=len(page.columns),
        )


class TableExactMatchGroup(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rows: list[ArtifactExactMatchRow] = Field(min_length=1, max_length=50)


class TableQueryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    value_filters: list[ArtifactValueFilter] = Field(
        default_factory=list, max_length=MAX_VALUE_FILTERS
    )
    session_filters: list[ArtifactValueFilter] = Field(
        default_factory=list,
        max_length=MAX_VALUE_FILTERS,
        description="Additional conditions from a followed View session, combined with AND.",
    )
    focus_row_index: StrictInt | None = Field(
        default=None,
        ge=0,
        description="Open the page containing this original row if it survives filtering.",
    )
    filter_groups: list[TableExactMatchGroup] = Field(
        default_factory=list,
        max_length=8,
    )
    highlight_groups: list[TableExactMatchGroup] = Field(
        default_factory=list,
        max_length=8,
    )
    filter_row_indices: list[Annotated[StrictInt, Field(ge=0)]] | None = Field(
        default=None,
        max_length=5_000,
    )
    highlight_row_indices: list[Annotated[StrictInt, Field(ge=0)]] | None = Field(
        default=None,
        max_length=5_000,
    )
    offset: StrictInt = Field(default=0, ge=0)
    limit: StrictInt = Field(default=50, ge=1, le=100)
    column_offset: StrictInt = Field(default=0, ge=0)
    column_limit: StrictInt = Field(default=25, ge=1, le=100)
    column_ids: list[Annotated[str, Field(min_length=1, max_length=255)]] | None = (
        Field(default=None, min_length=1, max_length=100)
    )
    max_cell_characters: StrictInt = Field(default=256, ge=32, le=2_000)


class TableTextArtifactsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    column_id: str = Field(min_length=1)
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=100, ge=1, le=100)


class TableRowTextArtifact(ApiResponse):
    row_index: int = Field(ge=0)
    artifact: ArtifactRef | None
    """``None`` when this row's cell holds no text to take out."""


class TableTextArtifactsResponse(ApiResponse):
    rows: list[TableRowTextArtifact]
    total_rows: int = Field(ge=0)


class TableCellResponse(ApiResponse):
    row_index: int = Field(ge=0)
    column_id: str
    value: str | float | bool | None
    encoding: Literal["native", "integer", "json"] = "native"

    @classmethod
    def from_value(
        cls,
        *,
        row_index: int,
        column_id: str,
        value: object,
    ) -> "TableCellResponse":
        if isinstance(value, int) and not isinstance(value, bool):
            response_value: str | float | bool | None = str(value)
            encoding: Literal["native", "integer", "json"] = "integer"
        elif value is None or isinstance(value, str | float | bool):
            response_value = value
            encoding = "native"
        else:
            response_value = json.dumps(value, ensure_ascii=False, sort_keys=True)
            encoding = "json"
        return cls(
            row_index=row_index,
            column_id=column_id,
            value=response_value,
            encoding=encoding,
        )


@dataclass(frozen=True, slots=True)
class TableQueryPage:
    page: TablePage
    row_indices: list[int]
    highlighted_row_indices: list[int]
