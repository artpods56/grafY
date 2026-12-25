"""Work a review node's decision queue: read it, propose, hand back."""

from collections.abc import Sequence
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
) -> tuple[dict[int, dict[str, Any]], bool]:
    truncated = page.total_columns > len(page.columns)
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
    return rows, truncated


async def _query_row_map(
    client: GrafyClient,
    workspace_id: UUID,
    artifact_id: UUID,
    row_indices: Sequence[int],
) -> tuple[dict[int, dict[str, Any]], bool]:
    if not row_indices:
        return {}, False
    page = await client.artifacts.table_query(
        workspace_id,
        artifact_id,
        row_indices=row_indices,
        limit=len(row_indices),
        column_limit=_MAX_COLUMNS_PER_QUERY,
        max_cell_characters=_MAX_CELL_CHARACTERS,
    )
    return _page_row_map(page, row_indices)


async def inspect_review_items(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    record_key: str | None = None,
    status: ReviewStatusFilter | None = "pending",
    offset: Annotated[int, Field(ge=0)] = 0,
    limit: Annotated[int, Field(ge=1, le=25)] = 10,
) -> dict[str, Any]:
    """Read queue records with their item and candidate cells, without deciding them.

    Keys are selected in queue order. Undecided records and records whose evidence
    changed (``needs_review``) have status ``pending``; ``verified`` gathers the
    four gold statuses. An exact ``record_key`` ignores ``status`` and fails when
    the key is absent from both the live queue and saved decisions. ``offset`` and
    ``limit`` page those keys, and ``next_offset`` is null at the end.

    Each item returns its recorded ``decision`` (or null), ``evidence_hashes``,
    ``rows`` and ``candidates``. Rows are ``{row_index, cells}`` objects. Candidates
    add ``id``, ``source`` (``group`` or ``related``) and ``evidence_hash`` so their
    values can be passed directly to ``propose_review_decisions``. Group candidates
    use the item row aligned with ``group_candidate_ids``; related candidates use
    the candidate row aligned with ``related_candidate_keys``. Cells map exact
    column ids to their display value and truncation metadata.

    At most 20 rows and 20 candidates are returned per item, 100 of each per call,
    25 columns per query and 256 characters per cell. ``truncated`` on an item and
    on the response reports any row, candidate, column or cell cap that hid data.
    This tool is read-only: human gold decisions remain browser-only.
    """
    async with grafy() as (client, workspace_id):
        queue = await client.reviews.list_decisions(
            workspace_id, project_id, graph_id, node_id
        )
        records = {record.record_key: record for record in queue.decisions}
        keys = _queue_keys(queue)
        if record_key is not None:
            if record_key not in keys:
                raise ToolError(
                    f"Review record {record_key!r} does not exist in the queue or "
                    "saved decisions"
                )
            matching = [record_key]
        else:
            matching = [
                key
                for key in keys
                if _matches_status(_record_status(records.get(key)), status)
            ]

        total_matching = len(matching)
        selected_keys = matching[offset : offset + limit]
        next_offset = (
            offset + len(selected_keys)
            if offset + len(selected_keys) < total_matching
            else None
        )
        items: list[dict[str, Any]] = []
        rows_used = 0
        candidates_used = 0
        response_truncated = False

        for key in selected_keys:
            record = records.get(key)
            hashes = queue.evidence_hashes.get(key)
            all_row_indices = _item_row_indices(queue, key)
            row_budget = max(0, min(_MAX_ROWS_PER_ITEM, _MAX_ROWS_PER_CALL - rows_used))
            selected_row_indices = all_row_indices[:row_budget]
            item_truncated = len(selected_row_indices) < len(all_row_indices)

            row_map: dict[int, dict[str, Any]] = {}
            if selected_row_indices:
                if queue.items_artifact_id is None:
                    item_truncated = True
                else:
                    row_map, rows_truncated = await _query_row_map(
                        client,
                        workspace_id,
                        queue.items_artifact_id,
                        selected_row_indices,
                    )
                    item_truncated = item_truncated or rows_truncated
            rows_used += len(selected_row_indices)
            rows = [
                row_map[row_index]
                for row_index in selected_row_indices
                if row_index in row_map
            ]

            all_candidates = _candidate_refs(queue, key)
            candidate_budget = max(
                0,
                min(
                    _MAX_CANDIDATES_PER_ITEM,
                    _MAX_CANDIDATES_PER_CALL - candidates_used,
                ),
            )
            selected_candidates = all_candidates[:candidate_budget]
            if len(selected_candidates) < len(all_candidates):
                item_truncated = True
            candidates_used += len(selected_candidates)

            group_refs = [ref for ref in selected_candidates if ref[0] == "group"]
            related_refs = [ref for ref in selected_candidates if ref[0] == "related"]
            group_rows: dict[int, dict[str, Any]] = {}
            related_rows: dict[int, dict[str, Any]] = {}
            if group_refs:
                artifact_id = group_refs[0][4]
                if artifact_id is None:
                    item_truncated = True
                else:
                    group_rows, rows_truncated = await _query_row_map(
                        client,
                        workspace_id,
                        artifact_id,
                        [ref[1] for ref in group_refs],
                    )
                    item_truncated = item_truncated or rows_truncated
            if related_refs:
                artifact_id = related_refs[0][4]
                if artifact_id is None:
                    item_truncated = True
                else:
                    related_rows, rows_truncated = await _query_row_map(
                        client,
                        workspace_id,
                        artifact_id,
                        [ref[1] for ref in related_refs],
                    )
                    item_truncated = item_truncated or rows_truncated

            candidates: list[dict[str, Any]] = []
            for (
                source,
                row_index,
                candidate_id,
                evidence_hash,
                _,
            ) in selected_candidates:
                candidate_rows = group_rows if source == "group" else related_rows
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
                    "rows": rows,
                    "candidates": candidates,
                    "decision": dump(record) if record is not None else None,
                    "evidence_hashes": dump(hashes) if hashes is not None else None,
                    "truncated": item_truncated,
                }
            )
            response_truncated = response_truncated or item_truncated

        return {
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
    graph_id: str,
    node_id: str,
    status: ReviewStatusFilter | None = None,
    record_key: str | None = None,
) -> dict[str, Any]:
    """Read recorded decision rows and full-queue counts, not pending item cells.
    Narrow recorded rows with status (pending, proposed, handback, verified,
    rejected, approved, picked, manual_pin, edited) or an exact record_key. Use
    inspect_review_items to page the queue and read item and candidate cells.
    Read-only."""
    async with grafy() as (client, workspace_id):
        return dump(
            await client.reviews.list_decisions(
                workspace_id,
                project_id,
                graph_id,
                node_id,
                status=status,
                record_key=record_key,
            )
        )


async def propose_review_decisions(
    project_id: UUID,
    graph_id: str,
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
                graph_id,
                node_id,
                proposals,
                session_id=session_id,
            )
        )


async def handback_review_decision(
    project_id: UUID,
    graph_id: str,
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
                graph_id,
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
