"""The review-queue domain service behind the ``/reviews/{node_id}`` routes.

Stage 6 of issue #503: an agent proposes evidence-backed decisions, a human
verifies or hands them back, and ``table.apply_decisions@1`` only ever
applies what a human verified.

Three rules hold here:

* **The decisions table is an immutable artifact chain.** Every write appends a
  new ``table.data@1`` artifact (derived from the previous one) and points the
  node's ``decisions`` input origin at it. Nothing mutates a stored artifact.
* **Human authority is absolute.** A record key that already carries a human
  decision (``approved``, ``picked``, ``manual_pin``, ``edited``,
  ``rejected``) refuses a proposal with a conflict until it is handed back.
  ``proposed`` and ``handback`` rows are agent-owned and may be re-proposed.
* **Proposals are reproducible.** Each carries optional ``evidence`` and an
  ``inspection_context`` snapshot of the View session it was made in; when
  the request names a session, the context is captured server-side from the
  caller's own active View session.

This module imports neither ``fastapi`` nor any route module: the HTTP layer
lives in ``grafy_api.v1.routes.projects.reviews`` and translates the
:class:`ReviewError` family below.
"""

import hashlib
import json
import math
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Protocol, cast
from uuid import UUID, uuid4

from pydantic import ValidationError

from grafy_core.artifacts import ArtifactRef, JsonObject
from grafy_core.application.collaboration import CollaborationService, CommandSubmission
from grafy_core.domain.collaboration import (
    AddOriginCommand,
    InGraphCommand,
    ProjectHead,
    UpdateOriginCommand,
)
from grafy_core.domain.errors import (
    CollaborationCommandRejectedError,
    CollaborationHeadConflictError,
    ConcurrentWriteError,
    MissingProjectHeadError,
    NotFoundError,
)
from grafy_core.domain.graph_documents import (
    GraphEdge,
    GraphNode,
    GraphOrigin,
    GraphPresentationView,
)
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
)
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import GraphDefinition, UnknownGraphError
from grafy_core.kernel.results import StoredResult
from grafy_core.node_context import UserFacingNodeError
from grafy_core.ports.storage import FileStoragePort
from grafy_core.runtime.table_storage import load_table_artifact
from grafy_core.table_contracts import (
    TABLE_DATA,
    Table,
    TableValue,
    TableValueType,
)
from grafy_workbench.table.decision_snapshots import record_key as item_record_key
from grafy_workbench.table.decisions import (
    ApplyTableDecisionsConfig,
    decision_needs_review,
    ReviewEvidence,
    DECISION_CANDIDATE_SOURCE_COL,
    DECISION_AT_COL,
    DECISION_BASED_ON_COL,
    DECISION_BY_COL,
    DECISION_CANDIDATE_COL,
    DECISION_CONTEXT_COL,
    DECISION_EVIDENCE_COL,
    DECISION_KEY_COL,
    DECISION_LAT_COL,
    DECISION_LON_COL,
    DECISION_NOTE_COL,
    DECISION_PATCH_COL,
    DECISION_STATUS_COL,
)

from grafy_api.artifacts.authoring import ArtifactAuthoringService
from grafy_api.artifacts.tables import ArtifactTableService
from grafy_api.realtime.view_sessions import SessionMissing, ViewInspection
from grafy_api.reviews.models import (
    ReviewEvidenceHashes,
    InspectionContext,
    ProposeReviewDecisionsRequest,
    ProposeReviewDecisionsResponse,
    ReviewDecisionChange,
    ReviewDecisionRecord,
    ReviewDecisionsResponse,
    ReviewHandbackResponse,
    ReviewProposalItem,
    ReviewQueueCountsResponse,
    SubmitReviewDecisionsRequest,
    SubmitReviewDecisionsResponse,
)
from grafy_api.runs.ports import InstanceStateSnapshot

APPLY_DECISIONS_OPERATOR_ID = "table.apply_decisions"
ITEMS_PORT = "items"
DECISIONS_PORT = "decisions"

#: Statuses only a human writes; a proposal over one of these is refused.
HUMAN_DECISION_STATUSES = frozenset(
    {"approved", "picked", "manual_pin", "edited", "rejected"}
)
#: Statuses that count as verified in the queue and in the gold table.
VERIFIED_DECISION_STATUSES = frozenset({"approved", "picked", "manual_pin", "edited"})

#: Bounded retry on a moved head or a lost origin race, like the MCP view writes.
_WRITE_ATTEMPTS = 4

#: Command rejections that mean "someone else moved the decisions origin first";
#: re-reading the head turns them into the other command shape and a retry.
_RETRYABLE_COMMAND_CODES = frozenset({"field_conflict", "duplicate_origin"})

DECISIONS_TABLE_COLUMNS: tuple[tuple[str, str, TableValueType], ...] = (
    (DECISION_KEY_COL, "Record key", TableValueType.TEXT),
    (DECISION_STATUS_COL, "Decision status", TableValueType.TEXT),
    (DECISION_CANDIDATE_COL, "Picked candidate", TableValueType.TEXT),
    (DECISION_CANDIDATE_SOURCE_COL, "Picked candidate source", TableValueType.TEXT),
    (DECISION_LON_COL, "Decision longitude", TableValueType.NUMBER),
    (DECISION_LAT_COL, "Decision latitude", TableValueType.NUMBER),
    (DECISION_NOTE_COL, "Decision note", TableValueType.TEXT),
    (DECISION_PATCH_COL, "Field overrides", TableValueType.JSON),
    (DECISION_BASED_ON_COL, "Based on hash", TableValueType.TEXT),
    (DECISION_BY_COL, "Decided by", TableValueType.TEXT),
    (DECISION_AT_COL, "Decided at", TableValueType.TEXT),
    (DECISION_EVIDENCE_COL, "Evidence", TableValueType.JSON),
    (DECISION_CONTEXT_COL, "Inspection context", TableValueType.JSON),
)


@dataclass(frozen=True, slots=True)
class AcceptedReviewWrite[ResponseT]:
    """A committed review write plus the batch peers still have to hear about."""

    response: ResponseT
    commands: tuple[InGraphCommand, ...]
    submission: CommandSubmission


class ReviewError(Exception):
    """An HTTP-mappable failure of a review operation."""

    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


class ReviewNotFoundError(ReviewError):
    def __init__(self, detail: str = "Not found") -> None:
        super().__init__(404, detail)


class ReviewInvalidError(ReviewError):
    def __init__(self, detail: str) -> None:
        super().__init__(422, detail)


class ReviewConflictError(ReviewError):
    def __init__(self, detail: str) -> None:
        super().__init__(409, detail)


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


class RunResults(Protocol):
    """The two Run-service reads needed to resolve a wired items table."""

    async def instance_states(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str | None = None,
    ) -> list[InstanceStateSnapshot]: ...

    async def instance_result(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        key: InstanceKey,
    ) -> tuple[InstanceStateSnapshot, StoredResult | None]: ...


def view_version(view: GraphPresentationView) -> str:
    """The same short digest ``mcp/tools/views.py``'s ``view_version`` computes."""
    canonical = json.dumps(
        view.model_dump(mode="json"), sort_keys=True, separators=(",", ":")
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def _canonicalize(value: Any) -> Any:
    """Normalize field overrides before writing the decisions table."""
    if value is None or isinstance(value, bool | str):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            return None
        return int(value) if value.is_integer() else value
    if isinstance(value, int):
        return value
    if isinstance(value, list):
        return [_canonicalize(item) for item in cast("list[Any]", value)]
    if isinstance(value, dict):
        typed = cast("dict[str, Any]", value)
        return {key: _canonicalize(item) for key, item in sorted(typed.items())}
    return None


def _number_or_none(value: TableValue) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float) and math.isfinite(value):
        return float(value)
    if isinstance(value, str) and value.strip() != "":
        try:
            parsed = float(value)
        except ValueError:
            return None
        return parsed if math.isfinite(parsed) else None
    return None


def _decisions_origin(graph: GraphDefinition, node_id: str) -> GraphOrigin | None:
    for origin in graph.document.origins:
        if origin.to_node == node_id and origin.to_port == DECISIONS_PORT:
            return origin
    return None


def _writable_decisions_id(graph: GraphDefinition, node: GraphNode) -> UUID | None:
    if node.kind != "builtin" or node.operator_version != 1:
        raise ReviewInvalidError("Unsupported review step")
    if any(
        edge.to_node == node.id and edge.to_port == DECISIONS_PORT
        for edge in graph.document.edges
    ):
        raise ReviewConflictError("This review reads decisions from a connected step")
    origin = _decisions_origin(graph, node.id)
    if origin is None:
        return None
    if (
        not isinstance(origin.value, ArtifactRef)
        or origin.value.key() != TABLE_DATA.key
        or origin.to_plug is not None
        or origin.collection_mode != "direct"
        or origin.conversion_path
        or any(origin.source_card_ids or ())
    ):
        raise ReviewConflictError(
            "The decisions input is managed by the project author"
        )
    return origin.value.artifact_id


def _records_for_merge(table: Table) -> dict[str, ReviewDecisionRecord]:
    """Read an existing human or proposal table without dropping unknown data."""

    columns = {column.id for column in table.columns}
    fixed = {column for column, _, _ in DECISIONS_TABLE_COLUMNS}
    if (
        not {DECISION_KEY_COL, DECISION_STATUS_COL, DECISION_BASED_ON_COL}
        <= columns
        <= fixed
    ):
        raise ReviewConflictError(
            "The existing decisions table has an unsupported schema"
        )
    records: dict[str, ReviewDecisionRecord] = {}
    for row in table.rows:
        values = dict(row)
        try:
            for column in (
                DECISION_PATCH_COL,
                DECISION_EVIDENCE_COL,
                DECISION_CONTEXT_COL,
            ):
                cell = row.get(column)
                if isinstance(cell, str):
                    values[column] = json.loads(cell)
            if values.get(DECISION_AT_COL) is None:
                values[DECISION_AT_COL] = ""
            if values.get(DECISION_PATCH_COL) is None:
                values[DECISION_PATCH_COL] = {}
            record = ReviewDecisionRecord.model_validate(values)
        except ValueError as exc:
            raise ReviewConflictError(
                "The existing decisions table contains unreadable data"
            ) from exc
        if not record.record_key.strip() or record.record_key in records:
            raise ReviewConflictError("The existing decisions table has ambiguous keys")
        records[record.record_key] = record
    return records


@dataclass(frozen=True)
class _ReviewInputs:
    items_id: UUID | None
    candidates_id: UUID | None
    items: Table | None
    evidence: ReviewEvidence | None

    def require_evidence(self) -> ReviewEvidence:
        if self.evidence is None:
            raise ReviewConflictError("Cannot read the current review inputs")
        return self.evidence


def _current_hash(
    evidence: ReviewEvidence, change: ReviewDecisionChange | ReviewProposalItem
) -> str:
    key = change.record_key
    if key not in evidence.groups:
        raise ReviewInvalidError("Every decision must refer to a current item")
    try:
        evidence.validate_overrides(change.field_overrides)
    except UserFacingNodeError as exc:
        raise ReviewInvalidError(str(exc)) from exc
    picked = change.picked_candidate
    if change.picked_candidate_source == "related":
        try:
            return evidence.snapshot(key, picked)
        except UserFacingNodeError as exc:
            raise ReviewConflictError(
                "The chosen candidate is missing or ambiguous"
            ) from exc
    if picked is not None and evidence.group_index(key, picked) is None:
        raise ReviewInvalidError("The chosen candidate is not unique in this item")
    return evidence.snapshot(key)


def _note_only(previous: ReviewDecisionRecord, change: ReviewDecisionChange) -> bool:
    """A note must never renew the old decision's evidence."""

    if previous.decision_note == change.decision_note:
        return False
    # Compare canonical JSON so Python's True == 1 cannot hide a cell edit.
    fields = set(ReviewDecisionChange.model_fields) - {"decision_note", "based_on_hash"}
    return json.dumps(_canonicalize(previous.model_dump(include=fields))) == json.dumps(
        _canonicalize(change.model_dump(include=fields))
    )


def _validate_human_changes(
    changes: list[ReviewDecisionChange],
    items: Table,
    evidence: ReviewEvidence,
) -> None:
    lon = evidence.lon_column
    lat = evidence.lat_column
    reserved = {column for column, _, _ in DECISIONS_TABLE_COLUMNS}
    editable = {
        column.id: column
        for column in items.columns
        if column.id != evidence.key_column and column.id not in reserved
    }
    for change in changes:
        status = change.decision_status
        if status == "proposed":
            raise ReviewInvalidError("A reviewer cannot create a proposal")
        if status == "handback" and not (change.decision_note or "").strip():
            raise ReviewInvalidError("A handback requires a note")
        if (change.decision_lon is None) != (change.decision_lat is None):
            raise ReviewInvalidError("Both coordinates are required for a point")
        if status == "manual_pin" and (
            change.decision_lon is None or not lon or not lat
        ):
            raise ReviewInvalidError(
                "A manual point requires two configured coordinates"
            )
        if change.decision_lon is not None and (
            (lon is not None and lon not in editable)
            or (lat is not None and lat not in editable)
            or (lon is not None and lon == lat)
        ):
            raise ReviewInvalidError("The configured coordinates cannot be corrected")
        picked = change.picked_candidate
        if status == "picked" and not picked:
            raise ReviewInvalidError("A picked decision requires a candidate")
        if _current_hash(evidence, change) != change.based_on_hash:
            raise ReviewConflictError(
                "The source changed. Review the current item and retry."
            )
        overrides = change.field_overrides
        if not overrides.keys() <= editable.keys():
            raise ReviewInvalidError("Only editable item columns may be corrected")
        if overrides:
            try:
                json.dumps(overrides, allow_nan=False)
                Table(columns=[editable[key] for key in overrides], rows=[overrides])
            except ValueError as exc:
                raise ReviewInvalidError(
                    "The correction does not match the column type"
                ) from exc
            for column, limit in ((lon, 180), (lat, 90)):
                if column is None or overrides.get(column) is None:
                    continue
                value = _number_or_none(overrides[column])
                if value is None or abs(value) > limit:
                    raise ReviewInvalidError(
                        "The coordinate correction is out of range"
                    )


def _input_origin(
    graph: GraphDefinition, node_id: str, port: str
) -> GraphOrigin | None:
    for origin in graph.document.origins:
        if origin.to_node == node_id and origin.to_port == port:
            return origin
    return None


def _input_edge(graph: GraphDefinition, node_id: str, port: str) -> GraphEdge | None:
    for edge in graph.document.edges:
        if edge.to_node == node_id and edge.to_port == port and edge.enabled:
            return edge
    return None


def _view_of(graph: GraphDefinition, view_id: str) -> GraphPresentationView | None:
    for view in graph.document.presentation.views:
        if view.id == view_id:
            return view
    return None


def _credential_reference(actor: ActorContext) -> str | None:
    """A PAT session owner key; a browser session follows with ``None``."""
    if actor.personal_access_token_id is None:
        return None
    return actor.credential_reference


class ReviewService:
    """Read, submit, propose and hand back decisions on one review step."""

    def __init__(
        self,
        *,
        storage: FileStoragePort,
        authoring: ArtifactAuthoringService,
        tables: ArtifactTableService,
    ) -> None:
        self._storage = storage
        self._authoring = authoring
        self._tables = tables

    # --- reads ---------------------------------------------------------------

    async def list_decisions(
        self,
        *,
        collaboration: CollaborationService,
        runs: RunResults,
        workspace_id: UUID,
        project_id: UUID,
        actor: ActorContext,
        graph_id: str,
        node_id: str,
        status: str | None = None,
        record_key: str | None = None,
    ) -> ReviewDecisionsResponse:
        head, graph, node = await self._review_node(
            collaboration,
            workspace_id=workspace_id,
            project_id=project_id,
            actor=actor,
            graph_id=graph_id,
            node_id=node_id,
        )
        del head
        origin = _decisions_origin(graph, node_id)
        artifact_id, records = await self._load_decisions(workspace_id, origin)
        inputs = await self._review_inputs(
            runs=runs,
            workspace_id=workspace_id,
            project_id=project_id,
            graph=graph,
            node=node,
        )
        evidence = inputs.evidence
        records = _mark_stale(records, evidence)
        queue_statuses = _queue_statuses(records, evidence)
        hashes: dict[str, ReviewEvidenceHashes] = {}
        item_keys: tuple[str | None, ...] = ()
        if evidence is not None and inputs.items is not None:
            item_keys = tuple(
                item_record_key(row.get(evidence.key_column))
                for row in inputs.items.rows
            )
            for key in evidence.groups:
                if record_key is not None and key != record_key:
                    continue
                hashes[key] = ReviewEvidenceHashes(
                    item=evidence.snapshot(key),
                    related={
                        candidate: evidence.snapshot(key, candidate)
                        for candidate in evidence.related.get(key, {})
                    },
                )
        counts = self._counts(queue_statuses)
        decisions: list[ReviewDecisionRecord] = []
        for key, record in records.items():
            if record_key is not None and key != record_key:
                continue
            queue_status = queue_statuses.get(key, record.decision_status)
            # Keep orphaned decisions intact for inspection by key. Only
            # live human decisions can enter a filtered review queue.
            if status is not None and record.needs_review and key not in queue_statuses:
                continue
            if status is None or _matches_status_filter(queue_status, status):
                decisions.append(record)
        return ReviewDecisionsResponse(
            items_artifact_id=inputs.items_id,
            candidates_artifact_id=inputs.candidates_id,
            evidence_hashes=hashes,
            item_keys=item_keys,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            decisions_artifact_id=artifact_id,
            counts=counts,
            decisions=tuple(decisions),
        )

    # --- writes ----------------------------------------------------------------

    async def submit_decisions(
        self,
        *,
        collaboration: CollaborationService,
        runs: RunResults,
        access: WorkspaceAccess,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        request: SubmitReviewDecisionsRequest,
        decided_by: str | None,
    ) -> AcceptedReviewWrite[SubmitReviewDecisionsResponse]:
        """Apply one human delta. A conflict leaves the reviewer's draft intact."""

        access.require(WorkspaceCapability.SUBMIT_DECISIONS)
        actor = access.actor
        if actor.personal_access_token_id is not None:
            raise ReviewError(403, "Human decisions require a browser session")
        workspace_id = access.workspace_id
        keys = [change.record_key for change in request.changes] + list(
            request.reset_keys
        )
        if not keys or len(keys) != len(set(keys)):
            raise ReviewInvalidError(
                "Submit at least one decision and specify each key only once"
            )
        head, graph, node = await self._review_node(
            collaboration,
            workspace_id=workspace_id,
            project_id=project_id,
            actor=actor,
            graph_id=graph_id,
            node_id=node_id,
        )
        prior_id = _writable_decisions_id(graph, node)
        if request.expected_decisions_artifact_id != prior_id:
            raise ReviewConflictError(
                "The decisions changed. Read the current table and retry."
            )

        _, records = await self._load_decisions(
            workspace_id, _decisions_origin(graph, node_id)
        )
        inputs = await self._review_inputs(
            runs=runs,
            workspace_id=workspace_id,
            project_id=project_id,
            graph=graph,
            node=node,
        )
        evidence = inputs.require_evidence()
        if inputs.items is None:
            raise ReviewConflictError("Cannot read the current items table")
        for key in request.reset_keys:
            if records.pop(key, None) is None:
                raise ReviewInvalidError("Only a saved decision can be reset")

        now = datetime.now(UTC).isoformat()
        confirmations: list[ReviewDecisionChange] = []
        for change in request.changes:
            previous = records.get(change.record_key)
            if previous is not None and _note_only(previous, change):
                record = previous.model_copy(
                    update={
                        "decision_note": change.decision_note,
                        "decided_by": decided_by,
                        "decided_at": now,
                    }
                )
            else:
                confirmations.append(change)
                record = ReviewDecisionRecord(
                    **change.model_dump(),
                    decided_by=decided_by,
                    decided_at=now,
                    evidence=previous.evidence if previous else None,
                    inspection_context=previous.inspection_context
                    if previous
                    else None,
                )
            records[change.record_key] = record

        _validate_human_changes(confirmations, inputs.items, evidence)
        presented = _mark_stale(records, evidence)
        artifact = await self._write_decisions_table(
            workspace_id=workspace_id,
            actor=actor,
            node_id=node_id,
            records=records,
            prior_artifact_id=prior_id,
        )
        try:
            submission, command = await collaboration.submit_review_decisions(
                actor=actor,
                workspace_id=workspace_id,
                project_id=project_id,
                graph_id=graph_id,
                node_id=node_id,
                observed_sequence=head.collaboration_sequence,
                observed_room_epoch=head.room_epoch,
                artifact=artifact,
            )
        except (
            CollaborationHeadConflictError,
            CollaborationCommandRejectedError,
            ConcurrentWriteError,
        ) as exc:
            raise ReviewConflictError(
                "The project changed. Read the current decisions and retry."
            ) from exc
        except MissingProjectHeadError as exc:
            raise ReviewNotFoundError("Project not found") from exc
        return AcceptedReviewWrite(
            response=SubmitReviewDecisionsResponse(
                collaboration_sequence=submission.head.collaboration_sequence,
                room_epoch=submission.head.room_epoch,
                decisions_artifact_id=artifact.id,
                content_hash=artifact.sha256 or "",
                decisions=tuple(presented[key] for key in sorted(presented)),
            ),
            commands=(command,),
            submission=submission,
        )

    async def propose(
        self,
        *,
        collaboration: CollaborationService,
        runs: RunResults,
        hub: ViewInspectionHub,
        workspace_id: UUID,
        project_id: UUID,
        actor: ActorContext,
        graph_id: str,
        node_id: str,
        request: ProposeReviewDecisionsRequest,
        decided_by: str | None,
    ) -> AcceptedReviewWrite[ProposeReviewDecisionsResponse]:
        seen: set[str] = set()
        for item in request.proposals:
            if item.record_key in seen:
                raise ReviewInvalidError(
                    f"Duplicate record_key {item.record_key!r} in one proposal batch"
                )
            seen.add(item.record_key)

        last_error: ReviewConflictError | None = None
        for attempt in range(_WRITE_ATTEMPTS):
            head, graph, node = await self._review_node(
                collaboration,
                workspace_id=workspace_id,
                project_id=project_id,
                actor=actor,
                graph_id=graph_id,
                node_id=node_id,
            )
            _writable_decisions_id(graph, node)
            origin = _decisions_origin(graph, node_id)
            prior_artifact_id, records = await self._load_decisions(
                workspace_id, origin
            )
            _guard_human_decisions(records, request.proposals)
            inputs = await self._review_inputs(
                runs=runs,
                workspace_id=workspace_id,
                project_id=project_id,
                graph=graph,
                node=node,
            )
            evidence = inputs.require_evidence()
            captured = await self._capture_inspection(
                hub=hub,
                workspace_id=workspace_id,
                project_id=project_id,
                actor=actor,
                graph=graph,
                graph_id=graph_id,
                session_id=request.session_id,
            )
            merged = self._merged_proposals(
                records,
                request.proposals,
                evidence=evidence,
                captured=captured,
                decided_by=decided_by,
            )
            presented = _mark_stale(merged, evidence)
            counts = self._counts(_queue_statuses(presented, evidence))
            artifact = await self._write_decisions_table(
                workspace_id=workspace_id,
                actor=actor,
                node_id=node_id,
                records=merged,
                prior_artifact_id=prior_artifact_id,
            )
            command = _origin_command(graph_id, node_id, origin, artifact.ref())
            try:
                submission = await collaboration.submit_commands(
                    actor=actor,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    command_id=uuid4(),
                    observed_sequence=head.collaboration_sequence,
                    observed_room_epoch=head.room_epoch,
                    commands=[command],
                    require_exact_sequence=True,
                )
            except CollaborationHeadConflictError as exc:
                last_error = ReviewConflictError(
                    "The Project kept changing while the proposals were submitted; "
                    "read the decisions again and retry"
                )
                if attempt + 1 >= _WRITE_ATTEMPTS:
                    raise last_error from exc
                continue
            except CollaborationCommandRejectedError as exc:
                if exc.error_code not in _RETRYABLE_COMMAND_CODES:
                    raise ReviewInvalidError(str(exc)) from exc
                last_error = ReviewConflictError(
                    "The decisions origin moved while the proposals were submitted; "
                    "read the decisions again and retry"
                )
                if attempt + 1 >= _WRITE_ATTEMPTS:
                    raise last_error from exc
                continue
            return AcceptedReviewWrite(
                response=ProposeReviewDecisionsResponse(
                    decisions_artifact_id=artifact.id,
                    content_hash=artifact.sha256 or "",
                    proposed_keys=tuple(item.record_key for item in request.proposals),
                    counts=counts,
                ),
                commands=(command,),
                submission=submission,
            )
        raise last_error or ReviewConflictError("Proposal submit failed")

    async def handback(
        self,
        *,
        runs: RunResults,
        collaboration: CollaborationService,
        workspace_id: UUID,
        project_id: UUID,
        actor: ActorContext,
        graph_id: str,
        node_id: str,
        record_key: str,
        note: str,
        decided_by: str | None,
    ) -> AcceptedReviewWrite[ReviewHandbackResponse]:
        last_error: ReviewConflictError | None = None
        for attempt in range(_WRITE_ATTEMPTS):
            head, graph, node = await self._review_node(
                collaboration,
                workspace_id=workspace_id,
                project_id=project_id,
                actor=actor,
                graph_id=graph_id,
                node_id=node_id,
            )
            _writable_decisions_id(graph, node)
            origin = _decisions_origin(graph, node_id)
            prior_artifact_id, records = await self._load_decisions(
                workspace_id, origin
            )
            existing = records.get(record_key)
            now = datetime.now(UTC).isoformat()
            if existing is None:
                inputs = await self._review_inputs(
                    runs=runs,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    graph=graph,
                    node=node,
                )
                evidence = inputs.require_evidence()
                if record_key not in evidence.groups:
                    raise ReviewInvalidError("Unknown record key")
                existing = ReviewDecisionRecord(
                    record_key=record_key,
                    decision_status="handback",
                    based_on_hash=evidence.snapshot(record_key),
                )
            transitioned = existing.model_copy(
                update={
                    "decision_status": "handback",
                    "decision_note": note,
                    "decided_by": decided_by,
                    "decided_at": now,
                }
            )
            merged = {**records, record_key: transitioned}
            artifact = await self._write_decisions_table(
                workspace_id=workspace_id,
                actor=actor,
                node_id=node_id,
                records=merged,
                prior_artifact_id=prior_artifact_id,
            )
            command = _origin_command(graph_id, node_id, origin, artifact.ref())
            try:
                submission = await collaboration.submit_commands(
                    actor=actor,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    command_id=uuid4(),
                    observed_sequence=head.collaboration_sequence,
                    observed_room_epoch=head.room_epoch,
                    commands=[command],
                    require_exact_sequence=True,
                )
            except CollaborationHeadConflictError as exc:
                last_error = ReviewConflictError(
                    "The Project kept changing while the handback was submitted; "
                    "read the decisions again and retry"
                )
                if attempt + 1 >= _WRITE_ATTEMPTS:
                    raise last_error from exc
                continue
            except CollaborationCommandRejectedError as exc:
                if exc.error_code not in _RETRYABLE_COMMAND_CODES:
                    raise ReviewInvalidError(str(exc)) from exc
                last_error = ReviewConflictError(
                    "The decisions origin moved while the handback was submitted; "
                    "read the decisions again and retry"
                )
                if attempt + 1 >= _WRITE_ATTEMPTS:
                    raise last_error from exc
                continue
            return AcceptedReviewWrite(
                response=ReviewHandbackResponse(
                    decisions_artifact_id=artifact.id,
                    content_hash=artifact.sha256 or "",
                    decision=transitioned,
                ),
                commands=(command,),
                submission=submission,
            )
        raise last_error or ReviewConflictError("Handback submit failed")

    # --- internals -------------------------------------------------------------

    async def _review_node(
        self,
        collaboration: CollaborationService,
        *,
        workspace_id: UUID,
        project_id: UUID,
        actor: ActorContext,
        graph_id: str,
        node_id: str,
    ) -> tuple[ProjectHead, GraphDefinition, GraphNode]:
        try:
            head = await collaboration.get_head(
                actor=actor, workspace_id=workspace_id, project_id=project_id
            )
        except (NotFoundError, MissingProjectHeadError) as exc:
            raise ReviewNotFoundError("Project not found") from exc
        try:
            graph = head.document.get_graph(graph_id)
        except UnknownGraphError as exc:
            raise ReviewNotFoundError("Graph not found") from exc
        node = next((item for item in graph.document.nodes if item.id == node_id), None)
        if node is None:
            raise ReviewNotFoundError("Node not found")
        if node.operator_id != APPLY_DECISIONS_OPERATOR_ID:
            raise ReviewInvalidError(
                f"Node {node_id!r} runs {node.operator_id!r}, not "
                f"{APPLY_DECISIONS_OPERATOR_ID!r}"
            )
        return head, graph, node

    async def _capture_inspection(
        self,
        *,
        hub: ViewInspectionHub,
        workspace_id: UUID,
        project_id: UUID,
        actor: ActorContext,
        graph: GraphDefinition,
        graph_id: str,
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
        view = _view_of(graph, inspection.state.view_id)
        if (
            inspection.state.graph_id != graph_id
            or view is None
            or view != inspection.view
        ):
            raise ReviewConflictError("View changed or was removed. Open a new session")
        return InspectionContext(
            graph_id=graph_id,
            view_id=inspection.state.view_id,
            view_version=view_version(view),
            view_title=inspection.state.view_title,
            active_pane_id=inspection.state.active_pane_id,
            captured_at=datetime.now(UTC).isoformat(),
            panes=inspection.state.panes,
        )

    async def _load_decisions(
        self,
        workspace_id: UUID,
        origin: GraphOrigin | None,
    ) -> tuple[UUID | None, dict[str, ReviewDecisionRecord]]:
        if origin is None:
            return None, {}
        if (
            not isinstance(origin.value, ArtifactRef)
            or origin.value.key() != TABLE_DATA.key
        ):
            raise ReviewConflictError("Invalid decisions input")
        artifact_id = origin.value.artifact_id
        artifact = await self._tables.get(workspace_id, artifact_id)
        if artifact is None:
            raise ReviewConflictError("Missing decisions artifact")
        try:
            table = await load_table_artifact(artifact, self._storage)
        except Exception as exc:
            raise ReviewConflictError(
                "Cannot read the current decisions table"
            ) from exc
        return artifact_id, _records_for_merge(table)

    async def _review_inputs(
        self,
        *,
        runs: RunResults,
        workspace_id: UUID,
        project_id: UUID,
        graph: GraphDefinition,
        node: GraphNode,
    ) -> _ReviewInputs:
        # Paired ports on one producer must come from the same materialization,
        # even if a rerun finishes while the first artifact is being loaded.
        results: dict[str, StoredResult | None] = {}

        async def read(port: str) -> tuple[UUID | None, Table | None]:
            origin = _input_origin(graph, node.id, port)
            edge = _input_edge(graph, node.id, port)
            if origin is not None:
                value = origin.value
            elif edge is not None:
                if edge.from_node not in results:
                    results[edge.from_node] = await self._upstream_result(
                        runs,
                        workspace_id=workspace_id,
                        project_id=project_id,
                        graph_id=graph.id,
                        from_node=edge.from_node,
                    )
                result = results[edge.from_node]
                value = (
                    result.outputs.get(edge.from_port) if result is not None else None
                )
            else:
                return None, None
            if not isinstance(value, ArtifactRef) or value.key() != TABLE_DATA.key:
                return None, None
            artifact = await self._tables.get(workspace_id, value.artifact_id)
            if (
                artifact is None
                or artifact.artifact_type != TABLE_DATA.key.id
                or artifact.schema_version != TABLE_DATA.key.schema_version
            ):
                raise ReviewConflictError(f"Missing {port} artifact")
            try:
                return value.artifact_id, await load_table_artifact(
                    artifact, self._storage
                )
            except Exception as exc:
                raise ReviewConflictError(
                    f"Cannot read the current {port} table"
                ) from exc

        items_id, items = await read(ITEMS_PORT)
        candidates_id, candidates = await read("candidates")
        if items is None:
            return _ReviewInputs(items_id, candidates_id, None, None)
        if candidates is None and (
            _input_origin(graph, node.id, "candidates") is not None
            or _input_edge(graph, node.id, "candidates") is not None
        ):
            raise ReviewConflictError("Cannot read the current candidates table")
        try:
            config = ApplyTableDecisionsConfig.model_validate(node.config_dict())
            evidence = ReviewEvidence(config, items, candidates)
        except ValidationError as exc:
            raise ReviewConflictError("Invalid Review configuration") from exc
        except UserFacingNodeError as exc:
            raise ReviewConflictError(str(exc)) from exc
        return _ReviewInputs(items_id, candidates_id, items, evidence)

    async def _upstream_result(
        self,
        runs: RunResults,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        from_node: str,
    ) -> StoredResult | None:
        snapshots = await runs.instance_states(
            workspace_id=workspace_id, project_id=project_id, graph_id=graph_id
        )
        key = next(
            (
                snapshot.key
                for snapshot in snapshots
                if snapshot.key.node_id == from_node and snapshot.key.map_index is None
            ),
            None,
        )
        if key is None:
            return None
        _, result = await runs.instance_result(
            workspace_id=workspace_id, project_id=project_id, key=key
        )
        return result

    def _merged_proposals(
        self,
        records: dict[str, ReviewDecisionRecord],
        proposals: tuple[ReviewProposalItem, ...],
        *,
        evidence: ReviewEvidence,
        captured: InspectionContext | None,
        decided_by: str | None,
    ) -> dict[str, ReviewDecisionRecord]:
        merged = dict(records)
        now = datetime.now(UTC).isoformat()
        for item in proposals:
            based_on = _current_hash(evidence, item)
            if item.based_on_hash is not None and item.based_on_hash != based_on:
                raise ReviewConflictError("The proposed evidence has changed")
            merged[item.record_key] = ReviewDecisionRecord(
                record_key=item.record_key,
                decision_status="proposed",
                picked_candidate=item.picked_candidate,
                picked_candidate_source=item.picked_candidate_source,
                decision_lon=item.lon,
                decision_lat=item.lat,
                decision_note=item.note,
                field_overrides=dict(item.field_overrides),
                based_on_hash=based_on,
                decided_by=decided_by,
                decided_at=now,
                evidence=item.evidence,
                inspection_context=(
                    item.inspection_context
                    if item.inspection_context is not None
                    else captured
                ),
            )
        return merged

    async def _write_decisions_table(
        self,
        *,
        workspace_id: UUID,
        actor: ActorContext,
        node_id: str,
        records: Mapping[str, ReviewDecisionRecord],
        prior_artifact_id: UUID | None,
    ):
        payload: JsonObject = {
            "columns": [
                {"id": column_id, "title": title, "value_type": value_type.value}
                for column_id, title, value_type in DECISIONS_TABLE_COLUMNS
            ],
            "rows": [
                {
                    DECISION_KEY_COL: record.record_key,
                    DECISION_STATUS_COL: record.decision_status,
                    DECISION_CANDIDATE_COL: record.picked_candidate,
                    DECISION_CANDIDATE_SOURCE_COL: record.picked_candidate_source,
                    DECISION_LON_COL: record.decision_lon,
                    DECISION_LAT_COL: record.decision_lat,
                    DECISION_NOTE_COL: record.decision_note,
                    DECISION_PATCH_COL: _canonicalize(record.field_overrides),
                    DECISION_BASED_ON_COL: record.based_on_hash,
                    DECISION_BY_COL: record.decided_by,
                    DECISION_AT_COL: record.decided_at,
                    DECISION_EVIDENCE_COL: (
                        record.evidence.model_dump(mode="json")
                        if record.evidence is not None
                        else None
                    ),
                    DECISION_CONTEXT_COL: (
                        record.inspection_context.model_dump(mode="json")
                        if record.inspection_context is not None
                        else None
                    ),
                }
                for record in sorted(records.values(), key=lambda item: item.record_key)
            ],
        }
        artifact, _created_at = await self._authoring.create(
            workspace_id,
            artifact_type=TABLE_DATA.key.id,
            schema_version=TABLE_DATA.key.schema_version,
            payload=payload,
            author_id=actor.user_id,
            authored_by=(
                "agent" if actor.personal_access_token_id is not None else "user"
            ),
            derived_from_artifact_id=prior_artifact_id,
            title=f"Review decisions · {node_id}",
        )
        return artifact

    def _counts(self, statuses: Mapping[str, str]) -> ReviewQueueCountsResponse:
        pending = proposed = handback = verified = rejected = 0
        for status in statuses.values():
            if status in VERIFIED_DECISION_STATUSES:
                verified += 1
            elif status == "rejected":
                rejected += 1
            elif status == "proposed":
                proposed += 1
            elif status == "handback":
                handback += 1
            else:
                pending += 1
        return ReviewQueueCountsResponse(
            pending=pending,
            proposed=proposed,
            handback=handback,
            verified=verified,
            rejected=rejected,
            total=len(statuses),
        )


def _mark_stale(
    records: dict[str, ReviewDecisionRecord],
    evidence: ReviewEvidence | None,
) -> dict[str, ReviewDecisionRecord]:
    """Project the current state without changing the saved decision artifact."""
    if evidence is None:
        return records
    result = dict(records)
    for key, record in records.items():
        if record.decision_status not in HUMAN_DECISION_STATUSES:
            continue
        try:
            if key not in evidence.groups or decision_needs_review(
                record.model_dump(), key, evidence
            ):
                result[key] = record.model_copy(update={"needs_review": True})
        except UserFacingNodeError as exc:
            raise ReviewConflictError(str(exc)) from exc
    return result


def _queue_statuses(
    records: Mapping[str, ReviewDecisionRecord],
    evidence: ReviewEvidence | None,
) -> dict[str, str]:
    """Current queue status by live item key, or by saved row without items."""
    if evidence is None:
        return {key: record.decision_status for key, record in records.items()}
    statuses: dict[str, str] = {}
    for key in evidence.groups:
        record = records.get(key)
        if record is None or record.needs_review:
            statuses[key] = "pending"
        else:
            statuses[key] = record.decision_status
    return statuses


def _matches_status_filter(status: str, status_filter: str) -> bool:
    if status_filter == "verified":
        return status in VERIFIED_DECISION_STATUSES
    return status == status_filter


def _guard_human_decisions(
    records: Mapping[str, ReviewDecisionRecord],
    proposals: tuple[ReviewProposalItem, ...],
) -> None:
    for item in proposals:
        existing = records.get(item.record_key)
        if existing is not None and existing.decision_status in HUMAN_DECISION_STATUSES:
            raise ReviewConflictError(
                f"Record {item.record_key!r} already has a human decision; "
                "hand it back before proposing again"
            )


def _origin_command(
    graph_id: str,
    node_id: str,
    origin: GraphOrigin | None,
    ref: ArtifactRef,
) -> InGraphCommand:
    """Bind the new decisions table, retaining the existing origin ID."""
    if origin is not None:
        updated = origin.model_copy(update={"value": ref, "source_card_ids": None})
        return InGraphCommand(
            graph_id=graph_id,
            command=UpdateOriginCommand(origin=updated, expected_origin=origin),
        )
    return InGraphCommand(
        graph_id=graph_id,
        command=AddOriginCommand(
            origin=GraphOrigin(
                id=f"decisions-{uuid4().hex[:12]}",
                to_node=node_id,
                to_port=DECISIONS_PORT,
                to_plug=None,
                value=ref,
                source_card_ids=None,
                collection_mode="direct",
                conversion_path=(),
            )
        ),
    )


__all__ = [
    "APPLY_DECISIONS_OPERATOR_ID",
    "DECISIONS_PORT",
    "HUMAN_DECISION_STATUSES",
    "ITEMS_PORT",
    "VERIFIED_DECISION_STATUSES",
    "ReviewConflictError",
    "ReviewError",
    "ReviewInvalidError",
    "ReviewNotFoundError",
    "ReviewService",
    "RunResults",
    "ViewInspectionHub",
    "view_version",
]
