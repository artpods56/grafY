"""Ordered page extraction, fail/stop semantics, and per-page operation reuse."""

import asyncio
import json
from pathlib import Path
from typing import ClassVar
from uuid import uuid4

import pytest

from grafy_core.artifacts import JsonObject
from grafy_core.artifacts.documents import RasterImage
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.artifacts import RASTER_IMAGE, TEXT_VALUE
from grafy_core.contracts.extract import (
    ExtractionRequest,
    ExtractionResult,
    StructuredExtractor,
    StructuredExtractorFeature,
)
from grafy_core.contracts.schema import JSON_DATA, JSON_SCHEMA, JsonData
from grafy_core.contracts.services import ServiceCacheIdentity, ServiceContractKey
from grafy_core.contracts.table import TABLE_DATA, TableValueType
from grafy_core.nodes import (
    NodeExecutionContext,
    PortShape,
    RefSequence,
    UserFacingNodeError,
    active_node_context,
)
from grafy_core.plugins import NodeCachePolicy
from grafy_core.providers.cache import InMemoryCacheStore, ProviderCache
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import MaterializationProvenance
from grafy_core.runtime.persistence import ArtifactWriteContext
from grafy_storage import LocalFileObjectStore
from grafy_workbench.extract.plugin import EXTRACT
from grafy_workbench.extract.continuity import check_continuity, id_pattern
from grafy_workbench.extract.sequence import (
    ExtractSequenceConfig,
    ExtractSequenceInput,
    ExtractSequenceNode,
)
from grafy_workbench.extract.sequence_config import ContinuityFieldMatch
from grafy_workbench.image.plugin import IMAGES
from grafy_workbench.schema.plugin import SCHEMAS
from grafy_workbench.schema.values import JsonSchemaText

_SCHEMA = JsonSchemaText(
    value=json.dumps(
        {
            "type": "object",
            "$defs": {
                "Page": {
                    "type": "object",
                    "properties": {"number": {"type": "integer"}},
                },
                "Kind": {"enum": ["library", "archive"]},
                "Record": {
                    "type": "object",
                    "properties": {
                        "record_id": {"type": "string"},
                        "category": {
                            "anyOf": [{"$ref": "#/$defs/Kind"}, {"type": "null"}]
                        },
                    },
                },
                "Records": {"type": "array", "items": {"$ref": "#/$defs/Record"}},
            },
            "properties": {
                "page": {"$ref": "#/$defs/Page"},
                "records": {"anyOf": [{"type": "null"}, {"$ref": "#/$defs/Records"}]},
                "context": {"type": "object"},
            },
            "required": ["records"],
        }
    )
)
_FIRST: JsonObject = {
    "page": {"number": 338},
    "records": [{"record_id": "a", "category": "archive"}],
    "context": {"open_record_id": "a", "place": "Łódź"},
}
_SECOND: JsonObject = {
    "page": {"number": 339},
    "records": [
        {"record_id": "a", "category": "archive"},
        {"record_id": "b", "category": None},
    ],
    "context": {"open_record_id": None},
}
_BAD: JsonObject = {
    "records": [{"record_id": "other"}],
    "context": {"open_record_id": None},
}


class Extractor(StructuredExtractor):
    features: ClassVar[frozenset[StructuredExtractorFeature]] = frozenset(
        StructuredExtractorFeature
    )

    def __init__(
        self, *answers: JsonObject | BaseException, revision: str | None = "v1"
    ) -> None:
        self.answers = iter(answers)
        self.calls: list[ExtractionRequest] = []
        self.revision = revision

    def cache_identity(self) -> ServiceCacheIdentity:
        return ServiceCacheIdentity(deployment="test", revision=self.revision)

    def max_concurrency(self) -> int:
        return 2

    async def extract(self, request: ExtractionRequest) -> ExtractionResult:
        assert active_node_context() is not None
        self.calls.append(request)
        answer = next(self.answers)
        if isinstance(answer, BaseException):
            raise answer
        return ExtractionResult(data=answer)


class Progress:
    def __init__(self) -> None:
        self.reports: list[tuple[int | None, int | None, str | None]] = []

    async def report_progress(
        self,
        context: NodeExecutionContext,
        message: str,
        *,
        current: int | None,
        total: int | None,
        unit: str | None = None,
    ) -> None:
        self.reports.append((current, total, unit))


@pytest.fixture
def context() -> NodeExecutionContext:
    return NodeExecutionContext(
        workspace_id=uuid4(), node_id="extract", progress_reporter=Progress()
    )


@pytest.fixture
def values(tmp_path: Path) -> ArtifactValues:
    return ArtifactValues(
        (*IMAGES.artifacts, *SCHEMAS.artifacts),
        uow=InMemoryUnitOfWork(),
        storage=LocalFileObjectStore(tmp_path),
        bucket="test",
        storage_backend="local",
    )


@pytest.fixture
async def documents(
    values: ArtifactValues, context: NodeExecutionContext
) -> RefSequence[RasterImage]:
    seed = ArtifactWriteContext(context, MaterializationProvenance(refs_by_input={}))
    refs = [
        await values.write(
            RASTER_IMAGE.key,
            RasterImage.from_content(
                bytes([i]), content_type="image/png", filename=name
            ),
            seed,
        )
        for i, name in enumerate((None, "folio.png", "next.png"))
    ]
    return RefSequence[RasterImage].from_key(
        key=RASTER_IMAGE.key,
        item_refs=refs,
        metadata={"source_item_ids": ["first", "second", "third"]},
    )


def test_ordered_extraction_has_only_four_inputs_and_four_outputs() -> None:
    node = next(n for n in EXTRACT.nodes if n.key == ("extract.sequence", 1))

    inputs = node.node_class.input_contract.ports
    outputs = node.node_class.output_contract.ports

    assert node.cache_policy is NodeCachePolicy.NEVER
    assert {k: (p.accepts, p.shape, p.required) for k, p in inputs.items()} == {
        "documents": (RASTER_IMAGE.key, PortShape.MANY, True),
        "json_schema": (JSON_SCHEMA.key, PortShape.ONE, True),
        "extractor": (None, PortShape.ONE, True),
        "page_texts": (TEXT_VALUE.key, PortShape.MANY, False),
    }
    assert inputs["extractor"].service_contracts == (
        ServiceContractKey("extract.structured", 1),
    )
    assert {k: (p.produces, p.shape) for k, p in outputs.items()} == {
        "pages": (JSON_DATA.key, PortShape.MANY),
        "table": (TABLE_DATA.key, PortShape.ONE),
        "issues": (TABLE_DATA.key, PortShape.ONE),
        "final_context": (JSON_DATA.key, PortShape.ONE),
    }


async def test_context_and_ocr_windows_include_text_beyond_page_limit(
    documents: RefSequence[RasterImage],
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> None:
    config = ExtractSequenceConfig(
        volume_number=1,
        max_pages=2,
        include_prev_page_text=True,
        page_prompt_template=(
            "{{ index }}|{{ filename }}|{{ volume }}|{{ context }}|"
            "{% if text %}{% if prev_text %}{{ PREVIOUS_PAGE__TEXT }}{% else %}start{% endif %}"
            "|{{ text }}|{{ next_text }}{% else %}no text{% endif %}\n"
        ),
        explode_field="records",
        repeat_fields=("page",),
    )
    extractor = Extractor(_FIRST, _SECOND)
    inputs = ExtractSequenceInput(
        documents=documents,
        extractor=extractor,
        json_schema=_SCHEMA,
        page_texts=["A", "{{ text }}", "C"],
    )

    result = await ExtractSequenceNode(values=values).run(context, config, inputs)

    prior = json.dumps(_FIRST["context"], indent=2, ensure_ascii=False)
    assert [r.text for r in extractor.calls] == [
        "0|page-01|1||start|A|{{ text }}",
        f"1|folio.png|1|{prior}|A|{{{{ text }}}}|C",
    ]
    assert result.pages.metadata["source_item_ids"] == ["first", "second"]
    assert result.final_context.value == _SECOND["context"]
    assert result.issues.rows == []
    assert result.table.rows == [
        {"scan_index": 1, "page.number": 338, "record_id": "a", "category": "archive"},
        {"scan_index": 2, "page.number": 339, "record_id": "a", "category": "archive"},
        {"scan_index": 2, "page.number": 339, "record_id": "b", "category": None},
    ]
    assert result.table.columns[-1].value_type == TableValueType.TEXT
    assert context.output_lineage["table"].mappings == (
        PortExplicitLineage(
            input_port="documents", input_index=0, item_kind="page", pairs=((0, 0),)
        ),
        PortExplicitLineage(
            input_port="documents",
            input_index=1,
            item_kind="page",
            pairs=((1, 0), (2, 0)),
        ),
    )
    assert isinstance(context.progress_reporter, Progress)
    assert context.progress_reporter.reports == [(1, 2, "pages"), (2, 2, "pages")]


async def test_one_row_per_page_without_carry_or_lookahead(
    documents: RefSequence[RasterImage],
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> None:
    config = ExtractSequenceConfig(
        carry_context=False, max_pages=2, include_next_page_text=False
    )
    extractor = Extractor(_FIRST, _SECOND)
    inputs = ExtractSequenceInput(
        documents=documents,
        extractor=extractor,
        json_schema=_SCHEMA,
        page_texts=["A", "B", "C"],
    )

    result = await ExtractSequenceNode(values=values).run(context, config, inputs)

    prompt = extractor.calls[1].text
    assert prompt and "<CURRENT_PAGE_TEXT>B</CURRENT_PAGE_TEXT>" in prompt
    assert "NEXT_PAGE_TEXT" not in prompt and "PREVIOUS_PAGE_CONTEXT" not in prompt
    assert result.final_context == JsonData(value={})
    assert [row["records"] for row in result.table.rows] == [
        _FIRST["records"],
        _SECOND["records"],
    ]


@pytest.mark.parametrize(
    "template",
    [
        "",
        "{{ filename }}",
        "{{ filename }}{% if RETRY_ERROR %}<RETRY_ERROR>{{ retry_error }}</RETRY_ERROR>{% endif %}",
    ],
)
async def test_retry_uses_the_same_scan_and_reports_only_the_accepted_answer(
    template: str,
    documents: RefSequence[RasterImage],
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> None:
    config = ExtractSequenceConfig(
        max_pages=2, check_continuity=True, page_prompt_template=template
    )
    extractor = Extractor(_FIRST, _BAD, _SECOND)
    inputs = ExtractSequenceInput(
        documents=documents, extractor=extractor, json_schema=_SCHEMA
    )

    result = await ExtractSequenceNode(values=values).run(context, config, inputs)

    first, failed, retry = extractor.calls
    assert first.document is not failed.document and failed.document is retry.document
    assert failed.text and "<RETRY_ERROR>" not in failed.text
    assert retry.text and retry.text.count("<RETRY_ERROR>") == 1
    assert "previous_context.open_record_id" in retry.text
    assert len(result.pages.item_refs) == 2
    assert result.table.rows[1]["records"] == _SECOND["records"]
    assert result.issues.rows[0]["attempts"] == 2
    assert result.issues.rows[0]["status"] == "retried"


async def test_continuity_retries_a_broken_boundary_without_prompt_context(
    documents: RefSequence[RasterImage],
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> None:
    config = ExtractSequenceConfig(
        carry_context=False, check_continuity=True, max_pages=2
    )
    extractor = Extractor(_FIRST, _BAD, _SECOND)
    inputs = ExtractSequenceInput(
        documents=documents, extractor=extractor, json_schema=_SCHEMA
    )

    result = await ExtractSequenceNode(values=values).run(context, config, inputs)

    _, failed, retry = extractor.calls
    for request in (failed, retry):
        assert request.text and "PREVIOUS_PAGE_CONTEXT" not in request.text
        assert "Łódź" not in request.text
    assert "previous_context.open_record_id" in (retry.text or "")
    assert result.issues.rows[0]["code"] == "continuation_mismatch"
    assert result.table.rows[1]["records"] == _SECOND["records"]
    assert result.final_context.value == {}


async def test_page_error_preserves_provider_code_and_safe_detail(
    documents: RefSequence[RasterImage],
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> None:
    detail: dict[str, object] = {
        "provider": "example",
        "status": 401,
        "secret_name": "api_key",
    }
    error = UserFacingNodeError("Key rejected.", code="key_rejected", detail=detail)
    inputs = ExtractSequenceInput(
        documents=documents, extractor=Extractor(_FIRST, error), json_schema=_SCHEMA
    )

    with pytest.raises(
        UserFacingNodeError, match=r"Page 2 \(folio.png\): Key rejected"
    ) as caught:
        await ExtractSequenceNode(values=values).run(
            context, ExtractSequenceConfig(), inputs
        )

    assert caught.value.code == "key_rejected"
    assert caught.value.detail == detail


async def test_stop_keeps_only_the_accepted_prefix(
    documents: RefSequence[RasterImage],
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> None:
    config = ExtractSequenceConfig(
        check_continuity=True, on_error="stop", max_item_retries=2
    )
    extractor = Extractor(_FIRST, _BAD, _BAD, _BAD)
    inputs = ExtractSequenceInput(
        documents=documents, extractor=extractor, json_schema=_SCHEMA
    )

    result = await ExtractSequenceNode(values=values).run(context, config, inputs)

    assert len(extractor.calls) == 4
    assert result.pages.metadata["source_item_ids"] == ["first"]
    assert len(result.pages.item_refs) == len(result.table.rows) == 1
    assert result.final_context.value == _FIRST["context"]
    assert result.issues.rows == [
        dict(
            page_index=1,
            filename="folio.png",
            attempts=3,
            status="error",
            code="continuation_mismatch",
            message="Sequence continuity check failed:\n- previous_context.open_record_id must match the first record's record_id.",
        )
    ]


async def test_failed_boundary_does_not_poison_cache_or_repeat_completed_pages(
    documents: RefSequence[RasterImage],
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> None:
    config = ExtractSequenceConfig(max_pages=2, check_continuity=True)
    extractor = Extractor(_FIRST, _BAD, _BAD, _SECOND)
    inputs = ExtractSequenceInput(
        documents=documents, extractor=extractor, json_schema=_SCHEMA
    )
    node = ExtractSequenceNode(values=values, cache=ProviderCache(InMemoryCacheStore()))

    with pytest.raises(
        UserFacingNodeError, match=r"Page 2 \(folio.png\): Sequence continuity"
    ) as error:
        await node.run(context, config, inputs)

    assert "open_record_id" in str(error.value)
    assert len(extractor.calls) == 3

    result = await node.run(context, config, inputs)

    assert len(extractor.calls) == 4
    assert extractor.calls[3].text == extractor.calls[1].text
    assert len(result.table.rows) == 2
    assert result.issues.rows == []


@pytest.mark.parametrize(
    ("answer", "code"),
    [
        (RuntimeError("secret"), "extraction_error"),
        (UserFacingNodeError("Key rejected.", code="key_rejected"), "key_rejected"),
        ({"records": 1}, "schema_mismatch"),
    ],
)
async def test_stop_on_first_extractor_error_returns_empty_tables_without_leaking_details(
    answer: JsonObject | RuntimeError,
    code: str,
    documents: RefSequence[RasterImage],
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> None:
    config = ExtractSequenceConfig(on_error="stop", max_item_retries=3)
    extractor = Extractor(answer)
    inputs = ExtractSequenceInput(
        documents=documents, extractor=extractor, json_schema=_SCHEMA
    )

    result = await ExtractSequenceNode(values=values).run(context, config, inputs)

    assert len(extractor.calls) == 1
    assert result.pages.item_refs == [] and result.table.rows == []
    assert result.issues.rows[0]["code"] == code
    assert "secret" not in str(result.issues.rows)
    assert result.final_context.value == {}


async def test_cancellation_is_never_converted_to_a_partial_result(
    documents: RefSequence[RasterImage],
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> None:
    config = ExtractSequenceConfig(on_error="stop")
    extractor = Extractor(asyncio.CancelledError())
    inputs = ExtractSequenceInput(
        documents=documents, extractor=extractor, json_schema=_SCHEMA
    )

    with pytest.raises(asyncio.CancelledError):
        await ExtractSequenceNode(values=values).run(context, config, inputs)

    assert len(extractor.calls) == 1


async def test_text_count_is_checked_before_the_page_limit(
    documents: RefSequence[RasterImage],
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> None:
    config = ExtractSequenceConfig(max_pages=1)
    extractor = Extractor()
    inputs = ExtractSequenceInput(
        documents=documents, extractor=extractor, json_schema=_SCHEMA, page_texts=["A"]
    )

    with pytest.raises(UserFacingNodeError, match="one page text for each scan"):
        await ExtractSequenceNode(values=values).run(context, config, inputs)

    assert not extractor.calls


async def test_multimodal_feature_required_before_any_calls(
    documents: RefSequence[RasterImage],
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> None:
    class TextExtractor(Extractor):
        features: ClassVar[frozenset[StructuredExtractorFeature]] = frozenset(
            {StructuredExtractorFeature.TEXT}
        )

    extractor = TextExtractor()
    inputs = ExtractSequenceInput(
        documents=documents, extractor=extractor, json_schema=_SCHEMA
    )

    with pytest.raises(UserFacingNodeError, match="images.*multimodal"):
        await ExtractSequenceNode(values=values).run(
            context, ExtractSequenceConfig(), inputs
        )

    assert not extractor.calls


@pytest.mark.parametrize(
    ("ids", "previous", "current", "code"),
    [
        ([], "a", None, "missing_record"),
        ([], None, "b", "missing_record"),
        (["a"], "b", None, "continuation_mismatch"),
        (["a"], "a", "b", "open_record_mismatch"),
        (["t1:pageXpng#1"], None, None, "foreign_id"),
        (["t1:page.png#1", "t1:page.png#3"], None, None, "non_contiguous_ordinal"),
        (["a", "t1:page.png#1"], "a", None, None),
    ],
)
def test_open_record_continues_before_new_ids_start_at_one(
    ids: list[str],
    previous: str | None,
    current: str | None,
    code: str | None,
) -> None:
    config = ExtractSequenceConfig(
        check_continuity=True,
        volume_number=1,
        new_id_prefix_template="t{volume}:{filename}#",
    )
    data: JsonObject = {
        "records": [{"record_id": i} for i in ids],
        "context": {"open_record_id": current},
    }

    issues = check_continuity(
        config, data, {"open_record_id": previous}, id_pattern(config, "page.png")
    )

    assert [issue.code for issue in issues] == ([code] if code else [])


def test_matching_fields_are_checked_on_both_boundaries() -> None:
    config = ExtractSequenceConfig(
        check_continuity=True,
        records_field="items",
        context_field="state",
        id_field="key",
        open_id_field="open",
        match_fields=(
            ContinuityFieldMatch(context_field="title", record_field="name"),
        ),
    )
    data: JsonObject = {
        "items": [{"key": "a", "name": "wrong"}],
        "state": {"open": None, "title": "B"},
    }

    issues = check_continuity(config, data, {"open": "a", "title": "A"}, None)

    assert [issue.code for issue in issues] == [
        "continuation_mismatch",
        "closed_context",
    ]
    assert "previous_context.title" in issues[0].message


@pytest.mark.parametrize(
    "template",
    [
        "{{ filename.upper() }}",
        "{{ filename.__class__ }}",
        "{% for item in context %}x{% endfor %}",
        "{% if text %}x{% else %}y{% else %}z{% endif %}",
        "{% if text %}unclosed",
        "{% endif %}",
        "{{ misspelled }}",
    ],
)
async def test_invalid_template_is_rejected_before_provider_call(
    template: str,
    documents: RefSequence[RasterImage],
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> None:
    config = ExtractSequenceConfig(page_prompt_template=template)
    extractor = Extractor()
    inputs = ExtractSequenceInput(
        documents=documents, extractor=extractor, json_schema=_SCHEMA
    )

    with pytest.raises(UserFacingNodeError, match="Page 1"):
        await ExtractSequenceNode(values=values).run(context, config, inputs)

    assert not extractor.calls


async def test_moving_model_alias_never_reuses_an_answer(
    documents: RefSequence[RasterImage],
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> None:
    config = ExtractSequenceConfig(max_pages=1)
    extractor = Extractor(_FIRST, _SECOND, revision=None)
    inputs = ExtractSequenceInput(
        documents=documents, extractor=extractor, json_schema=_SCHEMA
    )
    node = ExtractSequenceNode(values=values, cache=ProviderCache(InMemoryCacheStore()))
    first = await node.run(context, config, inputs)

    second = await node.run(context, config, inputs)

    assert len(extractor.calls) == 2
    assert first.table.rows != second.table.rows


async def test_corrected_answer_is_reused_until_the_rendered_lookahead_changes(
    documents: RefSequence[RasterImage],
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> None:
    config = ExtractSequenceConfig(max_pages=2, check_continuity=True)
    extractor = Extractor(_FIRST, _BAD, _SECOND, _SECOND)
    inputs = ExtractSequenceInput(
        documents=documents,
        extractor=extractor,
        json_schema=_SCHEMA,
        page_texts=["A", "B", "C"],
    )
    node = ExtractSequenceNode(values=values, cache=ProviderCache(InMemoryCacheStore()))
    first = await node.run(context, config, inputs)

    second = await node.run(context, config, inputs)

    assert len(extractor.calls) == 3
    assert first.table == second.table
    assert second.issues.rows == []

    changed = inputs.model_copy(update={"page_texts": ["A", "B", "revised"]})
    updated = await node.run(context, config, changed)

    assert len(extractor.calls) == 4
    assert "<NEXT_PAGE_TEXT>revised</NEXT_PAGE_TEXT>" in (
        extractor.calls[-1].text or ""
    )
    assert updated.table == first.table
