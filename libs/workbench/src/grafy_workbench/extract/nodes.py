"""Structured extraction operators.

Kept source columns keep their title and value type. When a kept column id
collides with an extracted property or with a reserved output column that this
run actually emits (`_source_row_index`, `_item_index`, `_extract_status`,
`_extract_error`), the kept id is renamed to `source_{id}`, then
`source_2_{id}`, `source_3_{id}`, and so on. Extracted property names win: a
reserved column that collides with one is renamed the same way. Titles stay
with the original column.
"""

import asyncio
import hashlib
import json
import re
import string
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from math import isfinite
from typing import Annotated, Final, Literal, cast, final, override

from pydantic import Field, JsonValue, StrictStr, TypeAdapter

from grafy_core.artifact_contracts import MarkdownValue
from grafy_core.artifacts import JsonObject, NodeConfig, NodeInput, NodeOutput
from grafy_core.config_ui import field_ui, when_field_truthy
from grafy_core.contracts.extract import (
    ExtractionRequest,
    StructuredExtractor,
    StructuredExtractorFeature,
)
from grafy_core.documents import PdfFile, RasterImage
from grafy_core.lineage import PortExplicitLineage
from grafy_core.nodes import (
    Node,
    NodeExecutionContext,
    UserFacingNodeError,
    bind_active_node,
)
from grafy_core.provider_cache import CacheSpec, ProviderCache
from grafy_core.schema_contracts import (
    JsonData,
    parse_json_schema,
    validate_json_schema_value,
)
from grafy_core.table_contracts import (
    Table,
    TableColumn,
    TableColumnLookupError,
    TableValue,
    TableValueType,
    resolve_table_column,
)

import grafy_workbench.schema.nodes as _schema_nodes
import grafy_workbench.table.plugin as _table_plugin
import grafy_workbench.text.nodes as _text_nodes
from grafy_workbench.extract.declaration import EXTRACT
from grafy_workbench.schema.values import JsonSchemaText, canonical_schema_text

_ = (_schema_nodes.__name__, _table_plugin.__name__, _text_nodes.__name__)

_DEFAULT_SCHEMA_NAME: Final = "structured_extraction"
_SCHEMA_NAME_PATTERN: Final = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
_MAX_COLUMN_ID: Final = 255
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
        _require_features(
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
        title="Explode array field",
        description=(
            "Optional top-level array property in the schema to flatten into "
            "1->N output rows."
        ),
    )
    keep_empty_rows: bool = Field(
        default=True,
        title="Keep empty rows",
        description=(
            "When exploding an array field, keep one provenance row with "
            "status 'empty' if the array is empty."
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
    extracted: tuple[tuple[str, str, TableValueType], ...]
    primitive_explode: bool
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
    """Extract one JSON object per source row and flatten optional array fields."""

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
        explode_field = config.explode_field.strip()
        plan = _output_plan(
            kept,
            schema_def,
            explode_field=explode_field,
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
        schema_name = _schema_name_from_definition(schema_def)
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


def _require_features(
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
    return _schema_name_from_definition(cast(dict[str, object], parsed))


def _schema_name_from_definition(schema_def: Mapping[str, object]) -> str:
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


def _check_column_id(name: str, *, role: str) -> None:
    if name == "" or name != name.strip() or len(name) > _MAX_COLUMN_ID:
        raise UserFacingNodeError(f"{role} {name!r} is not a valid table column id.")


def _fresh_id(preferred: str, taken: set[str]) -> str:
    """Return `preferred`, or `source_{id}` / `source_{n}_{id}` when it is taken."""

    if preferred not in taken:
        return preferred
    candidate = f"source_{preferred}"
    if len(candidate) <= _MAX_COLUMN_ID and candidate not in taken:
        return candidate
    number = 2
    while number <= 10_000:
        candidate = f"source_{number}_{preferred}"
        if len(candidate) <= _MAX_COLUMN_ID and candidate not in taken:
            return candidate
        number += 1
    raise UserFacingNodeError(
        f"Could not allocate a unique column id for {preferred!r}."
    )


def _as_dict(value: object) -> dict[str, object] | None:
    if isinstance(value, dict):
        return cast(dict[str, object], value)
    return None


def _is_array_schema(schema: object) -> bool:
    mapping = _as_dict(schema)
    if mapping is None:
        return False
    declared = mapping.get("type")
    if declared == "array":
        return True
    return isinstance(declared, list) and "array" in cast(list[object], declared)


def _object_item_properties(items: object) -> dict[str, object] | None:
    mapping = _as_dict(items)
    if mapping is None or mapping.get("type") != "object":
        return None
    return _as_dict(mapping.get("properties"))


def _json_type_name(schema: object) -> str | None:
    mapping = _as_dict(schema)
    if mapping is None:
        return None
    declared = mapping.get("type")
    if isinstance(declared, str):
        names = [declared]
    elif isinstance(declared, list):
        names = [item for item in cast(list[object], declared) if isinstance(item, str)]
    else:
        return None
    concrete = [name for name in names if name != "null"]
    if len(concrete) == 1:
        return concrete[0]
    return None


def _table_type(schema: object) -> TableValueType:
    name = _json_type_name(schema)
    if name == "string":
        return TableValueType.TEXT
    if name == "integer":
        return TableValueType.INTEGER
    if name == "number":
        return TableValueType.NUMBER
    if name == "boolean":
        return TableValueType.BOOLEAN
    if name in {"array", "object"}:
        return TableValueType.JSON
    return TableValueType.MIXED


def _extracted_fields(
    schema_def: Mapping[str, object],
    explode_field: str,
) -> tuple[list[tuple[str, TableValueType]], bool]:
    raw_properties = schema_def.get("properties", {})
    properties = (
        cast(dict[str, object], raw_properties)
        if isinstance(raw_properties, dict)
        else {}
    )
    if explode_field == "":
        return _named_fields(properties), False
    if explode_field not in properties or not _is_array_schema(
        properties.get(explode_field)
    ):
        raise UserFacingNodeError(
            f"Explode array field {explode_field!r} is not an array property "
            "of the schema."
        )
    field_schema = _as_dict(properties[explode_field])
    items = None if field_schema is None else field_schema.get("items")
    object_properties = _object_item_properties(items)
    if object_properties is not None:
        return _named_fields(object_properties), False
    item_schema = _as_dict(items) or {}
    _check_column_id(explode_field, role="Explode array field")
    return [(explode_field, _table_type(item_schema))], True


def _named_fields(
    properties: Mapping[str, object],
) -> list[tuple[str, TableValueType]]:
    fields: list[tuple[str, TableValueType]] = []
    for name, field_schema in properties.items():
        _check_column_id(name, role="Schema property")
        fields.append((name, _table_type(field_schema)))
    return fields


def _output_plan(
    kept: Sequence[TableColumn],
    schema_def: Mapping[str, object],
    *,
    explode_field: str,
    keep_empty_rows: bool,
    on_error: Literal["record", "fail"],
) -> _OutputPlan:
    extracted_fields, primitive_explode = _extracted_fields(schema_def, explode_field)
    taken: set[str] = set()
    extracted: list[tuple[str, str, TableValueType]] = []
    for name, value_type in extracted_fields:
        if name in taken:
            raise UserFacingNodeError(
                f"Schema property {name!r} is listed more than once."
            )
        taken.add(name)
        extracted.append((name, name, value_type))
    reserved: list[TableColumn] = []
    source_index_id: str | None = None
    item_index_id: str | None = None
    if explode_field != "":
        source_column = _reserved_column(
            "_source_row_index",
            "Source row",
            TableValueType.INTEGER,
            taken,
        )
        item_column = _reserved_column(
            "_item_index",
            "Item index",
            TableValueType.INTEGER,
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
            taken,
        )
        error_column = _reserved_column(
            "_extract_error",
            "Extract error",
            TableValueType.TEXT,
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
        kept_columns.append(
            TableColumn(
                id=renamed,
                title=column.title,
                value_type=column.value_type,
            )
        )
    extracted_columns = [
        TableColumn(id=output_id, title=name, value_type=value_type)
        for name, output_id, value_type in extracted
    ]
    columns = (
        *kept_columns,
        *reserved,
        *extracted_columns,
        *status_columns,
    )
    return _OutputPlan(
        columns=columns,
        kept=tuple(kept_pairs),
        extracted=tuple(extracted),
        primitive_explode=primitive_explode,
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
    taken: set[str],
) -> TableColumn:
    column_id = _fresh_id(preferred, taken)
    taken.add(column_id)
    return TableColumn(id=column_id, title=title, value_type=value_type)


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


def _cell(value: object, name: str, value_type: TableValueType) -> TableValue:
    converted = _convert_cell(value, value_type)
    if isinstance(converted, _Unconverted):
        raise UserFacingNodeError(
            f"Extracted field {name!r} does not match column type {value_type.value}."
        )
    return converted


class _Unconverted:
    pass


_UNCONVERTED = _Unconverted()


def _convert_cell(
    value: object, value_type: TableValueType
) -> TableValue | _Unconverted:
    if value is None:
        return None
    if value_type is TableValueType.TEXT and isinstance(value, str):
        return value
    if value_type is TableValueType.INTEGER:
        integer = _as_int(value)
        if integer is not None:
            return integer
    elif value_type is TableValueType.NUMBER and _is_number(value):
        return cast(TableValue, value)
    elif value_type is TableValueType.BOOLEAN and isinstance(value, bool):
        return value
    elif value_type is TableValueType.JSON and isinstance(value, list | dict):
        return cast(TableValue, value)
    elif value_type in {TableValueType.MIXED, TableValueType.UNKNOWN} and _is_mixed(
        value
    ):
        return cast(TableValue, value)
    return _UNCONVERTED


def _as_int(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and isfinite(value) and value.is_integer():
        return int(value)
    return None


def _is_number(value: object) -> bool:
    return (
        not isinstance(value, bool)
        and isinstance(value, int | float)
        and isfinite(value)
    )


def _is_mixed(value: object) -> bool:
    if isinstance(value, bool | str):
        return True
    if isinstance(value, list | dict):
        return True
    return _is_number(value)


def _assign_extracted(
    row: dict[str, TableValue],
    source: Mapping[str, object],
    plan: _OutputPlan,
) -> None:
    for name, output_id, value_type in plan.extracted:
        row[output_id] = _cell(source.get(name), name, value_type)


def _rows_for_success(
    source_row: Mapping[str, TableValue],
    data: Mapping[str, object],
    plan: _OutputPlan,
    row_index: int,
    *,
    keep_empty_rows: bool,
) -> list[dict[str, TableValue]]:
    if plan.explode_field == "":
        row = _base_row(source_row, plan, None)
        _assign_extracted(row, data, plan)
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
    if not items:
        if not keep_empty_rows:
            return []
        row = _base_row(source_row, plan, row_index)
        _mark(row, plan, "empty", None)
        return [row]
    rows: list[dict[str, TableValue]] = []
    for item_index, item in enumerate(items):
        row = _base_row(source_row, plan, row_index)
        if plan.item_index_id is not None:
            row[plan.item_index_id] = item_index
        if plan.primitive_explode:
            name, output_id, value_type = plan.extracted[0]
            row[output_id] = _cell(item, name, value_type)
        else:
            if not isinstance(item, dict):
                raise UserFacingNodeError(
                    f"Exploded item in {plan.explode_field!r} is not an object."
                )
            _assign_extracted(row, cast(dict[str, object], item), plan)
        _mark(row, plan, "ok", None)
        rows.append(row)
    return rows


def _error_row(
    source_row: Mapping[str, TableValue],
    plan: _OutputPlan,
    row_index: int,
    exc: BaseException,
) -> dict[str, TableValue]:
    row = _base_row(
        source_row,
        plan,
        row_index if plan.explode_field != "" else None,
    )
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
