# 0037. Unified RFC 9457 error contract and endpoint-declared audit

Accepted

HTTP error responses previously used three incompatible body shapes (`{detail, code, error_id}` for `GrafyCoreError`, `{detail: error[], code, error_id}` for validation failures, and bare `{detail}` for `HTTPException` and feature-registered handlers). Feature error mappings were split across `features/*/http_errors.py` and 78 direct `except ...: raise HTTPException(...)` blocks inside route handlers. Security-audit failure targets lived in a global `_WORKSPACE_FAILURE_ROUTES` dict keyed on `route.name`, and OIDC query-validation error handling lived inside the global `RequestValidationError` handler.

Every HTTP error response now returns `application/problem+json` (RFC 9457) with one flat shape:

- Standard fields: `type` (`urn:grafy:error:<code>`), `title`, `status`, `detail` (always a string), `instance` (`request.url.path` only — never the query string, which carries OIDC `code`/`state`/`return_path`), `code`, and `error_id` (UUID matching structlog).
- Domain-specific metadata (such as `turn_id`, `verification`, `can_save_unverified`, `rejection_code`, `node_id`, `field`, and redacted `errors`) sits flat alongside those fields. `RESERVED_PROBLEM_FIELDS` rejects extension keys that collide with any standard field.
- WebSocket protocol rejections stay on close codes after acceptance.

Domain and application exceptions inherit from `GrafyCoreError` and declare a class-level `FailureSpec` (`code`, `kind`, `public_message`, optional `title`), with optional `extensions` and `headers` properties (`WWW-Authenticate`, `Retry-After`). `FailureKind` covers 11 transport-neutral kinds mapping to HTTP 400, 401, 403, 404, 408, 409, 413, 422, 429, 503, and 500. Route handlers do not catch domain exceptions to raise `HTTPException`, and features do not define `http_errors.py` modules. The single exception kept at `bootstrap/errors.py` is `ImageProxyError`, because it forwards a dynamic upstream HTTP status (502/503) and `Retry-After` from the tiler adapter.

Global handlers live in `grafy_api/shared/http_errors.py` for `RequestValidationError`, `StarletteHTTPException` (covering framework 404/405 as well as route `HTTPException`s), and `GrafyCoreError`. Unexpected exceptions are caught inside `_request_logging_middleware` rather than Starlette's outermost `ServerErrorMiddleware`, so 500 responses preserve `CORSMiddleware` headers and `X-Request-ID` while leaking no internal details.

Security-audit failure metadata is declared directly on endpoints via `@audited(...)` in `grafy_api/shared/audit.py` and read from `request.scope["route"].endpoint`, not through a FastAPI dependency: FastAPI parses request bodies before running dependencies, so a dependency-based marker misses malformed JSON bodies. The failure-audit hook is injected from `bootstrap/errors.py` so `shared/http_errors.py` imports no feature code, and preserves `auth_failure_audited` suppression, fail-open writes, and `/v1/auth/` semantics. OIDC login/callback query validation runs inside `features/auth/router.py`, returning `problem_response(...)` directly so `clear_transaction_cookie` stays on the same response.

`tests/architecture/test_error_boundaries.py` enforces the absence of route-level `except ...: raise HTTPException(...)` translations, the absence of `features/*/http_errors.py`, and the exact set of declared `@audited` operations mounted on `app.routes`. `ProblemDetails` is exported in OpenAPI (`apps/web/openapi/grafy.json`) alongside regenerated web types and Python SDK bindings (ADR 0035).
