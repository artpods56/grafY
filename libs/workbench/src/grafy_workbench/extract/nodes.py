"""Structured extraction operators.

Kept source columns keep their title and value type. When a kept column id
collides with an item field, a repeated field, or a reserved output column
that this run actually emits (`_source_row_index`, `_item_index`,
`_extract_status`, `_extract_error`), the kept id is renamed to `source_{id}`,
then `source_2_{id}`, `source_3_{id}`, and so on. Item fields win over
repeated fields, and both win over a reserved column, which is renamed the
same way. A kept column keeps its title. A renamed repeated field takes its
new id as its title.
"""

import asyncio
import hashlib
import json
import re
import string
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Annotated, Final, Literal, cast, final, override

from pydantic import Field, JsonValue, StrictStr, TypeAdapter

from grafy_core.contracts.artifacts import MarkdownValue
from grafy_core.artifacts import JsonObject, NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ui import field_ui, when_field_truthy
from grafy_core.contracts.extract import (
    ExtractionRequest,
    StructuredExtractor,
    StructuredExtractorFeature,
)
from grafy_core.artifacts.documents import PdfFile, RasterImage
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.nodes import (
    Node,
    NodeExecutionContext,
    UserFacingNodeError,
    bind_active_node,
)
from grafy_core.providers.cache import CacheSpec, ProviderCache
from grafy_core.contracts.schema import (
    JsonData,
    parse_json_schema,
    validate_json_schema_value,
)
from grafy_core.contracts.table import (
    Table,
    TableColumn,
    TableColumnLookupError,
    TableIdentityHint,
    TableValue,
    TableValueType,
    resolve_table_column,
)

import grafy_workbench.schema.declaration  # noqa: F401  # pyright: ignore[reportUnusedImport]
import grafy_workbench.table.declaration  # noqa: F401  # pyright: ignore[reportUnusedImport]
import grafy_workbench.text.declaration  # noqa: F401  # pyright: ignore[reportUnusedImport]
from grafy_workbench.extract.declaration import EXTRACT
from grafy_workbench.schema.values import JsonSchemaText, canonical_schema_text
from grafy_workbench.table.structured_projection import (
    ProjectedColumn,
    compile_projection,
    extracted_fields as _extracted_fields,
    fresh_id as _fresh_id,
    project_rows,
)

_DEFAULT_SCHEMA_NAME: Final = "structured_extraction"
_SCHEMA_NAME_PATTERN: Final = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
_DEFAULT_CACHE_TTL_SECONDS: Final = 30 * 24 * 60 * 60
_JSON_OBJECT_CODEC: Final = TypeAdapter(JsonObject)
_FEATURE_ORDER: Final = (
    StructuredExtractorFeature.TEXT,
    StructuredExtractorFeature.IMAGE,
    StructuredExtractorFeature.PDF,
    StructuredExtractorFeature.MULTIMODAL,
)
_FEATURE_MESSAGE: Final = {
    StructuredExtractorFeature.TEXT: "The connected extractor does not support text.",
    StructuredExtractorFeature.IMAGE: (
        "The connected extractor does not support images."
    ),
    StructuredExtractorFeature.PDF: (
        "The connected extractor does not support PDF documents."
    ),
    StructuredExtractorFeature.MULTIMODAL: (
        "The connected extractor does not support multimodal input."
    ),
}


class ExtractStructuredConfig(NodeConfig):
    instructions: StrictStr = Field(
        default="",
        title="Instructions",
        description=(
            "Guidance telling the extractor what to extract and how to "
            "normalize values."
        ),
        json_schema_extra=field_ui(widget="textarea"),
    )


class ExtractStructuredInput(NodeInput):
    text: Annotated[
        StrictStr | MarkdownValue | None,
        Field(
            title="Text or Markdown",
            description="Optional text or Markdown document to extract from.",
        ),
    ] = None
    document: Annotated[
        RasterImage | PdfFile | None,
        Field(
            title="Image or PDF",
            description="Optional raster image or PDF document to extract from.",
        ),
    ] = None
    json_schema: Annotated[
        JsonSchemaText,
        Field(
            title="Answer format",
            description="JSON Schema defining the structured fields to extract.",
        ),
    ]
    extractor: Annotated[
        StructuredExtractor,
        Field(
            title="Extractor",
            description="A Structured extractor engine that performs the extraction.",
        ),
    ]


class ExtractStructuredOutput(NodeOutput):
    data: Annotated[
        JsonData,
        Field(
            title="Extracted data",
            description=(
                "Structured JSON object validated against the connected schema."
            ),
        ),
    ]


@EXTRACT.node(
    operator_id="extract.structured",
    version=1,
    title="Extract structured data",
)
@final
class ExtractStructuredNode(
    Node[ExtractStructuredConfig, ExtractStructuredInput, ExtractStructuredOutput]
):
    """Extract one JSON object from text, an image, a PDF, or both."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: ExtractStructuredConfig,
        inputs: ExtractStructuredInput,
        /,
    ) -> ExtractStructuredOutput:
        text_value = (
            inputs.text.markdown
            if isinstance(inputs.text, MarkdownValue)
            else inputs.text
        )
        if text_value is None and inputs.document is None:
            raise UserFacingNodeError(
                "Connect at least one input: Text or Markdown, Image or PDF, or both."
            )
        require_features(
            inputs.extractor.features,
            _required_features(text_value, inputs.document),
        )
        async with bind_active_node(context):
            await context.progress("Extracting structured data…")
            result = await inputs.extractor.extract(
                ExtractionRequest(
                    text=text_value,
                    document=inputs.document,
                    json_schema=inputs.json_schema.value,
                    instructions=config.instructions,
                    schema_name=_schema_name_from_text(inputs.json_schema.value),
                )
            )
        try:
            validate_json_schema_value(inputs.json_schema.value, result.data)
        except ValueError as exc:
            raise UserFacingNodeError(
                "Extracted data does not match the connected schema."
            ) from exc
        return ExtractStructuredOutput(data=JsonData(value=result.data))


class ExtractFromTableConfig(NodeConfig):
    prompt_template: StrictStr = Field(
        default="",
        title="Row prompt template",
        description=(
            "Template referencing source columns like {column_name}. Leave "
            "empty to include all columns."
        ),
        json_schema_extra=field_ui(widget="textarea"),
    )
    instructions: StrictStr = Field(
        default="",
        title="Instructions",
        description=("Task-specific guidance passed to the extractor for every row."),
        json_schema_extra=field_ui(widget="textarea"),
    )
    keep_columns: list[StrictStr] = Field(
        default_factory=list,
        title="Keep source columns",
        description=(
            "Source column IDs or unique titles copied deterministically onto "
            "every output row."
        ),
    )
    explode_field: StrictStr = Field(
        default="",
        title="One row for each",
        description=(
            "Name a list in the answer format to make one row for each of its "
            "items, or leave this empty for one row per source row."
        ),
        json_schema_extra=field_ui(
            schema_field_from_port="json_schema",
            schema_field_kind="array",
            schema_field_none_label="Source row",
        ),
    )
    repeat_fields: list[StrictStr] = Field(
        default_factory=list,
        title="Repeat on every row",
        description=(
            "Names of top-level fields in the answer format that are not lists. "
            "Each one is copied onto every row made from the chosen list."
        ),
        json_schema_extra=field_ui(
            schema_field_from_port="json_schema",
            schema_field_kind="repeatable",
            visible_when=when_field_truthy("explode_field"),
        ),
    )
    flatten_records: bool = Field(
        default=False,
        title="Split records into columns",
        description="Give each part of a record its own column.",
        json_schema_extra=field_ui(widget="switch"),
    )
    keep_empty_rows: bool = Field(
        default=True,
        title="Keep empty rows",
        description=(
            "When a list is chosen, keep one provenance row with status 'empty' "
            "if that list has nothing in it."
        ),
        json_schema_extra=field_ui(
            widget="switch",
            visible_when=when_field_truthy("explode_field"),
        ),
    )
    limit: int | None = Field(
        default=None,
        ge=1,
        title="Row limit",
        description=(
            "Maximum number of rows to process (useful for quick pilot runs)."
        ),
        json_schema_extra=field_ui(advanced=True),
    )
    offset: int = Field(
        default=0,
        ge=0,
        title="Row offset",
        description="Number of leading rows to skip before extracting.",
        json_schema_extra=field_ui(advanced=True),
    )
    on_error: Literal["record", "fail"] = Field(
        default="record",
        title="On row error",
        description=(
            "Isolate row failures into status/error columns or fail the entire step."
        ),
        json_schema_extra=field_ui(
            advanced=True,
            widget="segmented",
            enum_labels={"record": "Record error", "fail": "Fail step"},
        ),
    )


class ExtractFromTableInput(NodeInput):
    table: Annotated[
        Table,
        Field(
            title="Table",
            description="Source table whose rows will be extracted.",
        ),
    ]
    json_schema: Annotated[
        JsonSchemaText,
        Field(
            title="Answer format",
            description=(
                "JSON Schema defining the structured fields to extract per row."
            ),
        ),
    ]
    extractor: Annotated[
        StructuredExtractor,
        Field(
            title="Extractor",
            description=("A Structured extractor engine supporting text extraction."),
        ),
    ]


class ExtractFromTableOutput(NodeOutput):
    table: Annotated[
        Table,
        Field(
            title="Extracted table",
            description=(
                "Output table combining kept source columns with extracted fields."
            ),
        ),
    ]


@dataclass(frozen=True)
class _OutputPlan:
    columns: tuple[TableColumn, ...]
    kept: tuple[tuple[str, str], ...]
    projected: tuple[ProjectedColumn, ...]
    explode_field: str
    source_index_id: str | None
    item_index_id: str | None
    status_id: str | None
    error_id: str | None


@EXTRACT.node(
    operator_id="extract.from_table",
    version=1,
    title="Extract from table",
    factory=lambda ctx: ExtractFromTableNode(
        cache=ctx.provider_cache,
        cache_ttl_seconds=ctx.provider_cache_ttl_seconds,
    ),
)
@final
class ExtractFromTableNode(
    Node[ExtractFromTableConfig, ExtractFromTableInput, ExtractFromTableOutput]
):
    """Extract one JSON object per source row, and one row for each item of a chosen list."""

    def __init__(
        self,
        *,
        cache: ProviderCache | None = None,
        cache_ttl_seconds: int = _DEFAULT_CACHE_TTL_SECONDS,
    ) -> None:
        self._cache = cache
        self._cache_ttl_seconds = cache_ttl_seconds

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: ExtractFromTableConfig,
        inputs: ExtractFromTableInput,
        /,
    ) -> ExtractFromTableOutput:
        if StructuredExtractorFeature.TEXT not in inputs.extractor.features:
            raise UserFacingNodeError(_FEATURE_MESSAGE[StructuredExtractorFeature.TEXT])
        try:
            schema_def = parse_json_schema(
                inputs.json_schema.value,
                context="Extract from table schema",
            )
        except ValueError as exc:
            raise UserFacingNodeError(str(exc)) from exc
        kept = _kept_source_columns(inputs.table.columns, config.keep_columns)
        template = _compile_template(config.prompt_template, inputs.table.columns)
        explode_field = config.explode_field
        plan = _output_plan(
            kept,
            schema_def,
            explode_field=explode_field,
            repeat_fields=config.repeat_fields,
            flatten_records=config.flatten_records,
            keep_empty_rows=config.keep_empty_rows,
            on_error=config.on_error,
        )
        end = None if config.limit is None else config.offset + config.limit
        sliced = list(
            enumerate(inputs.table.rows[config.offset : end], start=config.offset)
        )
        identity = inputs.extractor.cache_identity()
        cache = self._cache
        spec: CacheSpec[JsonObject] | None = None
        if cache is not None and identity.revision is not None:
            spec = CacheSpec(
                operation="extract.structured.row",
                deployment=identity.deployment,
                revision=identity.revision,
                schema_version=1,
                codec=_JSON_OBJECT_CODEC,
                ttl_seconds=self._cache_ttl_seconds,
            )
        instructions_sha256 = _sha256(config.instructions)
        schema_sha256 = _sha256(canonical_schema_text(schema_def))
        schema_name = schema_name_from_definition(schema_def)
        options = identity.options_payload()
        semaphore = asyncio.Semaphore(max(1, inputs.extractor.max_concurrency()))
        tally = asyncio.Lock()
        total = len(sliced)
        done = 0
        cached_rows = 0
        failed_rows = 0
        produced: list[list[dict[str, TableValue]] | None] = [None] * total

        async def one(
            position: int,
            row_index: int,
            source_row: dict[str, TableValue],
        ) -> None:
            nonlocal done, cached_rows, failed_rows
            async with semaphore:
                async with bind_active_node(context):
                    hit = False
                    failed = False
                    data: Mapping[str, object] | None = None
                    try:
                        prompt_text = _render_template(
                            template,
                            source_row,
                            inputs.table.columns,
                        )
                        data, hit = await _extract_row(
                            cache,
                            spec,
                            context,
                            inputs.extractor,
                            prompt_text,
                            inputs.json_schema.value,
                            config.instructions,
                            schema_name,
                            instructions_sha256,
                            schema_sha256,
                            options,
                        )
                        rows = _rows_for_success(
                            source_row,
                            data,
                            plan,
                            row_index,
                            keep_empty_rows=config.keep_empty_rows,
                        )
                    except (UserFacingNodeError, ValueError, RuntimeError) as exc:
                        if config.on_error == "fail":
                            raise
                        rows = [
                            _error_row(
                                source_row,
                                plan,
                                row_index,
                                exc,
                                data,
                            )
                        ]
                        failed = True
                        hit = False
                    async with tally:
                        done += 1
                        if hit:
                            cached_rows += 1
                        if failed:
                            failed_rows += 1
                        produced[position] = rows
                        await context.progress(
                            (
                                f"Extracting rows: {done}/{total} "
                                f"({cached_rows} cached, {failed_rows} failed)…"
                            ),
                            current=done,
                            total=total,
                        )

        try:
            async with asyncio.TaskGroup() as group:
                for position, (row_index, source_row) in enumerate(sliced):
                    group.create_task(one(position, row_index, source_row))
        except ExceptionGroup as group:
            failure = _preferred_failure(group)
            if failure is group:
                raise
            raise failure
        output_rows: list[dict[str, TableValue]] = []
        row_pairs: list[tuple[int, int]] = []
        for (row_index, _source_row), batch in zip(sliced, produced, strict=True):
            if batch is None:
                continue
            for row in batch:
                row_pairs.append((len(output_rows), row_index))
                output_rows.append(row)
        context.record_lineage(
            "table",
            output_kind="row",
            mappings=[
                PortExplicitLineage(
                    input_port="table",
                    item_kind="row",
                    pairs=tuple(row_pairs),
                )
            ],
        )
        return ExtractFromTableOutput(
            table=Table(columns=list(plan.columns), rows=output_rows)
        )


def _required_features(
    text_value: str | None,
    document: RasterImage | PdfFile | None,
) -> frozenset[StructuredExtractorFeature]:
    has_text = text_value is not None
    if has_text and document is None:
        return frozenset({StructuredExtractorFeature.TEXT})
    if not has_text and isinstance(document, RasterImage):
        return frozenset({StructuredExtractorFeature.IMAGE})
    if not has_text and isinstance(document, PdfFile):
        return frozenset({StructuredExtractorFeature.PDF})
    visual = (
        StructuredExtractorFeature.IMAGE
        if isinstance(document, RasterImage)
        else StructuredExtractorFeature.PDF
    )
    return frozenset(
        {
            StructuredExtractorFeature.TEXT,
            StructuredExtractorFeature.MULTIMODAL,
            visual,
        }
    )


def require_features(
    available: frozenset[StructuredExtractorFeature],
    required: frozenset[StructuredExtractorFeature],
) -> None:
    missing = [
        feature
        for feature in _FEATURE_ORDER
        if feature in required and feature not in available
    ]
    if missing:
        raise UserFacingNodeError(
            " ".join(_FEATURE_MESSAGE[feature] for feature in missing)
        )


def _schema_name_from_text(schema_text: str) -> str:
    try:
        parsed = json.loads(schema_text)
    except json.JSONDecodeError:
        return _DEFAULT_SCHEMA_NAME
    if not isinstance(parsed, dict):
        return _DEFAULT_SCHEMA_NAME
    return schema_name_from_definition(cast(dict[str, object], parsed))


def schema_name_from_definition(schema_def: Mapping[str, object]) -> str:
    title = schema_def.get("title")
    if isinstance(title, str) and _SCHEMA_NAME_PATTERN.fullmatch(title):
        return title
    return _DEFAULT_SCHEMA_NAME


def _require_column(columns: Sequence[TableColumn], reference: str) -> str:
    try:
        return resolve_table_column(columns, reference)
    except TableColumnLookupError as exc:
        raise UserFacingNodeError(str(exc)) from exc


def _kept_source_columns(
    columns: Sequence[TableColumn],
    references: Sequence[str],
) -> list[TableColumn]:
    by_id = {column.id: column for column in columns}
    seen: set[str] = set()
    kept: list[TableColumn] = []
    for reference in references:
        column_id = _require_column(columns, reference)
        if column_id in seen:
            raise UserFacingNodeError(
                f"Keep source columns lists {column_id!r} more than once."
            )
        seen.add(column_id)
        kept.append(by_id[column_id])
    return kept


def _compile_template(
    template: str,
    columns: Sequence[TableColumn],
) -> list[tuple[str, str]] | None:
    if template.strip() == "":
        return None
    try:
        pieces = list(string.Formatter().parse(template))
    except ValueError as exc:
        raise UserFacingNodeError("Row prompt template has unbalanced braces.") from exc
    compiled: list[tuple[str, str]] = []
    for literal, field_name, format_spec, conversion in pieces:
        if field_name is None:
            compiled.append((literal or "", ""))
            continue
        if field_name == "" or format_spec or conversion is not None:
            raise UserFacingNodeError(
                "Row prompt template placeholders must be column names."
            )
        compiled.append((literal or "", _require_column(columns, field_name)))
    return compiled


def _format_cell(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, list | dict):
        return json.dumps(
            value,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
    return str(value)


def _render_template(
    compiled: list[tuple[str, str]] | None,
    row: Mapping[str, TableValue],
    columns: Sequence[TableColumn],
) -> str:
    if compiled is None:
        return "\n".join(
            f"{column.title or column.id}: {_format_cell(row.get(column.id))}"
            for column in columns
        )
    parts: list[str] = []
    for literal, column_id in compiled:
        parts.append(literal)
        if column_id != "":
            parts.append(_format_cell(row.get(column_id)))
    return "".join(parts)


def _schema_projection(
    schema_def: Mapping[str, object],
    *,
    explode_field: str,
    repeat_fields: Sequence[str],
    flatten_records: bool,
) -> tuple[ProjectedColumn, ...]:
    """Columns read from the answer format.

    With both new settings off, names and types stay on the historical
    projection. Splitting records, or copying fields onto every row, uses
    the shared one. An empty list choice ignores ``repeat_fields``.
    """

    names = tuple(repeat_fields)
    if explode_field == "":
        names = ()
    if not flatten_records:
        fields, primitive = _extracted_fields(schema_def, explode_field)
        at_item = explode_field != ""
        historical = tuple(
            ProjectedColumn(
                id=name,
                value_type=value_type,
                path=() if primitive else (name,),
                at_item=at_item,
            )
            for name, value_type in fields
        )
        if not names:
            return historical
        shared = compile_projection(
            schema_def,
            explode_field=explode_field,
            repeat_fields=names,
            flatten_records=False,
        )
        repeated = tuple(column for column in shared if not column.at_item)
        return (*repeated, *historical)
    return compile_projection(
        schema_def,
        explode_field=explode_field,
        repeat_fields=names,
        flatten_records=True,
    )


def _output_plan(
    kept: Sequence[TableColumn],
    schema_def: Mapping[str, object],
    *,
    explode_field: str,
    repeat_fields: Sequence[str],
    flatten_records: bool,
    keep_empty_rows: bool,
    on_error: Literal["record", "fail"],
) -> _OutputPlan:
    """Plan the output columns.

    Kept source columns come first, then repeated fields, then item fields.
    Index, status, and error columns stay exactly where they are today:
    the index columns follow the kept source columns, and the status and
    error columns stay at the end.
    """

    projected = _schema_projection(
        schema_def,
        explode_field=explode_field,
        repeat_fields=repeat_fields,
        flatten_records=flatten_records,
    )
    if explode_field == "":
        repeated: tuple[ProjectedColumn, ...] = ()
        items = projected
    else:
        repeated = tuple(column for column in projected if not column.at_item)
        items = tuple(column for column in projected if column.at_item)
    taken: set[str] = set()
    for column in items:
        if column.id in taken:
            raise UserFacingNodeError(
                f"Schema property {column.id!r} is listed more than once."
            )
        taken.add(column.id)
    claimed_repeated: list[ProjectedColumn] = []
    for column in repeated:
        column_id = _fresh_id(column.id, taken)
        taken.add(column_id)
        if column_id == column.id:
            claimed_repeated.append(column)
        else:
            claimed_repeated.append(replace(column, id=column_id))
    projected = (*tuple(claimed_repeated), *items)
    reserved: list[TableColumn] = []
    source_index_id: str | None = None
    item_index_id: str | None = None
    if explode_field != "":
        source_column = _reserved_column(
            "_source_row_index",
            "Source row",
            TableValueType.INTEGER,
            "ordinal",
            taken,
        )
        item_column = _reserved_column(
            "_item_index",
            "Item index",
            TableValueType.INTEGER,
            "ordinal",
            taken,
        )
        reserved.extend((source_column, item_column))
        source_index_id = source_column.id
        item_index_id = item_column.id
    status_id: str | None = None
    error_id: str | None = None
    status_columns: list[TableColumn] = []
    if on_error == "record":
        status_column = _reserved_column(
            "_extract_status",
            "Extract status",
            TableValueType.TEXT,
            "run_metadata",
            taken,
        )
        error_column = _reserved_column(
            "_extract_error",
            "Extract error",
            TableValueType.TEXT,
            "run_metadata",
            taken,
        )
        status_columns.extend((status_column, error_column))
        status_id = status_column.id
        error_id = error_column.id
    elif explode_field != "" and keep_empty_rows:
        status_column = _reserved_column(
            "_extract_status",
            "Extract status",
            TableValueType.TEXT,
            "run_metadata",
            taken,
        )
        status_columns.append(status_column)
        status_id = status_column.id
    kept_pairs: list[tuple[str, str]] = []
    kept_columns: list[TableColumn] = []
    for column in kept:
        renamed = _fresh_id(column.id, taken)
        taken.add(renamed)
        kept_pairs.append((column.id, renamed))
        kept_columns.append(column.model_copy(update={"id": renamed}))
    schema_columns = [
        TableColumn(id=column.id, title=column.id, value_type=column.value_type)
        for column in projected
    ]
    columns = (
        *kept_columns,
        *reserved,
        *schema_columns,
        *status_columns,
    )
    return _OutputPlan(
        columns=columns,
        kept=tuple(kept_pairs),
        projected=projected,
        explode_field=explode_field,
        source_index_id=source_index_id,
        item_index_id=item_index_id,
        status_id=status_id,
        error_id=error_id,
    )


def _reserved_column(
    preferred: str,
    title: str,
    value_type: TableValueType,
    identity_hint: TableIdentityHint,
    taken: set[str],
) -> TableColumn:
    column_id = _fresh_id(preferred, taken)
    taken.add(column_id)
    return TableColumn(
        id=column_id, title=title, value_type=value_type, identity_hint=identity_hint
    )


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


async def _extract_row(
    cache: ProviderCache | None,
    spec: CacheSpec[JsonObject] | None,
    context: NodeExecutionContext,
    extractor: StructuredExtractor,
    prompt_text: str,
    json_schema: str,
    instructions: str,
    schema_name: str,
    instructions_sha256: str,
    schema_sha256: str,
    options: Mapping[str, JsonValue],
) -> tuple[JsonObject, bool]:
    async def compute() -> JsonObject:
        result = await extractor.extract(
            ExtractionRequest(
                text=prompt_text,
                document=None,
                json_schema=json_schema,
                instructions=instructions,
                schema_name=schema_name,
            )
        )
        try:
            return validate_json_schema_value(json_schema, result.data)
        except ValueError as exc:
            raise UserFacingNodeError(
                "Extracted data does not match the connected schema."
            ) from exc

    if cache is None or spec is None:
        return await compute(), False
    request: dict[str, JsonValue] = {
        "prompt_sha256": _sha256(prompt_text),
        "instructions_sha256": instructions_sha256,
        "schema_sha256": schema_sha256,
        "options": dict(options),
    }
    return await cache.get_or_compute(
        context.workspace_id,
        spec,
        request,
        compute,
    )


def _base_row(
    source_row: Mapping[str, TableValue],
    plan: _OutputPlan,
    row_index: int | None,
) -> dict[str, TableValue]:
    row: dict[str, TableValue] = {column.id: None for column in plan.columns}
    for source_id, output_id in plan.kept:
        row[output_id] = source_row[source_id]
    if row_index is not None and plan.source_index_id is not None:
        row[plan.source_index_id] = row_index
    return row


def _mark(
    row: dict[str, TableValue],
    plan: _OutputPlan,
    status: str,
    error: str | None,
) -> None:
    if plan.status_id is not None:
        row[plan.status_id] = status
    if plan.error_id is not None:
        row[plan.error_id] = error


def _rows_for_success(
    source_row: Mapping[str, TableValue],
    data: Mapping[str, object],
    plan: _OutputPlan,
    row_index: int,
    *,
    keep_empty_rows: bool,
) -> list[dict[str, TableValue]]:
    if plan.explode_field == "":
        projected_rows = project_rows(
            data,
            plan.projected,
            explode_field="",
            keep_empty_rows=False,
        )
        row = _base_row(source_row, plan, None)
        row.update(projected_rows[0])
        _mark(row, plan, "ok", None)
        return [row]
    raw = data.get(plan.explode_field)
    if raw is None:
        items: list[object] = []
    elif isinstance(raw, list):
        items = cast(list[object], raw)
    else:
        raise UserFacingNodeError(
            f"Exploded field {plan.explode_field!r} is not an array."
        )
    for column in plan.projected:
        if not column.at_item or not column.path:
            continue
        for item in items:
            if item is not None and not isinstance(item, dict):
                raise UserFacingNodeError(
                    f"Exploded item in {plan.explode_field!r} is not an object."
                )
        break
    projected_rows = project_rows(
        data,
        plan.projected,
        explode_field=plan.explode_field,
        keep_empty_rows=keep_empty_rows,
    )
    if not items:
        if not projected_rows:
            return []
        row = _base_row(source_row, plan, row_index)
        row.update(projected_rows[0])
        _mark(row, plan, "empty", None)
        return [row]
    rows: list[dict[str, TableValue]] = []
    for item_index, projected in enumerate(projected_rows):
        row = _base_row(source_row, plan, row_index)
        if plan.item_index_id is not None:
            row[plan.item_index_id] = item_index
        row.update(projected)
        _mark(row, plan, "ok", None)
        rows.append(row)
    return rows


def _error_row(
    source_row: Mapping[str, TableValue],
    plan: _OutputPlan,
    row_index: int,
    exc: BaseException,
    data: Mapping[str, object] | None,
) -> dict[str, TableValue]:
    row = _base_row(
        source_row,
        plan,
        row_index if plan.explode_field != "" else None,
    )
    if data is not None and plan.explode_field != "":
        try:
            projected = project_rows(
                data,
                plan.projected,
                explode_field="",
                keep_empty_rows=False,
            )[0]
        except UserFacingNodeError:
            projected = None
        if projected is not None:
            for column in plan.projected:
                if not column.at_item:
                    row[column.id] = projected[column.id]
    message = str(exc).strip() or "Row extraction failed."
    _mark(row, plan, "error", message)
    return row


def _preferred_failure(group: BaseExceptionGroup[Exception]) -> BaseException:
    fallback: BaseException | None = None
    pending: list[BaseException] = list(group.exceptions)
    index = 0
    while index < len(pending):
        item = pending[index]
        index += 1
        if isinstance(item, asyncio.CancelledError):
            continue
        if isinstance(item, BaseExceptionGroup):
            pending.extend(cast(tuple[BaseException, ...], item.exceptions))
            continue
        if isinstance(item, UserFacingNodeError):
            return item
        if fallback is None:
            fallback = item
    return group if fallback is None else fallback
