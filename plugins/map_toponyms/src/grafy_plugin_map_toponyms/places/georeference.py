"""Place recognized TIFF text on the map through the page's own georeference."""

from math import isfinite
from typing import final, override

from grafy_core.artifacts import NoConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortExplicitLineage, PortIdentityLineage
from grafy_core.contracts.ocr import (
    PixelAffine,
    PixelPoint,
    TiffPageOpener,
    TiffRecognizedText,
)
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.raster.polygons import (
    interior_point,
    polygon_bbox,
    polygon_exterior,
    sanitize_polygon,
)
from pydantic import Field
from pyproj import CRS, Transformer
from pyproj.exceptions import CRSError
from shapely import Polygon

from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS

_COLUMNS = [
    TableColumn(
        id="region",
        title="Region",
        identity_hint="ordinal",
        value_type=TableValueType.INTEGER,
    ),
    TableColumn(id="text", title="Text", value_type=TableValueType.TEXT),
    TableColumn(id="confidence", title="Confidence", value_type=TableValueType.NUMBER),
    TableColumn(id="recognizer", title="Recognizer", value_type=TableValueType.TEXT),
    TableColumn(
        id="detection_score", title="Detection score", value_type=TableValueType.NUMBER
    ),
    TableColumn(id="pixel_col", title="Pixel column", value_type=TableValueType.NUMBER),
    TableColumn(id="pixel_row", title="Pixel row", value_type=TableValueType.NUMBER),
    TableColumn(id="longitude", title="Longitude", value_type=TableValueType.NUMBER),
    TableColumn(id="latitude", title="Latitude", value_type=TableValueType.NUMBER),
    TableColumn(
        id="point_wkt",
        title="WGS84 center (WKT)",
        value_type=TableValueType.TEXT,
    ),
    TableColumn(
        id="geometry_wkt",
        title="WGS84 geometry (WKT)",
        value_type=TableValueType.TEXT,
    ),
    TableColumn(
        id="source_artifact_id",
        title="Source TIFF",
        value_type=TableValueType.TEXT,
    ),
]


class _PageToWgs84:
    """Source-page pixel corners to WGS84 longitude and latitude."""

    def __init__(self, affine: PixelAffine, crs: str) -> None:
        self._affine = affine
        try:
            source = CRS.from_string(crs)
        except CRSError as exc:
            raise UserFacingNodeError(
                "The TIFF page has a coordinate reference system that cannot be read"
            ) from exc
        self._transformer = Transformer.from_crs(
            source, CRS.from_epsg(4326), always_xy=True
        )

    def __call__(self, col: float, row: float) -> tuple[float, float]:
        a, b, c, d, e, f = self._affine
        longitude, latitude = self._transformer.transform(
            a * col + b * row + c, d * col + e * row + f
        )
        if not (isfinite(longitude) and isfinite(latitude)):
            raise UserFacingNodeError(
                f"Pixel ({col:g}, {row:g}) has no position in WGS84"
            )
        return longitude, latitude


def _center_and_ring(
    polygon: list[PixelPoint],
) -> tuple[tuple[float, float], list[tuple[float, float]]]:
    """Return an interior anchor point and a sanitized ring in page pixels."""
    shape = sanitize_polygon(polygon)
    if shape is not None:
        return interior_point(shape), polygon_exterior(shape)
    # A degenerate detection still sits somewhere: use the middle of its bounds.
    left, top, right, bottom = polygon_bbox(polygon)
    return ((left + right) / 2.0, (top + bottom) / 2.0), list(polygon)


class GeoreferencePlacesInput(NodeInput):
    text: TiffRecognizedText = Field(
        title="Recognized text",
        description="Text read from a georeferenced TIFF page.",
    )


class GeoreferencePlacesOutput(NodeOutput):
    places: Table = Field(
        title="Places",
        description=(
            "One row per text region: what it says, its centre as WGS84 "
            "longitude and latitude, and its outline as WGS84 WKT."
        ),
    )


@MAP_TOPONYMS.node(
    operator_id="ocr.georeference_places",
    version=1,
    title="Place TIFF text on the map",
    factory=lambda context: GeoreferencePlacesNode(context.open_tiff_page),
)
@final
class GeoreferencePlacesNode(
    Node[NoConfig, GeoreferencePlacesInput, GeoreferencePlacesOutput]
):
    """Projects recognized text regions from TIFF pixels to WGS84."""

    def __init__(self, open_page: TiffPageOpener | None) -> None:
        self._open_page = open_page

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        _config: NoConfig,
        inputs: GeoreferencePlacesInput,
        /,
    ) -> GeoreferencePlacesOutput:
        if self._open_page is None:
            raise UserFacingNodeError("TIFF window reading is unavailable")
        recognized = inputs.text
        page = await self._open_page(
            context.workspace_id,
            recognized.source.artifact_id,
            page=recognized.window.page,
        )
        if page.affine is None or page.crs is None:
            raise UserFacingNodeError(
                "This TIFF page is not georeferenced, so its text has no place "
                "on the map"
            )
        to_wgs84 = _PageToWgs84(page.affine, page.crs)
        source_artifact_id = str(recognized.source.artifact_id)

        rows: list[dict[str, TableValue]] = []
        region_pairs: list[tuple[int, int]] = []
        for index, region in enumerate(recognized.regions):
            (col, row), ring = _center_and_ring(region.polygon)
            longitude, latitude = to_wgs84(col, row)
            outline = Polygon([to_wgs84(x, y) for x, y in ring])
            reading = region.reading
            region_pairs.append((len(rows), index))
            rows.append(
                {
                    "region": index,
                    "text": region.text if reading is None else reading.text,
                    "confidence": None if reading is None else reading.confidence,
                    "recognizer": None if reading is None else reading.model,
                    "detection_score": region.score,
                    "pixel_col": col,
                    "pixel_row": row,
                    "longitude": longitude,
                    "latitude": latitude,
                    "point_wkt": f"POINT ({longitude} {latitude})",
                    "geometry_wkt": outline.wkt,
                    "source_artifact_id": source_artifact_id,
                }
            )
        if all(out_idx == src_idx for out_idx, src_idx in region_pairs):
            lineage_mapping: PortIdentityLineage | PortExplicitLineage = (
                PortIdentityLineage(
                    input_port="text",
                    item_kind="region",
                    count=len(rows),
                )
            )
        else:
            lineage_mapping = PortExplicitLineage(
                input_port="text",
                item_kind="region",
                pairs=tuple(region_pairs),
            )
        context.record_lineage("places", output_kind="row", mappings=[lineage_mapping])
        return GeoreferencePlacesOutput(places=Table(columns=_COLUMNS, rows=rows))
