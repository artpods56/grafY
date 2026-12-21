"""Enforce unified RFC 9457 error handling and endpoint audit declarations."""

import ast
from pathlib import Path

from grafy_api.main import app
from grafy_api.shared.audit import AuditTarget

_ROOT = Path(__file__).resolve().parents[2]
_FEATURES_DIR = _ROOT / "apps" / "api" / "src" / "grafy_api" / "features"
_HTTP_METHODS = frozenset({"get", "post", "put", "patch", "delete"})

_EXPECTED_AUDITED_OPERATIONS = frozenset(
    {
        "workspace.list",
        "workspace.create",
        "workspace.membership.list",
        "workspace.invitation.candidate.resolve",
        "workspace.invitation.create",
        "workspace.invitation.list",
        "workspace.invitation.cancel",
        "workspace.membership.role_change",
        "workspace.membership.remove",
        "credential.pat.list",
        "credential.pat.create",
        "credential.pat.revoke",
        "project.folder.list",
        "project.folder.create",
        "project.folder.rename",
        "project.folder.delete",
        "project.folder.assign",
        "project.archive",
        "project.restore",
        "project.star",
        "project.unstar",
        "project.open.record",
    }
)


def _is_http_route_handler(node: ast.FunctionDef | ast.AsyncFunctionDef) -> bool:
    for decorator in node.decorator_list:
        if not isinstance(decorator, ast.Call):
            continue
        func = decorator.func
        if isinstance(func, ast.Attribute) and func.attr in _HTTP_METHODS:
            return True
    return False


def _raises_http_exception(handler: ast.ExceptHandler) -> bool:
    for child in ast.walk(handler):
        if not isinstance(child, ast.Raise) or not isinstance(child.exc, ast.Call):
            continue
        func = child.exc.func
        if isinstance(func, ast.Name) and func.id == "HTTPException":
            return True
    return False


def test_http_routes_do_not_translate_exceptions_into_http_exception() -> None:
    """Domain and application errors flow to the global RFC 9457 handlers."""
    offenders: list[str] = []
    for path in sorted(_FEATURES_DIR.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            if not _is_http_route_handler(node):
                continue
            for child in ast.walk(node):
                if isinstance(child, ast.ExceptHandler) and _raises_http_exception(
                    child
                ):
                    rel = path.relative_to(_ROOT)
                    offenders.append(f"{rel}:{child.lineno} ({node.name})")

    assert offenders == []


def test_features_do_not_define_per_feature_http_error_modules() -> None:
    """Feature error specs live on exception classes, not in http_errors.py modules."""
    remaining = sorted(
        str(path.relative_to(_ROOT)) for path in _FEATURES_DIR.rglob("http_errors.py")
    )

    assert remaining == []


def test_expected_audited_operations_are_declared_on_mounted_routes() -> None:
    """Every workspace/project audit target stays declared on its mounted endpoint."""
    declared: set[str] = set()
    for route in app.routes:
        endpoint = getattr(route, "endpoint", None)
        target = getattr(endpoint, "__grafy_audit__", None)
        if isinstance(target, AuditTarget):
            declared.add(target.operation)

    assert declared == _EXPECTED_AUDITED_OPERATIONS
