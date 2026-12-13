"""Payloads for a WGS84 point and for the places a geocoder proposes."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictStr, field_validator

type PlaceMatch = Literal["name", "near"]

MAX_PLACE_CANDIDATES = 500


class GeoPoint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lon: float = Field(ge=-180, le=180, allow_inf_nan=False)
    lat: float = Field(ge=-90, le=90, allow_inf_nan=False)


class GeoPlaceCandidate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: StrictStr = Field(
        min_length=1,
        description="Stable at the source, for example geonames:3094802.",
    )
    label: StrictStr = Field(min_length=1, description="The text a person reads.")
    lon: float = Field(ge=-180, le=180, allow_inf_nan=False)
    lat: float = Field(ge=-90, le=90, allow_inf_nan=False)
    distance_km: float | None = Field(ge=0, allow_inf_nan=False)
    matched_by: list[PlaceMatch] = Field(min_length=1)
    detail: StrictStr | None = Field(description="One readable line about the place.")
    attributes: dict[str, str | int | float | bool | None] = Field(
        default_factory=dict[str, str | int | float | bool | None],
        description="Source fields, shown as they are.",
    )

    @field_validator("matched_by")
    @classmethod
    def validate_unique_matches(cls, value: list[PlaceMatch]) -> list[PlaceMatch]:
        if len(set(value)) != len(value):
            raise ValueError("matched_by values must be unique")
        return value


class GeoPlaceCandidates(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: StrictStr = Field(min_length=1, description="For example GeoNames.")
    query: StrictStr | None
    near: GeoPoint | None
    candidates: list[GeoPlaceCandidate] = Field(max_length=MAX_PLACE_CANDIDATES)
