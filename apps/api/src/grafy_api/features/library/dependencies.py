from typing import Annotated, Protocol, runtime_checkable

from fastapi import Depends, Request

from grafy_api.features.library.folders import LibraryFoldersService
from grafy_api.features.library.service import LibraryService
from grafy_api.shared.app_state import require_workbench


@runtime_checkable
class _Services(Protocol):
    library: LibraryService
    library_folders: LibraryFoldersService


def library_service(request: Request) -> LibraryService:
    return require_workbench(request.app, _Services).library


def library_folders_service(request: Request) -> LibraryFoldersService:
    return require_workbench(request.app, _Services).library_folders


LibraryDependency = Annotated[LibraryService, Depends(library_service)]
LibraryFoldersDependency = Annotated[
    LibraryFoldersService,
    Depends(library_folders_service),
]


__all__ = [
    "LibraryDependency",
    "LibraryFoldersDependency",
    "library_folders_service",
    "library_service",
]
