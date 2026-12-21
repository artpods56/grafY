"""Ephemeral inspection state for one version of a Named view.

Only the focus pointer travels on the room. A separate, authorized read returns
the selection and temporary results. All transitions are immutable so the
room can compare and swap them after the route has checked artifact access.
"""

from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, ClassVar, Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from grafy_core.domain.errors import FailureKind, FailureSpec, GrafyCoreError
from grafy_core.domain.graph_documents import GraphPresentationView

from grafy_api.features.artifacts.contracts import ArtifactValueFilter

SESSION_TTL_SECONDS = 300
type Identifier = Annotated[str, Field(min_length=1, max_length=255)]
type Label = Annotated[str, Field(max_length=1024)]


class SessionModel(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(
        extra="forbid", frozen=True, allow_inf_nan=False
    )


class ViewSessionItem(SessionModel):
    kind: Literal["row", "feature", "region", "page", "item"]
    index: int | None = Field(default=None, ge=0, description="Zero-based source index")
    id: Identifier | None = None
    label: Label | None = None

    @model_validator(mode="after")
    def identify(self) -> Self:
        if self.id is None and self.index is None:
            raise ValueError("Selection needs an id or index")
        return self


class ViewSessionSelection(SessionModel):
    artifact_id: UUID | None = None
    items: tuple[ViewSessionItem, ...] = Field(min_length=1, max_length=64)


class ViewSessionMapViewport(SessionModel):
    kind: Literal["map"]
    center: tuple[
        Annotated[float, Field(ge=-180, le=180)], Annotated[float, Field(ge=-90, le=90)]
    ]
    zoom: float = Field(ge=0, le=24)
    bearing: float = Field(default=0, ge=-360, le=360)


class ViewSessionImageViewport(SessionModel):
    """Fraction of the image from its upper-left corner."""

    kind: Literal["image"]
    page: int = Field(default=0, ge=0, le=1023)
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)

    @model_validator(mode="after")
    def within_image(self) -> Self:
        if self.x + self.width > 1 or self.y + self.height > 1:
            raise ValueError("Viewport extends outside the image")
        return self


type Viewport = Annotated[
    ViewSessionMapViewport | ViewSessionImageViewport, Field(discriminator="kind")
]


class ViewSessionCandidate(SessionModel):
    id: Identifier
    label: Label
    lon: float | None = Field(default=None, ge=-180, le=180)
    lat: float | None = Field(default=None, ge=-90, le=90)
    score: float | None = None


class ViewSessionResult(SessionModel):
    status: Literal["pending", "ready", "failed"]
    rows: tuple[ViewSessionCandidate, ...] = Field(default=(), max_length=100)
    artifact_id: UUID | None = None
    output_port: Identifier | None = None
    fingerprint: Identifier | None = None
    error: str | None = Field(default=None, max_length=512)


class ViewSessionCandidates(ViewSessionResult):
    revision: int


class ViewSessionPanePatch(SessionModel):
    pane_id: Identifier
    selection: ViewSessionSelection | None = None
    filters: tuple[ArtifactValueFilter, ...] | None = Field(default=None, max_length=8)
    viewport: Viewport | None = None
    candidates: ViewSessionResult | None = None


class ViewSessionPane(SessionModel):
    pane_id: Identifier
    selection: ViewSessionSelection | None
    filters: tuple[ArtifactValueFilter, ...]
    viewport: Viewport | None
    candidates: ViewSessionCandidates | None


class ViewSessionCreateRequest(SessionModel):
    graph_id: Identifier
    view_id: Identifier
    active_pane_id: Identifier | None = None


class ViewSessionPatchRequest(SessionModel):
    expected_revision: int = Field(ge=1)
    active_pane_id: Identifier | None = None
    panes: tuple[ViewSessionPanePatch, ...] = Field(default=(), max_length=8)

    def artifact_ids(self) -> set[UUID]:
        return {
            value.artifact_id
            for pane in self.panes
            for value in (pane.selection, pane.candidates)
            if value is not None and value.artifact_id is not None
        }


class ViewSessionResponse(SessionModel):
    session_id: UUID
    graph_id: str
    view_id: str
    view_title: str
    revision: int
    active_pane_id: str | None
    expires_at: datetime
    panes: tuple[ViewSessionPane, ...]


class SessionConflict(GrafyCoreError):
    """An update was based on a previous selection or layout."""

    failure_spec = FailureSpec(
        code="view_session.conflict",
        kind=FailureKind.CONFLICT,
        public_message="View session conflict",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class SessionMissing(GrafyCoreError):
    """The session expired, was revoked, or belongs to a different PAT."""

    failure_spec = FailureSpec(
        code="view_session.not_found",
        kind=FailureKind.NOT_FOUND,
        public_message="View session not found",
    )


class InvalidInspection(GrafyCoreError):
    """A pane or operation is not part of this View."""

    failure_spec = FailureSpec(
        code="view_session.invalid_inspection",
        kind=FailureKind.VALIDATION,
        public_message="Invalid view inspection",
    )

    @property
    def public_message(self) -> str:
        return str(self)


@dataclass(frozen=True, slots=True)
class ViewInspection:
    view: GraphPresentationView
    state: ViewSessionResponse
