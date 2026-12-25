"""List the feature layers of a stored GeoPackage without running a node."""

import asyncio
import sqlite3
import threading
from collections.abc import Callable
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

from grafy_core.artifacts import ArtifactObject, ArtifactTypeKey
from grafy_core.contracts.files import GPKG_FILE
from grafy_core.ports.storage import ChunkReader, FileStoragePort
from grafy_core.spatial.geopackage import (
    GEOPACKAGE_MAX_BYTES,
    GeoPackageError,
    GeoPackageLayer,
    GeoPackageSrs,
    count_features,
    list_vector_layers,
    open_geopackage,
)

from grafy_api.features.artifacts.errors import (
    ArtifactResponseTooLargeError,
    GeoPackageUnreadableError,
)
from grafy_api.features.artifacts.geo.contracts import (
    GpkgLayersResponse,
    GpkgLayerSummary,
)
from grafy_api.shared.failures import (
    ArtifactContentUnavailableError,
    WorkbenchOperationError,
)

_COPY_CHUNK_BYTES = 1024 * 1024
_INSPECTION_TIMEOUT_SECONDS = 10.0


async def load_gpkg_layers(
    artifact: ArtifactObject, storage: FileStoragePort
) -> GpkgLayersResponse:
    """Copy the file beside SQLite and describe its layers in a worker thread."""

    key = ArtifactTypeKey(artifact.artifact_type, artifact.schema_version)
    if key != GPKG_FILE.key:
        raise WorkbenchOperationError(
            f"Artifact {artifact.id} is not a file.gpkg@1 artifact"
        )
    if artifact.bucket is None or artifact.object_key is None:
        raise ArtifactContentUnavailableError(
            f"GeoPackage artifact {artifact.id} has no storage object"
        )
    if artifact.byte_size is not None:
        _check_size(artifact.id, artifact.byte_size)
    try:
        reader = await storage.open_chunks(artifact.bucket, artifact.object_key)
    except Exception as exc:
        raise ArtifactContentUnavailableError(
            f"Could not open GeoPackage artifact {artifact.id}"
        ) from exc

    # A cancelled request cannot stop its thread, so the thread has to ask.
    abandoned = threading.Event()
    try:
        return await asyncio.to_thread(_inspect, artifact.id, reader, abandoned.is_set)
    finally:
        abandoned.set()


def _check_size(artifact_id: UUID, byte_size: int) -> None:
    if byte_size > GEOPACKAGE_MAX_BYTES:
        raise ArtifactResponseTooLargeError(
            artifact_id=artifact_id,
            byte_size=byte_size,
            max_byte_size=GEOPACKAGE_MAX_BYTES,
        )


def _inspect(
    artifact_id: UUID, reader: ChunkReader, cancelled: Callable[[], bool]
) -> GpkgLayersResponse:
    with TemporaryDirectory() as directory:
        path = Path(directory) / "upload.gpkg"
        try:
            _copy(artifact_id, reader, path, cancelled)
        finally:
            reader.close()
        try:
            return _read_layers(path, cancelled)
        except GeoPackageError as exc:
            raise GeoPackageUnreadableError(str(exc)) from exc


def _copy(
    artifact_id: UUID,
    reader: ChunkReader,
    path: Path,
    cancelled: Callable[[], bool],
) -> None:
    copied = 0
    with path.open("wb") as target:
        while not cancelled():
            try:
                chunk = reader.read(_COPY_CHUNK_BYTES)
            except Exception as exc:
                raise ArtifactContentUnavailableError(
                    f"Could not read GeoPackage artifact {artifact_id}"
                ) from exc
            if not chunk:
                return
            # The recorded size may be missing or wrong; the bytes are not.
            copied += len(chunk)
            _check_size(artifact_id, copied)
            target.write(chunk)


def _read_layers(path: Path, cancelled: Callable[[], bool]) -> GpkgLayersResponse:
    with open_geopackage(
        path, timeout_seconds=_INSPECTION_TIMEOUT_SECONDS, cancelled=cancelled
    ) as connection:
        layers = [
            _summary(connection, layer) for layer in list_vector_layers(connection)
        ]
    return GpkgLayersResponse(layers=layers)


def _summary(
    connection: sqlite3.Connection, layer: GeoPackageLayer
) -> GpkgLayerSummary:
    try:
        feature_count = count_features(connection, layer)
    except sqlite3.OperationalError as error:
        # Out of time: the layer is still worth listing without its count.
        if error.sqlite_errorcode != sqlite3.SQLITE_INTERRUPT:
            raise
        feature_count = None
    crs = _crs_label(layer.srs)
    return GpkgLayerSummary(
        name=layer.name,
        title=layer.title,
        geometry_type=layer.geometry_type,
        feature_count=feature_count,
        crs=crs,
        readable=crs is not None,
    )


def _crs_label(srs: GeoPackageSrs | None) -> str | None:
    """Name the layer's coordinate system, or ``None`` when it has none."""

    # 0 and -1 are the specification's "undefined" systems.
    if srs is None or srs.srs_id in (0, -1):
        return None
    organization = srs.organization.strip().upper()
    if organization not in ("", "NONE") and srs.organization_code > 0:
        return f"{organization}:{srs.organization_code}"
    for definition in (srs.definition_12_063, srs.definition):
        if definition is None:
            continue
        if definition.strip().lower() not in ("", "undefined"):
            return srs.name.strip() or f"SRS {srs.srs_id}"
    return None
