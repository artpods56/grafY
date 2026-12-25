"""List the feature layers of a stored GeoPackage without running a node."""

import asyncio
import sqlite3
import threading
import time
from collections.abc import Callable
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

from grafy_core.artifacts import ArtifactObject, ArtifactTypeKey
from grafy_core.contracts.files import GPKG_FILE
from grafy_core.ports.storage import ChunkReader, FileStoragePort
from grafy_core.spatial.geopackage import (
    GEOPACKAGE_MAX_BYTES,
    GEOPACKAGE_MAX_COLUMNS,
    GeoPackageError,
    GeoPackageLayer,
    GeoPackageSrs,
    count_features,
    list_vector_layers,
    open_geopackage,
    resolve_coordinate_system,
    srs_authority,
)
from pyproj import CRS, Transformer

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
    deadline = time.monotonic() + _INSPECTION_TIMEOUT_SECONDS
    # Layers usually share one coordinate system; resolve each only once.
    known: dict[tuple[object, ...], bool] = {}
    with open_geopackage(
        path, timeout_seconds=_INSPECTION_TIMEOUT_SECONDS, cancelled=cancelled
    ) as connection:
        layers = list_vector_layers(connection)
        # Every coordinate system before the first count, so that slow counting
        # cannot use up the time they need.
        usable_crs: list[bool] = []
        for layer in layers:
            _stop_if_cancelled(cancelled)
            usable_crs.append(_usable_crs(layer.srs, known, deadline))
        summaries: list[GpkgLayerSummary] = []
        for layer, usable in zip(layers, usable_crs, strict=True):
            _stop_if_cancelled(cancelled)
            summaries.append(
                _summary(connection, layer, usable_crs=usable, cancelled=cancelled)
            )
    return GpkgLayersResponse(layers=summaries)


def _stop_if_cancelled(cancelled: Callable[[], bool]) -> None:
    if cancelled():
        raise GeoPackageError("Reading this GeoPackage was cancelled.")


def _summary(
    connection: sqlite3.Connection,
    layer: GeoPackageLayer,
    *,
    usable_crs: bool,
    cancelled: Callable[[], bool],
) -> GpkgLayerSummary:
    # The same refusals as gis.gpkg.read@1 makes before it decodes a row.
    readable = (
        usable_crs
        and len(layer.columns) < GEOPACKAGE_MAX_COLUMNS
        and not layer.has_invalid_column_names
    )
    feature_count: int | None = None
    try:
        feature_count = count_features(connection, layer)
    except sqlite3.DatabaseError as error:
        # An interrupted count may mean the request is gone, not that time ran out.
        _stop_if_cancelled(cancelled)
        # Out of time, or a value too large to count: the layer is still worth
        # listing without its count. Anything else, such as a view calling a
        # function, is this layer's fault.
        if error.sqlite_errorcode not in (
            sqlite3.SQLITE_INTERRUPT,
            sqlite3.SQLITE_TOOBIG,
        ):
            readable = False
    return GpkgLayerSummary(
        name=layer.name,
        title=layer.title,
        geometry_type=layer.geometry_type,
        feature_count=feature_count,
        crs=_crs_label(layer.srs),
        readable=readable,
    )


def _usable_crs(
    srs: GeoPackageSrs | None,
    known: dict[tuple[object, ...], bool],
    deadline: float,
) -> bool:
    """Whether a layer's system converts to WGS84, resolving each one only once."""

    # 0 and -1 are the specification's "undefined" systems.
    if srs is None or srs.srs_id in (0, -1):
        return False
    authority = srs_authority(srs)
    by_authority = (authority,)
    by_definition = (authority, srs.definition_12_063, srs.definition)
    for key in (by_authority, by_definition):
        if key in known:
            return known[key]
    if time.monotonic() >= deadline:
        raise GeoPackageError("Timed out reading GeoPackage layers.")

    found_by_authority = False

    def from_authority(organization: str, code: int) -> CRS:
        nonlocal found_by_authority
        crs = CRS.from_authority(organization, code)
        found_by_authority = True
        return crs

    usable = _converts_to_wgs84(srs, from_authority=from_authority)
    # A registry hit ignores the definitions, so rows that differ only there share it.
    known[by_authority if found_by_authority else by_definition] = usable
    return usable


def _converts_to_wgs84(
    srs: GeoPackageSrs,
    *,
    from_authority: Callable[[str, int], CRS] = CRS.from_authority,
) -> bool:
    try:
        crs = resolve_coordinate_system(
            srs, from_authority=from_authority, from_wkt=CRS.from_wkt
        )
        if crs.to_epsg() != 4326:
            Transformer.from_crs(crs, CRS.from_epsg(4326), always_xy=True)
    except Exception:
        return False
    return True


def _crs_label(srs: GeoPackageSrs | None) -> str | None:
    """Name the coordinate system the layer declares, usable or not."""

    # 0 and -1 are the specification's "undefined" systems.
    if srs is None or srs.srs_id in (0, -1):
        return None
    authority = srs_authority(srs)
    if authority is not None:
        organization, code = authority
        return f"{organization}:{code}"
    for definition in (srs.definition_12_063, srs.definition):
        if definition is None:
            continue
        if definition.strip().lower() not in ("", "undefined"):
            return srs.name.strip() or f"SRS {srs.srs_id}"
    return None
