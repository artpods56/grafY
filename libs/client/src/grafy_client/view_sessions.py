"""Ephemeral inspection state shared with Workbench followers of a Named view."""

from collections.abc import Sequence
from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import Field

from grafy_client.models import ClientModel
from grafy_client.transport import HttpTransport


class SelectionItem(ClientModel):
    kind: Literal["row", "feature", "region", "page", "item"]
    index: int | None = None
    id: str | None = None
    label: str | None = None


class PaneSelection(ClientModel):
    artifact_id: UUID | None = None
    items: tuple[SelectionItem, ...] = Field(min_length=1, max_length=64)


type FilterValue = str | int | float | bool


class PaneFilter(ClientModel):
    column: str
    op: Literal["eq", "ne", "contains", "lt", "lte", "gt", "gte", "in"]
    value: FilterValue | tuple[FilterValue, ...]


class MapViewport(ClientModel):
    kind: Literal["map"]
    center: tuple[float, float]
    zoom: float
    bearing: float = 0


class ImageViewport(ClientModel):
    """Normalized page rectangle with its origin at the top left."""

    kind: Literal["image"]
    page: int = 0
    x: float
    y: float
    width: float
    height: float


class CandidateRow(ClientModel):
    id: str
    label: str
    lon: float | None = None
    lat: float | None = None
    score: float | None = None


class PaneCandidates(ClientModel):
    status: Literal["pending", "ready", "failed"]
    rows: tuple[CandidateRow, ...] = ()
    artifact_id: UUID | None = None
    output_port: str | None = None
    fingerprint: str | None = None
    error: str | None = None


class SessionCandidates(PaneCandidates):
    revision: int


class PanePatch(ClientModel):
    """Set only the fields supplied. Null clears selection or viewport, [] clears filters."""

    pane_id: str
    selection: PaneSelection | None = None
    filters: tuple[PaneFilter, ...] = Field(default=(), max_length=8)
    viewport: MapViewport | ImageViewport | None = None


class CandidatePatch(ClientModel):
    pane_id: str
    candidates: PaneCandidates | None


class SessionPane(PanePatch):
    candidates: SessionCandidates | None = None


class ViewSession(ClientModel):
    session_id: UUID
    graph_id: str
    view_id: str
    view_title: str
    revision: int
    active_pane_id: str | None
    expires_at: datetime
    panes: tuple[SessionPane, ...]


def _path(workspace_id: UUID, project_id: UUID) -> str:
    return f"/v1/workspaces/{workspace_id}/projects/{project_id}/view-sessions"


class ViewSessionClient:
    def __init__(self, transport: HttpTransport) -> None:
        self._transport = transport

    async def open(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        graph_id: str,
        view_id: str,
        active_pane_id: str | None = None,
    ) -> ViewSession:
        payload = await self._transport.request_json(
            operation="open view session",
            method="POST",
            path=_path(workspace_id, project_id),
            json_payload={
                "graph_id": graph_id,
                "view_id": view_id,
                "active_pane_id": active_pane_id,
            },
        )
        return ViewSession.model_validate(payload)

    async def get(
        self, workspace_id: UUID, project_id: UUID, session_id: UUID
    ) -> ViewSession:
        payload = await self._transport.request_json(
            operation="get view session",
            method="GET",
            path=f"{_path(workspace_id, project_id)}/{session_id}",
        )
        return ViewSession.model_validate(payload)

    async def update(
        self,
        workspace_id: UUID,
        project_id: UUID,
        session_id: UUID,
        *,
        expected_revision: int,
        active_pane_id: str | None = None,
        panes: Sequence[PanePatch | CandidatePatch] = (),
    ) -> ViewSession:
        patch: dict[str, object] = {"expected_revision": expected_revision}
        if active_pane_id is not None:
            patch["active_pane_id"] = active_pane_id
        if panes:
            patch["panes"] = [
                pane.model_dump(mode="json", exclude_unset=True) for pane in panes
            ]
        payload = await self._transport.request_json(
            operation="update view session",
            method="PATCH",
            path=f"{_path(workspace_id, project_id)}/{session_id}",
            json_payload=patch,
        )
        return ViewSession.model_validate(payload)

    async def close(
        self, workspace_id: UUID, project_id: UUID, session_id: UUID
    ) -> None:
        _ = await self._transport.send(
            operation="close view session",
            method="DELETE",
            path=f"{_path(workspace_id, project_id)}/{session_id}",
        )
