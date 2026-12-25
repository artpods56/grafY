"""Wire models for patching the features of a GeoJSON feature collection.

Every index in an operation addresses the base collection, so operations never see
each other's results and their order only matters for ``add``. All of them are
checked before any is applied.
"""

from datetime import datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from grafy_core.artifacts import JsonObject
from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    StrictStr,
    model_validator,
)


def _refuse_coercion(value: object) -> object:
    """Keep ``false`` from meaning 0 and ``"10"`` from meaning 10."""
    if isinstance(value, bool | str):
        raise ValueError("Send a JSON number, not a boolean or a string")
    return value


# A before validator leaves the published schema as it is, unlike a strict type.
_NUMBER_ONLY = BeforeValidator(_refuse_coercion)

Index = Annotated[int, Field(ge=0), _NUMBER_ONLY]
PropKey = Annotated[str, Field(min_length=1, max_length=255)]

type GeoPropertyValue = (
    Annotated[StrictStr, Field(max_length=4096)]
    | StrictInt
    | Annotated[float, Field(allow_inf_nan=False, strict=True)]
    | StrictBool
    | None
)


# ``op`` has no default on any operation, so the OpenAPI schema and the SDK keep the
# discriminator required.
class DeleteFeatureOp(BaseModel):
    model_config = ConfigDict(extra="forbid")

    op: Literal["delete"]
    index: Index


class MovePointOp(BaseModel):
    """Move a Point feature, keeping any Z coordinate it carries."""

    model_config = ConfigDict(extra="forbid")

    op: Literal["move_point"]
    index: Index
    lon: Annotated[float, _NUMBER_ONLY] = Field(
        ge=-180.0, le=180.0, allow_inf_nan=False
    )
    lat: Annotated[float, _NUMBER_ONLY] = Field(ge=-90.0, le=90.0, allow_inf_nan=False)


class SetPropertiesOp(BaseModel):
    """Merge properties into a feature, or remove keys from it."""

    model_config = ConfigDict(extra="forbid")

    op: Literal["set_properties"]
    index: Index
    properties: dict[PropKey, GeoPropertyValue] = Field(
        default_factory=dict, max_length=100
    )
    remove: list[PropKey] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def _changes_something(self) -> Self:
        if not self.properties and not self.remove:
            raise ValueError("Send at least one property to set or remove")
        if len(set(self.remove)) != len(self.remove):
            raise ValueError("remove must not repeat a key")
        if not set(self.properties).isdisjoint(self.remove):
            raise ValueError("A key cannot be both set and removed")
        return self


class SetGeometryOp(BaseModel):
    """Replace a feature's geometry, or send null to clear it."""

    model_config = ConfigDict(extra="forbid")

    op: Literal["set_geometry"]
    index: Index
    geometry: JsonObject | None


class AddFeatureOp(BaseModel):
    """Append a new feature at the end of the collection."""

    model_config = ConfigDict(extra="forbid")

    op: Literal["add"]
    id: StrictStr | StrictInt | None = None
    geometry: JsonObject | None
    properties: dict[PropKey, GeoPropertyValue] = Field(
        default_factory=dict, max_length=100
    )

    @model_validator(mode="after")
    def _id_is_well_formed(self) -> Self:
        if isinstance(self.id, str) and not (1 <= len(self.id) <= 255):
            raise ValueError("A string id must have 1 to 255 characters")
        return self


GeoPatchOp = Annotated[
    DeleteFeatureOp | MovePointOp | SetPropertiesOp | SetGeometryOp | AddFeatureOp,
    Field(discriminator="op"),
]


class PatchGeoFeaturesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_content_hash: str | None = None
    ops: list[GeoPatchOp] = Field(min_length=1, max_length=100)
    note: str | None = Field(default=None, max_length=1000)
    title: str | None = Field(default=None, max_length=255)


class GeoPatchReceipt(BaseModel):
    """What a patch produced. Survivors keep their base order."""

    model_config = ConfigDict(extra="forbid")

    artifact_id: UUID
    artifact_type: str
    content_hash: str | None
    derived_from_artifact_id: UUID
    total_features: int
    bounds: tuple[float, float, float, float] | None
    added_indices: list[int]
    modified_indices: list[int]
    deleted_base_indices: list[int]
    op_counts: dict[str, int]
    created_at: datetime


__all__ = [
    "AddFeatureOp",
    "DeleteFeatureOp",
    "GeoPatchOp",
    "GeoPatchReceipt",
    "GeoPropertyValue",
    "Index",
    "MovePointOp",
    "PatchGeoFeaturesRequest",
    "PropKey",
    "SetGeometryOp",
    "SetPropertiesOp",
]
