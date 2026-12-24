import json
import math
import socket
from pathlib import Path
from typing import cast
from uuid import UUID, uuid4

import grafy_plugin_gis.features.wfs_client as wfs_module
import httpx
import pytest
from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    ArtifactTypeSpec,
    NodeInput,
)
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.files import BLOB_FILE, TIFF_FILE
from grafy_core.contracts.table import (
    TABLE_DATA,
    Table,
    TableColumn,
    TableValueType,
)
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.nodes import (
    MAX_NODE_ERROR_MESSAGE_LENGTH,
    NodeExecutionContext,
    Ref,
    RefSequence,
    UserFacingNodeError,
    derive_input_contract,
)
from grafy_core.plugins import (
    LegacyNodeFunction,
    NodeHttpEgressInput,
    PluginRegistry,
)
from grafy_core.providers.egress import EgressPolicy
from grafy_core.raster.transforms import VIRTUAL_RASTER
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import MaterializationProvenance
from grafy_core.runtime.persistence import ArtifactWriteContext
from grafy_core.runtime.portable_metadata import (
    PORTABLE_BUNDLE_METADATA_KEY,
    PortableArtifactBundleMetadata,
)
from grafy_core.spatial.artifacts import feature_collection_artifact
from grafy_core.spatial.contracts import (
    GeoCategorizedPointStyle,
    GeoFeatureArtifactSource,
    GeoFeatureCollection,
    GeoMapLayer,
    GeoRasterMosaicSource,
    GeoRasterStyle,
    GeoVectorStyle,
)
from grafy_plugin_gis.artifacts import (
    GEO_FEATURE_COLLECTION,
    GEO_MAP_DOCUMENT,
    GEO_MAP_LAYER,
    GEO_PLACE_CANDIDATES,
    GEO_POINT,
)
from grafy_plugin_gis.features.from_table import (
    TableToGeoFeaturesConfig,
    TableToGeoFeaturesError,
    TableToGeoFeaturesInput,
    table_to_geo_features,
)
from grafy_plugin_gis.features.to_table import (
    GeoFeaturesToTableConfig,
    GeoFeaturesToTableError,
    GeoFeaturesToTableInput,
    geo_features_to_table,
)
from grafy_plugin_gis.features.wfs_client import (
    WFS_IMPORT_MAX_FEATURES,
    WfsClient,
    WfsImportError,
)
from grafy_plugin_gis.features.wfs_import import WfsImportConfig, ImportWfsNode
from grafy_plugin_gis.maps.legacy_compose import (
    ComposeMapConfig,
    ComposeMapInput,
    ComposeMapOutput,
    compose_map,
)
from grafy_plugin_gis.maps.layer_config import MapLayerOutput
from grafy_plugin_gis.maps.raster_layer import (
    RasterLayerConfig,
    RasterLayerInput,
    build_raster_layer,
)
from grafy_plugin_gis.maps.raster_mosaic import (
    RasterMosaicConfig,
    RasterMosaicInput,
    build_raster_mosaic,
)
from grafy_plugin_gis.maps.vector_layer import (
    VectorLayerConfig,
    VectorLayerInput,
    build_vector_layer,
)
from grafy_plugin_gis.maps.wms_layer import WmsLayerConfig, build_wms_layer
from grafy_plugin_gis.plugin import GIS
from grafy_storage import LocalFileObjectStore
from grafy_testkit.egress import (
    loopback_http_listener,
    resolve_loopback_host,
    trusted_loopback_network,
)
from grafy_workbench.table.plugin import TABLES
from pydantic import ValidationError

# These tests call the legacy two-argument form, not the context-aware alternative
# exposed by function_node's union type.
_build_vector_layer = cast(
    LegacyNodeFunction[VectorLayerConfig, VectorLayerInput, MapLayerOutput],
    build_vector_layer,
)
_build_raster_layer = cast(
    LegacyNodeFunction[RasterLayerConfig, RasterLayerInput, MapLayerOutput],
    build_raster_layer,
)
_build_raster_mosaic = cast(
    LegacyNodeFunction[RasterMosaicConfig, RasterMosaicInput, MapLayerOutput],
    build_raster_mosaic,
)
_build_wms_layer = cast(
    LegacyNodeFunction[WmsLayerConfig, NodeInput, MapLayerOutput],
    build_wms_layer,
)
_compose_map = cast(
    LegacyNodeFunction[ComposeMapConfig, ComposeMapInput, ComposeMapOutput],
    compose_map,
)

TEST_WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000901")


def resolve_public_host(
    _host: str,
    port: int,
    *_args: object,
    **_kwargs: object,
) -> list[tuple[object, object, object, str, tuple[str, int]]]:
    return [
        (
            socket.AF_INET,
            socket.SOCK_STREAM,
            socket.IPPROTO_TCP,
            "",
            ("93.184.216.34", port),
        )
    ]


def feature_collection(*coordinates: tuple[float, float]) -> bytes:
    return json.dumps(
        {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "id": index,
                    "properties": {"name": f"place-{index}"},
                    "geometry": {"type": "Point", "coordinates": list(position)},
                }
                for index, position in enumerate(coordinates)
            ],
        }
    ).encode("utf-8")


def artifact_ref(artifact_type: ArtifactTypeSpec) -> ArtifactRef:
    return ArtifactRef.from_key(artifact_id=uuid4(), key=artifact_type.key)


def test_gis_registers_exact_sources_lightweight_layers_and_documents() -> None:
    registry = PluginRegistry()
    registry.install(TABLES)
    registry.install(GIS)
    registry.freeze()

    assert GIS.slug == "external.gis"
    assert {artifact.key for artifact in GIS.artifact_types} == {
        GEO_FEATURE_COLLECTION.key,
        GEO_MAP_LAYER.key,
        GEO_MAP_DOCUMENT.key,
        GEO_POINT.key,
        GEO_PLACE_CANDIDATES.key,
    }
    assert (
        registry.node_registration("gis.geojson.parse", 1)
        .node_class.output_contract.ports["features"]
        .produces
        == GEO_FEATURE_COLLECTION.key
    )
    vector_source = registry.node_registration(
        "gis.map.vector_layer", 1
    ).node_class.input_contract.ports["features"]
    assert vector_source.accepts == GEO_FEATURE_COLLECTION.key
    assert vector_source.preserves_ref_container is True
    compose_layers = registry.node_registration(
        "gis.map.compose", 1
    ).node_class.input_contract.ports["layers"]
    assert compose_layers.accepts == GEO_MAP_LAYER.key
    assert compose_layers.shape.value == "many"
    assert compose_layers.preserves_ref_container is True
    table_input = registry.node_registration(
        "gis.table.to_features", 1
    ).node_class.input_contract.ports["table"]
    assert table_input.accepts == TABLE_DATA.key
    feature_table_output = registry.node_registration(
        "gis.features.to_table", 1
    ).node_class.output_contract.ports["table"]
    assert feature_table_output.produces == TABLE_DATA.key
    parsed_file = (
        registry.node_registration("gis.geojson.parse", 1)
        .node_class.input_contract.ports["file"]
        .accepted_types
    )
    assert BLOB_FILE.key not in parsed_file


def test_wfs_import_declares_its_configured_http_egress_contract() -> None:
    registry = PluginRegistry()
    registry.install(GIS)

    registration = registry.node_registration("gis.wfs.import", 1)

    assert registration.required_capabilities == (
        PluginRuntimeCapability.NETWORK_EGRESS,
    )
    assert registration.http_egress is not None
    assert registration.http_egress.configured_inputs == (
        NodeHttpEgressInput(config_field="service_url"),
    )
    assert registration.http_egress.dynamic_destinations is False


def test_bounds_config_schemas_describe_fixed_wgs84_positions() -> None:
    expected_positions = [
        {
            "type": "number",
            "title": "West longitude",
            "minimum": -180.0,
            "maximum": 180.0,
        },
        {
            "type": "number",
            "title": "South latitude",
            "minimum": -90.0,
            "maximum": 90.0,
        },
        {
            "type": "number",
            "title": "East longitude",
            "minimum": -180.0,
            "maximum": 180.0,
        },
        {
            "type": "number",
            "title": "North latitude",
            "minimum": -90.0,
            "maximum": 90.0,
        },
    ]
    description = (
        "WGS84 bounds ordered as west longitude, south latitude, east longitude, "
        "north latitude."
    )

    wms_schema = WmsLayerConfig.model_json_schema()
    compose_schema = ComposeMapConfig.model_json_schema()
    wfs_schema = WfsImportConfig.model_json_schema()
    wms_bounds = wms_schema["properties"]["bounds"]
    compose_bounds = compose_schema["properties"]["initial_bounds"]
    wfs_bounds = wfs_schema["properties"]["bbox"]
    fixed_bounds_schemas = [
        wms_bounds,
        compose_bounds["anyOf"][0],
        wfs_bounds["anyOf"][0],
    ]

    for bounds_schema in fixed_bounds_schemas:
        assert bounds_schema["type"] == "array"
        assert bounds_schema["minItems"] == 4
        assert bounds_schema["maxItems"] == 4
        assert bounds_schema["prefixItems"] == expected_positions
        assert bounds_schema["description"] == description

    assert "anyOf" not in wms_bounds
    assert "bounds" in wms_schema["required"]
    assert compose_bounds["anyOf"][1] == {"type": "null"}
    assert compose_bounds["default"] is None
    assert "initial_bounds" not in compose_schema.get("required", [])
    assert wfs_bounds["anyOf"][1] == {"type": "null"}
    assert wfs_bounds["default"] is None
    assert "bbox" not in wfs_schema.get("required", [])


@pytest.mark.asyncio
async def test_features_to_table_preserves_ids_properties_and_exact_wkt() -> None:
    collection = GeoFeatureCollection.from_features(
        [
            {
                "type": "Feature",
                "id": "symbol.1",
                "properties": {
                    "transcription": "Choczeń",
                    "type": 9,
                    "metadata": {"reference": "Narodzicze"},
                },
                "geometry": {
                    "type": "Point",
                    "coordinates": [27.89543, 51.48218],
                },
            },
            {
                "type": "Feature",
                "id": "symbol.2",
                "properties": {
                    "transcription": "Other",
                    "type": 7,
                    "metadata": None,
                },
                "geometry": None,
            },
        ],
        "Chrzanowski symbols",
    )

    result = await geo_features_to_table(
        GeoFeaturesToTableConfig(),
        GeoFeaturesToTableInput(features=collection),
    )

    assert [column.id for column in result.table.columns] == [
        "feature_id",
        "transcription",
        "type",
        "metadata",
        "geometry_wkt",
    ]
    assert [column.value_type for column in result.table.columns] == [
        TableValueType.TEXT,
        TableValueType.TEXT,
        TableValueType.INTEGER,
        TableValueType.JSON,
        TableValueType.TEXT,
    ]
    assert result.table.rows[0] == {
        "feature_id": "symbol.1",
        "transcription": "Choczeń",
        "type": 9,
        "metadata": {"reference": "Narodzicze"},
        "geometry_wkt": "POINT (27.89543 51.48218)",
    }
    assert result.table.rows[1]["metadata"] is None
    assert result.table.rows[1]["geometry_wkt"] is None

    round_trip = await table_to_geo_features(
        TableToGeoFeaturesConfig(
            geometry_column="geometry_wkt",
            source_crs="EPSG:4326",
            feature_id_column="feature_id",
            source_name="Filtered symbols",
        ),
        TableToGeoFeaturesInput(table=result.table),
    )
    assert round_trip.features.features == collection.features


@pytest.mark.asyncio
async def test_features_to_table_reports_reserved_property_collision() -> None:
    collection = GeoFeatureCollection.from_features(
        [
            {
                "type": "Feature",
                "properties": {"geometry_wkt": "source value"},
                "geometry": {"type": "Point", "coordinates": [20.0, 50.0]},
            }
        ],
        "Colliding source",
    )

    with pytest.raises(GeoFeaturesToTableError, match="choose different column names"):
        await geo_features_to_table(
            GeoFeaturesToTableConfig(),
            GeoFeaturesToTableInput(features=collection),
        )


@pytest.mark.asyncio
async def test_table_to_features_keeps_exact_wkt_and_normalizes_to_wgs84() -> None:
    table = Table(
        columns=[
            TableColumn(id="column_1", title="wkt", value_type=TableValueType.TEXT),
            TableColumn(
                id="column_2", title="objectid", value_type=TableValueType.INTEGER
            ),
            TableColumn(id="column_3", title="name", value_type=TableValueType.TEXT),
        ],
        rows=[
            {
                "column_1": (
                    "MULTIPOLYGON (((0 0, 27829.87269831839 20, "
                    "55659.74539663678 0, 83489.61809495518 -20, "
                    "111319.49079327357 0, 111319.49079327357 111325.1428663851, "
                    "0 111325.1428663851, 0 0)))"
                ),
                "column_2": 274,
                "column_3": "sample county",
            }
        ],
    )

    result = await table_to_geo_features(
        TableToGeoFeaturesConfig(
            geometry_column="wkt",
            source_crs="EPSG:3857",
            feature_id_column="objectid",
            source_name="Counties",
        ),
        TableToGeoFeaturesInput(table=table),
    )

    feature = result.features.features[0]
    assert feature["id"] == 274
    assert feature["properties"] == {"column_3": "sample county"}
    geometry = feature["geometry"]
    assert isinstance(geometry, dict)
    assert geometry["type"] == "MultiPolygon"
    coordinates = cast(list[object], geometry["coordinates"])
    ring = cast(list[object], cast(list[object], coordinates[0])[0])
    assert len(ring) == 8
    assert result.features.crs == "EPSG:4326"
    assert result.features.source_name == "Counties"
    assert result.features.bounds is not None
    assert all(
        math.isclose(actual, expected, abs_tol=0.0002)
        for actual, expected in zip(result.features.bounds, (0.0, -0.00018, 1.0, 1.0))
    )

    with pytest.raises(ValidationError, match="simplify_tolerance"):
        TableToGeoFeaturesConfig.model_validate(
            {
                "geometry_column": "wkt",
                "source_crs": "EPSG:3857",
                "simplify_tolerance": 250,
            }
        )


@pytest.mark.asyncio
async def test_table_wkt_error_identifies_row_and_column() -> None:
    table = Table(
        columns=[
            TableColumn(id="geometry", title="wkt", value_type=TableValueType.TEXT)
        ],
        rows=[{"geometry": "not valid wkt"}],
    )

    with pytest.raises(
        TableToGeoFeaturesError,
        match="table row 0, geometry column 'wkt'",
    ):
        await table_to_geo_features(
            TableToGeoFeaturesConfig(
                geometry_column="wkt",
                source_crs="EPSG:4326",
            ),
            TableToGeoFeaturesInput(table=table),
        )


@pytest.mark.asyncio
async def test_table_to_features_refuses_an_ambiguous_column_title() -> None:
    table = Table(
        columns=[
            TableColumn(id="column_1", title="wkt", value_type=TableValueType.TEXT),
            TableColumn(id="column_2", title="wkt", value_type=TableValueType.TEXT),
        ],
        rows=[{"column_1": "POINT (0 0)", "column_2": "POINT (1 1)"}],
    )

    with pytest.raises(TableToGeoFeaturesError, match="'wkt' is ambiguous"):
        await table_to_geo_features(
            TableToGeoFeaturesConfig(geometry_column="wkt", source_crs="EPSG:4326"),
            TableToGeoFeaturesInput(table=table),
        )


@pytest.mark.asyncio
async def test_builds_typed_vector_raster_and_wms_layers() -> None:
    features_ref = artifact_ref(GEO_FEATURE_COLLECTION)
    raster_ref = artifact_ref(TIFF_FILE)

    vector = await _build_vector_layer(
        VectorLayerConfig(
            title="Cities",
            opacity=0.75,
            style=GeoVectorStyle.model_validate(
                {
                    "point": {"color": "#ef4444", "radius": 8},
                    "label": {"property": "name"},
                }
            ),
        ),
        VectorLayerInput(
            features=cast(Ref[GeoFeatureCollection], features_ref),
        ),
    )
    categorized = await _build_vector_layer(
        VectorLayerConfig(
            title="Historical symbols",
            style=GeoCategorizedPointStyle.model_validate(
                {
                    "category_property": "type",
                    "categories": [
                        {
                            "id": "cities",
                            "title": "Cities and towns",
                            "values": [1, 2, 3],
                            "point": {"color": "#b91c1c", "radius": 7},
                            "min_zoom": 6,
                        },
                        {
                            "id": "villages",
                            "title": "Villages",
                            "values": [5, 7, 8, 9, 10],
                            "point": {"color": "#d6a700", "radius": 4},
                            "min_zoom": 10,
                        },
                    ],
                    "label": {"property": "transcription"},
                }
            ),
        ),
        VectorLayerInput(
            features=cast(Ref[GeoFeatureCollection], features_ref),
        ),
    )
    raster = await _build_raster_layer(
        RasterLayerConfig(
            title="Historical scan",
            opacity=0.6,
            style=GeoRasterStyle(contrast=0.25, resampling="nearest"),
        ),
        RasterLayerInput(raster=cast(Ref[TiffFile], raster_ref)),
    )
    wms = await _build_wms_layer(
        WmsLayerConfig.model_validate(
            {
                "title": "Atlas Fontium",
                "url": "https://data.atlasfontium.pl/geoserver/ows",
                "layer": "geonode:a__54_map_1822_mosaicked_P1nn",
                "bounds": (20.9515, 52.1942, 21.0711, 52.2788),
                "attribution": "Atlas Fontium",
                "style": GeoRasterStyle(opacity=0.8, saturation=-0.2),
            }
        ),
        NodeInput(),
    )

    assert vector.layer.source.kind == "feature_collection"
    assert vector.layer.style.kind == "vector"
    assert vector.layer.style.point.radius == 8
    assert categorized.layer.source.kind == "feature_collection"
    assert categorized.layer.style.kind == "categorized_points"
    assert categorized.layer.style.category_property == "type"
    assert categorized.layer.style.categories[1].min_zoom == 10
    assert raster.layer.source.kind == "raster_scan"
    assert raster.layer.style.kind == "raster"
    assert raster.layer.style.resampling == "nearest"
    assert wms.layer.source.kind == "wms"
    assert wms.layer.source.layer.startswith("geonode:")

    with pytest.raises(ValidationError, match="require vector style"):
        GeoMapLayer(
            title="Invalid",
            source=GeoFeatureArtifactSource(artifact=features_ref),
            style=GeoRasterStyle(),
        )
    with pytest.raises(
        ValidationError,
        match="category values must not appear in multiple categories",
    ):
        GeoCategorizedPointStyle.model_validate(
            {
                "category_property": "type",
                "categories": [
                    {"id": "first", "title": "First", "values": [1, 2]},
                    {"id": "second", "title": "Second", "values": [2, 3]},
                ],
            }
        )
    with pytest.raises(ValidationError, match="query-free service endpoint"):
        WmsLayerConfig.model_validate(
            {
                "title": "Secret URL",
                "url": "https://example.com/wms?token=secret",
                "layer": "example",
                "bounds": (0, 0, 1, 1),
                "attribution": "Example",
            }
        )
    with pytest.raises(ValidationError, match="must not target"):
        WmsLayerConfig.model_validate(
            {
                "title": "Private service",
                "url": "http://127.0.0.1/wms",
                "layer": "example",
                "bounds": (0, 0, 1, 1),
                "attribution": "Example",
            }
        )


@pytest.mark.asyncio
async def test_compose_map_preserves_ordered_layer_refs() -> None:
    first = artifact_ref(GEO_MAP_LAYER)
    second = artifact_ref(GEO_MAP_LAYER)
    sequence = ArtifactRefSequence.from_key(
        key=GEO_MAP_LAYER.key,
        item_refs=[first, second],
    )

    result = await _compose_map(
        ComposeMapConfig(
            basemap="openstreetmap",
            initial_bounds=(13.0, 52.0, 14.0, 53.0),
        ),
        ComposeMapInput(layers=cast(RefSequence[GeoMapLayer], sequence)),
    )
    assert result.map.layers == [first, second]
    assert result.map.initial_bounds == (13.0, 52.0, 14.0, 53.0)

    with pytest.raises(ValidationError, match="requires an ordered"):
        ComposeMapInput(
            layers=cast(
                RefSequence[GeoMapLayer],
                ArtifactRefSequence(
                    artifact_type=GEO_MAP_LAYER.key.id,
                    schema_version=GEO_MAP_LAYER.key.schema_version,
                    item_refs=[first],
                    ordered=False,
                ),
            )
        )


@pytest.mark.asyncio
async def test_wfs_import_default_page_limit_rejects_oversized_response(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    default_page_limit = 16 * 1024 * 1024
    config = WfsImportConfig.model_validate(
        {
            "service_url": "https://example.com/geoserver/ows",
            "type_name": "geonode:large",
            "source_name": "Large",
            "page_size": 1,
            "max_features": 1,
        }
    )
    validated_config = WfsImportConfig.model_validate(config.model_dump())

    assert config.max_page_bytes == default_page_limit
    assert validated_config.max_page_bytes == default_page_limit

    def respond(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"x" * (default_page_limit + 1))

    monkeypatch.setattr(socket, "getaddrinfo", resolve_public_host)

    node = ImportWfsNode(WfsClient(transport=httpx.MockTransport(respond)))
    with pytest.raises(
        WfsImportError,
        match=rf"geonode:large.*{default_page_limit}-byte page limit",
    ):
        await node.run(
            NodeExecutionContext(workspace_id=TEST_WORKSPACE_ID, node_id="wfs"),
            config,
            NodeInput(),
        )


@pytest.mark.parametrize(
    ("max_features", "message"),
    [
        (None, "unbounded WFS imports are not supported"),
        (WFS_IMPORT_MAX_FEATURES + 1, "first-release limit of 10000"),
    ],
)
def test_wfs_import_requires_a_bounded_total_feature_limit(
    max_features: int | None,
    message: str,
) -> None:
    with pytest.raises(ValidationError, match=message):
        WfsImportConfig.model_validate(
            {
                "service_url": "https://example.com/geoserver/ows",
                "type_name": "geonode:large",
                "source_name": "Large",
                "max_features": max_features,
            }
        )


@pytest.mark.asyncio
async def test_wfs_import_fetches_bounded_epsg4326_pages(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    starts: list[int] = []

    monkeypatch.setattr(socket, "getaddrinfo", resolve_public_host)

    def respond(request: httpx.Request) -> httpx.Response:
        params = request.url.params
        start_index = int(params["startIndex"])
        starts.append(start_index)
        assert params["service"] == "WFS"
        assert params["version"] == "2.0.0"
        assert params["srsName"] == "EPSG:4326"
        assert params["outputFormat"] == "application/json"
        assert params["sortBy"] == "id"
        coordinates = (
            [(13.4, 52.5), (13.5, 52.6)] if start_index == 0 else [(13.6, 52.7)]
        )
        payload = json.loads(feature_collection(*coordinates))
        payload["numberMatched"] = 3
        payload["numberReturned"] = len(coordinates)
        return httpx.Response(200, json=payload)

    node = ImportWfsNode(WfsClient(transport=httpx.MockTransport(respond)))
    result = await node.run(
        NodeExecutionContext(workspace_id=TEST_WORKSPACE_ID, node_id="wfs"),
        WfsImportConfig.model_validate(
            {
                "service_url": "https://example.com/geoserver/ows",
                "type_name": "geonode:miejscowosci",
                "source_name": "Miejscowości",
                "sort_by": "id",
                "page_size": 2,
                "max_features": 3,
            }
        ),
        NodeInput(),
    )

    assert starts == [0, 2]
    assert len(result.features.features) == 3
    assert result.features.bounds == (13.4, 52.5, 13.6, 52.7)

    with pytest.raises(ValidationError, match="must not target"):
        WfsImportConfig.model_validate(
            {
                "service_url": "http://192.168.1.50/wfs",
                "type_name": "private:features",
                "source_name": "Private",
            }
        )
    with pytest.raises(WfsImportError, match="Rejected WFS.*127.0.0.1"):
        await WfsClient().fetch_feature_collection(
            service_url="http://127.0.0.1/wfs",
            type_name="private:features",
            source_name="Private",
            page_size=10,
            max_features=10,
            max_page_bytes=1_024,
            timeout_seconds=1,
            bbox=None,
        )


@pytest.mark.asyncio
async def test_wfs_import_pins_validated_address_against_dns_rebinding(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dns_lookups: list[str] = []
    requests: list[httpx.Request] = []
    destinations: list[str] = []

    def rebind_host(
        host: str,
        port: int,
        *_args: object,
        **_kwargs: object,
    ) -> list[tuple[object, object, object, str, tuple[str, int]]]:
        dns_lookups.append(host)
        address = "93.184.216.34" if len(dns_lookups) == 1 else "127.0.0.1"
        return [
            (
                socket.AF_INET,
                socket.SOCK_STREAM,
                socket.IPPROTO_TCP,
                "",
                (address, port),
            )
        ]

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        destination = request.url.host
        if destination == "example.com":
            destination = str(
                socket.getaddrinfo(
                    destination,
                    request.url.port or 443,
                    type=socket.SOCK_STREAM,
                )[0][4][0]
            )
        destinations.append(destination)
        return httpx.Response(200, content=feature_collection((13.4, 52.5)))

    monkeypatch.setattr(socket, "getaddrinfo", rebind_host)

    result = await WfsClient(
        transport=httpx.MockTransport(respond)
    ).fetch_feature_collection(
        service_url="https://example.com/geoserver/ows",
        type_name="geonode:public",
        source_name="Public",
        page_size=1,
        max_features=1,
        max_page_bytes=1_024,
        timeout_seconds=1,
        bbox=None,
    )

    assert len(result.features) == 1
    assert dns_lookups == ["example.com"]
    assert destinations == ["93.184.216.34"]
    assert requests[0].url.host == "93.184.216.34"
    assert requests[0].headers["host"] == "example.com"
    assert requests[0].extensions["sni_hostname"] == "example.com"


@pytest.mark.asyncio
async def test_wfs_import_rejects_cumulative_page_bytes_before_appending_next_page(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    starts: list[int] = []
    pages: dict[int, bytes] = {}
    for start_index, coordinates in {
        0: [(13.4, 52.5)],
        1: [(13.6, 52.7)],
    }.items():
        payload = json.loads(feature_collection(*coordinates))
        payload["numberMatched"] = 3
        payload["numberReturned"] = 1
        pages[start_index] = json.dumps(payload).encode("utf-8")
    cumulative_limit = len(pages[0]) + len(pages[1]) - 1

    def respond(request: httpx.Request) -> httpx.Response:
        params = request.url.params
        start_index = int(params["startIndex"])
        starts.append(start_index)
        return httpx.Response(200, content=pages[start_index])

    monkeypatch.setattr(socket, "getaddrinfo", resolve_public_host)
    monkeypatch.setattr(
        wfs_module,
        "WFS_IMPORT_TOTAL_RESPONSE_MAX_BYTES",
        cumulative_limit,
    )

    with pytest.raises(
        WfsImportError,
        match=(
            rf"geonode:miejscowosci.*startIndex=1.*cumulative response limit of "
            rf"{cumulative_limit} bytes.*received {cumulative_limit + 1}"
        ),
    ):
        await WfsClient(
            transport=httpx.MockTransport(respond)
        ).fetch_feature_collection(
            service_url="https://example.com/geoserver/ows",
            type_name="geonode:miejscowosci",
            source_name="Miejscowości",
            page_size=1,
            max_features=3,
            max_page_bytes=max(len(page) for page in pages.values()),
            timeout_seconds=1,
            bbox=None,
        )

    assert starts == [0, 1]


@pytest.mark.asyncio
async def test_wfs_import_rejects_hostname_resolving_to_any_private_address(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests: list[httpx.Request] = []

    def resolve_private_host(
        _host: str,
        port: int,
        *_args: object,
        **_kwargs: object,
    ) -> list[tuple[object, object, object, str, tuple[str, int]]]:
        return [
            (
                socket.AF_INET,
                socket.SOCK_STREAM,
                socket.IPPROTO_TCP,
                "",
                ("93.184.216.34", port),
            ),
            (
                socket.AF_INET,
                socket.SOCK_STREAM,
                socket.IPPROTO_TCP,
                "",
                ("10.0.0.8", port),
            ),
        ]

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, content=feature_collection((13.4, 52.5)))

    monkeypatch.setattr(socket, "getaddrinfo", resolve_private_host)

    with pytest.raises(
        WfsImportError,
        match=r"example\.com.*geonode:private.*startIndex=0.*DNS validation",
    ):
        await WfsClient(
            transport=httpx.MockTransport(respond)
        ).fetch_feature_collection(
            service_url="https://example.com/geoserver/ows",
            type_name="geonode:private",
            source_name="Private",
            page_size=1,
            max_features=1,
            max_page_bytes=1_024,
            timeout_seconds=1,
            bbox=None,
        )

    assert requests == []


@pytest.mark.asyncio
async def test_wfs_import_rejects_oversized_page_with_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload = json.loads(feature_collection((13.4, 52.5)))
    payload["features"][0]["properties"]["large"] = "x" * 2_000

    def respond(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=payload)

    monkeypatch.setattr(socket, "getaddrinfo", resolve_public_host)

    node = ImportWfsNode(WfsClient(transport=httpx.MockTransport(respond)))
    with pytest.raises(
        WfsImportError,
        match=r"example.com.*geonode:large.*1024-byte page limit",
    ):
        await node.run(
            NodeExecutionContext(workspace_id=TEST_WORKSPACE_ID, node_id="wfs"),
            WfsImportConfig.model_validate(
                {
                    "service_url": "https://example.com/geoserver/ows",
                    "type_name": "geonode:large",
                    "source_name": "Large",
                    "page_size": 1,
                    "max_features": 1,
                    "max_page_bytes": 1_024,
                }
            ),
            NodeInput(),
        )


@pytest.mark.asyncio
async def test_feature_collection_storage_keeps_exact_source(
    tmp_path: Path,
) -> None:
    collection = GeoFeatureCollection.from_geojson_bytes(
        feature_collection((13.405, 52.52)),
        "cities.geojson",
    )
    uow = InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path / "objects")
    values = ArtifactValues(
        (feature_collection_artifact(),),
        uow=uow,
        storage=storage,
        bucket="test",
        storage_backend="local",
    )
    ref = await values.write(
        GEO_FEATURE_COLLECTION.key,
        collection,
        ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=TEST_WORKSPACE_ID,
                node_id="import",
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )
    assert await values.resolve(ref, TEST_WORKSPACE_ID) == collection
    async with uow as uow:
        artifact = await uow.artifacts.get(TEST_WORKSPACE_ID, ref.artifact_id)
    assert artifact is not None
    assert artifact.inline_payload is None
    assert artifact.content_type == "application/geo+json"
    assert artifact.workspace_id == TEST_WORKSPACE_ID
    assert artifact.object_key is not None
    assert artifact.object_key.startswith(
        f"workspaces/{TEST_WORKSPACE_ID}/geo.feature_collection/v1/"
    )
    assert artifact.metadata["property_fields"] == [
        {"id": "name", "title": "name", "value_type": "text"}
    ]
    portable = PortableArtifactBundleMetadata.model_validate(
        artifact.metadata[PORTABLE_BUNDLE_METADATA_KEY]
    )
    assert len(portable.files) == 2
    assert portable.references == ()
    assert "vector_projection" not in artifact.metadata


@pytest.mark.asyncio
async def test_empty_feature_source_is_exact(
    tmp_path: Path,
) -> None:
    collection = GeoFeatureCollection(
        features=[],
        source_name="Empty",
        bounds=None,
    )
    uow = InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path / "objects")
    ref = await ArtifactValues(
        (feature_collection_artifact(),),
        uow=uow,
        storage=storage,
        bucket="test",
        storage_backend="local",
    ).write(
        GEO_FEATURE_COLLECTION.key,
        collection,
        ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=TEST_WORKSPACE_ID,
                node_id="empty",
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )

    async with uow as uow:
        artifact = await uow.artifacts.get(TEST_WORKSPACE_ID, ref.artifact_id)
    assert artifact is not None
    assert artifact.metadata["feature_count"] == 0
    assert "vector_projection" not in artifact.metadata
    portable = PortableArtifactBundleMetadata.model_validate(
        artifact.metadata[PORTABLE_BUNDLE_METADATA_KEY]
    )
    assert portable.references == ()
    assert len(portable.files) == 1


@pytest.mark.asyncio
async def test_wfs_import_dials_a_named_private_service_only_with_the_operator_grant(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A self-hosted WFS behind a private address is dialable by grant alone.

    The node configuration still rejects a loopback literal, so the destination is
    named the way an author would name it and resolves to the listener behind the
    grant. The dial keeps the name in the `Host` header, so the service sees the
    endpoint the graph named rather than an address.
    """

    monkeypatch.setattr(socket, "getaddrinfo", resolve_loopback_host)

    async def fetch(egress_policy: object) -> int:
        client = WfsClient(egress_policy=egress_policy)  # pyright: ignore[reportArgumentType]
        result = await client.fetch_feature_collection(
            service_url=f"http://wfs.internal:{listener.port}/geoserver/ows",
            type_name="internal:roads",
            source_name="Roads",
            page_size=1,
            max_features=1,
            max_page_bytes=1_024,
            timeout_seconds=5,
            bbox=None,
        )
        return len(result.features)

    async with loopback_http_listener(
        body=feature_collection((13.4, 52.5))
    ) as listener:
        assert await fetch(trusted_loopback_network()) == 1
        request = listener.requests[0]
        assert request.path.startswith("/geoserver/ows")
        assert request.headers["host"] == f"wfs.internal:{listener.port}"

        with pytest.raises(WfsImportError, match="wfs.internal.*DNS validation"):
            await fetch(EgressPolicy())

        assert len(listener.requests) == 1


@pytest.mark.parametrize(
    "service_url",
    ["http://[::1]:4000/geoserver/ows", "http://[fd00::10]:4000/geoserver/ows"],
)
def test_wfs_config_rejects_a_bracketed_ipv6_literal_address(service_url: str) -> None:
    """A bracketed IPv6 literal is an address, not a name to be trusted.

    `AnyHttpUrl` keeps the brackets, and an address that cannot be parsed is not
    the same as an address that is public; the guard that rejects them is the one
    that reads them.
    """

    with pytest.raises(ValidationError, match="must not target"):
        WfsImportConfig.model_validate(
            {
                "service_url": service_url,
                "type_name": "internal:roads",
                "source_name": "Roads",
                "max_features": 1,
            }
        )


@pytest.mark.asyncio
async def test_raster_layer_accepts_a_georeferenced_tiff_directly() -> None:
    tiff_ref = artifact_ref(TIFF_FILE)
    contract = derive_input_contract(RasterLayerInput).ports["raster"]

    layer = await _build_raster_layer(
        RasterLayerConfig(title="Sheet"),
        RasterLayerInput.model_validate({"raster": tiff_ref.model_dump()}),
    )

    assert contract.accepts == TIFF_FILE.key
    assert contract.also_accepts == (VIRTUAL_RASTER.key,)
    assert layer.layer.source.kind == "raster_scan"
    assert type(layer.layer.source.artifact) is ArtifactRef
    assert layer.layer.source.artifact == tiff_ref


def _tiff_sequence(*refs: ArtifactRef) -> dict[str, object]:
    return ArtifactRefSequence.from_key(
        key=TIFF_FILE.key, item_refs=list(refs)
    ).model_dump(mode="json")


@pytest.mark.asyncio
async def test_raster_mosaic_flattens_refs_and_sequences_bottom_to_top() -> None:
    bottom = artifact_ref(TIFF_FILE)
    middle = artifact_ref(TIFF_FILE)
    upper = artifact_ref(TIFF_FILE)
    top = artifact_ref(TIFF_FILE)
    contract = derive_input_contract(RasterMosaicInput).ports["rasters"]

    output = await _build_raster_mosaic(
        RasterMosaicConfig(opacity=0.5),
        RasterMosaicInput.model_validate(
            {
                "rasters": [
                    bottom.model_dump(mode="json"),
                    middle.model_dump(mode="json"),
                    _tiff_sequence(upper, top),
                ]
            }
        ),
    )

    assert contract.instance_plugs is True
    assert contract.spare_plugs is False
    assert {contract.accepts, *contract.also_accepts} == {
        TIFF_FILE.key,
        VIRTUAL_RASTER.key,
    }
    source = output.layer.source
    assert isinstance(source, GeoRasterMosaicSource)
    assert source.artifacts == [bottom, middle, upper, top]
    assert all(type(ref) is ArtifactRef for ref in source.artifacts)
    assert output.layer.title == "Raster mosaic"
    assert output.layer.opacity == 0.5
    assert output.layer.style.kind == "raster"


@pytest.mark.asyncio
async def test_raster_mosaic_rejects_duplicate_and_too_many_rasters() -> None:
    sheet = artifact_ref(TIFF_FILE)
    with pytest.raises(UserFacingNodeError, match="connected more than once"):
        await _build_raster_mosaic(
            RasterMosaicConfig(),
            RasterMosaicInput.model_validate(
                {"rasters": [sheet.model_dump(mode="json"), _tiff_sequence(sheet)]}
            ),
        )

    many = [artifact_ref(TIFF_FILE) for _ in range(65)]
    with pytest.raises(UserFacingNodeError, match="at most 64 rasters, got 65"):
        await _build_raster_mosaic(
            RasterMosaicConfig(),
            RasterMosaicInput.model_validate({"rasters": [_tiff_sequence(*many)]}),
        )


def test_raster_mosaic_source_rejects_other_artifact_types() -> None:
    with pytest.raises(ValidationError, match="must reference file.tiff@1"):
        GeoRasterMosaicSource(artifacts=[artifact_ref(GEO_FEATURE_COLLECTION)])
    with pytest.raises(ValidationError, match="raster style"):
        GeoMapLayer(
            title="Mosaic",
            source=GeoRasterMosaicSource(artifacts=[artifact_ref(TIFF_FILE)]),
            style=GeoVectorStyle(),
        )


# --- bbox runtime validation (Area 3 #3) ---


@pytest.mark.parametrize(
    "bbox",
    [
        (20.0, 50.0, 10.0, 60.0),  # west > east (inverted)
        (10.0, 60.0, 20.0, 50.0),  # south > north (inverted)
        (-181.0, 0.0, 0.0, 1.0),  # west out of range
        (0.0, 0.0, 181.0, 1.0),  # east out of range
        (0.0, -91.0, 1.0, 0.0),  # south out of range
        (0.0, 0.0, 1.0, 91.0),  # north out of range
        (float("nan"), 0.0, 1.0, 1.0),  # non-finite
    ],
)
def test_wfs_import_config_rejects_invalid_bbox(bbox: tuple[float, ...]) -> None:
    with pytest.raises(ValidationError, match="bbox"):
        WfsImportConfig.model_validate(
            {
                "service_url": "https://example.com/geoserver/ows",
                "type_name": "geonode:test",
                "source_name": "Test",
                "bbox": list(bbox),
            }
        )


def test_wfs_import_config_accepts_valid_bbox() -> None:
    config = WfsImportConfig.model_validate(
        {
            "service_url": "https://example.com/geoserver/ows",
            "type_name": "geonode:test",
            "source_name": "Test",
            "bbox": [10.0, 50.0, 20.0, 60.0],
        }
    )
    assert config.bbox == (10.0, 50.0, 20.0, 60.0)


def test_wfs_import_config_accepts_none_bbox() -> None:
    config = WfsImportConfig.model_validate(
        {
            "service_url": "https://example.com/geoserver/ows",
            "type_name": "geonode:test",
            "source_name": "Test",
            "bbox": None,
        }
    )
    assert config.bbox is None


# --- Error subclassing and sanitization (§4.6) ---


def test_gis_errors_are_user_facing() -> None:
    assert issubclass(GeoFeaturesToTableError, UserFacingNodeError)
    assert issubclass(TableToGeoFeaturesError, UserFacingNodeError)
    assert issubclass(WfsImportError, UserFacingNodeError)


def test_wfs_error_does_not_leak_service_url_query_params() -> None:
    """A service URL with a secret query param must not appear in the error."""

    secret_url = "https://example.com/geoserver/ows?api_key=super-secret-token"
    with pytest.raises(WfsImportError) as raised:
        import asyncio

        asyncio.run(
            WfsClient().fetch_feature_collection(
                service_url=secret_url,
                type_name="geonode:test",
                source_name="Test",
                page_size=1,
                max_features=1,
                max_page_bytes=1_024,
                timeout_seconds=1,
                bbox=None,
            )
        )
    message = str(raised.value)
    assert "super-secret-token" not in message
    assert "api_key" not in message
    assert "example.com" in message  # host is shown


@pytest.mark.parametrize("status", [200, 503])
async def test_wfs_errors_bound_labels_and_omit_remote_type(
    monkeypatch: pytest.MonkeyPatch, status: int
) -> None:
    type_name = "layer:" + "x" * 1018
    config = WfsImportConfig.model_validate(
        {
            "service_url": "https://example.com/wfs",
            "type_name": type_name,
            "source_name": "Test",
        }
    )
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(status, json={"type": "secret-response", "features": []})

    monkeypatch.setattr(socket, "getaddrinfo", resolve_public_host)
    node = ImportWfsNode(WfsClient(transport=httpx.MockTransport(respond)))

    with pytest.raises(WfsImportError) as raised:
        await node.run(
            NodeExecutionContext(workspace_id=TEST_WORKSPACE_ID), config, NodeInput()
        )

    message = str(raised.value)
    assert requests[0].url.params["typeNames"] == type_name
    assert len(message) < MAX_NODE_ERROR_MESSAGE_LENGTH
    assert "layer:" in message
    assert "secret-response" not in message
    assert ("FeatureCollection" if status == 200 else "status=503") in message


def test_geo_json_parse_error_is_user_facing() -> None:
    from grafy_plugin_gis.features.parse_geojson import GeoJsonParseError

    assert issubclass(GeoJsonParseError, UserFacingNodeError)
