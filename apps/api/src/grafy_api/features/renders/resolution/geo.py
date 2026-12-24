"""Geo descriptor, raster, selection, and candidate resolution."""

from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.graph_documents import (
    GraphPresentationView,
    GraphPresentationViewPane,
)
from grafy_core.domain.identity import WorkspaceAccess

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
from grafy_api.features.renders.draw.panes import FallbackPaneSpec, PaneBody
from grafy_api.features.renders.models import MAX_GEO_FEATURES_DRAWN
from grafy_api.features.renders.resolution import wms
from grafy_api.features.renders.resolution.common import get_session_pane
from grafy_api.features.renders.resolution.geojson import parse_geojson_features


class GeoResolution:
    """Resolve one map artifact into a geo pane body."""

    def __init__(
        self,
        *,
        geo: ArtifactGeoService,
        geo_tiles: ArtifactGeoTileService,
        source_views: ArtifactSourceViewService,
    ) -> None:
        self._geo = geo
        self._geo_tiles = geo_tiles
        self._source_views = source_views

    async def resolve_body(
        self,
        access: WorkspaceAccess,
        artifact: ArtifactObject,
        *,
        view: GraphPresentationView,
        pane: GraphPresentationViewPane,
        inspection: ViewInspection | None,
        session_pane: ViewSessionPane | None,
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
        raster: list[draw.RasterSpec] = []
        total_features = 0
        truncated = False
        viewport: draw.MapViewportSpec | None = None
        if session_pane is not None and isinstance(
            session_pane.viewport, ViewSessionMapViewport
        ):
            viewport = draw.MapViewportSpec(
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
                    continue
                try:
                    payload = await self._geo_tiles.load_feature_geojson(
                        source_artifact, include_indices=True
                    )
                except Exception:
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
            elif source.artifact_id is not None:
                try:
                    overview: SourceView = await self._source_views.overview(
                        access, source.artifact_id, page=0, max_edge=512
                    )
                except Exception:
                    continue
                raster.append(
                    draw.RasterSpec(
                        png=overview.png,
                        bounds=source.bounds,
                        opacity=layer.opacity,
                    )
                )
            else:
                # A WMS layer stores no raster artifact: the tilejson URL names
                # the map layer artifact whose tiles the geo tile service
                # fetches through the egress-checked WMS port.
                artifact_id = wms.layer_artifact_id(source)
                if artifact_id is None:
                    continue
                layer_artifact = await self._geo_tiles.get(
                    access.workspace_id, artifact_id
                )
                if layer_artifact is None:
                    continue
                raster.extend(
                    await wms.fetch_underlay(
                        self._geo_tiles,
                        layer_artifact,
                        workspace_id=access.workspace_id,
                        source=source,
                        min_zoom=layer.min_zoom,
                        max_zoom=layer.max_zoom,
                        opacity=layer.opacity,
                        viewport_zoom=viewport.zoom if viewport is not None else None,
                    )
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
        bounds = descriptor.initial_bounds
        if bounds is None:
            layer_bounds = [
                layer.bounds for layer in layers if layer.bounds is not None
            ]
            layer_bounds.extend(raster.bounds for raster in raster)
            if layer_bounds:
                bounds = (
                    min(b[0] for b in layer_bounds),
                    min(b[1] for b in layer_bounds),
                    max(b[2] for b in layer_bounds),
                    max(b[3] for b in layer_bounds),
                )
        bounds_text = (
            f"lon {bounds[0]:.5f}..{bounds[2]:.5f} lat {bounds[1]:.5f}..{bounds[3]:.5f}"
            if bounds is not None
            else "no bounds"
        )
        spec = draw.GeoPaneSpec(
            layers=tuple(layers),
            raster=tuple(raster),
            viewport=viewport,
            selected_indices=selected,
            candidates=tuple(candidate_rows),
            feature_count=total_features,
            truncated=truncated,
            bounds_text=bounds_text,
        )
        return spec, truncated, f"{total_features} features"


__all__ = ["GeoResolution"]
