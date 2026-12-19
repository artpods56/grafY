"""Build immutable candidate states before the room checks the live revision."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

from grafy_core.domain.graph_documents import GraphPresentationView

from grafy_api.features.view_sessions.contracts import (
    SESSION_TTL_SECONDS,
    InvalidInspection,
    SessionConflict,
    ViewInspection,
    ViewSessionCandidates,
    ViewSessionCreateRequest,
    ViewSessionPane,
    ViewSessionPanePatch,
    ViewSessionPatchRequest,
    ViewSessionResponse,
)

MAX_SESSION_BYTES = 256 * 1024


def _expires_at() -> datetime:
    return datetime.now(UTC) + timedelta(seconds=SESSION_TTL_SECONDS)


def open_inspection(
    view: GraphPresentationView, request: ViewSessionCreateRequest
) -> ViewInspection:
    if request.active_pane_id is not None and request.active_pane_id not in {
        p.id for p in view.panes
    }:
        raise InvalidInspection("Unknown active pane")
    return ViewInspection(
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


def update_inspection(
    current: ViewInspection, patch: ViewSessionPatchRequest
) -> ViewInspection:
    state = current.state
    if state.revision != patch.expected_revision:
        raise SessionConflict(
            "Session changed. Read the current revision before updating"
        )
    active = (
        patch.active_pane_id
        if "active_pane_id" in patch.model_fields_set
        else state.active_pane_id
    )
    sources = {p.id: p.source.kind for p in current.view.panes}
    if active is not None and active not in sources:
        raise InvalidInspection("Unknown active pane")
    patches = {p.pane_id: p for p in patch.panes}
    if len(patches) != len(patch.panes) or patches.keys() - sources.keys():
        raise InvalidInspection("Unknown or repeated pane")
    revision = state.revision + 1
    clear = any(
        p.model_fields_set.intersection(("selection", "filters")) for p in patch.panes
    )
    panes: list[ViewSessionPane] = []
    for pane in state.panes:
        changed = patches.get(pane.pane_id)
        if clear:
            pane = pane.model_copy(update={"candidates": None})
        if changed is not None:
            if changed.candidates is not None and sources[pane.pane_id] != "live-tool":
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
    return ViewInspection(current.view, updated)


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
