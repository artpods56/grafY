"""Structured extraction service contract."""

from enum import StrEnum
from typing import ClassVar, Protocol, runtime_checkable

from pydantic import BaseModel, ConfigDict, Field, StrictStr, model_validator

from grafy_core.artifacts import JsonObject
from grafy_core.artifacts.documents import PdfFile, RasterImage
from grafy_core.contracts.services import ServiceCacheIdentity, service_contract


class StructuredExtractorFeature(StrEnum):
    TEXT = "text"
    IMAGE = "image"
    PDF = "pdf"
    MULTIMODAL = "multimodal"


class ExtractionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", arbitrary_types_allowed=True)

    text: str | None = None
    document: RasterImage | PdfFile | None = None
    json_schema: StrictStr = Field(min_length=2)
    instructions: StrictStr = ""
    schema_name: StrictStr = "structured_extraction"

    @model_validator(mode="after")
    def require_source(self) -> "ExtractionRequest":
        if self.text is None and self.document is None:
            raise ValueError("Extraction requires text, a document, or both")
        return self


class ExtractionResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    data: JsonObject
    model: StrictStr | None = None
    usage: JsonObject = Field(default_factory=dict)


@service_contract("extract.structured", version=1, title="Structured extractor")
@runtime_checkable
class StructuredExtractor(Protocol):
    features: ClassVar[frozenset[StructuredExtractorFeature]]

    def cache_identity(self) -> ServiceCacheIdentity: ...

    def max_concurrency(self) -> int: ...

    async def extract(self, request: ExtractionRequest) -> ExtractionResult: ...
