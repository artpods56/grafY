"""Extract and project one ordered page at a time, carrying only accepted context."""

import asyncio
import hashlib
import json
from dataclasses import dataclass
from typing import Final, cast, final, override

from pydantic import Field, JsonValue, StrictStr, TypeAdapter

from grafy_core.artifacts import ArtifactRef, JsonObject, NodeInput, NodeOutput
from grafy_core.artifacts.documents import RasterImage
from grafy_core.artifacts.lineage import (
    PortExplicitLineage,
    extract_artifact_provenance_parents,
)
from grafy_core.contracts.extract import (
    ExtractionRequest,
    StructuredExtractor,
    StructuredExtractorFeature,
)
from grafy_core.contracts.schema import (
    JSON_DATA,
    JsonData,
    parse_json_schema,
    validate_json_schema_value,
)
from grafy_core.contracts.table import (
    MAX_TABLE_COLUMNS,
    Table,
    TableColumn,
    TableValue,
    TableValueType,
)
from grafy_core.nodes import (
    MAX_NODE_ERROR_MESSAGE_LENGTH,
    Node,
    NodeExecutionContext,
    RefSequence,
    UserFacingNodeError,
    bind_active_node,
)
from grafy_core.plugins import NodeCachePolicy
from grafy_core.providers.cache import CacheSpec, ProviderCache
from grafy_core.runtime.artifact_values import ArtifactValues, StoredArtifact
from grafy_core.runtime.materialization import MaterializationProvenance
from grafy_core.runtime.persistence import ArtifactWriteContext
from grafy_workbench.extract.continuity import check_continuity, id_pattern
from grafy_workbench.extract.declaration import EXTRACT
from grafy_workbench.extract.page_prompt import page_prompt
from grafy_workbench.extract.requirements import (
    require_features,
    schema_name_from_definition,
)
from grafy_workbench.extract.sequence_config import (
    ExtractSequenceConfig as ExtractSequenceConfig,
)
from grafy_workbench.schema.values import JsonSchemaText
from grafy_workbench.table.structured_projection import (
    compile_projection,
    fresh_id,
    project_rows,
)

_JSON_CODEC: Final = TypeAdapter(JsonObject)
_FEATURES: Final = frozenset(
    {
        StructuredExtractorFeature.TEXT,
        StructuredExtractorFeature.IMAGE,
        StructuredExtractorFeature.MULTIMODAL,
    }
)


class ExtractSequenceInput(NodeInput):
    documents: RefSequence[RasterImage] = Field(
        title="Page scans", description="Images in reading order."
    )
    json_schema: JsonSchemaText = Field(title="Answer format")
    extractor: StructuredExtractor = Field(title="Extractor")
    page_texts: list[StrictStr] | None = Field(
        default=None,
        title="Page texts",
        description="Optional OCR in the same order as the scans.",
    )


class ExtractSequenceOutput(NodeOutput):
    pages: RefSequence[JsonData] = Field(title="Extracted pages")
    table: Table = Field(
        title="Extracted table",
        description="One row per page or list item, with scan numbers starting at 1.",
    )
    issues: Table = Field(
        title="Page issues",
        description="Retries and errors, with page indexes starting at 0.",
    )
    final_context: JsonData = Field(title="Final context")


def _check_cancelled() -> None:
    task = asyncio.current_task()
    if task is not None and task.cancelling():
        raise asyncio.CancelledError


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


@dataclass
class _Page:
    config: ExtractSequenceConfig
    inputs: ExtractSequenceInput
    schema_name: str
    index: int
    image: RasterImage
    filename: str
    previous: JsonObject | None
    attempts: int = 0
    code: str = "extraction_error"
    message: str = ""

    def prompt(self, retry_error: str | None = None) -> str:
        texts = self.inputs.page_texts
        i = self.index
        return page_prompt(
            self.config.page_prompt_template,
            filename=self.filename,
            index=i,
            volume=self.config.volume_number,
            previous=self.previous if self.config.carry_context else None,
            text=texts[i] if texts else None,
            next_text=texts[i + 1]
            if texts and self.config.include_next_page_text and i + 1 < len(texts)
            else None,
            prev_text=texts[i - 1]
            if texts and self.config.include_prev_page_text and i
            else None,
            retry_error=retry_error,
        )

    async def compute(self) -> JsonObject:
        pattern = id_pattern(self.config, self.filename)
        schema = self.inputs.json_schema.value
        for attempt in range(self.config.max_item_retries + 1):
            _check_cancelled()
            self.attempts = attempt + 1
            request = ExtractionRequest(
                text=self.prompt(self.message or None),
                document=self.image,
                json_schema=schema,
                schema_name=self.schema_name,
                instructions=self.config.instructions,
            )
            try:
                result = await self.inputs.extractor.extract(request)
            except UserFacingNodeError as exc:
                self.code = exc.code
                raise
            except Exception as exc:
                # Arbitrary provider exceptions may contain credentials or response bodies.
                self.code = "extraction_error"
                raise UserFacingNodeError(
                    "The extractor could not process this page."
                ) from exc
            _check_cancelled()
            try:
                data = validate_json_schema_value(schema, result.data)
            except ValueError as exc:
                self.code = "schema_mismatch"
                raise UserFacingNodeError(
                    "Extracted data does not match the answer format."
                ) from exc
            if not self.config.check_continuity:
                return data
            issues = check_continuity(self.config, data, self.previous, pattern)
            if not issues:
                return data
            self.code = issues[0].code
            self.message = (
                "Sequence continuity check failed:\n"
                + "\n".join(f"- {issue.message}" for issue in issues)
            )[:MAX_NODE_ERROR_MESSAGE_LENGTH]
        raise UserFacingNodeError(self.message)

    async def extract(
        self,
        context: NodeExecutionContext,
        cache: ProviderCache | None,
        ttl: int,
        image_sha256: str | None,
    ) -> JsonObject:
        # A failed boundary is never a cached answer. Cache the accepted page,
        # including a successful correction, before starting the next page.
        if cache is None or not image_sha256:
            return await self.compute()
        identity = self.inputs.extractor.cache_identity()
        if identity.revision is None:
            return await self.compute()
        spec = CacheSpec(
            operation="extract.structured.page",
            deployment=identity.deployment,
            revision=identity.revision,
            schema_version=1,
            codec=_JSON_CODEC,
            ttl_seconds=ttl,
        )
        key: dict[str, JsonValue] = {
            "image_sha256": image_sha256,
            "content_type": self.image.content_type,
            "prompt_sha256": _digest(self.prompt()),
            "instructions_sha256": _digest(self.config.instructions),
            "schema_sha256": _digest(self.inputs.json_schema.value),
            "options": identity.options_payload(),
        }
        if self.config.check_continuity:
            key["continuity_sha256"] = _digest(
                self.config.model_dump_json(
                    include={
                        "records_field",
                        "context_field",
                        "id_field",
                        "open_id_field",
                        "match_fields",
                        "new_id_prefix_template",
                        "volume_number",
                        "max_item_retries",
                    }
                )
            )
            key["filename"] = self.filename
            key["context_sha256"] = _digest(json.dumps(self.previous, sort_keys=True))
            key["retry_prompt_sha256"] = _digest(self.prompt("<error>"))
        data, _ = await cache.get_or_compute(
            context.workspace_id, spec, key, self.compute
        )
        return data

    def issue(self, status: str, message: str) -> dict[str, TableValue]:
        return dict(
            page_index=self.index,
            filename=self.filename,
            attempts=self.attempts,
            status=status,
            code=self.code,
            message=message,
        )


class _PageTable:
    """Compile the projection before any calls and track each batch's source scan."""

    def __init__(self, schema: JsonObject, config: ExtractSequenceConfig) -> None:
        self.explode = config.explode_field
        self.projected = compile_projection(
            schema,
            explode_field=self.explode,
            repeat_fields=config.repeat_fields,
            flatten_records=config.flatten_records,
        )
        if len(self.projected) + 1 > MAX_TABLE_COLUMNS:
            raise UserFacingNodeError(
                f"Including the scan index would exceed the limit of {MAX_TABLE_COLUMNS} columns."
            )
        self.scan_id = fresh_id("scan_index", {field.id for field in self.projected})
        self.columns = [
            TableColumn(
                id=self.scan_id,
                title="Scan index",
                value_type=TableValueType.INTEGER,
                identity_hint="ordinal",
            )
        ]
        self.columns.extend(
            TableColumn(id=field.id, title=field.id, value_type=field.value_type)
            for field in self.projected
        )
        self.rows: list[dict[str, TableValue]] = []
        self.lineage: list[PortExplicitLineage] = []

    def append(self, index: int, data: JsonObject) -> None:
        batch = project_rows(
            data, self.projected, explode_field=self.explode, keep_empty_rows=False
        )
        if not batch:
            return
        start = len(self.rows)
        self.rows.extend({self.scan_id: index + 1, **row} for row in batch)
        self.lineage.append(
            PortExplicitLineage(
                input_port="documents",
                input_index=index,
                item_kind="page",
                pairs=tuple((row, 0) for row in range(start, len(self.rows))),
            )
        )


@dataclass(frozen=True)
class _CompletedPage:
    data: JsonData
    filename: str
    source_id: str


async def _publish_pages(
    values: ArtifactValues,
    context: NodeExecutionContext,
    documents: RefSequence[RasterImage],
    completed: list[_CompletedPage],
) -> RefSequence[JsonData]:
    # A plain list output loses sequence metadata and attaches every scan to
    # every page. Defer these writes until we know the Run can return a result.
    pages: list[ArtifactRef] = []
    for index, page in enumerate(completed):
        _check_cancelled()
        write = ArtifactWriteContext(
            node_context=context,
            item_index=index,
            provenance=MaterializationProvenance(
                refs_by_input={"documents": (documents.item_refs[index],)}
            ),
            metadata={
                "original_filename": page.filename,
                "source_item_id": page.source_id,
            },
        )
        pages.append(await values.write(JSON_DATA.key, page.data, write))
    return RefSequence[JsonData].from_key(
        key=JSON_DATA.key,
        item_refs=pages,
        metadata={
            "source_sequence_id": str(documents.sequence_id),
            "source_item_ids": [page.source_id for page in completed],
        },
    )


def _source_id(
    documents: RefSequence[RasterImage], index: int, stored: StoredArtifact
) -> str:
    ids = documents.metadata.get("source_item_ids")
    if isinstance(ids, list):
        sources = cast(list[object], ids)
        if len(sources) == len(documents.item_refs):
            source = sources[index]
            if isinstance(source, str) and source:
                return source
    # A ref port materializes file-to-raster conversions before run(). The
    # converted artifact points back to the original Library file on this port.
    parents = extract_artifact_provenance_parents(stored.row.metadata)
    if len(parents) == 1 and parents[0][0] == "documents":
        return str(parents[0][1])
    return str(stored.row.id)


def _issues_table(rows: list[dict[str, TableValue]]) -> Table:
    return Table(
        columns=[
            TableColumn(
                id=name,
                title=name,
                value_type=(
                    TableValueType.INTEGER
                    if name in {"page_index", "attempts"}
                    else TableValueType.TEXT
                ),
            )
            for name in (
                "page_index",
                "filename",
                "attempts",
                "status",
                "code",
                "message",
            )
        ],
        rows=rows,
    )


@EXTRACT.node(
    operator_id="extract.sequence",
    version=1,
    title="Extract pages in order",
    cache_policy=NodeCachePolicy.NEVER,
    factory=lambda ctx: ExtractSequenceNode(
        values=ctx.values,
        cache=ctx.provider_cache,
        cache_ttl_seconds=ctx.provider_cache_ttl_seconds,
    ),
)
@final
class ExtractSequenceNode(
    Node[ExtractSequenceConfig, ExtractSequenceInput, ExtractSequenceOutput]
):
    """Read scans in order, carry context across pages and collect the records in one table."""

    def __init__(
        self,
        *,
        values: ArtifactValues | None,
        cache: ProviderCache | None = None,
        cache_ttl_seconds: int = 30 * 24 * 60 * 60,
    ) -> None:
        self._values = values
        self._cache = cache
        self._ttl = cache_ttl_seconds

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: ExtractSequenceConfig,
        inputs: ExtractSequenceInput,
        /,
    ) -> ExtractSequenceOutput:
        require_features(inputs.extractor.features, _FEATURES)
        values = self._values
        if values is None:
            raise RuntimeError("Ordered extraction requires artifact storage.")
        documents = inputs.documents
        refs = documents.item_refs
        if not documents.ordered:
            raise UserFacingNodeError("Connect an ordered list of page scans.")
        if inputs.page_texts is not None and len(inputs.page_texts) != len(refs):
            raise UserFacingNodeError(
                "Connect exactly one page text for each scan, in reading order."
            )
        try:
            schema = parse_json_schema(
                inputs.json_schema.value, context="answer format"
            )
        except ValueError as exc:
            raise UserFacingNodeError(str(exc)[:MAX_NODE_ERROR_MESSAGE_LENGTH]) from exc
        schema_name = schema_name_from_definition(schema)
        table = _PageTable(schema, config)
        log: list[dict[str, TableValue]] = []
        completed: list[_CompletedPage] = []
        previous: JsonObject | None = None
        limit = min(len(refs), config.max_pages or len(refs))
        for index in range(limit):
            _check_cancelled()
            stored = await values.open(refs[index], context.workspace_id)
            image = RasterImage.from_stored(stored)
            filename = image.filename or f"page-{index + 1:02d}"
            page = _Page(config, inputs, schema_name, index, image, filename, previous)
            try:
                async with bind_active_node(context):
                    data = await page.extract(
                        context, self._cache, self._ttl, stored.row.sha256
                    )
                table.append(index, data)
            except UserFacingNodeError as exc:
                if config.on_error == "fail":
                    message = f"Page {index + 1} ({filename}): {exc}"[
                        :MAX_NODE_ERROR_MESSAGE_LENGTH
                    ]
                    detail = exc.detail
                    if exc.code == "step_reported" and detail == {"message": str(exc)}:
                        detail = None  # Let the error rebuild its default detail with the page prefix.
                    raise UserFacingNodeError(
                        message, code=exc.code, detail=detail
                    ) from exc
                log.append(page.issue("error", str(exc)))
                break
            if page.attempts > 1:
                log.append(page.issue("retried", page.message))
            state = data.get(config.context_field)
            previous = (
                cast(JsonObject, state)
                if (config.carry_context or config.check_continuity)
                and isinstance(state, dict)
                else None
            )
            completed.append(
                _CompletedPage(
                    data=JsonData(value=data),
                    filename=filename,
                    source_id=_source_id(documents, index, stored),
                )
            )
            await context.progress(
                f"Extracted page {index + 1} of {limit}",
                current=index + 1,
                total=limit,
                unit="pages",
            )

        context.record_lineage("table", output_kind="row", mappings=table.lineage)
        context.record_lineage(
            "issues",
            output_kind="row",
            mappings=[
                PortExplicitLineage(
                    input_port="documents",
                    input_index=cast(int, row["page_index"]),
                    item_kind="page",
                    pairs=((i, 0),),
                )
                for i, row in enumerate(log)
            ],
        )
        return ExtractSequenceOutput(
            pages=await _publish_pages(values, context, documents, completed),
            table=Table(columns=table.columns, rows=table.rows),
            issues=_issues_table(log),
            final_context=JsonData(
                value=previous if config.carry_context and previous else {}
            ),
        )
