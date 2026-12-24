from pathlib import Path
from uuid import UUID

import pytest
from grafy_api.features.artifacts.availability import ArtifactAvailability
from grafy_api.features.artifacts.geo import contracts as api
from grafy_api.features.artifacts.geo.service import ArtifactGeoService
from grafy_core.artifacts import ArtifactObject
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.spatial import contracts as core
from grafy_storage import LocalFileObjectStore
from pydantic import BaseModel


@pytest.mark.parametrize(
    ("stored", "response"),
    [
        (core.GeoFillStyle, api.GeoFillStyle),
        (core.GeoLineStyle, api.GeoLineStyle),
        (core.GeoPointStyle, api.GeoPointStyle),
        (core.GeoPointCategory, api.GeoPointCategory),
        (core.GeoLabelStyle, api.GeoLabelStyle),
        (core.GeoVectorStyle, api.GeoVectorStyle),
        (core.GeoCategorizedPointStyle, api.GeoCategorizedPointStyle),
        (core.GeoRasterStyle, api.GeoRasterStyle),
    ],
)
def test_response_style_fields_match_stored_style(
    stored: type[BaseModel], response: type[BaseModel]
) -> None:
    stored_fields = stored.model_fields.keys()

    response_fields = response.model_fields.keys()

    assert response_fields == stored_fields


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
