from typing import Literal, Self
from uuid import UUID

from grafy_core.artifacts.lineage import (
    ItemLocator,
    RelatedArtifactEntry,
    ResolvedLineageItem,
    ResolvedTargetLineage,
)
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictInt,
    StrictStr,
    model_validator,
)

from grafy_api.shared.http_models import ApiResponse


class LineageItemLocatorModel(BaseModel):
    """One item inside a source artifact: a 0-based index or a nonblank id."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["row", "feature", "region", "page", "item"]
    index: StrictInt | None = Field(default=None, ge=0)
    id: StrictStr | None = Field(default=None, min_length=1, max_length=255)

    @model_validator(mode="after")
    def _exactly_one_locator(self) -> Self:
        if (self.index is None) == (self.id is None):
            raise ValueError("Item locator needs exactly one of index or id")
        if self.id is not None and self.id.strip() != self.id:
            raise ValueError("Item locator id must not carry surrounding whitespace")
        return self

    def as_item_locator(self) -> ItemLocator:
        return ItemLocator(kind=self.kind, index=self.index, id=self.id)


class ResolveLineageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source_artifact_id: UUID
    items: list[LineageItemLocatorModel] = Field(min_length=1, max_length=500)
    target_artifact_ids: list[UUID] = Field(min_length=1, max_length=64)
    graph_artifact_ids: list[UUID] = Field(default_factory=list, max_length=256)
    max_hops: StrictInt = Field(default=8, ge=1, le=16)


class ResolvedLineageMatchResponse(ApiResponse):
    artifact_id: UUID
    layer_id: str | None = None
    kind: Literal["row", "feature", "region", "page", "item"]
    index: int | None = None
    id: str | None = None
    roles: list[str] = Field(default_factory=list)

    @classmethod
    def from_item(cls, item: ResolvedLineageItem) -> "ResolvedLineageMatchResponse":
        return cls(
            artifact_id=item.artifact_id,
            layer_id=item.layer_id,
            kind=item.locator.kind,
            index=item.locator.index,
            id=item.locator.id,
            roles=list(item.roles),
        )


class ResolvedLineageTargetResponse(ApiResponse):
    artifact_id: UUID
    artifact_type: str
    status: Literal["resolved", "artifact_only", "unrelated"]
    relationship: Literal[
        "self", "downstream", "upstream", "sibling", "linked", "unrelated"
    ]
    hops: int | None = None
    matches: list[ResolvedLineageMatchResponse] = Field(default_factory=list)

    @classmethod
    def from_target(
        cls,
        target: ResolvedTargetLineage,
    ) -> "ResolvedLineageTargetResponse":
        return cls(
            artifact_id=target.artifact_id,
            artifact_type=target.artifact_type,
            status=target.status,
            relationship=target.relationship,
            hops=target.hops,
            matches=[
                ResolvedLineageMatchResponse.from_item(match)
                for match in target.matches
            ],
        )


class ResolveLineageResponse(ApiResponse):
    source_artifact_id: UUID
    targets: dict[str, ResolvedLineageTargetResponse]


class RelatedLineageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    artifact_id: UUID
    candidate_artifact_ids: list[UUID] = Field(default_factory=list, max_length=256)
    max_hops: StrictInt = Field(default=8, ge=1, le=16)


class RelatedLineageArtifactResponse(ApiResponse):
    artifact_id: UUID
    artifact_type: str
    relationship: Literal["downstream", "upstream", "sibling", "linked"]
    hops: int
    has_record_lineage: bool
    roles: list[str] = Field(default_factory=list)
    via_input_ports: list[str] = Field(default_factory=list)

    @classmethod
    def from_entry(
        cls,
        entry: RelatedArtifactEntry,
    ) -> "RelatedLineageArtifactResponse":
        return cls(
            artifact_id=entry.artifact_id,
            artifact_type=entry.artifact_type,
            relationship=entry.relationship,
            hops=entry.hops,
            has_record_lineage=entry.has_record_lineage,
            roles=list(entry.roles),
            via_input_ports=list(entry.via_input_ports),
        )


class RelatedLineageResponse(ApiResponse):
    artifact_id: UUID
    related: list[RelatedLineageArtifactResponse]
