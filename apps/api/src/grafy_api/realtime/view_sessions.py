"""Ephemeral inspection state for one version of a Named view.

Only the focus pointer travels on the room. A separate, authorized read returns
the selection and temporary results. All transitions are immutable so the
room can compare and swap them after the route has checked artifact access.
"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, ClassVar, Literal, Self
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field, model_validator

from grafy_core.domain.graph_documents import GraphPresentationView

from grafy_api.features.artifacts.contracts import ArtifactValueFilter
from grafy_api.realtime.protocol import ViewSessionFocus

SESSION_TTL_SECONDS = 300
MAX_SESSION_BYTES = 256 * 1024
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


def _expires_at() -> datetime:
    return datetime.now(UTC) + timedelta(seconds=SESSION_TTL_SECONDS)


class ViewSessionResponse(SessionModel):
    session_id: UUID
    graph_id: str
    view_id: str
    view_title: str
    revision: int
    active_pane_id: str | None
    expires_at: datetime
    panes: tuple[ViewSessionPane, ...]

    def focus(self) -> ViewSessionFocus:
        return ViewSessionFocus(
            session_id=self.session_id,
            view_id=self.view_id,
            revision=self.revision,
            pane_id=self.active_pane_id,
        )


class SessionConflict(Exception):
    """An update was based on a previous selection or layout."""


class SessionMissing(Exception):
    """The session expired, was revoked, or belongs to a different PAT."""


class InvalidInspection(Exception):
    """A pane or operation is not part of this View."""


@dataclass(frozen=True, slots=True)
class ViewInspection:
    view: GraphPresentationView
    state: ViewSessionResponse

    @classmethod
    def open(
        cls, view: GraphPresentationView, request: ViewSessionCreateRequest
    ) -> Self:
        if request.active_pane_id is not None and request.active_pane_id not in {
            p.id for p in view.panes
        }:
            raise InvalidInspection("Unknown active pane")
        return cls(
            view,
            ViewSessionResponse(
                session_id=uuid4(),
                graph_id=request.graph_id,
                view_id=view.id,
                view_title=view.title,
                revision=1,
                active_pane_id=request.active_pane_id,
                expires_at=_expires_at(),
                panes=tuple(
                    ViewSessionPane(
                        pane_id=pane.id,
                        selection=None,
                        filters=(),
                        viewport=None,
                        candidates=None,
                    )
                    for pane in view.panes
                ),
            ),
        )

    def update(self, patch: ViewSessionPatchRequest) -> "ViewInspection":
        state = self.state
        if state.revision != patch.expected_revision:
            raise SessionConflict(
                "Session changed. Read the current revision before updating"
            )
        active = (
            patch.active_pane_id
            if "active_pane_id" in patch.model_fields_set
            else state.active_pane_id
        )
        sources = {p.id: p.source.kind for p in self.view.panes}
        if active is not None and active not in sources:
            raise InvalidInspection("Unknown active pane")
        patches = {p.pane_id: p for p in patch.panes}
        if len(patches) != len(patch.panes) or patches.keys() - sources.keys():
            raise InvalidInspection("Unknown or repeated pane")
        revision = state.revision + 1
        clear = any(
            p.model_fields_set.intersection(("selection", "filters"))
            for p in patch.panes
        )
        panes: list[ViewSessionPane] = []
        for pane in state.panes:
            changed = patches.get(pane.pane_id)
            if clear:
                pane = pane.model_copy(update={"candidates": None})
            if changed is not None:
                if (
                    changed.candidates is not None
                    and sources[pane.pane_id] != "live-tool"
                ):
                    raise InvalidInspection("Only a live tool can display candidates")
                pane = _patch_pane(pane, changed, revision)
            panes.append(pane)
        updated = state.model_copy(
            update={
                "panes": tuple(panes),
                "active_pane_id": active,
                "revision": revision,
                "expires_at": _expires_at(),
            }
        )
        if len(updated.model_dump_json().encode()) > MAX_SESSION_BYTES:
            raise InvalidInspection("View session exceeds 256 KiB")
        return ViewInspection(self.view, updated)


def _patch_pane(
    pane: ViewSessionPane, patch: ViewSessionPanePatch, revision: int
) -> ViewSessionPane:
    fields = patch.model_fields_set
    candidates = pane.candidates
    if "candidates" in fields:
        candidates = None
        if patch.candidates is not None:
            candidates = ViewSessionCandidates(
                revision=revision, **patch.candidates.model_dump()
            )
    return ViewSessionPane(
        pane_id=pane.pane_id,
        selection=patch.selection if "selection" in fields else pane.selection,
        filters=(patch.filters or ()) if "filters" in fields else pane.filters,
        viewport=patch.viewport if "viewport" in fields else pane.viewport,
        candidates=candidates,
    )
