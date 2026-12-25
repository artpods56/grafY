"""Import a bounded WGS84 feature collection from an OGC WFS 2.0 service."""

from typing import Annotated, final, override

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.nodes.config_ui import field_ui
from grafy_core.plugins import (
    NodeCachePolicy,
    NodeHttpEgressContract,
    NodeHttpEgressInput,
)
from grafy_core.providers.egress import validated_public_destination
from grafy_core.spatial.bounds import Bounds, validated_bounds
from grafy_core.spatial.contracts import GeoFeatureCollection
from pydantic import AnyHttpUrl, Field, StrictInt, StrictStr, field_validator

from grafy_plugin_gis.declaration import GIS
from grafy_plugin_gis.features.wfs_client import (
    WFS_IMPORT_MAX_FEATURES,
    WFS_IMPORT_TOTAL_RESPONSE_MAX_BYTES,
    WfsClient,
)


class WfsImportConfig(NodeConfig):
    service_url: AnyHttpUrl = Field(title="Service address")
    type_name: StrictStr = Field(min_length=1, max_length=1_024, title="Feature type")
    source_name: StrictStr = Field(min_length=1, max_length=1_024, title="Name")
    bbox: Bounds | None = Field(
        default=None,
        title="Area",
        description="Optional west, south, east, north box to limit the import.",
    )
    sort_by: StrictStr | None = Field(
        default=None,
        min_length=1,
        max_length=1_024,
        title="Sort by",
        description="Optional WFS SortBy expression for deterministic paging.",
        json_schema_extra=field_ui(advanced=True),
    )
    page_size: StrictInt = Field(
        default=1_000,
        ge=1,
        le=10_000,
        title="Page size",
        json_schema_extra=field_ui(advanced=True),
    )
    max_features: StrictInt = Field(
        default=10_000,
        ge=1,
        le=WFS_IMPORT_MAX_FEATURES,
        title="Feature limit",
        description=f"Total features to import, at most {WFS_IMPORT_MAX_FEATURES:,}.",
        json_schema_extra=field_ui(advanced=True),
    )
    max_page_bytes: StrictInt = Field(
        default=16 * 1024 * 1024,
        ge=1_024,
        le=WFS_IMPORT_TOTAL_RESPONSE_MAX_BYTES,
        title="Page byte limit",
        description=(
            "Maximum response bytes for one WFS page; the complete import also "
            f"has a fixed {WFS_IMPORT_TOTAL_RESPONSE_MAX_BYTES}-byte wire limit."
        ),
        json_schema_extra=field_ui(advanced=True),
    )
    timeout_seconds: float = Field(
        default=30.0,
        gt=0.0,
        le=300.0,
        title="Timeout (seconds)",
        json_schema_extra=field_ui(advanced=True),
    )

    @field_validator("service_url")
    @classmethod
    def validate_service_url(cls, value: AnyHttpUrl) -> AnyHttpUrl:
        return validated_public_destination(value, service_name="WFS")

    @field_validator("bbox")
    @classmethod
    def validate_bbox(cls, value: Bounds | None) -> Bounds | None:
        return validated_bounds(value, field_name="bbox")

    @field_validator("max_features", mode="before")
    @classmethod
    def validate_bounded_max_features(cls, value: object) -> object:
        if value is None:
            raise ValueError(
                "max_features must be set; unbounded WFS imports are not supported"
            )
        if (
            isinstance(value, int)
            and not isinstance(value, bool)
            and value > WFS_IMPORT_MAX_FEATURES
        ):
            raise ValueError(f"max_features must not exceed {WFS_IMPORT_MAX_FEATURES}")
        return value

    @field_validator("type_name", "source_name", "sort_by")
    @classmethod
    def validate_non_whitespace(cls, value: str | None) -> str | None:
        if value is not None and value != value.strip():
            raise ValueError("values must not have surrounding whitespace")
        return value


class WfsImportOutput(NodeOutput):
    features: Annotated[
        GeoFeatureCollection,
        Field(description="Bounded WGS84 feature collection imported through WFS 2.0."),
    ]


@GIS.node(
    operator_id="gis.wfs.import",
    version=1,
    title="Import OGC WFS features",
    factory=lambda _context: ImportWfsNode(WfsClient()),
    required_capabilities=(PluginRuntimeCapability.NETWORK_EGRESS,),
    http_egress=NodeHttpEgressContract(
        configured_inputs=(NodeHttpEgressInput(config_field="service_url"),),
    ),
    cache_policy=NodeCachePolicy.NEVER,
)
@final
class ImportWfsNode(Node[WfsImportConfig, NodeInput, WfsImportOutput]):
    """Loads map places from an online map service, inside the area you set."""

    def __init__(self, client: WfsClient) -> None:
        self._client = client

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: WfsImportConfig,
        _inputs: NodeInput,
        /,
    ) -> WfsImportOutput:
        await context.progress("Fetching feature collection..")

        features = await self._client.fetch_feature_collection(
            service_url=str(config.service_url),
            type_name=config.type_name,
            source_name=config.source_name,
            page_size=config.page_size,
            max_features=config.max_features,
            max_page_bytes=config.max_page_bytes,
            timeout_seconds=config.timeout_seconds,
            bbox=config.bbox,
            sort_by=config.sort_by,
        )
        return WfsImportOutput(features=features)
