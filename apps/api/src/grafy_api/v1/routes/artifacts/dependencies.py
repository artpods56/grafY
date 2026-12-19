from typing import Annotated, Protocol, runtime_checkable

from fastapi import Depends, Request

from grafy_api.shared.app_state import require_workbench
from grafy_api.artifacts.authoring import ArtifactAuthoringService
from grafy_api.artifacts.content import ArtifactContentService
from grafy_api.artifacts.images import ArtifactImageService
from grafy_api.artifacts.geo import ArtifactGeoService
from grafy_api.artifacts.geo_tiles import ArtifactGeoTileService
from grafy_api.artifacts.lineage import ArtifactLineageService
from grafy_api.artifacts.pdfs import ArtifactPdfService
from grafy_api.artifacts.source_views import ArtifactSourceViewService
from grafy_api.artifacts.tables import ArtifactTableService
from grafy_api.artifacts.thumbnails import ArtifactThumbnailService


@runtime_checkable
class _Services(Protocol):
    artifact_content: ArtifactContentService
    artifact_authoring: ArtifactAuthoringService
    artifact_tables: ArtifactTableService
    artifact_geo: ArtifactGeoService
    artifact_lineage: ArtifactLineageService
    artifact_geo_tiles: ArtifactGeoTileService
    artifact_images: ArtifactImageService
    artifact_pdfs: ArtifactPdfService
    artifact_thumbnails: ArtifactThumbnailService
    artifact_source_views: ArtifactSourceViewService


def artifact_content_service(request: Request) -> ArtifactContentService:
    return require_workbench(request.app, _Services).artifact_content


def artifact_authoring_service(request: Request) -> ArtifactAuthoringService:
    return require_workbench(request.app, _Services).artifact_authoring


def artifact_table_service(request: Request) -> ArtifactTableService:
    return require_workbench(request.app, _Services).artifact_tables


def artifact_geo_service(request: Request) -> ArtifactGeoService:
    return require_workbench(request.app, _Services).artifact_geo


def artifact_lineage_service(request: Request) -> ArtifactLineageService:
    return require_workbench(request.app, _Services).artifact_lineage


def artifact_geo_tile_service(request: Request) -> ArtifactGeoTileService:
    return require_workbench(request.app, _Services).artifact_geo_tiles


def artifact_image_service(request: Request) -> ArtifactImageService:
    return require_workbench(request.app, _Services).artifact_images


def artifact_pdf_service(request: Request) -> ArtifactPdfService:
    return require_workbench(request.app, _Services).artifact_pdfs


def artifact_thumbnail_service(request: Request) -> ArtifactThumbnailService:
    return require_workbench(request.app, _Services).artifact_thumbnails


def artifact_source_view_service(request: Request) -> ArtifactSourceViewService:
    return require_workbench(request.app, _Services).artifact_source_views


ArtifactImageDependency = Annotated[
    ArtifactImageService, Depends(artifact_image_service)
]

ArtifactPdfDependency = Annotated[ArtifactPdfService, Depends(artifact_pdf_service)]

ArtifactSourceViewDependency = Annotated[
    ArtifactSourceViewService, Depends(artifact_source_view_service)
]

ArtifactThumbnailDependency = Annotated[
    ArtifactThumbnailService, Depends(artifact_thumbnail_service)
]

ArtifactContentDependency = Annotated[
    ArtifactContentService,
    Depends(artifact_content_service),
]
ArtifactAuthoringDependency = Annotated[
    ArtifactAuthoringService, Depends(artifact_authoring_service)
]
ArtifactTableDependency = Annotated[
    ArtifactTableService,
    Depends(artifact_table_service),
]
ArtifactGeoDependency = Annotated[
    ArtifactGeoService,
    Depends(artifact_geo_service),
]
ArtifactGeoTileDependency = Annotated[
    ArtifactGeoTileService,
    Depends(artifact_geo_tile_service),
]
ArtifactLineageDependency = Annotated[
    ArtifactLineageService,
    Depends(artifact_lineage_service),
]

__all__ = [
    "ArtifactAuthoringDependency",
    "ArtifactContentDependency",
    "ArtifactImageDependency",
    "ArtifactLineageDependency",
    "ArtifactPdfDependency",
    "ArtifactSourceViewDependency",
    "ArtifactThumbnailDependency",
    "artifact_image_service",
    "artifact_thumbnail_service",
    "artifact_pdf_service",
    "artifact_source_view_service",
    "ArtifactGeoDependency",
    "ArtifactGeoTileDependency",
    "ArtifactTableDependency",
    "artifact_content_service",
    "artifact_authoring_service",
    "artifact_geo_service",
    "artifact_geo_tile_service",
    "artifact_lineage_service",
    "artifact_table_service",
]
