"""Work a review node's decision queue: read it, propose, hand back."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Annotated, Any, Final, Literal
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import (
    GrafyClient,
    ReviewDecisionRecord,
    ReviewDecisionsResponse,
    ReviewProposalItem,
    ReviewStatusFilter,
    TablePage,
)
from pydantic import Field

from grafy_api.adapters.mcp.context import EDIT, READ, dump, grafy, tool

_MAX_ROWS_PER_ITEM: Final = 20
_MAX_CANDIDATES_PER_ITEM: Final = 20
_MAX_ROWS_PER_CALL: Final = 100
_MAX_CANDIDATES_PER_CALL: Final = 100
_MAX_COLUMNS_PER_QUERY: Final = 25
_MAX_CELL_CHARACTERS: Final = 256
_VERIFIED_STATUSES: Final = frozenset({"approved", "picked", "manual_pin", "edited"})

type CandidateRef = tuple[
    Literal["group", "related"], int, str | None, str | None, UUID | None
]
"""Source, row index, candidate id, evidence hash and containing artifact."""


@dataclass(frozen=True, slots=True)
class _ItemPlan:
    key: str
    row_indices: list[int]
    item_query_indices: list[int]
    candidates: list[CandidateRef]
    truncated: bool


def _record_status(record: ReviewDecisionRecord | None) -> str:
    if record is None or record.needs_review:
        return "pending"
    return record.decision_status


def _matches_status(status: str, status_filter: ReviewStatusFilter | None) -> bool:
    if status_filter is None:
        return True
    if status_filter == "verified":
        return status in _VERIFIED_STATUSES
    return status == status_filter


def _queue_keys(queue: ReviewDecisionsResponse) -> list[str]:
    """Live keys in queue order, then saved orphans in decision order."""
    keys = list(dict.fromkeys(queue.item_keys))
    seen = set(keys)
    for record in queue.decisions:
        if record.record_key not in seen:
            keys.append(record.record_key)
            seen.add(record.record_key)
    return keys


def _item_row_indices(queue: ReviewDecisionsResponse, key: str) -> list[int]:
    return [index for index, item_key in enumerate(queue.item_keys) if item_key == key]


def _candidate_refs(queue: ReviewDecisionsResponse, key: str) -> list[CandidateRef]:
    refs: list[CandidateRef] = []
    hashes = queue.evidence_hashes.get(key)
    group_row_count = min(len(queue.item_keys), len(queue.group_candidate_ids))
    for index in range(group_row_count):
        if queue.item_keys[index] != key:
            continue
        refs.append(
            (
                "group",
                index,
                queue.group_candidate_ids[index],
                hashes.item if hashes is not None else None,
                queue.items_artifact_id,
            )
        )
    for index, (candidate_key, candidate_id) in enumerate(queue.related_candidate_keys):
        if candidate_key != key:
            continue
        evidence_hash = None
        if hashes is not None and candidate_id is not None:
            evidence_hash = hashes.related.get(candidate_id)
        refs.append(
            (
                "related",
                index,
                candidate_id,
                evidence_hash,
                queue.candidates_artifact_id,
            )
        )
    return refs


def _page_row_map(
    page: TablePage, row_indices: Sequence[int]
) -> tuple[dict[int, dict[str, Any]], bool, bool]:
    columns_truncated = page.total_columns > len(page.columns)
    truncated = columns_truncated
    rows: dict[int, dict[str, Any]] = {}
    for row_index, row in zip(page.row_indices, page.rows, strict=False):
        rows[row_index] = {
            "row_index": row_index,
            "cells": {column_id: dump(cell) for column_id, cell in row.items()},
        }
        if any(cell.truncated for cell in row.values()):
            truncated = True
    if any(row_index not in rows for row_index in row_indices):
        truncated = True
    return rows, truncated, columns_truncated


def _rows_truncated(
    row_map: dict[int, dict[str, Any]], row_indices: Sequence[int]
) -> bool:
    for row_index in row_indices:
        row = row_map.get(row_index)
        if row is None:
            return True
        if any(cell["truncated"] for cell in row["cells"].values()):
            return True
    return False


async def _query_row_map(
    client: GrafyClient,
    workspace_id: UUID,
    artifact_id: UUID,
    row_indices: Sequence[int],
) -> tuple[dict[int, dict[str, Any]], bool, bool]:
    if not row_indices:
        return {}, False, False
    page = await client.artifacts.table_query(
        workspace_id,
        artifact_id,
        row_indices=row_indices,
        limit=len(row_indices),
        column_limit=_MAX_COLUMNS_PER_QUERY,
        max_cell_characters=_MAX_CELL_CHARACTERS,
    )
    return _page_row_map(page, row_indices)


def _plan_item(queue: ReviewDecisionsResponse, key: str) -> _ItemPlan:
    all_row_indices = _item_row_indices(queue, key)
    row_indices = all_row_indices[:_MAX_ROWS_PER_ITEM]
    all_candidates = _candidate_refs(queue, key)
    candidates = all_candidates[:_MAX_CANDIDATES_PER_ITEM]
    group_row_indices = [ref[1] for ref in candidates if ref[0] == "group"]
    item_query_indices = list(dict.fromkeys([*row_indices, *group_row_indices]))
    truncated = (
        len(row_indices) < len(all_row_indices)
        or len(candidates) < len(all_candidates)
        or any(ref[4] is None for ref in candidates)
    )
    if item_query_indices and queue.items_artifact_id is None:
        truncated = True
    return _ItemPlan(
        key=key,
        row_indices=row_indices,
        item_query_indices=item_query_indices,
        candidates=candidates,
        truncated=truncated,
    )


async def inspect_review_items(
    project_id: UUID,
    node_id: str,
    record_key: str | None = None,
    status: ReviewStatusFilter | None = "pending",
    offset: Annotated[int, Field(ge=0)] = 0,
    limit: Annotated[int, Field(ge=1, le=25)] = 10,
) -> dict[str, Any]:
    """Read queue records with their item and candidate cells, without deciding them.

    When ``waiting_for`` names a wired input, no records can be inspected yet.
    Keys are selected in queue order. Undecided records and records whose evidence
    changed (``needs_review``) have status ``pending``; ``verified`` gathers the
    four gold statuses. Status filters select live queue keys only. Saved decisions
    whose item was removed remain readable by an exact ``record_key`` (which ignores
    ``status``) or with ``status=None`` and have ``orphan=True``. An unknown exact
    key fails when it is absent from both the live queue and saved decisions.
    ``offset`` and ``limit`` page those keys, and ``next_offset`` is null at the end.

    Each item returns its recorded ``decision`` (or null), ``evidence_hashes``,
    ``orphan`` and its ``rows`` and ``candidates``. Rows are ``{row_index, cells}``
    objects. Candidates add ``id``, ``source`` (``group`` or ``related``) and
    ``evidence_hash`` so their
    values can be passed directly to ``propose_review_decisions``. Group candidates
    use the item row aligned with ``group_candidate_ids``; related candidates use
    the candidate row aligned with ``related_candidate_keys``. Cells map exact
    column ids to their display value and truncation metadata.

    At most 20 rows and 20 candidates are returned per item, 100 of each per call,
    25 columns per query and 256 characters per cell. A page stops before an item
    that would exceed either 100-item budget, with ``next_offset`` pointing at that
    item. ``truncated`` on an item and on the response reports any row, candidate,
    column or cell cap that hid data. This tool is read-only: human gold decisions
    remain browser-only.
    """
    async with grafy() as (client, workspace_id):
        queue = await client.reviews.list_decisions(workspace_id, project_id, node_id)
        records = {record.record_key: record for record in queue.decisions}
        live_keys = list(dict.fromkeys(queue.item_keys))
        live_key_set = set(live_keys)
        keys = _queue_keys(queue)
        if queue.waiting_for:
            # Until evidence arrives we cannot distinguish live keys from orphans.
            matching = []
        elif record_key is not None:
            if record_key not in keys:
                raise ToolError(
                    f"Review record {record_key!r} does not exist in the queue or "
                    "saved decisions"
                )
            matching = [record_key]
        elif status is None:
            matching = keys
        else:
            matching = [
                key
                for key in live_keys
                if _matches_status(_record_status(records.get(key)), status)
            ]

        total_matching = len(matching)
        plans: list[_ItemPlan] = []
        rows_used = 0
        candidates_used = 0
        response_truncated = False
        next_index = offset
        for index in range(offset, min(offset + limit, total_matching)):
            plan = _plan_item(queue, matching[index])
            if plans and (
                rows_used + len(plan.item_query_indices) > _MAX_ROWS_PER_CALL
                or candidates_used + len(plan.candidates) > _MAX_CANDIDATES_PER_CALL
            ):
                response_truncated = True
                break
            plans.append(plan)
            rows_used += len(plan.item_query_indices)
            candidates_used += len(plan.candidates)
            next_index = index + 1
        next_offset = next_index if next_index < total_matching else None

        item_query_indices = list(
            dict.fromkeys(
                row_index for plan in plans for row_index in plan.item_query_indices
            )
        )
        related_query_indices = list(
            dict.fromkeys(
                ref[1]
                for plan in plans
                for ref in plan.candidates
                if ref[0] == "related"
            )
        )
        assert len(item_query_indices) <= _MAX_ROWS_PER_CALL
        assert len(related_query_indices) <= _MAX_CANDIDATES_PER_CALL

        item_row_map: dict[int, dict[str, Any]] = {}
        related_row_map: dict[int, dict[str, Any]] = {}
        items_truncated = False
        related_truncated = False
        items_columns_truncated = False
        related_columns_truncated = False
        if queue.items_artifact_id is not None:
            (
                item_row_map,
                items_truncated,
                items_columns_truncated,
            ) = await _query_row_map(
                client,
                workspace_id,
                queue.items_artifact_id,
                item_query_indices,
            )
        if queue.candidates_artifact_id is not None:
            (
                related_row_map,
                related_truncated,
                related_columns_truncated,
            ) = await _query_row_map(
                client,
                workspace_id,
                queue.candidates_artifact_id,
                related_query_indices,
            )
        response_truncated = response_truncated or items_truncated or related_truncated

        items: list[dict[str, Any]] = []
        for plan in plans:
            key = plan.key
            record = records.get(key)
            hashes = queue.evidence_hashes.get(key)
            item_truncated = plan.truncated
            if plan.item_query_indices:
                item_truncated = (
                    item_truncated
                    or items_columns_truncated
                    or _rows_truncated(item_row_map, plan.item_query_indices)
                )
            related_indices = [ref[1] for ref in plan.candidates if ref[0] == "related"]
            if related_indices:
                item_truncated = (
                    item_truncated
                    or related_columns_truncated
                    or _rows_truncated(related_row_map, related_indices)
                )
            rows = [
                item_row_map[row_index]
                for row_index in plan.row_indices
                if row_index in item_row_map
            ]

            candidates: list[dict[str, Any]] = []
            for (
                source,
                row_index,
                candidate_id,
                evidence_hash,
                _,
            ) in plan.candidates:
                candidate_rows = item_row_map if source == "group" else related_row_map
                row = candidate_rows.get(row_index)
                cells: dict[str, Any] = {}
                if row is None:
                    item_truncated = True
                else:
                    cells = row["cells"]
                candidates.append(
                    {
                        "id": candidate_id,
                        "source": source,
                        "row_index": row_index,
                        "evidence_hash": evidence_hash,
                        "cells": cells,
                    }
                )

            items.append(
                {
                    "record_key": key,
                    "status": _record_status(record),
                    "orphan": key not in live_key_set,
                    "rows": rows,
                    "candidates": candidates,
                    "decision": dump(record) if record is not None else None,
                    "evidence_hashes": dump(hashes) if hashes is not None else None,
                    "truncated": item_truncated,
                }
            )
            response_truncated = response_truncated or item_truncated

        return {
            "waiting_for": queue.waiting_for,
            "items_artifact_id": (
                str(queue.items_artifact_id)
                if queue.items_artifact_id is not None
                else None
            ),
            "candidates_artifact_id": (
                str(queue.candidates_artifact_id)
                if queue.candidates_artifact_id is not None
                else None
            ),
            "counts": dump(queue.counts),
            "total_matching": total_matching,
            "offset": offset,
            "next_offset": next_offset,
            "items": items,
            "truncated": response_truncated,
        }


async def list_review_decisions(
    project_id: UUID,
    node_id: str,
    status: ReviewStatusFilter | None = None,
    record_key: str | None = None,
) -> dict[str, Any]:
    """Read recorded decision rows and full-queue counts, not pending item cells.
    While waiting_for names an input, counts describe only saved decisions.
    Narrow recorded rows with status (pending, proposed, handback, verified,
    rejected, approved, picked, manual_pin, edited) or an exact record_key. Use
    inspect_review_items to page the queue and read item and candidate cells.
    Read-only."""
    async with grafy() as (client, workspace_id):
        return dump(
            await client.reviews.list_decisions(
                workspace_id,
                project_id,
                node_id,
                status=status,
                record_key=record_key,
            )
        )


async def propose_review_decisions(
    project_id: UUID,
    node_id: str,
    proposals: Annotated[list[ReviewProposalItem], Field(min_length=1, max_length=50)],
    session_id: UUID | None = None,
) -> dict[str, Any]:
    """File 1 to 50 evidence-backed proposals for records of one review node.
    Each proposal carries a record_key and why you decided: evidence (summary,
    confidence 0..1, sources pointing at page regions, candidates, table rows or
    URLs) and the inspection context (your view session's panes) so the human can
    reproduce what you saw. Proposals stay status proposed until a person
    verifies them. Human decisions block new proposals until handed back.
    Use lon and lat together (both or neither) for a point; field_overrides names
    exact editable item column ids. The server validates coordinates, column types
    and override targets before storing any part of the batch.
    Pair a picked_candidate ID with picked_candidate_source (group or related).
    Pass based_on_hash from the queue's evidence_hashes for the item or selected
    related ID to reject changed evidence. Omit it to capture current evidence.
    With session_id, proposals without their own inspection_context use the
    session's current panes."""
    async with grafy() as (client, workspace_id):
        return dump(
            await client.reviews.propose(
                workspace_id,
                project_id,
                node_id,
                proposals,
                session_id=session_id,
            )
        )


async def handback_review_decision(
    project_id: UUID,
    node_id: str,
    record_key: str,
    note: Annotated[str, Field(min_length=1, max_length=4000)],
) -> dict[str, Any]:
    """Hand one record back with a note saying why you cannot decide it.
    The person sees that note in Review and can accept, correct, reject or
    send the record back to you. A later proposal is allowed on a handback;
    a human decision blocks proposals until the person hands it back."""
    async with grafy() as (client, workspace_id):
        return dump(
            await client.reviews.handback(
                workspace_id,
                project_id,
                node_id,
                record_key,
                note=note,
            )
        )


TOOLS: Final = (
    tool(inspect_review_items, READ, tags={"reviews"}),
    tool(list_review_decisions, READ, tags={"reviews"}),
    tool(propose_review_decisions, EDIT, tags={"reviews"}),
    tool(handback_review_decision, EDIT, tags={"reviews"}),
)
