import logging

from grafy_core.application.collaboration import CollaborationService
from grafy_core.domain.collaboration import (
    CommandReceiptOutcome,
    commands_as_applied,
)
from grafy_core.domain.errors import (
    CapabilityDeniedError,
    CollaborationCommandRejectedError,
    CollaborationHeadConflictError,
    CollaborationIdempotencyMismatchError,
    MissingProjectHeadError,
    NotFoundError,
)
from grafy_core.domain.identity import (
    ActorContext,
)
from opentelemetry.trace import get_current_span

from grafy_api.features.runs.contracts import RunAccess
from grafy_api.realtime.checkpointing import ProjectAutoCheckpointer
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.protocol import (
    ProjectCommandReceiptMessage,
    ProjectCommandRejectedMessage,
    ProjectCommandSubmitMessage,
    command_receipt_outcome,
)
from grafy_api.realtime.publish import broadcast_committed_batch
from grafy_api.realtime.sessions import ProjectRoomSession

logger = logging.getLogger(__name__)

REJECTION_DETAIL_MAX_LENGTH = 500


async def handle_command_submit(
    *,
    session: ProjectRoomSession,
    actor: ActorContext,
    collaboration: CollaborationService,
    runs: RunAccess,
    hub: ProjectRoomHub,
    message: ProjectCommandSubmitMessage,
    auto_checkpointer: ProjectAutoCheckpointer,
) -> None:
    try:
        head, receipt = await collaboration.submit_commands(
            actor=actor,
            workspace_id=session.workspace_id,
            project_id=session.project_id,
            command_id=message.command_id,
            observed_sequence=message.observed_sequence,
            observed_room_epoch=message.room_epoch,
            commands=message.commands,
        )
    except CapabilityDeniedError as exc:
        await _reject_command(session, hub, message, "forbidden", str(exc))
        return
    except NotFoundError as exc:
        await _reject_command(session, hub, message, "not_found", str(exc))
        return
    except MissingProjectHeadError as exc:
        await _reject_command(session, hub, message, "missing_head", str(exc))
        return
    except CollaborationCommandRejectedError as exc:
        await _reject_command(
            session,
            hub,
            message,
            exc.error_code,
            str(exc),
        )
        return
    except CollaborationHeadConflictError as exc:
        get_current_span().set_attribute("grafy.command_outcome", "head_conflict")
        await hub.deliver_private(
            session,
            ProjectCommandRejectedMessage(
                command_id=message.command_id,
                error_code="head_conflict",
                detail=bounded_detail(str(exc)),
                current_room_epoch=exc.room_epoch,
                current_sequence=exc.actual_sequence,
            ),
        )
        return
    except CollaborationIdempotencyMismatchError as exc:
        await _reject_command(session, hub, message, "idempotency_mismatch", str(exc))
        return

    deduplicated = receipt.outcome is CommandReceiptOutcome.IDEMPOTENT_REPLAY
    outcome = command_receipt_outcome(deduplicated=deduplicated)
    get_current_span().set_attribute("grafy.command_outcome", outcome)
    receipt_message = ProjectCommandReceiptMessage(
        command_id=message.command_id,
        outcome=outcome,
        accepted_room_epoch=receipt.room_epoch,
        accepted_sequence=receipt.accepted_sequence,
        current_room_epoch=head.room_epoch,
        current_sequence=head.collaboration_sequence,
        deduplicated=deduplicated,
        requires_head_rehydration=receipt.room_epoch != head.room_epoch,
    )
    if deduplicated:
        # Design: a receipt answers an idempotent retry and is never rebroadcast, and
        # a replay moved no document, so it owes no instance publish either.
        await hub.deliver_private(session, receipt_message)
        return

    auto_checkpointer.note_head_advanced(head)
    await broadcast_committed_batch(
        hub,
        workspace_id=session.workspace_id,
        project_id=session.project_id,
        commands=commands_as_applied(message.commands, head.document),
        receipt=receipt,
        presentation=session.actor_presentation,
        project_room_session_id=session.project_room_session_id,
        private_receipt=receipt_message,
    )
    await _document_moved(runs, session)


async def _document_moved(runs: RunAccess, session: ProjectRoomSession) -> None:
    """Re-derive instance state after an accepted batch, and say what changed.

    An edit moves fingerprints, not computations: what is in flight keeps running and
    stores its result under the fingerprint it started with, while the instances it fed
    read as stale from here. A derivation this build cannot make — the batch named an
    operator it does not register — is logged and left to the next Run: the batch was
    accepted, was fanned out, and stays accepted.
    """

    try:
        await runs.project_changed(
            workspace_id=session.workspace_id,
            project_id=session.project_id,
            wait=False,
        )
    except Exception:
        logger.exception(
            "project_room_instance_publish_failed workspace_id=%s project_id=%s",
            session.workspace_id,
            session.project_id,
        )


async def _reject_command(
    session: ProjectRoomSession,
    hub: ProjectRoomHub,
    message: ProjectCommandSubmitMessage,
    error_code: str,
    detail: str,
) -> None:
    """Route a command rejection through the hub's single outbound sender.

    After activation the hub queue is the sole outbound interface; direct
    ``websocket.send_json`` writes are reserved for the pre-activation ``room.ready``
    handshake. Routing rejections through ``deliver_private`` preserves FIFO ordering,
    queue backpressure, and slow-consumer handling.
    """

    get_current_span().set_attribute("grafy.command_outcome", error_code)
    await hub.deliver_private(
        session,
        ProjectCommandRejectedMessage(
            command_id=message.command_id,
            error_code=error_code[:64],
            detail=bounded_detail(detail),
        ),
    )


def bounded_detail(detail: str) -> str:
    """A rejection detail the protocol model will accept."""

    return detail[:REJECTION_DETAIL_MAX_LENGTH] or "rejected"
