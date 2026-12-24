"""Stored spatial compatibility across API readers and GIS producers."""

from uuid import UUID

import pytest
from grafy_core.artifacts import ArtifactRef
from grafy_core.spatial.contracts import (
    GeoFeatureCollection,
    GeoFeatureCollectionPayload,
    GeoMapDocument,
    GeoRasterMosaicSource,
)
from pydantic import ValidationError


def test_feature_reader_accepts_an_unbounded_payload_while_producer_checks_geometry() -> (
    None
):
    payload = {
        "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [1, 2]}}
        ],
        "source_name": "unbounded",
        "bounds": None,
    }

    assert GeoFeatureCollectionPayload.model_validate(payload).bounds is None
    with pytest.raises(ValidationError, match="bounds do not match"):
        GeoFeatureCollection.model_validate(payload)


def test_feature_producer_serialization_matches_stored_contract() -> None:
    producer = GeoFeatureCollection.from_features(
        [
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [1, 2]},
                "properties": {"name": "Żółw"},
            }
        ],
        "sample",
    )
    reader = GeoFeatureCollectionPayload.model_validate_json(producer.model_dump_json())

    assert reader.model_dump_json() == producer.model_dump_json()
    assert reader.bounds == (1.0, 2.0, 1.0, 2.0)


def test_map_document_holds_layers_features_and_rasters_in_one_shape() -> None:
    payload = {
        "layers": [
            {
                "artifact_id": str(UUID(int=index)),
                "artifact_type": artifact_type,
                "schema_version": 1,
                "content_hash": None,
            }
            for index, artifact_type in enumerate(
                (
                    "geo.map_layer",
                    "geo.feature_collection",
                    "file.tiff",
                    "image.virtual_raster",
                )
            )
        ],
        "basemap": "none",
        "initial_bounds": None,
    }

    document = GeoMapDocument.model_validate(payload)

    assert document.model_dump(mode="json") == payload


@pytest.mark.parametrize(
    ("artifact_type", "schema_version"),
    [("table.data", 1), ("geo.map_document", 1), ("file.tiff", 2)],
)
def test_map_document_refuses_what_it_cannot_draw(
    artifact_type: str, schema_version: int
) -> None:
    ref = ArtifactRef(
        artifact_id=UUID(int=1),
        artifact_type=artifact_type,
        schema_version=schema_version,
    )

    with pytest.raises(ValidationError, match="map document layer must reference"):
        GeoMapDocument(layers=[ref])


def test_mosaic_source_holds_tiffs_and_virtual_rasters() -> None:
    sheet = ArtifactRef(
        artifact_id=UUID(int=1), artifact_type="file.tiff", schema_version=1
    )
    masked = ArtifactRef(
        artifact_id=UUID(int=2), artifact_type="image.virtual_raster", schema_version=1
    )

    source = GeoRasterMosaicSource(artifacts=[sheet, masked])

    assert source.artifacts == [sheet, masked]
