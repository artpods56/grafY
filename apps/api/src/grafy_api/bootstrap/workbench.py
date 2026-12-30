"""Composition root for workbench-facing application components."""

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from grafy_core.artifacts.documents import FILE_ARTIFACTS
from grafy_core.providers.egress import EgressPolicy, default_egress_policy
from grafy_core.contracts.code_execution import (
    CodeExecutionEnvironmentSpec,
    CodeExecutionPolicy,
)
from grafy_core.contracts.files import BUILTIN_FILE_FORMATS, build_extension_table
from grafy_core.kernel.registry_ports import RegistryPortResolver
from grafy_core.nodes.context import NodePreviewReporter, NodeProgressReporter
from grafy_core.plugins import PluginRegistry, PluginRuntimeContext
from grafy_core.ports.library import LibraryUnitOfWorkPort
from grafy_core.ports.node_secrets import (
    NodeSecretResolverPort,
    UnavailableNodeSecretResolver,
)
from grafy_core.ports.storage import FileStoragePort, PresigningStorage
from grafy_core.providers.cache import ProviderCache
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.execution import NodeRuntime
from grafy_core.runtime.materialization import InputMaterializer
from grafy_core.runtime.persistence import OutputPersister
from grafy_core.runtime.port_check import check_port_declarations
from grafy_shared.config import CodeExecutionConfig, ExecutionConfig
from grafy_shared.config.provider_cache import DEFAULT_TTL_SECONDS
from grafy_shared.config.tiler import TilerConfig
from grafy_storage import LocalFileObjectStore

from grafy_api.adapters.tiler import HttpTiler
from grafy_api.adapters.wms import WmsTileClient
from grafy_api.features.artifacts.authoring import ArtifactAuthoringService
from grafy_api.features.artifacts.availability import ArtifactAvailability
from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_api.features.artifacts.geo.patch_service import ArtifactGeoPatchService
from grafy_api.features.artifacts.geo.raster_masks import RasterMaskCache
from grafy_api.features.artifacts.geo.service import ArtifactGeoService
from grafy_api.features.artifacts.geo.tiles import ArtifactGeoTileService
from grafy_api.features.artifacts.images.service import ArtifactImageService
from grafy_api.features.artifacts.lineage.service import ArtifactLineageService
from grafy_api.features.artifacts.mutations import ArtifactMutations
from grafy_api.features.artifacts.pdfs.service import ArtifactPdfService
from grafy_api.features.artifacts.regions.service import ArtifactRegionService
from grafy_api.features.artifacts.source.service import ArtifactSourceViewService
from grafy_api.features.artifacts.tables.patch_service import ArtifactTablePatchService
from grafy_api.features.artifacts.tables.service import ArtifactTableService
from grafy_api.features.artifacts.thumbnails.service import ArtifactThumbnailService
from grafy_api.features.library.folders import LibraryFoldersService
from grafy_api.features.library.service import LibraryService
from grafy_api.features.renders.service import HeadlessRenderService
from grafy_api.features.reviews.service import ReviewService
from grafy_api.features.reviews.table_page import ReviewTablePages
from grafy_api.features.runs.node_runner import NodeComputationRunnerFactory
from grafy_api.features.uploads.contracts import UploadServiceConfig
from grafy_api.features.uploads.service import UploadService

_WORKBENCH_BUCKET = "workbench-artifacts"


@dataclass(frozen=True, slots=True)
class WorkbenchComponents:
    plugin_registry: PluginRegistry
    upload_config: UploadServiceConfig
    uploads: UploadService
    runner_factory: NodeComputationRunnerFactory
    artifact_content: ArtifactContentService
    artifact_authoring: ArtifactAuthoringService
    artifact_images: ArtifactImageService
    artifact_pdfs: ArtifactPdfService
    artifact_thumbnails: ArtifactThumbnailService
    artifact_source_views: ArtifactSourceViewService
    artifact_regions: ArtifactRegionService
    artifact_tables: ArtifactTableService
    artifact_geo: ArtifactGeoService
    artifact_geo_patches: ArtifactGeoPatchService
    artifact_table_patches: ArtifactTablePatchService
    artifact_geo_tiles: ArtifactGeoTileService
    artifact_lineage: ArtifactLineageService
    wms: WmsTileClient
    library: LibraryService
    library_folders: LibraryFoldersService
    renders: HeadlessRenderService
    reviews: ReviewService


@dataclass(frozen=True, slots=True)
class ComputationLimits:
    """How much concurrent work one workbench instance is allowed to admit.

    The deployment supplies this from ExecutionConfig; the
    literal defaults keep a standalone composition independent of the operator
    environment instead of silently reading GRAFY_* variables.
    """

    map_max_concurrency: int = 4
    map_item_memo: bool = True

    @classmethod
    def from_config(cls, execution: ExecutionConfig) -> "ComputationLimits":
        return cls(
            map_max_concurrency=execution.map_max_concurrency,
            map_item_memo=execution.map_item_memo,
        )


def code_execution_policy(config: CodeExecutionConfig) -> CodeExecutionPolicy:
    return CodeExecutionPolicy(
        enabled=config.code_execution_enabled,
        docker_binary=config.code_execution_docker_binary,
        staging_dir=config.code_execution_staging_dir,
        staging_host_dir=config.code_execution_staging_host_dir,
        environments={
            name: CodeExecutionEnvironmentSpec(**spec.model_dump())
            for name, spec in config.code_execution_environments.items()
        },
    )


def build_workbench_components(
    *,
    plugin_registry: PluginRegistry | None = None,
    workspace: Path,
    limits: ComputationLimits | None = None,
    code_execution: CodeExecutionPolicy | None = None,
    unit_of_work: LibraryUnitOfWorkPort,
    storage: FileStoragePort | None = None,
    storage_backend: str = "local",
    tiler_config: TilerConfig | None = None,
    bucket: str = _WORKBENCH_BUCKET,
    upload_config: UploadServiceConfig | None = None,
    node_secrets: NodeSecretResolverPort | None = None,
    egress_policy: EgressPolicy | None = None,
    progress_reporter_factory: Callable[[], NodeProgressReporter] | None = None,
    preview_reporter_factory: Callable[[], NodePreviewReporter] | None = None,
    provider_cache: ProviderCache | None = None,
    provider_cache_ttl_seconds: int = DEFAULT_TTL_SECONDS,
) -> WorkbenchComponents:
    if plugin_registry is None:
        from grafy_api.bootstrap.families import build_application_registry

        plugin_registry = build_application_registry()
    resolved_limits = limits or ComputationLimits()
    resolved_workspace = workspace.expanduser().resolve()
    uow = unit_of_work
    resolved_storage = storage or LocalFileObjectStore(resolved_workspace / "objects")
    # A workbench dials what node configuration names, so the deployment policy
    # is composed here rather than read where the request is made. `None` takes
    # the policy named by `GRAFY_EGRESS_TRUSTED_DESTINATIONS`.
    resolved_egress_policy = (
        default_egress_policy() if egress_policy is None else egress_policy
    )
    artifact_types = {
        (spec.key.id, spec.key.schema_version): spec
        for spec in (*BUILTIN_FILE_FORMATS, *plugin_registry.artifact_types)
    }
    extension_claims = build_extension_table(
        (spec.key, spec.extensions) for spec in artifact_types.values()
    )
    # The static registry owns every extension, independent of release tables.
    resolved_upload_config = upload_config or UploadServiceConfig()
    uploads = UploadService.from_config(
        resolved_upload_config,
        mutations=ArtifactMutations(),
        stale_temp_cleanup=resolved_storage
        if isinstance(resolved_storage, LocalFileObjectStore)
        else None,
        storage=resolved_storage,
        unit_of_work_factory=lambda: uow,
        presigning=(
            resolved_storage
            if isinstance(resolved_storage, PresigningStorage)
            else None
        ),
        artifact_types=artifact_types,
        extension_claims=extension_claims,
        bucket=bucket,
        storage_backend=storage_backend,
    )
    resolved_node_secrets = node_secrets or UnavailableNodeSecretResolver()
    values = ArtifactValues(
        (*FILE_ARTIFACTS, *plugin_registry.artifacts),
        uow=uow,
        storage=resolved_storage,
        bucket=bucket,
        storage_backend=storage_backend,
    )
    check_port_declarations(plugin_registry.nodes, values)
    resolved_tiler_config = (
        tiler_config if tiler_config is not None else TilerConfig.model_construct()
    )
    tiler = HttpTiler(resolved_tiler_config)
    raster_mask_cache = RasterMaskCache(
        uow,
        resolved_storage,
        plugin_registry.raster_mask_compiler,
    )
    artifact_images = ArtifactImageService(
        uow,
        resolved_tiler_config,
        tiler,
        raster_transforms=plugin_registry.raster_transforms,
        storage=resolved_storage,
        raster_mask_compiler=plugin_registry.raster_mask_compiler,
        mask_cache=raster_mask_cache,
    )
    plugin_context = PluginRuntimeContext(
        code_execution=code_execution,
        workspace=resolved_workspace,
        storage=resolved_storage,
        uow=uow,
        bucket=bucket,
        storage_backend=storage_backend,
        artifact_types=tuple(artifact_types.values()),
        node_secrets=resolved_node_secrets,
        values=values,
        open_tiff_page=artifact_images.open_run_tiff_page,
        provider_cache=provider_cache,
        provider_cache_ttl_seconds=provider_cache_ttl_seconds,
    )

    availability = ArtifactAvailability(uow)
    wms = WmsTileClient(egress_policy=resolved_egress_policy)
    artifact_content = ArtifactContentService(
        uow,
        resolved_storage,
        artifact_types=artifact_types,
    )
    artifact_tables = ArtifactTableService(uow, resolved_storage)
    artifact_geo = ArtifactGeoService(
        uow,
        resolved_storage,
        availability=availability,
        tiler=tiler,
        tiler_config=resolved_tiler_config,
        raster_mask_compiler=plugin_registry.raster_mask_compiler,
        mask_cache=raster_mask_cache,
    )
    artifact_geo_tiles = ArtifactGeoTileService(
        uow,
        resolved_storage,
        availability=availability,
        wms=wms,
        tiler=tiler,
        tiler_config=resolved_tiler_config,
        raster_transforms=plugin_registry.raster_transforms,
        raster_mask_compiler=plugin_registry.raster_mask_compiler,
        mask_cache=raster_mask_cache,
    )
    artifact_lineage = ArtifactLineageService(uow, resolved_storage)
    artifact_source_views = ArtifactSourceViewService(
        uow, resolved_storage, artifact_images
    )
    artifact_thumbnails = ArtifactThumbnailService(
        uow, resolved_storage, artifact_images
    )
    library = LibraryService(
        uow,
        artifact_content,
        artifact_removal=ArtifactMutations(),
        artifact_types=artifact_types,
        storage=resolved_storage,
        ports=RegistryPortResolver(plugin_registry),
    )
    library_folders = LibraryFoldersService(uow)
    runtime = NodeRuntime(
        materializer=InputMaterializer(values),
        persister=OutputPersister(values),
    )
    runners = NodeComputationRunnerFactory(
        registry=plugin_registry,
        runtime=runtime,
        node_secrets=resolved_node_secrets,
        plugin_context=plugin_context,
        values=values,
        max_map_concurrency=resolved_limits.map_max_concurrency,
        map_item_memo=resolved_limits.map_item_memo,
        progress_reporter_factory=progress_reporter_factory,
        preview_reporter_factory=preview_reporter_factory,
    )
    artifact_authoring = ArtifactAuthoringService(
        uow,
        resolved_storage,
        artifact_types,
        values,
        open_page=artifact_images.open_run_tiff_page,
        bucket=bucket,
        storage_backend=storage_backend,
    )
    artifact_regions = ArtifactRegionService(
        uow, source_views=artifact_source_views, authoring=artifact_authoring
    )
    artifact_geo_patches = ArtifactGeoPatchService(
        uow, resolved_storage, artifact_authoring
    )
    artifact_table_patches = ArtifactTablePatchService(
        uow, resolved_storage, artifact_authoring
    )
    return WorkbenchComponents(
        plugin_registry=plugin_registry,
        upload_config=resolved_upload_config,
        uploads=uploads,
        runner_factory=runners,
        artifact_content=artifact_content,
        artifact_authoring=artifact_authoring,
        artifact_images=artifact_images,
        artifact_pdfs=ArtifactPdfService(uow, resolved_storage),
        artifact_thumbnails=artifact_thumbnails,
        artifact_source_views=artifact_source_views,
        artifact_regions=artifact_regions,
        artifact_tables=artifact_tables,
        artifact_geo=artifact_geo,
        artifact_geo_patches=artifact_geo_patches,
        artifact_table_patches=artifact_table_patches,
        artifact_geo_tiles=artifact_geo_tiles,
        artifact_lineage=artifact_lineage,
        wms=wms,
        library=library,
        library_folders=library_folders,
        renders=HeadlessRenderService(
            reviews=ReviewTablePages(artifact_tables, resolved_storage),
            content=artifact_content,
            tables=artifact_tables,
            geo=artifact_geo,
            geo_tiles=artifact_geo_tiles,
            source_views=artifact_source_views,
            thumbnails=artifact_thumbnails,
            artifact_regions=artifact_regions,
        ),
        reviews=ReviewService(
            storage=resolved_storage,
            authoring=artifact_authoring,
            tables=artifact_tables,
        ),
    )


__all__ = [
    "ComputationLimits",
    "WorkbenchComponents",
    "build_workbench_components",
    "code_execution_policy",
]
