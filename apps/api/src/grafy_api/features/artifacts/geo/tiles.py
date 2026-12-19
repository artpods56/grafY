import asyncio
import json
from collections.abc import Mapping, Sequence
from hashlib import sha256
from io import BytesIO
from typing import Any, cast
from uuid import UUID

from grafy_core.artifact_collections import (
    JSON_COLLECTIONS_STORAGE_FORMAT,
    load_json_collections_page,
)
from grafy_core.artifacts import ArtifactObject
from grafy_core.egress import validated_public_destination
from grafy_core.node_context import UserFacingNodeError
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster_masks import (
    CompiledGeoMask,
    MaskRelation,
    RasterMaskCompiler,
)
from grafy_core.raster_transforms import (
    RasterTransform,
    RasterTransformStep,
    apply_raster_steps,
    is_virtual_raster_artifact,
    resolve_raster_steps,
)
from grafy_core.spatial_contracts import GeoFeatureCollectionPayload
from grafy_core.spatial_storage import load_feature_collection
from grafy_shared.config.tiler import TilerConfig
from PIL import Image

from grafy_api.features.artifacts.availability import ArtifactAvailability
from grafy_api.features.artifacts.errors import (
    ArtifactResponseTooLargeError,
    GeoRasterTileNotFoundError,
)
from grafy_api.features.artifacts.geo.contracts import (
    GeoExactFeatureResponse,
    GeoFeatureManifestMetadata,
    GeoMapLayerPayload,
    GeoRasterTileJsonResponse,
)
from grafy_api.features.artifacts.geo.raster_masks import (
    RasterMaskCache,
    apply_alpha_mask_to_image,
)
from grafy_api.features.artifacts.geo.service import (
    GEO_FEATURE_COLLECTION_ARTIFACT_TYPE,
    GEO_MAP_LAYER_ARTIFACT_TYPE,
    RASTER_SOURCE_TYPES,
    bounds_union,
    feature_count,
    load_geo_raster_info,
    load_mosaic_infos,
    resolve_exact_artifacts,
)
from grafy_api.features.artifacts.geo.tiff import (
    TIFF_ARTIFACT_TYPE,
    bounds_intersect_tile,
    fit_min_zoom,
    load_geo_tiff,
    require_raster_tiler,
    tiff_title,
)
from grafy_api.ports.tiler import ImageProxyError, TiffSource, TilerPort
from grafy_api.ports.wms import GeoTileRead, WmsPort
from grafy_api.shared.failures import (
    ArtifactContentUnavailableError,
    WorkbenchOperationError,
)

# The browser parses and draws a feature collection whole, so the map only
# takes one it can hold comfortably. Larger collections need tiles.
GEO_FEATURE_DRAW_MAX_BYTES = 16 * 1_024 * 1_024


def _in_xyz_grid(z: int, x: int, y: int) -> bool:
    return 0 <= z <= 24 and 0 <= x < (1 << z) and 0 <= y < (1 << z)


def _alpha_channel(image: Image.Image) -> Image.Image | None:
    if "A" in image.getbands():
        return image.getchannel("A").copy()
    if "transparency" in image.info:
        return image.convert("RGBA").getchannel("A").copy()
    return None


def _rgb_over_white(image: Image.Image) -> Image.Image:
    if "A" in image.getbands() or "transparency" in image.info:
        rgba = image.convert("RGBA")
        white = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        return Image.alpha_composite(white, rgba).convert("RGB")
    if image.mode == "RGB":
        return image.copy()
    return image.convert("RGB")


def _is_fully_transparent(image: Image.Image) -> bool:
    alpha = _alpha_channel(image)
    if alpha is None:
        return False
    return cast(tuple[int, int], alpha.getextrema())[1] == 0


def _render_virtual_tile_image(
    raw: bytes,
    *,
    steps: Sequence[RasterTransformStep],
    transforms: Mapping[tuple[str, int], RasterTransform[Any]],
    geo_mask: CompiledGeoMask | None,
    z: int,
    x: int,
    y: int,
    scale: float,
) -> bytes | None:
    try:
        with Image.open(BytesIO(raw)) as opened:
            alpha = _alpha_channel(opened)
            width, height = opened.size
            if steps:
                rgb = _rgb_over_white(opened)
                source = BytesIO()
                rgb.save(source, format="PNG")
                transformed = apply_raster_steps(
                    source.getvalue(),
                    steps,
                    transforms,
                    width=width,
                    height=height,
                    scale=scale,
                )
                with Image.open(BytesIO(transformed)) as transformed_image:
                    image = transformed_image.copy()
            else:
                image = opened.copy()
    except UserFacingNodeError:
        raise
    except (OSError, Image.DecompressionBombError) as exc:
        raise WorkbenchOperationError("Could not decode the raster tile") from exc

    if alpha is not None:
        image = image.convert("RGBA")
        image.putalpha(alpha)
    if geo_mask is not None:
        mask_alpha = geo_mask.rasterize_xyz_tile_alpha(z, x, y, size=width)
        if mask_alpha.size != (width, height):
            mask_alpha = mask_alpha.resize((width, height))
        image = apply_alpha_mask_to_image(image, mask_alpha, fill=geo_mask.fill)
    if _is_fully_transparent(image):
        return None
    output = BytesIO()
    try:
        image.save(output, format="PNG")
    except (OSError, ValueError) as exc:
        raise WorkbenchOperationError("Could not encode the raster tile") from exc
    return output.getvalue()


class ArtifactGeoTileService:
    def __init__(
        self,
        uow: UnitOfWorkPort,
        storage: FileStoragePort,
        *,
        availability: ArtifactAvailability,
        wms: WmsPort,
        tiler: TilerPort | None = None,
        tiler_config: TilerConfig | None = None,
        raster_transforms: Mapping[tuple[str, int], RasterTransform[Any]] | None = None,
        raster_mask_compiler: RasterMaskCompiler | None = None,
        mask_cache: RasterMaskCache | None = None,
    ) -> None:
        self._uow = uow
        self._storage = storage
        self._availability = availability
        self._wms = wms
        self._tiler = tiler
        self._tiler_config = tiler_config
        self._raster_transforms: Mapping[tuple[str, int], RasterTransform[Any]] = (
            dict(raster_transforms) if raster_transforms is not None else {}
        )
        self._mask_cache: RasterMaskCache | None = (
            mask_cache
            if mask_cache is not None
            else RasterMaskCache(uow, storage, raster_mask_compiler)
        )

    async def get(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> ArtifactObject | None:
        async with self._uow as uow:
            return await uow.artifacts.get(workspace_id, artifact_id)

    async def load_exact_feature(
        self,
        artifact: ArtifactObject,
        feature_index: int,
    ) -> GeoExactFeatureResponse | None:
        if (
            artifact.artifact_type != GEO_FEATURE_COLLECTION_ARTIFACT_TYPE
            or artifact.schema_version != 1
            or artifact.metadata.get("storage_format")
            != JSON_COLLECTIONS_STORAGE_FORMAT
        ):
            raise WorkbenchOperationError(
                f"Artifact {artifact.id} is not a projected "
                "geo.feature_collection@1 artifact"
            )
        count = feature_count(artifact)
        if feature_index >= count:
            return None
        try:
            page = await load_json_collections_page(
                artifact,
                self._storage,
                offset=feature_index,
                limit=1,
            )
            if len(page.collections) != 1 or page.collections[0].id != "features":
                raise ValueError(
                    "Geo feature collection manifest must contain one "
                    "'features' collection"
                )
            features = page.collections[0].items
            if len(features) != 1 or features[0].get("type") != "Feature":
                raise ValueError(
                    f"Feature collection artifact {artifact.id} has invalid feature "
                    f"at index {feature_index}"
                )
            return GeoExactFeatureResponse(
                source_artifact_id=artifact.id,
                feature_index=feature_index,
                feature=features[0],
            )
        except ArtifactContentUnavailableError:
            raise
        except Exception as exc:
            raise ArtifactContentUnavailableError(
                f"Could not load feature {feature_index} from artifact {artifact.id}"
            ) from exc

    async def load_feature_geojson(
        self,
        artifact: ArtifactObject,
        *,
        include_indices: bool = False,
    ) -> bytes:
        """The stored features of one collection, as the GeoJSON a map draws."""
        if (
            artifact.artifact_type != GEO_FEATURE_COLLECTION_ARTIFACT_TYPE
            or artifact.schema_version != 1
            or artifact.metadata.get("storage_format")
            != JSON_COLLECTIONS_STORAGE_FORMAT
        ):
            raise WorkbenchOperationError(
                f"Artifact {artifact.id} is not a geo.feature_collection@1 artifact"
            )
        # The stored byte size is the canonical GeoJSON's, so an oversized
        # collection is refused before a chunk is read.
        if (
            artifact.byte_size is not None
            and artifact.byte_size > GEO_FEATURE_DRAW_MAX_BYTES
        ):
            raise ArtifactResponseTooLargeError(
                artifact_id=artifact.id,
                byte_size=artifact.byte_size,
                max_byte_size=GEO_FEATURE_DRAW_MAX_BYTES,
            )
        try:
            loaded = await load_feature_collection(
                artifact,
                self._storage,
                feature_count=feature_count(artifact),
                metadata_type=GeoFeatureManifestMetadata,
                payload_type=GeoFeatureCollectionPayload,
            )
        except ArtifactContentUnavailableError:
            raise
        except Exception as exc:
            raise ArtifactContentUnavailableError(
                f"Could not load the features of artifact {artifact.id}"
            ) from exc
        if not include_indices:
            return loaded.content
        features: list[dict[str, object]] = []
        for idx, feature in enumerate(loaded.payload.features):
            raw_props = feature.get("properties")
            props: dict[str, object] = (
                dict(cast(dict[str, object], raw_props))
                if isinstance(raw_props, dict)
                else {}
            )
            props["__grafy_feature_index"] = idx
            features.append({**feature, "properties": props})
        return json.dumps(
            {"type": "FeatureCollection", "features": features},
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")

    async def load_raster_tilejson(
        self,
        artifact: ArtifactObject,
        *,
        workspace_id: UUID,
    ) -> GeoRasterTileJsonResponse:
        if artifact.schema_version != 1:
            raise WorkbenchOperationError(
                f"Artifact {artifact.id} is not a supported raster source"
            )
        tile_url = (
            f"/v1/workspaces/{artifact.workspace_id}/artifacts/{artifact.id}"
            "/geo/raster/{z}/{x}/{y}.png"
        )
        if artifact.artifact_type == TIFF_ARTIFACT_TYPE or is_virtual_raster_artifact(
            artifact
        ):
            tiler = require_raster_tiler(self._tiler, self._tiler_config)
            resolved = await load_geo_raster_info(
                artifact,
                workspace_id=workspace_id,
                uow=self._uow,
                tiler=tiler,
                mask_cache=self._mask_cache,
            )
            minzoom = fit_min_zoom(resolved.bounds)
            return GeoRasterTileJsonResponse(
                name=tiff_title(resolved.root),
                tiles=[tile_url],
                bounds=resolved.bounds,
                minzoom=minzoom,
                maxzoom=max(minzoom, resolved.info.max_zoom),
            )
        if artifact.artifact_type != GEO_MAP_LAYER_ARTIFACT_TYPE:
            raise WorkbenchOperationError(
                f"Artifact {artifact.id} is not a supported raster source"
            )
        layer = GeoMapLayerPayload.model_validate(artifact.inline_payload)
        if layer.source.kind == "feature_collection":
            raise WorkbenchOperationError(
                f"Map layer artifact {artifact.id} is not a raster layer"
            )
        if layer.source.kind == "raster_mosaic":
            tiler = require_raster_tiler(self._tiler, self._tiler_config)
            infos = await load_mosaic_infos(
                self._availability,
                layer.source.artifacts,
                tiler,
                context=f"Map layer artifact {artifact.id}",
                workspace_id=workspace_id,
            )
            bounds = bounds_union([info.bounds for info in infos])
            assert bounds is not None
            # The union can be wider than any one sheet, so fit it as a whole.
            natural_min_zoom = min(fit_min_zoom(bounds), *(i.min_zoom for i in infos))
            natural_max_zoom = max(info.max_zoom for info in infos)
            minzoom = max(layer.min_zoom, natural_min_zoom)
            return GeoRasterTileJsonResponse(
                name=layer.title,
                tiles=[tile_url],
                bounds=bounds,
                minzoom=minzoom,
                maxzoom=max(minzoom, min(layer.max_zoom, natural_max_zoom)),
            )
        if layer.source.kind == "raster_scan":
            source_artifact = (
                await resolve_exact_artifacts(
                    self._availability,
                    [layer.source.artifact],
                    expected_type=RASTER_SOURCE_TYPES,
                    context=f"Map layer artifact {artifact.id}",
                    workspace_id=workspace_id,
                )
            )[0]
            tiler = require_raster_tiler(self._tiler, self._tiler_config)
            resolved = await load_geo_raster_info(
                source_artifact,
                workspace_id=workspace_id,
                uow=self._uow,
                tiler=tiler,
                mask_cache=self._mask_cache,
            )
            minzoom = max(layer.min_zoom, fit_min_zoom(resolved.bounds))
            return GeoRasterTileJsonResponse(
                name=layer.title,
                tiles=[tile_url],
                bounds=resolved.bounds,
                minzoom=minzoom,
                maxzoom=max(minzoom, min(layer.max_zoom, resolved.info.max_zoom)),
            )
        _ = validated_public_destination(layer.source.url, service_name="WMS")
        return GeoRasterTileJsonResponse(
            name=layer.title,
            tiles=[tile_url],
            bounds=layer.source.bounds,
            minzoom=layer.min_zoom,
            maxzoom=layer.max_zoom,
            attribution=layer.source.attribution,
        )

    async def _render_virtual_geo_tile(
        self,
        artifact: ArtifactObject,
        *,
        workspace_id: UUID,
        z: int,
        x: int,
        y: int,
    ) -> GeoTileRead | None:
        if not _in_xyz_grid(z, x, y):
            return None
        tiler = require_raster_tiler(self._tiler, self._tiler_config)
        resolved = await load_geo_raster_info(
            artifact,
            workspace_id=workspace_id,
            uow=self._uow,
            tiler=tiler,
            mask_cache=self._mask_cache,
        )
        try:
            if resolved.steps:
                resolve_raster_steps(resolved.steps, self._raster_transforms)
        except UserFacingNodeError as exc:
            raise WorkbenchOperationError(str(exc)) from exc

        relation: MaskRelation | None = None
        geo_mask: CompiledGeoMask | None = None
        if resolved.page_masks:
            if self._mask_cache is None:
                raise WorkbenchOperationError("Spatial raster masking is unavailable")
            try:
                geo_mask = await self._mask_cache.geo_mask(
                    workspace_id=workspace_id,
                    masks=resolved.page_masks,
                )
                relation = geo_mask.classify_xyz_tile(z, x, y)
            except UserFacingNodeError as exc:
                raise WorkbenchOperationError(str(exc)) from exc
            if relation == "disjoint":
                return None

        tile = await _render_geo_tile(
            tiler,
            resolved.info.source,
            z=z,
            x=x,
            y=y,
        )
        if tile is None:
            return None
        if not resolved.steps and (not resolved.page_masks or relation == "inside"):
            return tile
        try:
            out_bytes = await asyncio.to_thread(
                _render_virtual_tile_image,
                tile.content,
                steps=resolved.steps,
                transforms=self._raster_transforms,
                geo_mask=geo_mask if relation == "intersects" else None,
                z=z,
                x=x,
                y=y,
                scale=1.0 / (1 << max(0, resolved.info.max_zoom - z)),
            )
        except UserFacingNodeError as exc:
            raise WorkbenchOperationError(str(exc)) from exc
        if out_bytes is None:
            return None
        return GeoTileRead(
            content=out_bytes,
            content_type="image/png",
            etag=f'"{sha256(out_bytes).hexdigest()}"',
        )

    async def load_raster_tile(
        self,
        artifact: ArtifactObject,
        *,
        workspace_id: UUID,
        z: int,
        x: int,
        y: int,
    ) -> GeoTileRead | None:
        """Render one XYZ tile from stored sources, on demand."""
        if artifact.schema_version != 1:
            raise WorkbenchOperationError(
                f"Artifact {artifact.id} is not a supported raster source"
            )
        try:
            if is_virtual_raster_artifact(artifact):
                return await self._render_virtual_geo_tile(
                    artifact,
                    workspace_id=workspace_id,
                    z=z,
                    x=x,
                    y=y,
                )
            if artifact.artifact_type == TIFF_ARTIFACT_TYPE:
                tiler = require_raster_tiler(self._tiler, self._tiler_config)
                info = await load_geo_tiff(artifact, tiler)
                return await _render_geo_tile(tiler, info.source, z=z, x=x, y=y)
            if artifact.artifact_type != GEO_MAP_LAYER_ARTIFACT_TYPE:
                raise WorkbenchOperationError(
                    f"Artifact {artifact.id} is not a supported raster source"
                )
            layer = GeoMapLayerPayload.model_validate(artifact.inline_payload)
            if z < layer.min_zoom or z > layer.max_zoom:
                raise GeoRasterTileNotFoundError("Raster tile not found")
            if layer.source.kind == "feature_collection":
                raise WorkbenchOperationError(
                    f"Map layer artifact {artifact.id} is not a raster layer"
                )
            if layer.source.kind == "raster_mosaic":
                if not _in_xyz_grid(z, x, y):
                    return None
                tiler = require_raster_tiler(self._tiler, self._tiler_config)
                infos = await load_mosaic_infos(
                    self._availability,
                    layer.source.artifacts,
                    tiler,
                    context=f"Map layer artifact {artifact.id}",
                    workspace_id=workspace_id,
                )
                overlapping = [
                    info.source
                    for info in infos
                    if bounds_intersect_tile(info.bounds, z=z, x=x, y=y)
                ]
                if not overlapping:
                    return None
                if len(overlapping) == 1:
                    return await _render_geo_tile(tiler, overlapping[0], z=z, x=x, y=y)
                return await _render_geo_mosaic_tile(tiler, overlapping, z=z, x=x, y=y)
            if layer.source.kind == "raster_scan":
                source_artifact = (
                    await resolve_exact_artifacts(
                        self._availability,
                        [layer.source.artifact],
                        expected_type=RASTER_SOURCE_TYPES,
                        context=f"Map layer artifact {artifact.id}",
                        workspace_id=workspace_id,
                    )
                )[0]
                if is_virtual_raster_artifact(source_artifact):
                    return await self._render_virtual_geo_tile(
                        source_artifact,
                        workspace_id=workspace_id,
                        z=z,
                        x=x,
                        y=y,
                    )
                tiler = require_raster_tiler(self._tiler, self._tiler_config)
                info = await load_geo_tiff(source_artifact, tiler)
                return await _render_geo_tile(tiler, info.source, z=z, x=x, y=y)
            if not _in_xyz_grid(z, x, y):
                raise GeoRasterTileNotFoundError("Raster tile not found")
            return await self._wms.fetch_tile(layer.source, z=z, x=x, y=y)
        except (ImageProxyError, WorkbenchOperationError):
            raise
        except UserFacingNodeError as exc:
            raise WorkbenchOperationError(str(exc)) from exc
        except Exception as exc:
            raise ArtifactContentUnavailableError(
                f"Could not load raster tile {z}/{x}/{y} for artifact {artifact.id}"
            ) from exc


async def _render_geo_tile(
    tiler: TilerPort, source: TiffSource, *, z: int, x: int, y: int
) -> GeoTileRead | None:
    if not _in_xyz_grid(z, x, y):
        return None
    try:
        tile = await tiler.geo_tile(source, z=z, x=x, y=y, extension="png")
    except ImageProxyError as exc:
        if exc.status == 404:
            return None
        raise
    return GeoTileRead(
        content=tile.body,
        content_type=tile.content_type,
        etag=f'"{sha256(tile.body).hexdigest()}"',
    )


async def _render_geo_mosaic_tile(
    tiler: TilerPort, sources: Sequence[TiffSource], *, z: int, x: int, y: int
) -> GeoTileRead | None:
    try:
        tile = await tiler.geo_mosaic_tile(sources, z=z, x=x, y=y, extension="png")
    except ImageProxyError as exc:
        if exc.status == 404:
            return None
        raise
    return GeoTileRead(
        content=tile.body,
        content_type=tile.content_type,
        etag=f'"{sha256(tile.body).hexdigest()}"',
    )


__all__ = [
    "ArtifactGeoTileService",
    "GEO_FEATURE_DRAW_MAX_BYTES",
]
