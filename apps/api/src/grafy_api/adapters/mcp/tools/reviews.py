"""Work a review node's decision queue: read it, propose, hand back."""

from typing import Annotated, Any, Final
from uuid import UUID

from grafy_client import (
    ReviewProposalItem,
    ReviewStatusFilter,
)
from pydantic import Field

from grafy_api.adapters.mcp.context import EDIT, READ, dump, grafy, tool


async def list_review_decisions(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    status: ReviewStatusFilter | None = None,
    record_key: str | None = None,
) -> dict[str, Any]:
    """Read one review node's decision queue: every record's status, your own
    proposals with their evidence, and the queue counts. Narrow with status
    (pending, proposed, handback, verified, rejected, approved, picked,
    manual_pin, edited) or an exact record_key. Read-only."""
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
    tool(list_review_decisions, READ, tags={"reviews"}),
    tool(propose_review_decisions, EDIT, tags={"reviews"}),
    tool(handback_review_decision, EDIT, tags={"reviews"}),
)
