"""Read one layer of a GeoPackage file into an exact WGS84 feature collection."""

import asyncio
import tempfile
import threading
import time
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Annotated, Final, final, override

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.documents import GpkgFile
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.config_ui import field_ui
from grafy_core.plugins import NodeCachePolicy
from grafy_core.spatial.contracts import GeoFeatureCollection
from grafy_core.spatial.geopackage import (
    GEOPACKAGE_MAX_BYTES,
    GeoPackageError,
    GeoPackageLayer,
    list_vector_layers,
    open_geopackage,
)
from pydantic import Field, StrictInt, StrictStr, field_validator

from grafy_plugin_gis.declaration import GIS
from grafy_plugin_gis.features.gpkg_rows import (
    GPKG_READ_TIMEOUT_SECONDS,
    read_layer_features,
    resolve_layer_transformer,
)

_MAX_LISTED_LAYERS: Final = 10
_NAME_IN_MESSAGE: Final = 60


class GpkgReadError(UserFacingNodeError):
    """A GeoPackage file or its layer choice could not be read."""


class GpkgReadConfig(NodeConfig):
    layer_name: StrictStr | None = Field(
        default=None,
        min_length=1,
        max_length=1_024,
        title="Layer",
        description="Leave empty when the file has one layer.",
    )
    source_name: StrictStr | None = Field(
        default=None,
        min_length=1,
        max_length=1_024,
        title="Name",
        description="Defaults to the layer's title.",
        json_schema_extra=field_ui(advanced=True),
    )
    max_features: StrictInt = Field(
        default=50_000,
        ge=1,
        le=250_000,
        title="Feature limit",
        json_schema_extra=field_ui(advanced=True),
    )

    # ``layer_name`` is matched against the file's table name, spaces and all.
    @field_validator("source_name")
    @classmethod
    def validate_non_whitespace(cls, value: str | None) -> str | None:
        if value is not None and value != value.strip():
            raise ValueError("values must not have surrounding whitespace")
        return value


class GpkgReadInput(NodeInput):
    file: Annotated[GpkgFile, Field(description="GeoPackage to read.")]


class GpkgReadOutput(NodeOutput):
    features: Annotated[
        GeoFeatureCollection, Field(description="Layer features in WGS84.")
    ]


def _short(text: str) -> str:
    if len(text) <= _NAME_IN_MESSAGE:
        return text
    return text[: _NAME_IN_MESSAGE - 3] + "..."


def _listed_layers(layers: Sequence[GeoPackageLayer]) -> str:
    shown = ", ".join(
        f'"{_short(layer.name)}"' for layer in layers[:_MAX_LISTED_LAYERS]
    )
    remaining = len(layers) - _MAX_LISTED_LAYERS
    if remaining > 0:
        shown += f", and {remaining} more"
    return shown


def select_layer(
    layers: Sequence[GeoPackageLayer], layer_name: str | None
) -> GeoPackageLayer:
    """Pick the configured layer, or the only one; errors list the choices."""

    if not layers:
        raise GpkgReadError("This GeoPackage has no feature layers.")
    if layer_name is None:
        if len(layers) == 1:
            return layers[0]
        raise GpkgReadError(
            "This GeoPackage has several layers; choose one in the layer field. "
            f"Available layers: {_listed_layers(layers)}."
        )
    for layer in layers:
        if layer.name == layer_name:
            return layer
    raise GpkgReadError(
        f'No layer named "{_short(layer_name)}" in this GeoPackage. '
        f"Available layers: {_listed_layers(layers)}."
    )


def _source_name(config: GpkgReadConfig, layer: GeoPackageLayer) -> str:
    raw = config.source_name or layer.title or "GeoPackage layer"
    return raw[:1_024].strip() or "GeoPackage layer"


def _read_collection(
    content: bytes, config: GpkgReadConfig, cancelled: Callable[[], bool]
) -> GeoFeatureCollection:
    """Run the whole read in one worker thread: file, SQLite, shapely, pyproj."""

    deadline = time.monotonic() + GPKG_READ_TIMEOUT_SECONDS
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "layer.gpkg"
        path.write_bytes(content)
        try:
            with open_geopackage(
                path,
                timeout_seconds=GPKG_READ_TIMEOUT_SECONDS,
                cancelled=cancelled,
            ) as connection:
                layer = select_layer(list_vector_layers(connection), config.layer_name)
                transformer = resolve_layer_transformer(layer)
                features = read_layer_features(
                    connection,
                    layer,
                    max_features=config.max_features,
                    transformer=transformer,
                    cancelled=cancelled,
                    deadline=deadline,
                )
            collection = GeoFeatureCollection.from_features(
                features, _source_name(config, layer)
            )
            return collection
        except GeoPackageError as exc:
            # Core's GeoPackage messages are fixed strings, safe to show.
            raise GpkgReadError(str(exc)) from exc
        except ValueError as exc:
            raise GpkgReadError(
                "The layer could not be converted into a valid WGS84 feature "
                "collection."
            ) from exc


@GIS.node(
    operator_id="gis.gpkg.read",
    version=1,
    title="Read GeoPackage layer",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class ReadGpkgNode(Node[GpkgReadConfig, GpkgReadInput, GpkgReadOutput]):
    """Read one GeoPackage layer into an exact WGS84 feature collection."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: GpkgReadConfig,
        inputs: GpkgReadInput,
        /,
    ) -> GpkgReadOutput:
        del context
        try:
            content = await inputs.file.read(max_bytes=GEOPACKAGE_MAX_BYTES)
        except ValueError as exc:
            megabytes = GEOPACKAGE_MAX_BYTES // (1024 * 1024)
            raise GpkgReadError(
                f"This GeoPackage is larger than {megabytes} MiB."
            ) from exc
        cancelled = threading.Event()
        try:
            collection = await asyncio.to_thread(
                _read_collection, content, config, cancelled.is_set
            )
        finally:
            # Stops the worker thread's progress handler when this task ends.
            cancelled.set()
        return GpkgReadOutput(features=collection)


__all__ = [
    "GpkgReadConfig",
    "GpkgReadError",
    "GpkgReadInput",
    "GpkgReadOutput",
    "ReadGpkgNode",
    "select_layer",
]
