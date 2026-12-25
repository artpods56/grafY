"""Capture a proposal in the caller’s own View session."""

import hashlib
import json
from datetime import UTC, datetime
from typing import Protocol
from uuid import UUID

from grafy_core.domain.graph_documents import ProjectView
from grafy_core.domain.identity import ActorContext
from grafy_core.kernel.project import CanvasDocument

from grafy_api.features.view_sessions.contracts import SessionMissing, ViewInspection

from grafy_api.features.reviews.contracts import InspectionContext
from grafy_api.features.reviews.errors import ReviewConflictError, ReviewNotFoundError


class ViewInspectionHub(Protocol):
    """The one hub method this service needs (``ProjectRoomHub`` satisfies it)."""

    async def view_inspection(
        self,
        workspace_id: UUID,
        project_id: UUID,
        session_id: UUID,
        *,
        credential_reference: str | None,
    ) -> ViewInspection: ...


def view_version(view: ProjectView) -> str:
    """The same short digest ``mcp/tools/views.py``'s ``view_version`` computes."""
    canonical = json.dumps(
        view.model_dump(mode="json"), sort_keys=True, separators=(",", ":")
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def _view_of(canvas: CanvasDocument, view_id: str) -> ProjectView | None:
    for view in canvas.views:
        if view.id == view_id:
            return view
    return None


def _credential_reference(actor: ActorContext) -> str | None:
    """A PAT session owner key; a browser session follows with ``None``."""
    if actor.personal_access_token_id is None:
        return None
    return actor.credential_reference


async def capture_inspection(
    *,
    hub: ViewInspectionHub,
    workspace_id: UUID,
    project_id: UUID,
    actor: ActorContext,
    canvas: CanvasDocument,
    session_id: UUID | None,
) -> InspectionContext | None:
    if session_id is None:
        return None
    try:
        inspection = await hub.view_inspection(
            workspace_id,
            project_id,
            session_id,
            credential_reference=_credential_reference(actor),
        )
    except SessionMissing as exc:
        raise ReviewNotFoundError("View session not found") from exc
    view = _view_of(canvas, inspection.state.view_id)
    if view is None or view != inspection.view:
        raise ReviewConflictError("View changed or was removed. Open a new session")
    return InspectionContext(
        view_id=inspection.state.view_id,
        view_version=view_version(view),
        view_title=inspection.state.view_title,
        active_pane_id=inspection.state.active_pane_id,
        captured_at=datetime.now(UTC).isoformat(),
        panes=inspection.state.panes,
    )
