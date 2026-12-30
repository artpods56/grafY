"""Shared resolution protocols, results, and small lookup helpers."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

from grafy_core.artifacts import ArtifactRef
from grafy_core.contracts.value_filters import ArtifactValueFilter
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import CanvasCard
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import CanvasDocument
from grafy_core.kernel.results import StoredResult

from grafy_api.features.artifacts.tables.contracts import TableQueryPage
from grafy_api.features.runs.contracts import InstanceStateSnapshot
from grafy_api.features.view_sessions.contracts import ViewInspection, ViewSessionPane

from grafy_api.features.renders.draw import panes as draw


class InstanceResultReader(Protocol):
    """Resolve the current result of a pane or a wired review input."""

    async def instance_states(
        self, *, workspace_id: UUID, project_id: UUID
    ) -> list[InstanceStateSnapshot]: ...

    async def instance_result(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        key: InstanceKey,
    ) -> tuple[InstanceStateSnapshot, StoredResult | None]: ...


class ReviewPages(Protocol):
    async def page(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        canvas: CanvasDocument,
        node_id: str,
        runs: InstanceResultReader | None,
        filters: Sequence[ArtifactValueFilter],
        focus: int | None,
        limit: int,
    ) -> TableQueryPage | None: ...


def first_ref(value: ArtifactOutputValue | None) -> ArtifactRef | None:
    if value is None:
        return None
    if isinstance(value, ArtifactRef):
        return value
    # ArtifactRefSequence
    return value.item_refs[0] if value.item_refs else None


def stored_ref(card: CanvasCard) -> ArtifactRef | None:
    """The first artifact a card itself holds; one that shows a step holds none."""
    source = card.source
    if source is None or source.kind != "artifact":
        return None
    return first_ref(source.artifact_ref)


@dataclass(frozen=True, slots=True)
class ResolvedPane:
    title: str
    source_kind: str
    content_kind: str
    body: draw.PaneBody
    selected_count: int
    filter_count: int
    candidate_count: int
    truncated: bool
    summary: str


def get_session_pane(
    inspection: ViewInspection | None, pane_id: str
) -> ViewSessionPane | None:
    if inspection is None:
        return None
    return next(
        (pane for pane in inspection.state.panes if pane.pane_id == pane_id), None
    )


__all__ = ["InstanceResultReader", "ResolvedPane"]
