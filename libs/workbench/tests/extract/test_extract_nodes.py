"""Structured extraction nodes: one object, and one pass per table row."""

import asyncio
import json
from collections.abc import Awaitable, Callable, Mapping
from typing import ClassVar
from uuid import UUID

import pytest

from grafy_core.contracts.artifacts import MarkdownValue
from grafy_core.contracts.extract import (
    ExtractionRequest,
    ExtractionResult,
    StructuredExtractor,
    StructuredExtractorFeature,
)
from grafy_core.artifacts.documents import PdfFile, RasterImage
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.nodes import NodeExecutionContext, UserFacingNodeError
from grafy_core.providers.cache import InMemoryCacheStore, ProviderCache
from grafy_core.contracts.services import ServiceCacheIdentity
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType
from grafy_workbench.extract.nodes import (
    ExtractFromTableConfig,
    ExtractFromTableInput,
    ExtractFromTableNode,
    ExtractStructuredConfig,
    ExtractStructuredInput,
    ExtractStructuredNode,
)
from grafy_workbench.schema.values import JsonSchemaText

WORKSPACE_ID = UUID("00000000-0000-0000-0000-0000000000aa")
_ALL_FEATURES = frozenset(StructuredExtractorFeature)


def _context() -> NodeExecutionContext:
    return NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="extract")


def _schema(
    properties: Mapping[str, object],
    *,
    required: list[str] | None = None,
    title: str | None = None,
) -> JsonSchemaText:
    document: dict[str, object] = {"type": "object", "properties": properties}
    if required is not None:
        document["required"] = required
    if title is not None:
        document["title"] = title
    return JsonSchemaText(value=json.dumps(document))


def _person_schema(*, title: str | None = None) -> JsonSchemaText:
    return _schema(
        {"name": {"type": "string"}},
        required=["name"],
        title=title,
    )


def _table(
    rows: list[dict[str, TableValue]],
    columns: list[tuple[str, str, TableValueType]] | None = None,
) -> Table:
    described = columns or [(key, key, TableValueType.TEXT) for key in rows[0]]
    return Table(
        columns=[
            TableColumn(id=column_id, title=title, value_type=value_type)
            for column_id, title, value_type in described
        ],
        rows=rows,
    )


JsonObject = dict[str, object]


class _Gate:
    def __init__(self, limit: int) -> None:
        self.limit = limit
        self.current = 0
        self.max_seen = 0
        self.started = asyncio.Event()
        self.release = asyncio.Event()
        self._lock = asyncio.Lock()

    async def enter(self) -> None:
        async with self._lock:
            self.current += 1
            self.max_seen = max(self.max_seen, self.current)
            if self.current >= self.limit:
                self.started.set()
        await self.release.wait()
        async with self._lock:
            self.current -= 1


def _extractor(
    handler: Callable[[ExtractionRequest], Awaitable[JsonObject]],
    *,
    features: frozenset[StructuredExtractorFeature] = _ALL_FEATURES,
    concurrency: int = 4,
    revision: str | None = "gpt-test",
    deployment: str = "test-deployment",
) -> StructuredExtractor:
    selected = features

    class Fake(StructuredExtractor):
        features: ClassVar[frozenset[StructuredExtractorFeature]] = selected

        def __init__(self) -> None:
            self.calls: list[ExtractionRequest] = []

        def cache_identity(self) -> ServiceCacheIdentity:
            return ServiceCacheIdentity(
                deployment=deployment,
                revision=revision,
                options={"tier": "test"},
            )

        def max_concurrency(self) -> int:
            return concurrency

        async def extract(self, request: ExtractionRequest) -> ExtractionResult:
            self.calls.append(request)
            data = await handler(request)
            return ExtractionResult(data=data, model="fake")

    return Fake()


async def _name(request: ExtractionRequest) -> JsonObject:
    del request
    return {"name": "Ada"}


async def test_structured_extract_accepts_markdown_and_uses_the_schema_title() -> None:
    extractor = _extractor(_name)
    result = await ExtractStructuredNode().run(
        _context(),
        ExtractStructuredConfig(instructions="Use the given name."),
        ExtractStructuredInput(
            text=MarkdownValue(markdown="# Ada"),
            json_schema=_person_schema(title="Person"),
            extractor=extractor,
        ),
    )

    assert result.data.value == {"name": "Ada"}
    assert extractor.calls[0].text == "# Ada"
    assert extractor.calls[0].schema_name == "Person"
    assert extractor.calls[0].instructions == "Use the given name."


async def test_structured_extract_rejects_a_missing_source_and_unsupported_pdf() -> (
    None
):
    extractor = _extractor(
        _name,
        features=frozenset(
            {
                StructuredExtractorFeature.TEXT,
                StructuredExtractorFeature.IMAGE,
                StructuredExtractorFeature.MULTIMODAL,
            }
        ),
    )
    with pytest.raises(UserFacingNodeError, match="Connect at least one input"):
        await ExtractStructuredNode().run(
            _context(),
            ExtractStructuredConfig(),
            ExtractStructuredInput(
                json_schema=_person_schema(),
                extractor=extractor,
            ),
        )

    document = PdfFile.from_content(
        b"%PDF-1.4",
        content_type="application/pdf",
        filename="page.pdf",
    )
    with pytest.raises(
        UserFacingNodeError,
        match="The connected extractor does not support PDF documents.",
    ):
        await ExtractStructuredNode().run(
            _context(),
            ExtractStructuredConfig(),
            ExtractStructuredInput(
                document=document,
                json_schema=_person_schema(),
                extractor=extractor,
            ),
        )


async def test_structured_extract_names_every_missing_modality() -> None:
    extractor = _extractor(
        _name,
        features=frozenset({StructuredExtractorFeature.TEXT}),
    )
    image = RasterImage.from_content(
        b"png",
        content_type="image/png",
        filename="page.png",
    )
    with pytest.raises(UserFacingNodeError) as captured:
        await ExtractStructuredNode().run(
            _context(),
            ExtractStructuredConfig(),
            ExtractStructuredInput(
                text="hello",
                document=image,
                json_schema=_person_schema(),
                extractor=extractor,
            ),
        )
    message = str(captured.value)
    assert "does not support images" in message
    assert "does not support multimodal input" in message


async def test_structured_extract_wraps_schema_mismatch() -> None:
    async def wrong(_request: ExtractionRequest) -> JsonObject:
        return {"name": 1}

    with pytest.raises(
        UserFacingNodeError, match="does not match the connected schema"
    ):
        await ExtractStructuredNode().run(
            _context(),
            ExtractStructuredConfig(),
            ExtractStructuredInput(
                text="Ada",
                json_schema=_person_schema(title="not a safe name"),
                extractor=_extractor(wrong),
            ),
        )
    extractor = _extractor(_name)
    await ExtractStructuredNode().run(
        _context(),
        ExtractStructuredConfig(),
        ExtractStructuredInput(
            text="Ada",
            json_schema=_person_schema(title="not a safe name"),
            extractor=extractor,
        ),
    )
    assert extractor.calls[0].schema_name == "structured_extraction"


async def test_table_extract_keeps_columns_and_renders_templates() -> None:
    seen: list[str | None] = []

    async def handler(request: ExtractionRequest) -> JsonObject:
        seen.append(request.text)
        return {"name": "Ada"}

    table = _table(
        [{"name": "Ada", "city": "London", "note": None}],
        [
            ("name", "Name", TableValueType.TEXT),
            ("city", "City", TableValueType.TEXT),
            ("note", "Note", TableValueType.TEXT),
        ],
    )
    result = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(
            prompt_template="Hello {{name}} {city}",
            keep_columns=["Name", "note"],
            instructions="Be brief.",
        ),
        ExtractFromTableInput(
            table=table,
            json_schema=_person_schema(),
            extractor=_extractor(handler),
        ),
    )

    assert seen == ["Hello {name} London"]
    assert [column.id for column in result.table.columns] == [
        "source_name",
        "note",
        "name",
        "_extract_status",
        "_extract_error",
    ]
    # `name` is both kept and extracted, so the kept column is prefixed.
    assert [(column.id, column.title) for column in result.table.columns[:2]] == [
        ("source_name", "Name"),
        ("note", "Note"),
    ]
    assert result.table.columns[2].id == "name"
    assert result.table.columns[2].value_type is TableValueType.TEXT
    row = result.table.rows[0]
    assert row["source_name"] == "Ada"
    assert row["note"] is None
    assert row["name"] == "Ada"
    assert row["_extract_status"] == "ok"
    assert row["_extract_error"] is None


async def test_kept_column_ids_skip_taken_prefixes() -> None:
    table = _table(
        [{"source_name": "kept", "name": "Ada"}],
        [
            ("source_name", "Source", TableValueType.TEXT),
            ("name", "Name", TableValueType.TEXT),
        ],
    )
    result = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(
            keep_columns=["source_name", "name"],
            prompt_template="{name}",
        ),
        ExtractFromTableInput(
            table=table,
            json_schema=_person_schema(),
            extractor=_extractor(_name),
        ),
    )
    assert [(column.id, column.title) for column in result.table.columns[:2]] == [
        ("source_name", "Source"),
        ("source_2_name", "Name"),
    ]


async def test_reserved_column_yields_to_an_extracted_property() -> None:
    table = _table([{"label": "Ada"}])
    schema = _schema(
        {"_extract_status": {"type": "string"}},
        required=["_extract_status"],
    )

    async def handler(_request: ExtractionRequest) -> JsonObject:
        return {"_extract_status": "ready"}

    result = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(keep_columns=["label"]),
        ExtractFromTableInput(
            table=table,
            json_schema=schema,
            extractor=_extractor(handler),
        ),
    )
    ids = [column.id for column in result.table.columns]
    assert ids[0] == "label"
    assert "_extract_status" in ids
    assert "source__extract_status" in ids
    status = next(
        column for column in result.table.columns if column.title == "Extract status"
    )
    assert status.id == "source__extract_status"
    row = result.table.rows[0]
    assert row["_extract_status"] == "ready"
    assert row[status.id] == "ok"


async def test_explode_object_and_primitive_arrays() -> None:
    async def objects(request: ExtractionRequest) -> JsonObject:
        assert request.text is not None and "Ada" in request.text
        return {
            "items": [{"city": "London", "year": 1815}, {"city": "Paris", "year": 1}]
        }

    schema = _schema(
        {
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "city": {"type": "string"},
                        "year": {"type": ["integer", "null"]},
                    },
                },
            }
        }
    )
    table = _table(
        [{"name": "Ada"}],
        [("name", "Name", TableValueType.TEXT)],
    )
    result = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(
            explode_field="items",
            keep_columns=["name"],
            prompt_template="{name}",
        ),
        ExtractFromTableInput(
            table=table,
            json_schema=schema,
            extractor=_extractor(objects),
        ),
    )
    assert [column.id for column in result.table.columns[:4]] == [
        "name",
        "_source_row_index",
        "_item_index",
        "city",
    ]
    assert result.table.columns[4].id == "year"
    assert result.table.columns[4].value_type is TableValueType.INTEGER
    assert result.table.rows[0]["year"] == 1815
    assert result.table.rows[1]["year"] == 1
    assert result.table.rows[0]["_source_row_index"] == 0
    assert [row["_item_index"] for row in result.table.rows] == [0, 1]
    assert result.table.rows[0]["_extract_status"] == "ok"

    async def tags(_request: ExtractionRequest) -> JsonObject:
        return {"tags": ["a", "b"]}

    primitive = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(explode_field="tags", keep_empty_rows=False),
        ExtractFromTableInput(
            table=_table([{"name": "Ada"}]),
            json_schema=_schema(
                {"tags": {"type": "array", "items": {"type": "string"}}}
            ),
            extractor=_extractor(tags),
        ),
    )
    assert [row["tags"] for row in primitive.table.rows] == ["a", "b"]
    assert [row["_item_index"] for row in primitive.table.rows] == [0, 1]


async def test_empty_explode_keeps_or_drops_the_provenance_row() -> None:
    async def empty(_request: ExtractionRequest) -> JsonObject:
        return {"tags": []}

    schema = _schema({"tags": {"type": "array", "items": {"type": "string"}}})
    table = _table([{"name": "Ada"}])
    kept = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(explode_field="tags", keep_empty_rows=True),
        ExtractFromTableInput(
            table=table,
            json_schema=schema,
            extractor=_extractor(empty),
        ),
    )
    assert len(kept.table.rows) == 1
    assert kept.table.rows[0]["_extract_status"] == "empty"
    assert kept.table.rows[0]["_item_index"] is None
    assert kept.table.rows[0]["tags"] is None

    dropped = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(explode_field="tags", keep_empty_rows=False),
        ExtractFromTableInput(
            table=table,
            json_schema=schema,
            extractor=_extractor(empty),
        ),
    )
    assert dropped.table.rows == []
    assert "_extract_status" in {column.id for column in dropped.table.columns}


async def test_limit_offset_and_blank_template_render_every_column() -> None:
    seen: list[str | None] = []

    async def handler(request: ExtractionRequest) -> JsonObject:
        seen.append(request.text)
        return {"name": "kept"}

    table = _table(
        [{"name": "a"}, {"name": "b"}, {"name": "c"}],
        [("name", "Name", TableValueType.TEXT)],
    )
    await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(offset=1, limit=1),
        ExtractFromTableInput(
            table=table,
            json_schema=_person_schema(),
            extractor=_extractor(handler),
        ),
    )
    assert seen == ["Name: b"]


async def test_concurrency_stays_at_the_extractor_limit() -> None:
    gate = _Gate(2)

    async def handler(request: ExtractionRequest) -> JsonObject:
        del request
        await gate.enter()
        return {"name": "Ada"}

    table = _table([{"name": str(index)} for index in range(4)])
    node = ExtractFromTableNode()
    task = asyncio.create_task(
        node.run(
            _context(),
            ExtractFromTableConfig(),
            ExtractFromTableInput(
                table=table,
                json_schema=_person_schema(),
                extractor=_extractor(handler, concurrency=2),
            ),
        )
    )
    await gate.started.wait()
    assert gate.max_seen == 2
    gate.release.set()
    result = await task
    assert len(result.table.rows) == 4
    assert gate.max_seen == 2


async def test_row_cache_hits_and_a_recorded_failure_is_retried() -> None:
    attempts: list[str] = []
    failed = False

    async def handler(request: ExtractionRequest) -> JsonObject:
        nonlocal failed
        text = request.text or ""
        attempts.append(text)
        if "bad" in text and not failed:
            failed = True
            raise RuntimeError("temporary")
        return {"name": "ok"}

    store = InMemoryCacheStore()
    node = ExtractFromTableNode(cache=ProviderCache(store), cache_ttl_seconds=60)
    table = _table([{"label": "good"}, {"label": "bad"}])
    schema = _person_schema()
    config = ExtractFromTableConfig(prompt_template="{label}", on_error="record")
    extractor = _extractor(handler)

    class Reporter:
        def __init__(self) -> None:
            self.messages: list[str] = []

        async def report_progress(
            self,
            context: NodeExecutionContext,
            message: str,
            *,
            current: int | None,
            total: int | None,
            unit: str | None = None,
        ) -> None:
            del context, current, total, unit
            self.messages.append(message)

    reporter = Reporter()
    first_context = NodeExecutionContext(
        workspace_id=WORKSPACE_ID,
        node_id="extract",
        progress_reporter=reporter,
    )
    first = await node.run(
        first_context,
        config,
        ExtractFromTableInput(table=table, json_schema=schema, extractor=extractor),
    )
    assert store.entries == 1
    assert sum(row["_extract_status"] == "error" for row in first.table.rows) == 1
    assert "temporary" in str(first.table.rows[1]["_extract_error"])
    assert reporter.messages[-1].endswith("(0 cached, 1 failed)…")

    second = await node.run(
        _context(),
        config,
        ExtractFromTableInput(table=table, json_schema=schema, extractor=extractor),
    )
    assert [row["_extract_status"] for row in second.table.rows] == ["ok", "ok"]
    assert attempts.count("good") == 1
    assert attempts.count("bad") == 2
    assert store.entries == 2


async def test_missing_revision_bypasses_the_provider_cache() -> None:
    calls = 0

    async def handler(_request: ExtractionRequest) -> JsonObject:
        nonlocal calls
        calls += 1
        return {"name": "Ada"}

    store = InMemoryCacheStore()
    node = ExtractFromTableNode(cache=ProviderCache(store), cache_ttl_seconds=60)
    table = _table([{"name": "Ada"}])
    extractor = _extractor(handler, revision=None)
    payload = ExtractFromTableInput(
        table=table,
        json_schema=_person_schema(),
        extractor=extractor,
    )
    await node.run(_context(), ExtractFromTableConfig(), payload)
    await node.run(_context(), ExtractFromTableConfig(), payload)
    assert calls == 2
    assert store.entries == 0


async def test_record_isolates_a_row_and_fail_cancels_the_step() -> None:
    async def boom(request: ExtractionRequest) -> JsonObject:
        if request.text is not None and "bad" in request.text:
            raise UserFacingNodeError("row failed")
        return {"name": "ok"}

    recorded = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(prompt_template="{label}", on_error="record"),
        ExtractFromTableInput(
            table=_table([{"label": "good"}, {"label": "bad"}]),
            json_schema=_person_schema(),
            extractor=_extractor(boom),
        ),
    )
    assert [row["_extract_status"] for row in recorded.table.rows] == ["ok", "error"]
    assert recorded.table.rows[1]["_extract_error"] == "row failed"
    assert recorded.table.rows[1]["name"] is None

    started = asyncio.Event()
    release = asyncio.Event()

    async def mixed(request: ExtractionRequest) -> JsonObject:
        if request.text is not None and request.text.startswith("slow"):
            started.set()
            await release.wait()
            return {"name": "slow"}
        raise UserFacingNodeError("row failed")

    failing = asyncio.create_task(
        ExtractFromTableNode().run(
            _context(),
            ExtractFromTableConfig(prompt_template="{label}", on_error="fail"),
            ExtractFromTableInput(
                table=_table([{"label": "slow"}, {"label": "bad"}]),
                json_schema=_person_schema(),
                extractor=_extractor(mixed, concurrency=2),
            ),
        )
    )
    await started.wait()
    with pytest.raises(UserFacingNodeError, match="row failed"):
        await asyncio.wait_for(failing, timeout=2)
    release.set()

    quiet = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(on_error="fail"),
        ExtractFromTableInput(
            table=_table([{"name": "Ada"}]),
            json_schema=_person_schema(),
            extractor=_extractor(_name),
        ),
    )
    assert "_extract_status" not in {column.id for column in quiet.table.columns}
    assert "_extract_error" not in {column.id for column in quiet.table.columns}


async def test_fail_mode_keeps_status_only_when_empty_explode_rows_remain() -> None:
    result = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(
            explode_field="tags",
            keep_empty_rows=True,
            on_error="fail",
        ),
        ExtractFromTableInput(
            table=_table([{"name": "Ada"}]),
            json_schema=_schema(
                {"tags": {"type": "array", "items": {"type": "string"}}}
            ),
            extractor=_extractor(lambda _request: _async_value({"tags": ["a"]})),
        ),
    )
    ids = {column.id for column in result.table.columns}
    assert "_extract_status" in ids
    assert "_extract_error" not in ids
    assert result.table.rows[0]["_extract_status"] == "ok"


async def _async_value(value: JsonObject) -> JsonObject:
    return value


def test_table_extract_rejects_a_textless_extractor_and_a_bad_template() -> None:
    extractor = _extractor(
        _name,
        features=frozenset({StructuredExtractorFeature.IMAGE}),
    )
    with pytest.raises(UserFacingNodeError, match="does not support text"):
        asyncio.run(
            ExtractFromTableNode().run(
                _context(),
                ExtractFromTableConfig(),
                ExtractFromTableInput(
                    table=_table([{"name": "Ada"}]),
                    json_schema=_person_schema(),
                    extractor=extractor,
                ),
            )
        )


async def test_unknown_placeholder_and_duplicate_keep_fail_before_extraction() -> None:
    calls = 0

    async def handler(_request: ExtractionRequest) -> JsonObject:
        nonlocal calls
        calls += 1
        return {"name": "Ada"}

    table = _table([{"name": "Ada"}])
    extractor = _extractor(handler)
    with pytest.raises(UserFacingNodeError, match="no column"):
        await ExtractFromTableNode().run(
            _context(),
            ExtractFromTableConfig(prompt_template="{missing}"),
            ExtractFromTableInput(
                table=table,
                json_schema=_person_schema(),
                extractor=extractor,
            ),
        )
    with pytest.raises(UserFacingNodeError, match="more than once"):
        await ExtractFromTableNode().run(
            _context(),
            ExtractFromTableConfig(keep_columns=["name", "name"]),
            ExtractFromTableInput(
                table=table,
                json_schema=_person_schema(),
                extractor=extractor,
            ),
        )
    assert calls == 0


def test_list_settings_name_fields_in_the_answer_format() -> None:
    fields = ExtractFromTableConfig.model_fields
    assert fields["explode_field"].title == "One row for each"
    assert fields["explode_field"].description == (
        "Name a list in the answer format to make one row for each of its "
        "items, or leave this empty for one row per source row."
    )
    assert fields["repeat_fields"].title == "Repeat on every row"
    assert fields["flatten_records"].title == "Split records into columns"
    assert fields["flatten_records"].default is False
    description = fields["keep_empty_rows"].description or ""
    assert "array" not in description
    assert "explod" not in description
    hints = ExtractFromTableConfig.model_json_schema()["properties"]
    assert hints["explode_field"]["x-grafy-schema-field-from-port"] == {
        "port": "json_schema",
        "kind": "array",
        "noneLabel": "Source row",
    }
    assert hints["repeat_fields"]["x-grafy-schema-field-from-port"] == {
        "port": "json_schema",
        "kind": "repeatable",
    }
    assert hints["repeat_fields"]["x-grafy-visible-when"] == {
        "field": "explode_field",
        "truthy": True,
    }
    assert hints["flatten_records"]["x-grafy-widget"] == "switch"


_PLACE_SCHEMA = {
    "place": {
        "type": "object",
        "properties": {"city": {"type": "string"}},
    },
    "names": {
        "type": "array",
        "items": {
            "type": "object",
            "properties": {"name": {"type": "string"}},
        },
    },
}


async def test_repeat_and_split_stay_out_of_the_row_cache() -> None:
    calls = 0

    async def handler(_request: ExtractionRequest) -> JsonObject:
        nonlocal calls
        calls += 1
        return {"place": {"city": "Krakow"}, "names": [{"name": "Jan"}]}

    store = InMemoryCacheStore()
    node = ExtractFromTableNode(cache=ProviderCache(store), cache_ttl_seconds=60)
    table = _table([{"label": "Ada"}])
    schema = _schema(_PLACE_SCHEMA)
    extractor = _extractor(handler)

    async def run(
        *,
        repeat_fields: list[str] | None = None,
        flatten_records: bool = False,
    ) -> Table:
        result = await node.run(
            _context(),
            ExtractFromTableConfig(
                explode_field="names",
                prompt_template="{label}",
                repeat_fields=list(repeat_fields or []),
                flatten_records=flatten_records,
            ),
            ExtractFromTableInput(table=table, json_schema=schema, extractor=extractor),
        )
        return result.table

    first = await run()
    assert calls == 1
    assert "place" not in {column.id for column in first.columns}
    assert first.rows[0]["name"] == "Jan"

    repeated = await run(repeat_fields=["place"])
    assert calls == 1
    assert repeated.rows[0]["place"] == {"city": "Krakow"}
    assert repeated.rows[0]["name"] == "Jan"

    split = await run(repeat_fields=["place"], flatten_records=True)
    assert calls == 1
    assert split.rows[0]["place.city"] == "Krakow"
    assert split.rows[0]["name"] == "Jan"
    assert "place" not in {column.id for column in split.columns}


async def test_default_explode_keeps_row_lineage() -> None:
    async def handler(_request: ExtractionRequest) -> JsonObject:
        return {"names": [{"name": "Jan"}, {"name": "Anna"}]}

    context = _context()
    result = await ExtractFromTableNode().run(
        context,
        ExtractFromTableConfig(explode_field="names"),
        ExtractFromTableInput(
            table=_table([{"label": "Ada"}]),
            json_schema=_schema(_PLACE_SCHEMA),
            extractor=_extractor(handler),
        ),
    )
    assert [column.id for column in result.table.columns] == [
        "_source_row_index",
        "_item_index",
        "name",
        "_extract_status",
        "_extract_error",
    ]
    assert [row["name"] for row in result.table.rows] == ["Jan", "Anna"]
    mapping = context.output_lineage["table"].mappings[0]
    assert isinstance(mapping, PortExplicitLineage)
    assert mapping.input_port == "table"
    assert mapping.item_kind == "row"
    assert mapping.pairs == ((0, 0), (1, 0))


async def test_error_and_empty_rows_carry_repeated_fields() -> None:
    async def handler(request: ExtractionRequest) -> JsonObject:
        text = request.text or ""
        if text.startswith("boom"):
            raise RuntimeError("temporary")
        if text.startswith("empty"):
            return {"place": "Krakow", "names": []}
        return {"place": "Gdansk", "names": [{"name": "Jan"}]}

    schema = _schema(
        {
            "place": {"type": "string"},
            "names": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"name": {"type": "string"}},
                },
            },
        }
    )
    result = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(
            prompt_template="{label}",
            explode_field="names",
            repeat_fields=["place"],
            keep_empty_rows=True,
            on_error="record",
        ),
        ExtractFromTableInput(
            table=_table(
                [
                    {"label": "boom"},
                    {"label": "empty"},
                    {"label": "ok"},
                ]
            ),
            json_schema=schema,
            extractor=_extractor(handler),
        ),
    )
    rows = result.table.rows
    assert [row["_extract_status"] for row in rows] == ["error", "empty", "ok"]
    assert rows[0]["place"] is None
    assert rows[0]["name"] is None
    assert "temporary" in str(rows[0]["_extract_error"])
    assert rows[1]["place"] == "Krakow"
    assert rows[1]["name"] is None
    assert rows[1]["_item_index"] is None
    assert rows[1]["_extract_error"] is None
    assert rows[2]["place"] == "Gdansk"
    assert rows[2]["name"] == "Jan"
    assert rows[2]["_item_index"] == 0


async def test_item_columns_keep_a_shared_name() -> None:
    async def handler(_request: ExtractionRequest) -> JsonObject:
        return {"year": 1810, "entries": [{"year": 1821, "name": "Sale"}]}

    schema = _schema(
        {
            "year": {"type": "integer"},
            "entries": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "year": {"type": "integer"},
                        "name": {"type": "string"},
                    },
                },
            },
        }
    )
    result = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(
            explode_field="entries",
            repeat_fields=["year"],
            keep_columns=["label", "year"],
            prompt_template="{label}",
        ),
        ExtractFromTableInput(
            table=_table(
                [{"label": "row", "year": 1800}],
                [
                    ("label", "Label", TableValueType.TEXT),
                    ("year", "Year", TableValueType.INTEGER),
                ],
            ),
            json_schema=schema,
            extractor=_extractor(handler),
        ),
    )
    assert [(column.id, column.title) for column in result.table.columns] == [
        ("label", "Label"),
        ("source_2_year", "Year"),
        ("_source_row_index", "Source row"),
        ("_item_index", "Item index"),
        ("source_year", "source_year"),
        ("year", "year"),
        ("name", "name"),
        ("_extract_status", "Extract status"),
        ("_extract_error", "Extract error"),
    ]
    row = result.table.rows[0]
    assert row["label"] == "row"
    assert row["source_2_year"] == 1800
    assert row["source_year"] == 1810
    assert row["year"] == 1821
    assert row["name"] == "Sale"


async def test_split_records_names_each_part() -> None:
    async def handler(_request: ExtractionRequest) -> JsonObject:
        return {
            "metadata": {"signature": "A-17"},
            "entities": [{"name": "Jan", "address": {"city": "Krakow"}}],
        }

    schema = _schema(
        {
            "metadata": {
                "type": "object",
                "properties": {"signature": {"type": "string"}},
            },
            "entities": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "address": {
                            "type": "object",
                            "properties": {"city": {"type": "string"}},
                        },
                    },
                },
            },
        }
    )
    payload = ExtractFromTableInput(
        table=_table([{"label": "Ada"}]),
        json_schema=schema,
        extractor=_extractor(handler),
    )
    whole = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(flatten_records=True),
        payload,
    )
    assert [column.id for column in whole.table.columns[:2]] == [
        "metadata.signature",
        "entities",
    ]
    assert whole.table.rows[0]["metadata.signature"] == "A-17"

    split = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(
            explode_field="entities",
            repeat_fields=["metadata"],
            flatten_records=True,
        ),
        payload,
    )
    assert [column.id for column in split.table.columns[:5]] == [
        "_source_row_index",
        "_item_index",
        "metadata.signature",
        "name",
        "address.city",
    ]
    assert split.table.rows[0]["metadata.signature"] == "A-17"
    assert split.table.rows[0]["name"] == "Jan"
    assert split.table.rows[0]["address.city"] == "Krakow"

    whole_record = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(
            explode_field="entities",
            repeat_fields=["metadata"],
            flatten_records=False,
        ),
        payload,
    )
    assert whole_record.table.rows[0]["metadata"] == {"signature": "A-17"}
    assert whole_record.table.rows[0]["address"] == {"city": "Krakow"}


async def test_bad_repeat_names_fail_before_extraction() -> None:
    calls = 0

    async def handler(_request: ExtractionRequest) -> JsonObject:
        nonlocal calls
        calls += 1
        return {"place": "Krakow", "names": [{"name": "Jan"}]}

    schema = _schema(
        {
            "place": {"type": "string"},
            "names": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"name": {"type": "string"}},
                },
            },
        }
    )
    table = _table([{"label": "Ada"}])
    extractor = _extractor(handler)

    async def run(**overrides: object) -> None:
        config = {
            "explode_field": "names",
            "prompt_template": "{label}",
            **overrides,
        }
        await ExtractFromTableNode().run(
            _context(),
            ExtractFromTableConfig.model_validate(config),
            ExtractFromTableInput(table=table, json_schema=schema, extractor=extractor),
        )

    with pytest.raises(UserFacingNodeError, match="'nope' is not a field"):
        await run(repeat_fields=["nope"])
    with pytest.raises(UserFacingNodeError, match="'names' is a list"):
        await run(repeat_fields=["names"])
    with pytest.raises(UserFacingNodeError, match="'place' is listed more than once"):
        await run(repeat_fields=["place", "place"])
    await run(explode_field="", repeat_fields=["nope"])
    assert calls == 1


async def test_exact_property_names_with_surrounding_spaces_are_preserved() -> None:
    async def handler(_request: ExtractionRequest) -> JsonObject:
        return {
            "label": "plain",
            " label ": "padded",
            "rows": [{"value": "unpadded"}],
            " rows ": [{"value": "padded-item"}],
        }

    schema = _schema(
        {
            "label": {"type": "string"},
            " label ": {"type": "string"},
            "rows": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"value": {"type": "string"}},
                },
            },
            " rows ": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"value": {"type": "string"}},
                },
            },
        }
    )
    table = _table([{"text": "hi"}])
    result = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(
            explode_field=" rows ",
            prompt_template="{text}",
        ),
        ExtractFromTableInput(
            table=table,
            json_schema=schema,
            extractor=_extractor(handler),
        ),
    )
    assert len(result.table.rows) == 1
    assert result.table.rows[0]["_extract_status"] == "ok"
    assert result.table.rows[0]["value"] == "padded-item"

    # A padded repeated field is never normalized to the unpadded sibling;
    # table column ids forbid surrounding spaces, so it fails explicitly.
    with pytest.raises(UserFacingNodeError, match="not a valid table column id"):
        await ExtractFromTableNode().run(
            _context(),
            ExtractFromTableConfig(
                explode_field=" rows ",
                repeat_fields=[" label "],
                prompt_template="{text}",
            ),
            ExtractFromTableInput(
                table=table,
                json_schema=schema,
                extractor=_extractor(handler),
            ),
        )


async def test_flattening_allows_nullable_record_items() -> None:
    async def handler(_request: ExtractionRequest) -> JsonObject:
        return {"items": [{"v": "valid"}, None]}

    schema = _schema(
        {
            "items": {
                "type": "array",
                "items": {
                    "type": ["object", "null"],
                    "properties": {"v": {"type": "string"}},
                },
            }
        }
    )
    table = _table([{"text": "hi"}])
    result = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(
            explode_field="items",
            flatten_records=True,
            prompt_template="{text}",
        ),
        ExtractFromTableInput(
            table=table,
            json_schema=schema,
            extractor=_extractor(handler),
        ),
    )
    assert len(result.table.rows) == 2
    assert [row["_extract_status"] for row in result.table.rows] == ["ok", "ok"]
    assert [row["v"] for row in result.table.rows] == ["valid", None]


@pytest.mark.parametrize("flatten", [False, True])
async def test_extract_from_table_resolves_referenced_record_items(
    flatten: bool,
) -> None:
    document = {
        "type": "object",
        "$ref": "#/$defs/page",
        "$defs": {
            "page": {
                "properties": {
                    "records": {
                        "type": "array",
                        "items": {
                            "$ref": "#/$defs/item",
                            "properties": {"name": {"type": "string"}},
                        },
                    }
                },
            },
            "category": {"enum": ["library", "archive"]},
            "item": {
                "type": "object",
                "properties": {
                    "category": {
                        "anyOf": [{"$ref": "#/$defs/category"}, {"type": "null"}]
                    },
                },
            },
        },
    }

    async def handler(_request: ExtractionRequest) -> JsonObject:
        return {
            "records": [
                {"category": "archive", "name": "Lublin"},
                {"category": None, "name": "Leszno"},
            ]
        }

    result = await ExtractFromTableNode().run(
        _context(),
        ExtractFromTableConfig(explode_field="records", flatten_records=flatten),
        ExtractFromTableInput(
            table=_table([{"source": "page"}]),
            json_schema=JsonSchemaText(value=json.dumps(document)),
            extractor=_extractor(handler),
        ),
    )

    assert [row["category"] for row in result.table.rows] == ["archive", None]
    assert [row["name"] for row in result.table.rows] == ["Lublin", "Leszno"]
    assert (
        next(c.value_type for c in result.table.columns if c.id == "category")
        == TableValueType.TEXT
    )
