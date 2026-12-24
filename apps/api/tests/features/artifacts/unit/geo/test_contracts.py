from pathlib import Path
from uuid import UUID

import pytest
from grafy_api.features.artifacts.availability import ArtifactAvailability
from grafy_api.features.artifacts.geo.service import ArtifactGeoService
from grafy_api.main import app
from grafy_core.artifacts import ArtifactObject
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.spatial import contracts as core
from grafy_core.spatial import styles
from grafy_storage import LocalFileObjectStore
from pydantic import BaseModel


@pytest.mark.parametrize(
    ("name", "style"),
    [
        ("GeoFillStyle", styles.GeoFillStyle()),
        ("GeoLineStyle", styles.GeoLineStyle()),
        ("GeoPointStyle", styles.GeoPointStyle()),
        (
            "GeoPointCategory",
            styles.GeoPointCategory(id="city", title="City", values=[1]),
        ),
        ("GeoLabelStyle", styles.GeoLabelStyle(property="name")),
        ("GeoVectorStyle", styles.GeoVectorStyle()),
        (
            "GeoCategorizedPointStyle",
            styles.GeoCategorizedPointStyle(
                category_property="type",
                categories=[
                    styles.GeoPointCategory(id="city", title="City", values=[1])
                ],
            ),
        ),
        ("GeoRasterStyle", styles.GeoRasterStyle()),
    ],
)
def test_style_response_schema_requires_all_serialized_fields(
    name: str, style: BaseModel
) -> None:
    schemas = app.openapi()["components"]["schemas"]

    serialized = style.model_dump(mode="json")

    assert name in schemas
    assert f"{name}-Input" not in schemas
    assert f"{name}-Output" not in schemas
    assert schemas[name]["required"] == list(serialized)
    assert schemas[name]["properties"].keys() == serialized.keys()


@pytest.mark.parametrize(
    ("payload", "source_type"),
    [
        (
            """{
                "title": "Places",
                "source": {"kind": "feature_collection", "artifact": {
                    "artifact_id": "00000000-0000-0000-0000-000000000001",
                    "artifact_type": "geo.feature_collection", "schema_version": 1
                }},
                "style": {"kind": "vector"}
            }""",
            core.GeoFeatureArtifactSource,
        ),
        (
            """{
                "title": "Scan",
                "source": {"kind": "raster_scan", "artifact": {
                    "artifact_id": "00000000-0000-0000-0000-000000000001",
                    "artifact_type": "image.virtual_raster", "schema_version": 1
                }},
                "style": {"kind": "raster"}
            }""",
            core.GeoRasterArtifactSource,
        ),
        (
            """{
                "title": "Sheets",
                "source": {"kind": "raster_mosaic", "artifacts": [{
                    "artifact_id": "00000000-0000-0000-0000-000000000001",
                    "artifact_type": "file.tiff", "schema_version": 1
                }, {
                    "artifact_id": "00000000-0000-0000-0000-000000000002",
                    "artifact_type": "file.tiff", "schema_version": 1
                }]},
                "style": {"kind": "raster"}
            }""",
            core.GeoRasterMosaicSource,
        ),
    ],
    ids=["feature_collection", "raster_scan", "raster_mosaic"],
)
def test_stored_map_layer_reads_artifact_source(
    payload: str, source_type: type[BaseModel]
) -> None:
    layer = core.GeoMapLayer.model_validate_json(payload)

    assert isinstance(layer.source, source_type)


async def test_render_reads_stored_map_document_and_wms_layer(tmp_path: Path) -> None:
    uow = InMemoryUnitOfWork()
    geo = ArtifactGeoService(
        uow, LocalFileObjectStore(tmp_path), availability=ArtifactAvailability(uow)
    )
    workspace_id = UUID(int=7)
    layer = ArtifactObject(
        id=UUID(int=1),
        workspace_id=workspace_id,
        artifact_type="geo.map_layer",
        schema_version=1,
        content_type="application/json",
        storage_backend="inline",
        inline_payload={
            "title": "Atlas",
            "source": {
                "kind": "wms",
                "url": "https://maps.example.com/wms",
                "layer": "atlas:places",
                "bounds": [10, 40, 20, 50],
                "attribution": "Public maps",
            },
            "style": {"kind": "raster", "contrast": 0.4},
        },
    )
    async with uow:
        await uow.artifacts.add(layer)
        await uow.commit()
    document = ArtifactObject(
        workspace_id=workspace_id,
        artifact_type="geo.map_document",
        schema_version=1,
        content_type="application/json",
        storage_backend="inline",
        inline_payload={
            "layers": [
                {
                    "artifact_id": "00000000-0000-0000-0000-000000000001",
                    "artifact_type": "geo.map_layer",
                    "schema_version": 1,
                }
            ],
            "basemap": "none",
        },
    )

    descriptor = await geo.load_geo_render(document, workspace_id=workspace_id)

    assert descriptor.basemap == "none"
    assert descriptor.initial_bounds == (10, 40, 20, 50)
    [rendered] = descriptor.layers
    assert rendered.id == str(layer.id)
    assert rendered.source.kind == "raster"
    assert rendered.source.attribution == "Public maps"
    assert rendered.style.kind == "raster"
    assert rendered.style.contrast == 0.4
    assert rendered.style.resampling == "linear"
