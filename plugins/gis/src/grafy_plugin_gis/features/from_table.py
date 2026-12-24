"""Convert a table with WKT or coordinate columns into a WGS84 feature collection."""

import json
from collections.abc import Callable
from typing import Annotated, Literal, Self, cast, final, override
from uuid import uuid4

from grafy_core.artifacts import JsonObject, NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortIdentityLineage
from grafy_core.contracts.table import (
    Table,
    TableColumnLookupError,
    TableValue,
    resolve_table_column,
)
from grafy_core.nodes import (
    MAX_NODE_ERROR_MESSAGE_LENGTH,
    Node,
    NodeExecutionContext,
    UserFacingNodeError,
)
from grafy_core.nodes.config_ui import field_ui, when_field_eq
from grafy_core.plugins import NodeCachePolicy
from grafy_core.spatial.contracts import GeoFeatureCollection
from pydantic import Field, StrictStr, field_validator, model_validator
from pyproj import CRS, Transformer
from shapely import (
    from_wkt,  # pyright: ignore[reportUnknownVariableType]
    to_geojson,  # pyright: ignore[reportUnknownVariableType]
)
from shapely.geometry.base import BaseGeometry
from shapely.ops import transform

from grafy_plugin_gis.coordinates import finite_coordinate, require_wgs84
from grafy_plugin_gis.declaration import GIS

_parse_wkt = cast(Callable[[str], BaseGeometry], from_wkt)
_serialize_geojson = cast(Callable[[BaseGeometry], str], to_geojson)
_parse_crs = cast(Callable[[str], CRS], CRS.from_user_input)


class TableToGeoFeaturesError(UserFacingNodeError):
    """A table could not be converted into a WGS84 feature collection."""


class TableToGeoFeaturesConfig(NodeConfig):
    geometry_mode: Literal["wkt", "lon_lat"] = "wkt"
    geometry_column: StrictStr | None = Field(
        default=None,
        description="Table column id or unique title containing exact WKT geometry.",
        json_schema_extra=field_ui(
            column_from_port="table",
            column_types=("text",),
            visible_when=when_field_eq("geometry_mode", "wkt"),
        ),
    )
    lon_column: StrictStr = Field(
        default="longitude",
        min_length=1,
        title="Longitude or easting",
        json_schema_extra=field_ui(
            column_from_port="table",
            column_types=("number", "integer", "decimal"),
            visible_when=when_field_eq("geometry_mode", "lon_lat"),
        ),
    )
    lat_column: StrictStr = Field(
        default="latitude",
        min_length=1,
        title="Latitude or northing",
        json_schema_extra=field_ui(
            column_from_port="table",
            column_types=("number", "integer", "decimal"),
            visible_when=when_field_eq("geometry_mode", "lon_lat"),
        ),
    )
    source_crs: StrictStr | None = Field(
        default=None,
        description="Source CRS, for example EPSG:3857. Longitude/latitude defaults to EPSG:4326.",
    )
    feature_id_column: StrictStr | None = Field(
        default=None,
        description="Optional table column id or unique title used as the GeoJSON feature id.",
        json_schema_extra=field_ui(column_from_port="table"),
    )
    source_name: StrictStr = Field(
        default="Table features",
        min_length=1,
        max_length=1_024,
        description="Human-readable source name.",
    )

    @field_validator(
        "geometry_column",
        "lon_column",
        "lat_column",
        "source_crs",
        "feature_id_column",
        "source_name",
    )
    @classmethod
    def validate_non_whitespace(cls, value: str | None) -> str | None:
        if value is not None and value != value.strip():
            raise ValueError("values must not have surrounding whitespace")
        return value

    @model_validator(mode="after")
    def require_wkt_fields(self) -> Self:
        if self.geometry_mode == "wkt":
            if not self.geometry_column:
                raise ValueError("geometry_column is required in WKT mode")
            if not self.source_crs:
                raise ValueError("source_crs is required in WKT mode")
        return self


class TableToGeoFeaturesInput(NodeInput):
    table: Annotated[
        Table,
        Field(description="Generic table containing WKT or coordinate columns."),
    ]


class TableToGeoFeaturesOutput(NodeOutput):
    features: Annotated[
        GeoFeatureCollection,
        Field(description="Exact WGS84 GeoJSON features created from table rows."),
    ]


def _point_geometry(
    row: dict[str, TableValue],
    transformer: Transformer,
    row_index: int,
    columns: tuple[str, str],
) -> JsonObject | None:
    for column in columns:
        value = row[column]
        if value is None or (isinstance(value, str) and not value.strip()):
            return None

    def coordinate(column: str) -> float:
        try:
            return finite_coordinate(row[column])
        except ValueError as exc:
            raise TableToGeoFeaturesError(
                f"Expected a finite number or blank in table row {row_index}, column {column!r:.200}."
            ) from exc

    x, y = columns
    east, north = coordinate(x), coordinate(y)
    location = f"table row {row_index}, columns {x!r:.200} and {y!r:.200}"
    try:
        lon, lat = transformer.transform(east, north, errcheck=True)
    except Exception as exc:
        raise TableToGeoFeaturesError(
            f"Could not transform coordinates in {location} to WGS84."
        ) from exc
    try:
        require_wgs84(lon, lat, where="Transformed")
    except UserFacingNodeError as exc:
        raise TableToGeoFeaturesError(
            f"Transformed coordinates in {location} are outside WGS84."
        ) from exc
    return {"type": "Point", "coordinates": [lon, lat]}


def _wkt_geometry(
    value: TableValue, transformer: Transformer, row_index: int, column: str
) -> JsonObject | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise TableToGeoFeaturesError(
            "The geometry column must contain WKT text or null."
        )
    try:
        parsed = _parse_wkt(value)
        if parsed.is_empty:
            raise ValueError("geometry is empty")
        projected = transform(transformer.transform, parsed)
        return cast(JsonObject, json.loads(_serialize_geojson(projected)))
    except Exception as exc:
        raise TableToGeoFeaturesError(
            f"Failed to convert WKT in table row {row_index}, geometry column {column!r:.200}."
        ) from exc


@GIS.node(
    operator_id="gis.table.to_features",
    version=1,
    title="Table to geo features",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class TableToGeoFeaturesNode(
    Node[TableToGeoFeaturesConfig, TableToGeoFeaturesInput, TableToGeoFeaturesOutput]
):
    """Convert WKT or coordinate pairs to WGS84, preserving rows with missing geometry."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: TableToGeoFeaturesConfig,
        inputs: TableToGeoFeaturesInput,
        /,
    ) -> TableToGeoFeaturesOutput:
        columns = inputs.table.columns
        try:
            geometry_column = None
            coordinate_columns = None
            if config.geometry_mode == "wkt":
                assert config.geometry_column is not None
                geometry_column = resolve_table_column(columns, config.geometry_column)
            else:
                coordinate_columns = (
                    resolve_table_column(columns, config.lon_column),
                    resolve_table_column(columns, config.lat_column),
                )
                if coordinate_columns[0] == coordinate_columns[1]:
                    raise TableToGeoFeaturesError(
                        "Select distinct longitude and latitude columns."
                    )
            feature_id_column = None
            if config.feature_id_column is not None:
                feature_id_column = resolve_table_column(
                    columns, config.feature_id_column
                )
        except TableColumnLookupError as exc:
            message = str(exc)
            if len(message) > MAX_NODE_ERROR_MESSAGE_LENGTH:
                message = "Select an existing column by its id or a unique title."
            raise TableToGeoFeaturesError(message) from exc
        try:
            source_crs = _parse_crs(config.source_crs or "EPSG:4326")
            transformer = Transformer.from_crs(
                source_crs,
                CRS.from_epsg(4326),
                always_xy=True,
            )
        except Exception as exc:
            raise TableToGeoFeaturesError(
                "Invalid source CRS. Specify a valid coordinate reference system."
            ) from exc

        excluded = {geometry_column, feature_id_column}
        if coordinate_columns is not None:
            excluded.difference_update(coordinate_columns)
        property_ids = [column.id for column in columns if column.id not in excluded]
        features: list[JsonObject] = []
        for row_index, row in enumerate(inputs.table.rows):
            if coordinate_columns is not None:
                geometry = _point_geometry(
                    row, transformer, row_index, coordinate_columns
                )
            else:
                assert (
                    geometry_column is not None and config.geometry_column is not None
                )
                geometry = _wkt_geometry(
                    row[geometry_column], transformer, row_index, config.geometry_column
                )

            properties: JsonObject = {key: row[key] for key in property_ids}
            feature: JsonObject = {
                "type": "Feature",
                "properties": properties,
                "geometry": geometry,
            }
            if feature_id_column is not None:
                feature_id = row[feature_id_column]
                if feature_id is not None and (
                    isinstance(feature_id, bool)
                    or not isinstance(feature_id, str | int)
                ):
                    raise TableToGeoFeaturesError(
                        "The feature id column must contain text, integers, or null."
                    )
                if feature_id is not None:
                    feature["id"] = feature_id
            features.append(feature)

        try:
            collection = GeoFeatureCollection.from_features(
                features, config.source_name
            )
        except ValueError as exc:
            raise TableToGeoFeaturesError(
                "Converted table contains invalid WGS84 geometry"
            ) from exc
        context.record_lineage(
            "features",
            output_kind="feature",
            mappings=[
                PortIdentityLineage(
                    input_port="table",
                    item_kind="row",
                    count=len(features),
                )
            ],
        )
        return TableToGeoFeaturesOutput(features=collection)


async def table_to_geo_features(
    config: TableToGeoFeaturesConfig,
    inputs: TableToGeoFeaturesInput,
) -> TableToGeoFeaturesOutput:
    """Direct-call shim: run TableToGeoFeaturesNode with a throwaway context."""

    return await TableToGeoFeaturesNode().run(
        NodeExecutionContext(workspace_id=uuid4()), config, inputs
    )
