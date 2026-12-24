"""Convert a table with WKT geometry into a WGS84 feature collection."""

import json
from collections.abc import Callable
from typing import Annotated, cast, final, override
from uuid import uuid4

from grafy_core.artifacts import JsonObject, NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortIdentityLineage
from grafy_core.contracts.table import (
    Table,
    TableColumnLookupError,
    resolve_table_column,
)
from grafy_core.nodes import (
    Node,
    NodeExecutionContext,
    UserFacingNodeError,
)
from grafy_core.nodes.config_ui import field_ui
from grafy_core.plugins import NodeCachePolicy
from grafy_core.spatial.contracts import GeoFeatureCollection
from pydantic import Field, StrictStr, field_validator
from pyproj import CRS, Transformer
from shapely import (
    from_wkt,  # pyright: ignore[reportUnknownVariableType]
    to_geojson,  # pyright: ignore[reportUnknownVariableType]
)
from shapely.geometry.base import BaseGeometry
from shapely.ops import transform

from grafy_plugin_gis.declaration import GIS

_parse_wkt = cast(Callable[[str], BaseGeometry], from_wkt)
_serialize_geojson = cast(Callable[[BaseGeometry], str], to_geojson)
_parse_crs = cast(Callable[[str], CRS], CRS.from_user_input)


class TableToGeoFeaturesError(UserFacingNodeError):
    """A table could not be converted into a WGS84 feature collection."""


class TableToGeoFeaturesConfig(NodeConfig):
    geometry_column: StrictStr = Field(
        min_length=1,
        description="Table column id or unique title containing exact WKT geometry.",
        json_schema_extra=field_ui(column_from_port="table", column_types=("text",)),
    )
    source_crs: StrictStr = Field(
        min_length=1,
        description="Source coordinate reference system, for example EPSG:3857.",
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
        "geometry_column", "source_crs", "feature_id_column", "source_name"
    )
    @classmethod
    def validate_non_whitespace(cls, value: str | None) -> str | None:
        if value is not None and value != value.strip():
            raise ValueError("values must not have surrounding whitespace")
        return value


class TableToGeoFeaturesInput(NodeInput):
    table: Annotated[
        Table,
        Field(description="Generic table containing one WKT geometry per row."),
    ]


class TableToGeoFeaturesOutput(NodeOutput):
    features: Annotated[
        GeoFeatureCollection,
        Field(description="Exact WGS84 GeoJSON features created from table rows."),
    ]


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
    """Parses exact table WKT geometries and normalizes them to WGS84."""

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
            geometry_column = resolve_table_column(columns, config.geometry_column)
            feature_id_column = None
            if config.feature_id_column is not None:
                feature_id_column = resolve_table_column(
                    columns, config.feature_id_column
                )
        except TableColumnLookupError as exc:
            raise TableToGeoFeaturesError(str(exc)) from exc
        try:
            source_crs = _parse_crs(config.source_crs)
            transformer = Transformer.from_crs(
                source_crs,
                CRS.from_epsg(4326),
                always_xy=True,
            )
        except Exception as exc:
            raise TableToGeoFeaturesError(
                f"Invalid source CRS {config.source_crs!r}"
            ) from exc

        features: list[JsonObject] = []
        for row_index, row in enumerate(inputs.table.rows):
            raw_geometry = row[geometry_column]
            geometry: JsonObject | None = None
            if raw_geometry is not None:
                if not isinstance(raw_geometry, str):
                    raise TableToGeoFeaturesError(
                        f"Table row {row_index} geometry column "
                        f"{config.geometry_column!r} must contain WKT text or null"
                    )
                try:
                    parsed = _parse_wkt(raw_geometry)
                    if parsed.is_empty:
                        raise ValueError("geometry is empty")
                    projected = transform(transformer.transform, parsed)
                    geometry = cast(
                        JsonObject, json.loads(_serialize_geojson(projected))
                    )
                except Exception as exc:
                    raise TableToGeoFeaturesError(
                        f"Failed to convert WKT in table row {row_index}, geometry "
                        f"column {config.geometry_column!r}"
                    ) from exc

            properties: JsonObject = {
                column.id: row[column.id]
                for column in inputs.table.columns
                if column.id not in {geometry_column, feature_id_column}
            }
            feature: JsonObject = {
                "type": "Feature",
                "properties": properties,
                "geometry": geometry,
            }
            if feature_id_column is not None:
                feature_id = row[feature_id_column]
                if feature_id is not None and not isinstance(feature_id, str | int):
                    raise TableToGeoFeaturesError(
                        f"Table row {row_index} feature id column "
                        f"{config.feature_id_column!r} must contain text, integer, "
                        "or null"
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
