from typing import Annotated, Protocol, runtime_checkable

from fastapi import Depends, Request

from grafy_api.features.uploads.contracts import UploadServiceConfig
from grafy_api.features.uploads.service import UploadService
from grafy_api.shared.app_state import require_workbench


@runtime_checkable
class _Services(Protocol):
    uploads: UploadService
    upload_config: UploadServiceConfig


def upload_service(request: Request) -> UploadService:
    return require_workbench(request.app, _Services).uploads


def upload_config(request: Request) -> UploadServiceConfig:
    return require_workbench(request.app, _Services).upload_config


UploadDependency = Annotated[
    UploadService,
    Depends(upload_service),
]

UploadConfigDependency = Annotated[
    UploadServiceConfig,
    Depends(upload_config),
]


__all__ = [
    "UploadConfigDependency",
    "UploadDependency",
    "upload_config",
    "upload_service",
]
