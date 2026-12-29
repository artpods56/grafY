from datetime import datetime
from uuid import UUID

from grafy_core.artifacts import ArtifactRef, JsonObject
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
)

from grafy_api.shared.http_models import ApiResponse


class CreateArtifactRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    artifact_type: str
    schema_version: int = Field(default=1, ge=1, strict=True)
    payload: JsonObject
    derived_from_artifact_id: UUID | None = None
    title: str | None = None


class CreateArtifactResponse(ArtifactRef):
    derived_from_artifact_id: UUID | None
    created_at: datetime


class ArtifactSourceNamesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    artifact_ids: list[UUID] = Field(min_length=1, max_length=1000)


class ArtifactSourceNamesResponse(ApiResponse):
    names: dict[UUID, str]


class WorkbenchErrorResponse(ApiResponse):
    detail: str
