from collections import deque
from typing import Annotated
from uuid import UUID

from fastapi import Depends, Request
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability

from grafy_api.features.python_nodes.service import (
    PythonNodes,
    PythonStep,
    SubmittedEdit,
)
from grafy_api.shared.app_state import get_resources
from grafy_api.shared.auth_dependencies import (
    IdentityUnitOfWorkFactoryDependency,
    require_workspace_capability_dependency,
)

ViewAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.VIEW_PROJECT),
]
EditAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.EDIT_PROJECT),
]


async def python_nodes(
    request: Request,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
) -> PythonNodes:
    resources = get_resources(request.app)
    # Keep a bounded retry window for this API owner. Collaboration still
    # authenticates every replay against the persisted receipt.
    if not hasattr(request.app.state, "python_edits"):
        request.app.state.python_edits = deque[SubmittedEdit](maxlen=32)
    return PythonNodes(
        resources.collaboration,
        resources.plugin_registry,
        resources.project_room_hub,
        resources.runs,
        resources.auto_checkpointer,
        uow_factory,
        request.app.state.python_edits,
    )


PythonNodesDependency = Annotated[PythonNodes, Depends(python_nodes)]


async def python_step(
    project_id: UUID, node_id: str, service: PythonNodesDependency, access: ViewAccess
) -> PythonStep:
    return await service.load(access, project_id, node_id)


PythonStepDependency = Annotated[PythonStep, Depends(python_step)]
