from io import BytesIO
from typing import Any, cast
from uuid import UUID

import pytest
from grafy_core.contracts.artifacts import (
    BOOLEAN_VALUE,
    INTEGER_VALUE,
    MARKDOWN,
    NUMBER_VALUE,
    TEXT_VALUE,
    IntegerValuePayload,
    MarkdownValue,
    TextValuePayload,
)
from grafy_core.artifacts import ArtifactRef
from grafy_core.artifacts.conversions import (
    BMP_FILE_TO_RASTER,
    BOOLEAN_TO_TEXT,
    CANONICAL_ARTIFACT_CONVERSIONS,
    CANONICAL_ARTIFACT_CONVERSIONS_BY_KEY,
    GEOJSON_FILE_TO_FEATURE_COLLECTION,
    INTEGER_TO_NUMBER,
    INTEGER_TO_TEXT,
    JPEG_FILE_TO_RASTER,
    MARKDOWN_TO_TEXT,
    NUMBER_TO_TEXT,
    PNG_FILE_TO_RASTER,
    TEXT_FILE_TO_TEXT,
    TIFF_FILE_TO_RASTER,
    WEBP_FILE_TO_RASTER,
)
from grafy_core.artifacts.conversion_types import ArtifactConversionKey, Conversion
from grafy_core.artifacts.documents import (
    BmpFile,
    GeoJsonFile,
    JpegFile,
    PngFile,
    RasterImage,
    TiffFile,
    TxtFile,
    WebpFile,
)
from grafy_core.contracts.files import GEOJSON_FILE, TXT_FILE
from grafy_core.nodes.ports import Ref
from grafy_core.runtime.artifact_values import scalar_artifact
from grafy_core.spatial.artifacts import GEO_FEATURE_COLLECTION
from grafy_core.spatial.contracts import GeoFeatureCollection
from PIL import Image


def test_integer_to_text_is_an_exact_deployment_owned_conversion() -> None:
    assert CANONICAL_ARTIFACT_CONVERSIONS == (
        INTEGER_TO_TEXT,
        INTEGER_TO_NUMBER,
        NUMBER_TO_TEXT,
        BOOLEAN_TO_TEXT,
        MARKDOWN_TO_TEXT,
        TEXT_FILE_TO_TEXT,
        PNG_FILE_TO_RASTER,
        JPEG_FILE_TO_RASTER,
        WEBP_FILE_TO_RASTER,
        TIFF_FILE_TO_RASTER,
        BMP_FILE_TO_RASTER,
        GEOJSON_FILE_TO_FEATURE_COLLECTION,
    )
    assert CANONICAL_ARTIFACT_CONVERSIONS_BY_KEY == {
        ArtifactConversionKey(conversion.id, conversion.version): conversion
        for conversion in CANONICAL_ARTIFACT_CONVERSIONS
    }


def test_canonical_conversion_registry_is_immutable() -> None:
    mutable_view = cast(dict[object, object], CANONICAL_ARTIFACT_CONVERSIONS_BY_KEY)
    key = ArtifactConversionKey(INTEGER_TO_TEXT.id, INTEGER_TO_TEXT.version)

    with pytest.raises(TypeError):
        mutable_view[key] = INTEGER_TO_TEXT


@pytest.mark.asyncio
async def test_geojson_file_converts_to_an_exact_feature_collection() -> None:
    conversion = GEOJSON_FILE_TO_FEATURE_COLLECTION
    assert conversion.id == "builtin.file.geojson_to_feature_collection"
    assert conversion.version == 1
    assert conversion.source.spec.key == GEOJSON_FILE.key
    assert conversion.target.spec.key == GEO_FEATURE_COLLECTION.key
    assert conversion.title == "As feature collection"

    content = b"""{
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "properties": {"name": "Boundary"},
            "geometry": {
                "type": "Polygon",
                "coordinates": [[
                    [10.0, 40.0], [11.0, 40.0], [11.0, 41.0],
                    [10.0, 41.0], [10.0, 40.0]
                ]]
            }
        }]
    }"""
    source = GeoJsonFile.from_content(
        content,
        content_type=GeoJsonFile.media_type,
        filename="boundary.geojson",
    )
    converted = await conversion.convert(source)
    assert isinstance(converted, GeoFeatureCollection)
    assert converted.source_name == "boundary.geojson"
    assert len(converted.features) == 1
    assert converted.features[0]["properties"] == {"name": "Boundary"}
    assert converted.bounds == (10.0, 40.0, 11.0, 41.0)

    broken = GeoJsonFile.from_content(
        b"{not valid GeoJSON",
        content_type=GeoJsonFile.media_type,
        filename="broken.geojson",
    )
    with pytest.raises(ValueError, match="not a valid GeoJSON FeatureCollection"):
        _ = await conversion.convert(broken)


def test_artifact_refs_match_across_plain_and_typed_references() -> None:
    plain = ArtifactRef(
        artifact_id=UUID(int=41),
        artifact_type=GEO_FEATURE_COLLECTION.key.id,
        schema_version=GEO_FEATURE_COLLECTION.key.schema_version,
        content_hash="d" * 64,
    )
    typed = Ref[GeoFeatureCollection](
        artifact_id=plain.artifact_id,
        artifact_type=plain.artifact_type,
        schema_version=plain.schema_version,
        content_hash=plain.content_hash,
    )

    assert plain.matches(typed)
    assert typed.matches(plain)
    assert type(typed.plain()) is ArtifactRef
    assert typed.plain() == plain

    mismatches = (
        {"artifact_id": UUID(int=42)},
        {"artifact_type": "file.geojson"},
        {"schema_version": 2},
        {"content_hash": "e" * 64},
    )
    for update in mismatches:
        assert not plain.matches(typed.model_copy(update=update))
        assert not typed.matches(plain.model_copy(update=update))


@pytest.mark.asyncio
async def test_integer_to_text_converts_the_declared_scalar() -> None:
    assert INTEGER_TO_TEXT.id == "builtin.scalar.integer_to_text"
    assert INTEGER_TO_TEXT.version == 1
    assert INTEGER_TO_TEXT.source.spec.key == INTEGER_VALUE.key
    assert INTEGER_TO_TEXT.target.spec.key == TEXT_VALUE.key
    assert INTEGER_TO_TEXT.source.value_type is int
    assert INTEGER_TO_TEXT.target.value_type is str
    assert INTEGER_TO_TEXT.title == "As text"
    assert await INTEGER_TO_TEXT.convert(42) == "42"


@pytest.mark.asyncio
async def test_integer_to_number_widens_to_a_float() -> None:
    assert INTEGER_TO_NUMBER.id == "builtin.scalar.integer_to_number"
    assert INTEGER_TO_NUMBER.source.spec.key == INTEGER_VALUE.key
    assert INTEGER_TO_NUMBER.target.spec.key == NUMBER_VALUE.key
    assert INTEGER_TO_NUMBER.target.value_type is float
    converted = await INTEGER_TO_NUMBER.convert(7)
    assert converted == 7.0
    assert type(converted) is float


@pytest.mark.asyncio
async def test_number_to_text_keeps_a_whole_number_whole() -> None:
    assert NUMBER_TO_TEXT.id == "builtin.scalar.number_to_text"
    assert NUMBER_TO_TEXT.source.spec.key == NUMBER_VALUE.key
    assert NUMBER_TO_TEXT.target.spec.key == TEXT_VALUE.key
    assert await NUMBER_TO_TEXT.convert(3.0) == "3"
    assert await NUMBER_TO_TEXT.convert(0.25) == "0.25"
    assert await NUMBER_TO_TEXT.convert(-1.5) == "-1.5"


@pytest.mark.asyncio
async def test_boolean_to_text_writes_json_words() -> None:
    assert BOOLEAN_TO_TEXT.id == "builtin.scalar.boolean_to_text"
    assert BOOLEAN_TO_TEXT.source.spec.key == BOOLEAN_VALUE.key
    assert BOOLEAN_TO_TEXT.target.spec.key == TEXT_VALUE.key
    assert BOOLEAN_TO_TEXT.source.value_type is bool
    assert await BOOLEAN_TO_TEXT.convert(True) == "true"
    assert await BOOLEAN_TO_TEXT.convert(False) == "false"


@pytest.mark.asyncio
async def test_markdown_to_text_hands_the_source_through() -> None:
    assert MARKDOWN_TO_TEXT.id == "builtin.text.markdown_to_text"
    assert MARKDOWN_TO_TEXT.version == 1
    assert MARKDOWN_TO_TEXT.title == "As text"
    assert MARKDOWN_TO_TEXT.source.spec.key == MARKDOWN.key
    assert MARKDOWN_TO_TEXT.target.spec.key == TEXT_VALUE.key
    assert MARKDOWN_TO_TEXT.source.value_type is MarkdownValue
    assert MARKDOWN_TO_TEXT.target.value_type is str

    source = "  # héllo wörld — ünïcode\n\n  trailing lines kept\n\n  "
    assert await MARKDOWN_TO_TEXT.convert(MarkdownValue(markdown=source)) == source
    assert await MARKDOWN_TO_TEXT.convert(MarkdownValue(markdown="")) == ""


@pytest.mark.asyncio
async def test_text_file_to_text_reads_the_handle() -> None:
    assert TEXT_FILE_TO_TEXT.id == "builtin.file.txt_to_text"
    assert TEXT_FILE_TO_TEXT.version == 1
    assert TEXT_FILE_TO_TEXT.source.spec.key == TXT_FILE.key
    assert TEXT_FILE_TO_TEXT.target.spec.key == TEXT_VALUE.key
    assert TEXT_FILE_TO_TEXT.source.value_type is TxtFile
    assert TEXT_FILE_TO_TEXT.target.value_type is str

    hello = TxtFile.from_content(
        "héllo".encode(),
        content_type="text/plain",
        filename=None,
    )
    marked = TxtFile.from_content(
        b"\xef\xbb\xbfhello",
        content_type="text/plain",
        filename=None,
    )
    broken = TxtFile.from_content(
        b"\xff\xfe",
        content_type="text/plain",
        filename=None,
    )
    assert await TEXT_FILE_TO_TEXT.convert(hello) == "héllo"
    assert await TEXT_FILE_TO_TEXT.convert(marked) == "hello"
    with pytest.raises(UnicodeDecodeError):
        _ = await TEXT_FILE_TO_TEXT.convert(broken)


def test_conversion_rejects_a_blank_identity_or_title() -> None:
    source = scalar_artifact(INTEGER_VALUE, int, IntegerValuePayload)
    target = scalar_artifact(TEXT_VALUE, str, TextValuePayload)

    async def convert(value: int) -> str:
        return str(value)

    with pytest.raises(ValueError, match="id must not be blank"):
        Conversion(
            id="   ",
            version=1,
            title="As text",
            source=source,
            target=target,
            convert=convert,
        )
    with pytest.raises(ValueError, match="version must be positive"):
        Conversion(
            id="example.invalid",
            version=0,
            title="As text",
            source=source,
            target=target,
            convert=convert,
        )
    with pytest.raises(ValueError, match="title must not be blank"):
        Conversion(
            id="example.invalid",
            version=1,
            title="   ",
            source=source,
            target=target,
            convert=convert,
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("conversion", "file_type", "format_name", "mime"),
    [
        (PNG_FILE_TO_RASTER, PngFile, "PNG", "image/png"),
        (JPEG_FILE_TO_RASTER, JpegFile, "JPEG", "image/jpeg"),
        (WEBP_FILE_TO_RASTER, WebpFile, "WEBP", "image/webp"),
        (TIFF_FILE_TO_RASTER, TiffFile, "TIFF", "image/tiff"),
        (BMP_FILE_TO_RASTER, BmpFile, "BMP", "image/bmp"),
    ],
)
async def test_image_conversion_validates_and_preserves_bytes(
    conversion: Conversion[Any, RasterImage],
    file_type: type[BmpFile | JpegFile | PngFile | TiffFile | WebpFile],
    format_name: str,
    mime: str,
) -> None:
    buffer = BytesIO()
    Image.new("RGB", (2, 2)).save(buffer, format=format_name)
    content = buffer.getvalue()
    handle = file_type.from_content(content, content_type=mime, filename=None)
    result = await conversion.convert(handle)
    assert result.content_type == mime
    assert await result.read(max_bytes=len(content)) == content
    broken = file_type.from_content(content[:8], content_type=mime, filename=None)
    with pytest.raises((OSError, ValueError)):
        _ = await conversion.convert(broken)
