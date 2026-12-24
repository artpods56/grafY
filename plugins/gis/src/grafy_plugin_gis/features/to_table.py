"""Convert a WGS84 feature collection into a flat table."""

import json
from collections.abc import Callable
from typing import Annotated, Self, cast, final, override
from uuid import uuid4

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortIdentityLineage
from grafy_core.contracts.table import (
    Table,
    TableColumn,
    TableValue,
    TableValueType,
)
from grafy_core.nodes import (
    Node,
    NodeExecutionContext,
    UserFacingNodeError,
)
from grafy_core.plugins import NodeCachePolicy
from grafy_core.spatial.contracts import GeoFeatureCollection
from pydantic import Field, StrictStr, field_validator, model_validator
from shapely import (
    from_geojson,  # pyright: ignore[reportUnknownVariableType]
    to_wkt,  # pyright: ignore[reportUnknownVariableType]
)
from shapely.geometry.base import BaseGeometry

from grafy_plugin_gis.declaration import GIS

_HANDLE_READ_LIMIT = 256 * 1024 * 1024

_parse_geojson = cast(Callable[[str], BaseGeometry], from_geojson)
_serialize_wkt = cast(Callable[..., str], to_wkt)


class GeoFeaturesToTableError(UserFacingNodeError):
    """A feature collection could not be represented as a table."""


class GeoFeaturesToTableConfig(NodeConfig):
    geometry_column: StrictStr = Field(
        default="geometry_wkt",
        min_length=1,
        max_length=255,
        description="Output table column containing exact WGS84 WKT geometry.",
    )
    feature_id_column: StrictStr | None = Field(
        default="feature_id",
        min_length=1,
        max_length=255,
        description="Optional output table column containing the GeoJSON feature id.",
    )

    @field_validator("geometry_column", "feature_id_column")
    @classmethod
    def validate_column_name(cls, value: str | None) -> str | None:
        if value is not None and value != value.strip():
            raise ValueError("column names must not have surrounding whitespace")
        return value

    @model_validator(mode="after")
    def validate_distinct_columns(self) -> Self:
        if self.feature_id_column == self.geometry_column:
            raise ValueError("feature id and geometry columns must be distinct")
        return self


class GeoFeaturesToTableInput(NodeInput):
    features: Annotated[
        GeoFeatureCollection,
        Field(description="Exact WGS84 GeoJSON feature collection."),
    ]


class GeoFeaturesToTableOutput(NodeOutput):
    table: Annotated[
        Table,
        Field(description="Feature ids, properties, and exact WGS84 WKT geometry."),
    ]


def _table_value_type(values: list[TableValue]) -> TableValueType:
    observed: set[TableValueType] = set()
    for value in values:
        if value is None:
            continue
        if isinstance(value, bool):
            observed.add(TableValueType.BOOLEAN)
        elif isinstance(value, int):
            observed.add(TableValueType.INTEGER)
        elif isinstance(value, float):
            observed.add(TableValueType.NUMBER)
        elif isinstance(value, str):
            observed.add(TableValueType.TEXT)
        else:
            observed.add(TableValueType.JSON)
    if not observed:
        return TableValueType.UNKNOWN
    if observed <= {TableValueType.INTEGER, TableValueType.NUMBER}:
        if observed == {TableValueType.INTEGER}:
            return TableValueType.INTEGER
        return TableValueType.NUMBER
    if len(observed) == 1:
        return next(iter(observed))
    return TableValueType.MIXED


@GIS.node(
    operator_id="gis.features.to_table",
    version=1,
    title="Geo features to table",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class GeoFeaturesToTableNode(
    Node[GeoFeaturesToTableConfig, GeoFeaturesToTableInput, GeoFeaturesToTableOutput]
):
    """Turns map places into a table, and keeps each place's location."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: GeoFeaturesToTableConfig,
        inputs: GeoFeaturesToTableInput,
        /,
    ) -> GeoFeaturesToTableOutput:
        property_ids: list[str] = []
        properties_by_feature: list[dict[str, TableValue]] = []
        for feature_index, feature in enumerate(inputs.features.features):
            raw_properties = feature.get("properties")
            if raw_properties is None:
                properties: dict[str, TableValue] = {}
            elif isinstance(raw_properties, dict):
                properties = cast(dict[str, TableValue], raw_properties)
            else:
                raise GeoFeaturesToTableError(
                    f"Feature {feature_index} properties must be an object or null"
                )
            for property_id in properties:
                if property_id not in property_ids:
                    property_ids.append(property_id)
            properties_by_feature.append(properties)

        reserved_columns = {config.geometry_column}
        if config.feature_id_column is not None:
            reserved_columns.add(config.feature_id_column)
        collisions = sorted(reserved_columns.intersection(property_ids))
        if collisions:
            raise GeoFeaturesToTableError(
                "GeoJSON properties collide with configured output columns "
                f"{collisions!r}; choose different column names"
            )

        rows: list[dict[str, TableValue]] = []
        for feature_index, (feature, properties) in enumerate(
            zip(inputs.features.features, properties_by_feature, strict=True)
        ):
            row: dict[str, TableValue] = {}
            if config.feature_id_column is not None:
                feature_id = feature.get("id")
                if feature_id is not None and (
                    isinstance(feature_id, bool)
                    or not isinstance(feature_id, str | int)
                ):
                    raise GeoFeaturesToTableError(
                        f"Feature {feature_index} id must be text, integer, or null"
                    )
                row[config.feature_id_column] = feature_id
            for property_id in property_ids:
                row[property_id] = properties.get(property_id)

            raw_geometry = feature.get("geometry")
            if raw_geometry is None:
                geometry_wkt = None
            else:
                try:
                    geometry = _parse_geojson(
                        json.dumps(
                            raw_geometry,
                            ensure_ascii=False,
                            separators=(",", ":"),
                        )
                    )
                    geometry_wkt = _serialize_wkt(
                        geometry,
                        rounding_precision=-1,
                        trim=True,
                    )
                except Exception as exc:
                    raise GeoFeaturesToTableError(
                        f"Feature {feature_index} geometry could not be converted to WKT"
                    ) from exc
            row[config.geometry_column] = geometry_wkt
            rows.append(row)

        columns: list[TableColumn] = []
        if config.feature_id_column is not None:
            columns.append(
                TableColumn(
                    id=config.feature_id_column,
                    title="Feature id",
                    value_type=_table_value_type(
                        [row[config.feature_id_column] for row in rows]
                    ),
                )
            )
        for property_id in property_ids:
            columns.append(
                TableColumn(
                    id=property_id,
                    title=property_id,
                    value_type=_table_value_type([row[property_id] for row in rows]),
                )
            )
        columns.append(
            TableColumn(
                id=config.geometry_column,
                title="WGS84 geometry (WKT)",
                value_type=TableValueType.TEXT,
            )
        )
        try:
            table = Table(columns=columns, rows=rows)
        except ValueError as exc:
            raise GeoFeaturesToTableError(
                "Feature collection could not be represented as a table"
            ) from exc
        context.record_lineage(
            "table",
            output_kind="row",
            mappings=[
                PortIdentityLineage(
                    input_port="features",
                    item_kind="feature",
                    count=len(rows),
                )
            ],
        )
        return GeoFeaturesToTableOutput(table=table)


async def geo_features_to_table(
    config: GeoFeaturesToTableConfig,
    inputs: GeoFeaturesToTableInput,
) -> GeoFeaturesToTableOutput:
    """Direct-call shim: run GeoFeaturesToTableNode with a throwaway context."""

    return await GeoFeaturesToTableNode().run(
        NodeExecutionContext(workspace_id=uuid4()), config, inputs
    )
