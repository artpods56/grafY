import logging
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.identity import ActorContext
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from grafy_api.features.auth.contracts import OIDC_TRANSACTION_COOKIE, SESSION_COOKIE
from grafy_api.features.auth.dependencies import AuthService
from grafy_api.features.auth.dev_login import DEV_LOGIN_DEFAULT_USER
from grafy_api.features.auth.errors import OidcCallbackInternalError
from grafy_api.features.auth.http import (
    bounded_oidc_failure,
    is_browser_navigation,
    sign_in_unavailable_page,
)
from grafy_api.features.auth.schemas import SessionResponse
from grafy_api.ports.oidc import OidcProtocolError, OidcProviderUnavailableError
from grafy_api.shared.auth_dependencies import (
    IdentityUnitOfWorkFactoryDependency,
    auth_service,
    browser_actor,
)
from grafy_api.shared.failures import (
    HTTP_CAPACITY_SPEC,
    REQUEST_VALIDATION_SPEC,
    http_error_code,
    http_error_title,
    summarize_validation_errors,
)
from grafy_api.shared.http_errors import problem_response, redact_validation_errors

AuthServiceDependency = Annotated[AuthService, Depends(auth_service)]

router = APIRouter(prefix="/auth", tags=["auth"])
logger = logging.getLogger(__name__)


class _OidcLoginQuery(BaseModel):
    model_config = ConfigDict(extra="ignore")

    return_path: str = Field(default="/", max_length=2048)


class _OidcCallbackQuery(BaseModel):
    model_config = ConfigDict(extra="ignore")

    state: str | None = Field(default=None, max_length=512)
    code: str | None = Field(default=None, max_length=4096)
    error: str | None = Field(default=None, max_length=256)


def _parse_session_id(session_id: str) -> UUID:
    try:
        return UUID(session_id)
    except ValueError as exc:
        raise NotFoundError("Session", session_id) from exc


@router.get("/oidc/login", include_in_schema=True)
async def oidc_login(
    request: Request,
    auth: AuthServiceDependency,
) -> Response:
    try:
        query = _OidcLoginQuery.model_validate(dict(request.query_params))
    except ValidationError as exc:
        redacted_errors = redact_validation_errors(exc.errors())
        abuse_keys = auth.browser_abuse_keys(request)
        allowed = await auth.abuse.allow_login_start(
            abuse_keys.browser_key,
            abuse_keys.network_key,
        )
        await auth.audit_request_failure(
            request,
            operation="oidc.login.start",
            error_code="validation_failed" if allowed else "rate_limited",
        )
        if allowed:
            return problem_response(
                request,
                status_code=422,
                code=REQUEST_VALIDATION_SPEC.code,
                title=REQUEST_VALIDATION_SPEC.resolved_title,
                detail=summarize_validation_errors(
                    redacted_errors,
                    fallback=REQUEST_VALIDATION_SPEC.public_message,
                ),
                extensions={"errors": redacted_errors},
            )
        return problem_response(
            request,
            status_code=429,
            code=HTTP_CAPACITY_SPEC.code,
            title=HTTP_CAPACITY_SPEC.resolved_title,
            detail="Too many login attempts",
        )

    return_path = query.return_path
    if auth.dev_login_enabled:
        return await _dev_login(request, auth, return_path)
    abuse_keys = auth.browser_abuse_keys(request)
    if not await auth.abuse.allow_login_start(
        abuse_keys.browser_key,
        abuse_keys.network_key,
    ):
        await auth.audit_unauthenticated_failure(
            operation="oidc.login.start",
            error_code="rate_limited",
        )
        raise HTTPException(status_code=429, detail="Too many login attempts")
    replaced_transaction_id = await auth.replace_login_transaction(
        request.cookies.get(OIDC_TRANSACTION_COOKIE)
    )
    if replaced_transaction_id is not None:
        await auth.release_login(str(replaced_transaction_id))
    transaction_id = uuid4()
    if not await auth.abuse.reserve_login(
        abuse_keys.browser_key,
        transaction_id,
        abuse_keys.network_key,
    ):
        await auth.audit_unauthenticated_failure(
            operation="oidc.login.start",
            error_code="too_many_login_transactions",
        )
        raise HTTPException(status_code=429, detail="Too many login attempts")
    try:
        authorization_url, transaction_id = await auth.start_login(
            return_path=return_path,
            transaction_id=transaction_id,
        )
    except OidcProtocolError as error:
        await auth.release_login(str(transaction_id))
        await auth.audit_unauthenticated_failure(
            operation="oidc.login.start",
            error_code=error.code,
        )
        if isinstance(error, OidcProviderUnavailableError) and is_browser_navigation(
            request
        ):
            # An empty href reloads this address, return path included.
            return sign_in_unavailable_page(link_href="", link_label="Try again")
        raise bounded_oidc_failure(error) from error
    except Exception:
        await auth.release_login(str(transaction_id))
        raise
    response = RedirectResponse(authorization_url, status_code=307)
    auth.set_transaction_cookie(response, str(transaction_id))
    return response


async def _dev_login(
    request: Request,
    auth: AuthServiceDependency,
    return_path: str,
) -> Response:
    # `as` stays out of the route signature so a dev-only switch does not appear
    # in the published API contract.
    user_name = request.query_params.get("as", DEV_LOGIN_DEFAULT_USER)
    try:
        issued, safe_return_path = await auth.dev_login(
            user_name=user_name,
            return_path=return_path,
            current_session_cookie=request.cookies.get(SESSION_COOKIE),
        )
    except OidcProtocolError as error:
        await auth.audit_unauthenticated_failure(
            operation="dev.login",
            error_code=error.code,
        )
        raise HTTPException(status_code=400, detail="Dev login failed") from error
    response = RedirectResponse(safe_return_path, status_code=303)
    auth.set_session_cookies(response, issued)
    return response


@router.get("/oidc/callback", include_in_schema=True)
async def oidc_callback(
    request: Request,
    auth: AuthServiceDependency,
) -> Response:
    try:
        query = _OidcCallbackQuery.model_validate(dict(request.query_params))
    except ValidationError as exc:
        redacted_errors = redact_validation_errors(exc.errors())
        allowed = await auth.cleanup_malformed_callback(request)
        await auth.audit_request_failure(
            request,
            operation="oidc.login.callback",
            error_code="validation_failed" if allowed else "rate_limited",
        )
        if allowed:
            response = problem_response(
                request,
                status_code=422,
                code=REQUEST_VALIDATION_SPEC.code,
                title=REQUEST_VALIDATION_SPEC.resolved_title,
                detail=summarize_validation_errors(
                    redacted_errors,
                    fallback=REQUEST_VALIDATION_SPEC.public_message,
                ),
                extensions={"errors": redacted_errors},
            )
        else:
            response = problem_response(
                request,
                status_code=429,
                code=HTTP_CAPACITY_SPEC.code,
                title=HTTP_CAPACITY_SPEC.resolved_title,
                detail="Too many callback attempts",
            )
        auth.clear_transaction_cookie(response)
        return response

    abuse_keys = auth.browser_abuse_keys(request)
    transaction_id_value = request.cookies.get(OIDC_TRANSACTION_COOKIE)
    if not await auth.abuse.allow_callback(
        abuse_keys.browser_key,
        abuse_keys.network_key,
    ):
        await auth.audit_unauthenticated_failure(
            operation="oidc.login.callback",
            error_code="rate_limited",
        )
        return problem_response(
            request,
            status_code=429,
            code=HTTP_CAPACITY_SPEC.code,
            title=HTTP_CAPACITY_SPEC.resolved_title,
            detail="Too many callback attempts",
        )
    try:
        _, issued, return_path = await auth.callback(
            transaction_id_value=transaction_id_value,
            state=query.state,
            code=query.code,
            error=query.error,
            current_session_cookie=request.cookies.get(SESSION_COOKIE),
        )
    except OidcProtocolError as protocol_error:
        if protocol_error.transaction_consumed:
            await auth.release_login(transaction_id_value)
        await auth.audit_unauthenticated_failure(
            operation="oidc.login.callback",
            error_code=protocol_error.code,
        )
        if isinstance(
            protocol_error, OidcProviderUnavailableError
        ) and is_browser_navigation(request):
            # Reloading would replay a spent login, so start over from the app.
            response = sign_in_unavailable_page(
                link_href="/", link_label="Back to Grafy"
            )
        else:
            failure = bounded_oidc_failure(protocol_error)
            response = problem_response(
                request,
                status_code=failure.status_code,
                code=http_error_code(failure.status_code),
                title=http_error_title(failure.status_code),
                detail=str(failure.detail),
            )
        auth.clear_transaction_cookie(response)
        return response
    except OidcCallbackInternalError as internal_error:
        if internal_error.transaction_consumed:
            await auth.release_login(transaction_id_value)
        await auth.audit_unauthenticated_failure(
            operation="oidc.login.callback",
            error_code="internal_error",
        )
        response = problem_response(
            request,
            status_code=500,
            code="http.internal_error",
            title="Internal server error",
            detail="OIDC callback failed",
        )
        if internal_error.transaction_consumed:
            auth.clear_transaction_cookie(response)
        return response
    except Exception as exception:
        logger.warning(
            "oidc_callback_failed operation=oidc.login.callback error_class=%s",
            type(exception).__name__,
        )
        await auth.audit_unauthenticated_failure(
            operation="oidc.login.callback",
            error_code="internal_error",
        )
        return problem_response(
            request,
            status_code=500,
            code="http.internal_error",
            title="Internal server error",
            detail="OIDC callback failed",
        )
    await auth.release_login(transaction_id_value)
    response = RedirectResponse(return_path, status_code=303)
    auth.set_session_cookies(response, issued)
    auth.clear_transaction_cookie(response)
    return response


@router.get("/session", response_model=SessionResponse)
async def get_session(
    request: Request,
    _actor: Annotated[ActorContext, Depends(browser_actor)],
    auth: AuthServiceDependency,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
) -> SessionResponse:
    session = await auth.current_session(request)
    async with uow_factory() as uow:
        user = await uow.identity.get_user(session.user_id)
    if user is None:
        raise HTTPException(status_code=401, detail="Authentication required")
    return SessionResponse(
        id=session.id,
        user_id=session.user_id,
        email=user.email,
        display_name=user.display_name,
        created_at=session.created_at,
        last_used_at=session.last_used_at,
        expires_at=session.expires_at,
        revoked_at=session.revoked_at,
        current=True,
    )


@router.delete("/session", status_code=204)
async def delete_session(
    request: Request,
    _actor: Annotated[ActorContext, Depends(browser_actor)],
    auth: AuthServiceDependency,
) -> Response:
    await auth.logout(request)
    response = Response(status_code=204)
    auth.clear_session_cookies(response)
    return response


@router.get("/sessions", response_model=list[SessionResponse])
async def list_sessions(
    request: Request,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    auth: AuthServiceDependency,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
) -> list[SessionResponse]:
    sessions = await auth.list_sessions(actor=actor)
    current = await auth.current_session(request)
    async with uow_factory() as uow:
        user = await uow.identity.get_user(actor.user_id)
    if user is None:
        raise HTTPException(status_code=401, detail="Authentication required")
    return [
        SessionResponse(
            id=session.id,
            user_id=session.user_id,
            email=user.email,
            display_name=user.display_name,
            created_at=session.created_at,
            last_used_at=session.last_used_at,
            expires_at=session.expires_at,
            revoked_at=session.revoked_at,
            current=session.id == current.id,
        )
        for session in sessions
    ]


@router.delete("/sessions/{session_id}", status_code=204)
async def revoke_session(
    session_id: str,
    request: Request,
    actor: Annotated[ActorContext, Depends(browser_actor)],
    auth: AuthServiceDependency,
) -> Response:
    session = await auth.revoke_session(
        actor=actor,
        session_id=_parse_session_id(session_id),
    )
    response = Response(status_code=204)
    if session.id == (await auth.current_session(request)).id:
        auth.clear_session_cookies(response)
    return response
