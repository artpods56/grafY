from typing import Annotated, Protocol, runtime_checkable

from fastapi import Depends, Request

from grafy_api.features.artifacts.authoring import ArtifactAuthoringService
from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_api.features.artifacts.geo.patch_service import ArtifactGeoPatchService
from grafy_api.features.artifacts.geo.service import ArtifactGeoService
from grafy_api.features.artifacts.geo.tiles import ArtifactGeoTileService
from grafy_api.features.artifacts.images.service import ArtifactImageService
from grafy_api.features.artifacts.lineage.service import ArtifactLineageService
from grafy_api.features.artifacts.pdfs.service import ArtifactPdfService
from grafy_api.features.artifacts.regions.service import ArtifactRegionService
from grafy_api.features.artifacts.source.service import ArtifactSourceViewService
from grafy_api.features.artifacts.tables.patch_service import ArtifactTablePatchService
from grafy_api.features.artifacts.tables.service import ArtifactTableService
from grafy_api.features.artifacts.thumbnails.service import ArtifactThumbnailService
from grafy_api.shared.app_state import require_workbench


@runtime_checkable
class _Services(Protocol):
    artifact_content: ArtifactContentService
    artifact_authoring: ArtifactAuthoringService
    artifact_tables: ArtifactTableService
    artifact_table_patches: ArtifactTablePatchService
    artifact_geo: ArtifactGeoService
    artifact_geo_patches: ArtifactGeoPatchService
    artifact_lineage: ArtifactLineageService
    artifact_geo_tiles: ArtifactGeoTileService
    artifact_images: ArtifactImageService
    artifact_pdfs: ArtifactPdfService
    artifact_thumbnails: ArtifactThumbnailService
    artifact_source_views: ArtifactSourceViewService
    artifact_regions: ArtifactRegionService


def artifact_content_service(request: Request) -> ArtifactContentService:
    return require_workbench(request.app, _Services).artifact_content


def artifact_authoring_service(request: Request) -> ArtifactAuthoringService:
    return require_workbench(request.app, _Services).artifact_authoring


def artifact_table_service(request: Request) -> ArtifactTableService:
    return require_workbench(request.app, _Services).artifact_tables


def artifact_table_patch_service(request: Request) -> ArtifactTablePatchService:
    return require_workbench(request.app, _Services).artifact_table_patches


def artifact_geo_service(request: Request) -> ArtifactGeoService:
    return require_workbench(request.app, _Services).artifact_geo


def artifact_geo_patch_service(request: Request) -> ArtifactGeoPatchService:
    return require_workbench(request.app, _Services).artifact_geo_patches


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


def artifact_region_service(request: Request) -> ArtifactRegionService:
    return require_workbench(request.app, _Services).artifact_regions


ArtifactImageDependency = Annotated[
    ArtifactImageService, Depends(artifact_image_service)
]

ArtifactPdfDependency = Annotated[ArtifactPdfService, Depends(artifact_pdf_service)]

ArtifactSourceViewDependency = Annotated[
    ArtifactSourceViewService, Depends(artifact_source_view_service)
]

ArtifactRegionDependency = Annotated[
    ArtifactRegionService, Depends(artifact_region_service)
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
ArtifactTablePatchDependency = Annotated[
    ArtifactTablePatchService,
    Depends(artifact_table_patch_service),
]
ArtifactGeoDependency = Annotated[
    ArtifactGeoService,
    Depends(artifact_geo_service),
]
ArtifactGeoPatchDependency = Annotated[
    ArtifactGeoPatchService,
    Depends(artifact_geo_patch_service),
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
    "ArtifactGeoDependency",
    "ArtifactGeoPatchDependency",
    "ArtifactGeoTileDependency",
    "ArtifactImageDependency",
    "ArtifactLineageDependency",
    "ArtifactPdfDependency",
    "ArtifactRegionDependency",
    "ArtifactSourceViewDependency",
    "ArtifactTableDependency",
    "ArtifactTablePatchDependency",
    "ArtifactThumbnailDependency",
    "artifact_authoring_service",
    "artifact_content_service",
    "artifact_geo_patch_service",
    "artifact_geo_service",
    "artifact_geo_tile_service",
    "artifact_image_service",
    "artifact_lineage_service",
    "artifact_pdf_service",
    "artifact_region_service",
    "artifact_source_view_service",
    "artifact_table_patch_service",
    "artifact_table_service",
    "artifact_thumbnail_service",
]
