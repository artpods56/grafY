from fastapi import APIRouter

from grafy_api.features.python_nodes.contracts import (
    PythonAddInputRequest,
    PythonApplyRequest,
    PythonPreviewRequest,
    PythonPreview,
    PythonRenamePortRequest,
)
from grafy_api.features.python_nodes.dependencies import (
    EditAccess,
    PythonNodesDependency,
    PythonStepDependency,
)
from grafy_api.features.python_nodes.schemas import (
    PythonAddInputResponse,
    PythonApplyResponse,
    PythonRenamePortResponse,
)

router = APIRouter(
    prefix="/workspaces/{workspace_id}/projects/{project_id}/nodes/{node_id}/python",
    tags=["python nodes"],
)


@router.post("/preview")
async def preview_python_code(
    request: PythonPreviewRequest,
    service: PythonNodesDependency,
    step: PythonStepDependency,
) -> PythonPreview:
    return await service.preview(step, request)


@router.post("/apply")
async def apply_python_code(
    request: PythonApplyRequest,
    service: PythonNodesDependency,
    access: EditAccess,
    step: PythonStepDependency,
) -> PythonApplyResponse:
    result = await service.apply(access, step, request)
    return PythonApplyResponse.model_validate(result)


@router.post("/add-input")
async def add_python_input(
    request: PythonAddInputRequest,
    service: PythonNodesDependency,
    access: EditAccess,
    step: PythonStepDependency,
) -> PythonAddInputResponse:
    result = await service.add_input(access, step, request)
    return PythonAddInputResponse.model_validate(result)


@router.post("/rename-port")
async def rename_python_port(
    request: PythonRenamePortRequest,
    service: PythonNodesDependency,
    access: EditAccess,
    step: PythonStepDependency,
) -> PythonRenamePortResponse:
    result = await service.rename(access, step, request)
    return PythonRenamePortResponse.from_edit(result)
