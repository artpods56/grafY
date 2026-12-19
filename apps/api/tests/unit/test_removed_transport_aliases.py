"""Old import paths are gone: nothing re-binds names for a former owner."""

import importlib.util

import pytest
from grafy_api.features.auth import schemas as auth_models


@pytest.mark.parametrize(
    "module",
    [
        "grafy_api.v1",
        "grafy_api.services",
        "grafy_api.runs",
        "grafy_api.agents",
        "grafy_api.mcp",
        "grafy_api.v1.routes.saved_graphs",
        "grafy_api.v1.routes.executions",
        "grafy_api.v1.routes.modules",
        "grafy_api.graph_contracts",
        "grafy_api.execution",
    ],
)
def test_retired_modules_are_removed(module: str) -> None:
    try:
        spec = importlib.util.find_spec(module)
    except ModuleNotFoundError as exc:
        # A missing parent makes the entire retired namespace unavailable.
        assert exc.name and module.startswith(exc.name + ".")
    else:
        assert spec is None


@pytest.mark.parametrize(
    "name",
    [
        "WorkspaceResponse",
        "WorkspaceMemberResponse",
        "PersonalAccessTokenResponse",
        "PersonalAccessTokenScope",
        "UserResponse",
    ],
)
def test_auth_models_do_not_re_export_workspace_owners(name: str) -> None:
    assert not hasattr(auth_models, name)
