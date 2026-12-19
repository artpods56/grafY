"""Artifact authoring policy, summaries and interaction contracts."""

import re
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Literal, Self, cast
from uuid import UUID

from grafy_core.artifacts import (
    ArtifactObject,
    ArtifactRef,
    ArtifactTypeKey,
    ArtifactTypeSpec,
    JsonObject,
)
from grafy_core.spatial_contracts import GeoFeatureCollection
from grafy_core.table_contracts import TABLE_DATA
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
    field_validator,
    model_validator,
)

from grafy_api.shared.http_models import ApiResponse

_FEATURE_COLLECTION = ArtifactTypeKey("geo.feature_collection", 1)


def is_artifact_authorable(spec: ArtifactTypeSpec) -> bool:
    if spec.key.id.startswith("file.") or spec.key.id == "image.raster":
        return False
    if spec.bundle.format == "inline-json":
        return True
    return (spec.key == TABLE_DATA.key and spec.bundle == TABLE_DATA.bundle) or (
        spec.key == _FEATURE_COLLECTION
        and spec.bundle.format == "object-set"
        and spec.bundle.version == 1
    )


def artifact_payload_schema(spec: ArtifactTypeSpec) -> JsonObject:
    # The portable object-set contract declares its storage shape separately.
    if spec.key == _FEATURE_COLLECTION and not spec.payload_schema:
        return cast(JsonObject, GeoFeatureCollection.model_json_schema())
    return spec.payload_schema


class ArtifactExportFormatResponse(ApiResponse):
    format: str
    content_type: str
    filename: str


class ArtifactSummaryResponse(ApiResponse):
    artifact_id: UUID
    artifact_type: str
    schema_version: int
    content_type: str
    byte_size: int | None = None
    sha256: str | None = None
    text: str | None = None
    content_url: str | None = None
    download_formats: list[ArtifactExportFormatResponse] = Field(
        default_factory=list,
    )
    metadata: dict[str, object] = Field(default_factory=dict)


type ArtifactInteractionScalar = StrictStr | StrictInt | StrictFloat | StrictBool | None


_CANONICAL_INTEGER = re.compile(r"^-?(0|[1-9]\d*)$")


def _interaction_int(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and _CANONICAL_INTEGER.fullmatch(value):
        return int(value)
    return None


def interaction_values_equal(left: object, right: object) -> bool:
    if type(left) is type(right):
        return left == right
    left_int = _interaction_int(left)
    right_int = _interaction_int(right)
    return left_int is not None and left_int == right_int


class ArtifactExactMatchRow(BaseModel):
    model_config = ConfigDict(extra="forbid")

    values: dict[str, ArtifactInteractionScalar] = Field(
        min_length=1,
        max_length=8,
    )

    @field_validator("values")
    @classmethod
    def validate_field_names(
        cls,
        values: dict[str, ArtifactInteractionScalar],
    ) -> dict[str, ArtifactInteractionScalar]:
        for field_name in values:
            if (
                field_name == ""
                or field_name != field_name.strip()
                or len(field_name) > 255
            ):
                raise ValueError(
                    "Table exact-match field names must be non-empty, trimmed, "
                    "and at most 255 characters"
                )
        return values


type FilterScalar = (
    Annotated[StrictStr, Field(max_length=1024)] | StrictInt | StrictFloat | StrictBool
)


class ArtifactValueFilter(BaseModel):
    """One typed comparison on a stored column or feature property."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    column: StrictStr = Field(min_length=1, max_length=255)
    op: Literal["eq", "ne", "contains", "lt", "lte", "gt", "gte", "in"]
    value: (
        FilterScalar | Annotated[list[FilterScalar], Field(min_length=1, max_length=64)]
    )

    @model_validator(mode="after")
    def check_operand(self) -> Self:
        if (self.op == "in") != isinstance(self.value, list):
            raise ValueError("Only 'in' takes a list of values")
        if self.op == "contains" and not isinstance(self.value, str):
            raise ValueError("'contains' needs a string")
        if self.op in {"lt", "lte", "gt", "gte"} and isinstance(self.value, bool):
            raise ValueError("Ordering needs a number or a string")
        return self


@dataclass(frozen=True, slots=True)
class ReleasedObject:
    """Stored bytes that no artifact can name again once the delete commits.

    Only an upload's own object qualifies: see `ArtifactMutations.delete`.
    """

    bucket: str
    object_key: str


def upload_id_in_object_key(object_key: str) -> UUID | None:
    """The upload id when a key has the form uploads store bytes at, ``objects/{id}``.

    Deleting an artifact reclaims its object online only when the key has this
    form and the upload row names both that key and the artifact. Registering an
    already-stored object refuses a key of this form, so nothing else can name
    an upload's object. Any spelling that parses as a UUID counts, because a
    case-insensitive file system resolves them to the same file.
    """
    folder, _, name = object_key.partition("/")
    if folder.lower() != "objects":
        return None
    try:
        return UUID(name)
    except ValueError:
        return None


@dataclass(frozen=True, slots=True)
class PreparedArtifact:
    """An authored artifact whose content is encoded, and stored when it has files.

    Appending it is the last step and happens in a transaction: `append` checks
    its references again there, because a referenced artifact can be deleted
    after `prepare` looked.
    """

    artifact: ArtifactObject
    created_at: datetime
    references: tuple[ArtifactRef, ...]
    derived_from_artifact_id: UUID | None
