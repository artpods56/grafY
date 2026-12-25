"""Geo descriptor, raster, selection, and candidate resolution."""

from typing import Literal

from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.graph_documents import (
    GraphPresentationView,
    GraphPresentationViewPane,
)
from grafy_core.domain.identity import WorkspaceAccess
from grafy_core.spatial.contracts import GeoBounds, GeoMapDocument

from grafy_api.features.artifacts.geo.contracts import (
    GeoJsonRenderSourceResponse,
    GeoRenderResponse,
)
from grafy_api.features.artifacts.source.contracts import SourceView
from grafy_api.features.view_sessions.contracts import (
    ViewInspection,
    ViewSessionMapViewport,
    ViewSessionPane,
)

from grafy_api.features.renders.contracts import (
    ArtifactGeoService,
    ArtifactGeoTileService,
    ArtifactSourceViewService,
)
from grafy_api.features.renders.draw import geo as draw
from grafy_api.features.renders.draw.camera import MapViewportSpec, planar_bounds
from grafy_api.features.renders.draw.panes import FallbackPaneSpec, PaneBody
from grafy_api.features.renders.models import MAX_GEO_FEATURES_DRAWN
from grafy_api.features.renders.resolution import wms
from grafy_api.features.renders.resolution.common import get_session_pane
from grafy_api.features.renders.resolution.geojson import parse_geojson_features


def fit_bounds(
    artifact: ArtifactObject, descriptor: GeoRenderResponse
) -> GeoBounds | None:
    """The bounds a map without a viewport is framed on.

    A map document's own bounds win. Otherwise the map frames its visible
    features and stored rasters: a WMS service often covers the whole world, and
    fitting that would shrink the content to a dot.
    """
    if artifact.artifact_type == "geo.map_document":
        document = GeoMapDocument.model_validate(artifact.inline_payload)
        if document.initial_bounds is not None:
            return document.initial_bounds
    content = [
        planar_bounds(layer.source.bounds)
        for layer in descriptor.layers
        if layer.visible
        and layer.source.artifact_id is not None
        and layer.source.bounds is not None
    ]
    if not content:
        return descriptor.initial_bounds
    return (
        min(bounds[0] for bounds in content),
        min(bounds[1] for bounds in content),
        max(bounds[2] for bounds in content),
        max(bounds[3] for bounds in content),
    )


class GeoResolution:
    """Resolve one map artifact into a geo pane body."""

    def __init__(
        self,
        *,
        geo: ArtifactGeoService,
        geo_tiles: ArtifactGeoTileService,
        source_views: ArtifactSourceViewService,
        underlay_limits: wms.UnderlayLimits,
    ) -> None:
        self._geo = geo
        self._geo_tiles = geo_tiles
        self._source_views = source_views
        self._underlay_limits = underlay_limits

    async def resolve_body(
        self,
        access: WorkspaceAccess,
        artifact: ArtifactObject,
        *,
        view: GraphPresentationView,
        pane: GraphPresentationViewPane,
        inspection: ViewInspection | None,
        session_pane: ViewSessionPane | None,
        body_size: tuple[int, int],
        underlay_deadline: float | None = None,
        label_features: Literal["none", "index", "id"] = "none",
    ) -> tuple[PaneBody, bool, str]:
        try:
            descriptor: GeoRenderResponse = await self._geo.load_geo_render(
                artifact, workspace_id=access.workspace_id
            )
        except Exception as exc:
            return (
                FallbackPaneSpec(
                    title="map",
                    lines=(f"artifact {artifact.id}", str(exc)[:160]),
                    notice="Map could not be read",
                ),
                False,
                "unavailable",
            )
        layers: list[draw.GeoLayerSpec] = []
        raster_sources: list[draw.RasterLayerSpec | wms.TiledLayer] = []
        total_features = 0
        truncated = False
        viewport: MapViewportSpec | None = None
        if session_pane is not None and isinstance(
            session_pane.viewport, ViewSessionMapViewport
        ):
            viewport = MapViewportSpec(
                center_lon=session_pane.viewport.center[0],
                center_lat=session_pane.viewport.center[1],
                zoom=session_pane.viewport.zoom,
                bearing=session_pane.viewport.bearing,
            )
        for layer in descriptor.layers:
            if not layer.visible:
                continue
            source = layer.source
            if isinstance(source, GeoJsonRenderSourceResponse):
                source_artifact = await self._geo_tiles.get(
                    access.workspace_id, source.artifact_id
                )
                if source_artifact is None:
                    truncated = True
                    continue
                try:
                    payload = await self._geo_tiles.load_feature_geojson(
                        source_artifact, include_indices=True
                    )
                except Exception:
                    truncated = True
                    continue
                features = parse_geojson_features(payload)
                total_features += len(features)
                if len(features) > MAX_GEO_FEATURES_DRAWN:
                    features = features[:MAX_GEO_FEATURES_DRAWN]
                    truncated = True
                layers.append(
                    draw.GeoLayerSpec(
                        title=layer.title,
                        features=tuple(features),
                        bounds=source.bounds,
                    )
                )
                continue
            # A WMS layer stores no raster artifact, but its tilejson URL names
            # the map layer artifact whose tiles the geo tile service fetches.
            raster_id = source.artifact_id or wms.layer_artifact_id(source)
            raster_artifact = (
                None
                if raster_id is None
                else await self._geo_tiles.get(access.workspace_id, raster_id)
            )
            if raster_artifact is None:
                truncated = True
                continue
            if raster_artifact.artifact_type != "file.tiff":
                # Mosaics, WMS layers and virtual rasters have no single stored
                # picture: pages, masks and steps are applied per tile.
                raster_sources.append(
                    wms.TiledLayer(
                        artifact=raster_artifact,
                        bounds=source.bounds,
                        min_zoom=layer.min_zoom,
                        max_zoom=layer.max_zoom,
                        opacity=layer.opacity,
                    )
                )
                continue
            try:
                overview: SourceView = await self._source_views.overview(
                    access, raster_artifact, page=0, max_edge=512
                )
            except Exception:
                truncated = True
                continue
            raster_sources.append(
                draw.RasterLayerSpec(
                    pictures=(draw.RasterSpec(png=overview.png, bounds=source.bounds),),
                    opacity=layer.opacity,
                )
            )
        bounds = fit_bounds(artifact, descriptor)
        underlays = await wms.fetch_underlays(
            self._geo_tiles,
            [item for item in raster_sources if isinstance(item, wms.TiledLayer)],
            workspace_id=access.workspace_id,
            camera=draw.geo_camera(viewport, bounds, *body_size),
            limits=self._underlay_limits,
            deadline=underlay_deadline,
        )
        truncated = truncated or not underlays.complete
        tiled = iter(underlays.layers)
        raster = tuple(
            next(tiled) if isinstance(item, wms.TiledLayer) else item
            for item in raster_sources
        )
        selected = frozenset(
            {
                item.index
                for item in (
                    session_pane.selection.items
                    if session_pane is not None and session_pane.selection is not None
                    else ()
                )
                if item.kind == "feature" and item.index is not None
            }
        )
        candidate_rows: list[draw.CandidateSpec] = []
        if session_pane is not None and session_pane.candidates is not None:
            candidate_rows.extend(
                draw.CandidateSpec(
                    label=row.label, lon=row.lon, lat=row.lat, score=row.score
                )
                for row in session_pane.candidates.rows
            )
        # Sibling live-tool panes that target this map pane contribute their pins.
        if inspection is not None:
            for other in view.panes:
                other_source = other.source
                if other_source.kind != "live-tool" or other.id == pane.id:
                    continue
                targets = other_source.target_map_pane_ids or ()
                if pane.id not in targets:
                    continue
                other_session = get_session_pane(inspection, other.id)
                if other_session is None or other_session.candidates is None:
                    continue
                candidate_rows.extend(
                    draw.CandidateSpec(
                        label=row.label, lon=row.lon, lat=row.lat, score=row.score
                    )
                    for row in other_session.candidates.rows
                )
        bounds_text = (
            f"lon {bounds[0]:.5f}..{bounds[2]:.5f} lat {bounds[1]:.5f}..{bounds[3]:.5f}"
            if bounds is not None
            else "no bounds"
        )
        spec = draw.GeoPaneSpec(
            layers=tuple(layers),
            raster=raster,
            viewport=viewport,
            fit_bounds=bounds,
            selected_indices=selected,
            candidates=tuple(candidate_rows),
            feature_count=total_features,
            truncated=truncated,
            bounds_text=bounds_text,
            label_features=label_features,
        )
        return spec, truncated, f"{total_features} features"


__all__ = ["GeoResolution", "fit_bounds"]
