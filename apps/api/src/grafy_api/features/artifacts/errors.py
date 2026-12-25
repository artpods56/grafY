from uuid import UUID

from grafy_core.domain.errors import FailureKind, FailureSpec, GrafyCoreError

from grafy_api.shared.failures import WorkbenchOperationError


class GeoRasterUnavailableError(WorkbenchOperationError):
    """The artifact cannot be rendered as a georeferenced raster."""

    failure_spec = FailureSpec(
        code="artifact.geo_raster_unavailable",
        kind=FailureKind.VALIDATION,
        public_message="Raster is unavailable",
        title="Geo raster unavailable",
    )


class GeoRasterTileNotFoundError(WorkbenchOperationError):
    """A tile outside the rendered range of a raster source was requested."""

    failure_spec = FailureSpec(
        code="artifact.geo_tile_not_found",
        kind=FailureKind.NOT_FOUND,
        public_message="Raster tile not found",
        title="Raster tile not found",
    )


class GeoRenderArtifactNotFoundError(WorkbenchOperationError):
    """A requested render artifact is unavailable in the workspace."""

    failure_spec = FailureSpec(
        code="artifact.geo_render_not_found",
        kind=FailureKind.NOT_FOUND,
        public_message="Artifact not found",
        title="Artifact not found",
    )


class ArtifactResponseTooLargeError(WorkbenchOperationError):
    failure_spec = FailureSpec(
        code="artifact.response_too_large",
        kind=FailureKind.PAYLOAD_TOO_LARGE,
        public_message="Artifact response exceeds the size limit",
        title="Artifact response too large",
    )

    def __init__(
        self,
        *,
        artifact_id: UUID,
        byte_size: int,
        max_byte_size: int,
    ) -> None:
        super().__init__(
            f"Artifact {artifact_id} requires a {byte_size}-byte buffered "
            f"response, exceeding the {max_byte_size}-byte response limit"
        )
        self.byte_size = byte_size
        self.max_byte_size = max_byte_size


class GeoPackageUnreadableError(WorkbenchOperationError):
    """A stored GeoPackage cannot be opened or its layers cannot be listed."""

    failure_spec = FailureSpec(
        code="artifact.gpkg_unreadable",
        kind=FailureKind.VALIDATION,
        public_message="GeoPackage is unreadable",
        title="GeoPackage unreadable",
    )


class InvalidArtifactPayloadError(GrafyCoreError):
    """The requested artifact does not satisfy an authorable contract."""

    failure_spec = FailureSpec(
        code="artifact.invalid_payload",
        kind=FailureKind.VALIDATION,
        public_message="Artifact payload is invalid",
        title="Invalid artifact payload",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class ArtifactBudgetExceededError(GrafyCoreError):
    """A table preview request exceeds the character response budget."""

    failure_spec = FailureSpec(
        code="artifact.preview_budget_exceeded",
        kind=FailureKind.BAD_REQUEST,
        public_message="Requested table preview exceeds the response budget",
        title="Table preview budget exceeded",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class InvalidRegionRequestError(GrafyCoreError):
    """The regions, operations or crop asked for do not fit the artifact."""

    failure_spec = FailureSpec(
        code="artifact.invalid_region_request",
        kind=FailureKind.VALIDATION,
        public_message="Region request is invalid",
        title="Invalid region request",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class RegionContentConflictError(GrafyCoreError):
    """The caller prepared a patch against different region content."""

    failure_spec = FailureSpec(
        code="artifact.region_content_conflict",
        kind=FailureKind.CONFLICT,
        public_message="The artifact's content hash is not the expected one",
        title="Region content conflict",
    )


class RegionLimitExceededError(GrafyCoreError):
    """A crop or a patched payload is larger than one request may handle."""

    failure_spec = FailureSpec(
        code="artifact.region_limit_exceeded",
        kind=FailureKind.PAYLOAD_TOO_LARGE,
        public_message="Region request exceeds the size limit",
        title="Region limit exceeded",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class InvalidGeoPatchError(GrafyCoreError):
    """The geo patch operations do not fit the feature collection."""

    failure_spec = FailureSpec(
        code="artifact.invalid_geo_patch",
        kind=FailureKind.VALIDATION,
        public_message="Geo patch is invalid",
        title="Invalid geo patch",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class GeoContentConflictError(GrafyCoreError):
    """The caller prepared a patch against different feature content."""

    failure_spec = FailureSpec(
        code="artifact.geo_content_conflict",
        kind=FailureKind.CONFLICT,
        public_message="The artifact's content hash is not the expected one",
        title="Geo content conflict",
    )


class GeoPatchLimitExceededError(GrafyCoreError):
    """A patched feature payload is larger than one request may handle."""

    failure_spec = FailureSpec(
        code="artifact.geo_patch_limit_exceeded",
        kind=FailureKind.PAYLOAD_TOO_LARGE,
        public_message="Geo patch exceeds the size limit",
        title="Geo patch limit exceeded",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class TableContentConflictError(GrafyCoreError):
    """The caller prepared a patch against different table content."""

    failure_spec = FailureSpec(
        code="artifact.table_content_conflict",
        kind=FailureKind.CONFLICT,
        public_message="read the table again and retry",
        title="Table content conflict",
    )


class InvalidTablePatchError(GrafyCoreError):
    """The table patch operations do not fit the base table."""

    failure_spec = FailureSpec(
        code="artifact.invalid_table_patch",
        kind=FailureKind.VALIDATION,
        public_message="Table patch is invalid",
        title="Invalid table patch",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class TablePatchLimitExceededError(GrafyCoreError):
    """A table patch or diff exceeds one request's bounded work."""

    failure_spec = FailureSpec(
        code="artifact.table_patch_limit_exceeded",
        kind=FailureKind.PAYLOAD_TOO_LARGE,
        public_message="Table patch exceeds the size limit",
        title="Table patch limit exceeded",
    )

    @property
    def public_message(self) -> str:
        return str(self)


__all__ = [
    "ArtifactBudgetExceededError",
    "ArtifactResponseTooLargeError",
    "GeoContentConflictError",
    "GeoPackageUnreadableError",
    "GeoPatchLimitExceededError",
    "GeoRasterTileNotFoundError",
    "GeoRasterUnavailableError",
    "GeoRenderArtifactNotFoundError",
    "InvalidArtifactPayloadError",
    "InvalidGeoPatchError",
    "InvalidRegionRequestError",
    "InvalidTablePatchError",
    "RegionContentConflictError",
    "RegionLimitExceededError",
    "TableContentConflictError",
    "TablePatchLimitExceededError",
]
