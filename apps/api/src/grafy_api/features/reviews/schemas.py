"""HTTP-only fields for filtering the queue and handing back one record."""

from typing import Literal

from pydantic import Field

from grafy_api.features.reviews.contracts import ReviewModel

type StatusFilter = Literal[
    "pending",
    "proposed",
    "handback",
    "verified",
    "rejected",
    "approved",
    "picked",
    "manual_pin",
    "edited",
]


class ReviewHandbackRequest(ReviewModel):
    """Hand one record back. The key is a body field so a slash stays one record."""

    record_key: str = Field(min_length=1, max_length=255)
    note: str = Field(min_length=1, max_length=4000)
