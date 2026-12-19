"""HTTP translations owned by the agents feature."""

from fastapi import FastAPI

from grafy_api.agents.conversations import AgentConversationForkRangeError
from grafy_api.agents.keys import (
    AgentKeyConfigurationError,
    AgentKeyDeclarationError,
    AgentKeyValueError,
)
from grafy_api.ports.agent_model import AgentModelConfigurationError
from grafy_api.agents.turns import (
    AgentTurnConflictError,
    AgentTurnRequestError,
    AgentTurnStoppingError,
)
from grafy_api.shared.http_errors import register_http_error_handler
from grafy_core.ports.agent_turns import AgentTurnBusyError


def _agent_conflict(detail: str, *, code: str, **extra: object) -> dict[str, object]:
    return {"code": code, "message": detail, **extra}


def _busy_detail(error: AgentTurnBusyError) -> dict[str, object]:
    return _agent_conflict(
        str(error),
        code="agent_conversation_busy",
        turn_id=(None if error.running_turn_id is None else str(error.running_turn_id)),
    )


def _conflict_detail(error: AgentTurnConflictError) -> dict[str, object]:
    return _agent_conflict(
        str(error),
        code="agent_turn_id_reused",
        turn_id=str(error.turn_id),
    )


def _request_detail(error: AgentTurnRequestError) -> dict[str, object]:
    return _agent_conflict(str(error), code="agent_turn_rejected")


def _fork_range_detail(
    error: AgentConversationForkRangeError,
) -> dict[str, object]:
    return _agent_conflict(str(error), code="agent_fork_sequence_unknown")


def register_agents_errors(app: FastAPI) -> None:
    register_http_error_handler(
        app,
        AgentTurnBusyError,
        status_code=409,
        detail=_busy_detail,
    )
    register_http_error_handler(
        app,
        AgentTurnConflictError,
        status_code=409,
        detail=_conflict_detail,
    )
    register_http_error_handler(
        app,
        AgentTurnRequestError,
        status_code=422,
        detail=_request_detail,
    )
    register_http_error_handler(
        app,
        AgentConversationForkRangeError,
        status_code=422,
        detail=_fork_range_detail,
    )
    register_http_error_handler(app, AgentModelConfigurationError, status_code=503)
    register_http_error_handler(app, AgentKeyConfigurationError, status_code=503)
    register_http_error_handler(app, AgentTurnStoppingError, status_code=503)
    register_http_error_handler(app, AgentKeyValueError, status_code=422)
    register_http_error_handler(app, AgentKeyDeclarationError, status_code=404)


__all__ = ["register_agents_errors"]
