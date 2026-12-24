"""Payloads for a WGS84 point and for the places a geocoder proposes."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

type PlaceMatch = Literal["name", "near"]


class GeoPoint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lon: float = Field(ge=-180, le=180, allow_inf_nan=False)
    lat: float = Field(ge=-90, le=90, allow_inf_nan=False)
