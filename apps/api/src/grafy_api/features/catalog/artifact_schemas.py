from typing import Any, Self

from grafy_core.artifacts import (
    ArtifactBundleFormat,
    ArtifactConfirmationRule,
    ArtifactPreviewKind,
    ArtifactTypeSpec,
    ConfirmationRule,
    MaterializedJsonType,
)
from grafy_core.artifacts.conversion_types import ArtifactConversionKey, Conversion
from pydantic import Field

from grafy_api.features.artifacts.contracts import (
    artifact_payload_schema,
    is_artifact_authorable,
)
from grafy_api.shared.http_models import (
    ApiResponse,
    ArtifactTypeKeyResponse,
)


class FieldProjectionResponse(ApiResponse):
    path: list[str]
    target_artifact_type: ArtifactTypeKeyResponse
    title: str


class ArtifactExportFormatResponse(ApiResponse):
    format: str
    content_type: str
    filename: str


class ArtifactBundleContractResponse(ApiResponse):
    format: ArtifactBundleFormat
    version: int = Field(ge=1, strict=True)


class MagicSegmentResponse(ApiResponse):
    offset: int
    value: str


class ConfirmationRuleResponse(ApiResponse):
    rule: ConfirmationRule = "none"
    signatures: list[list[MagicSegmentResponse]] = Field(default_factory=list)

    @classmethod
    def from_rule(cls, rule: ArtifactConfirmationRule) -> Self:
        return cls(
            rule=rule.rule,
            signatures=[
                [
                    # Signature bytes cross the wire as lowercase hex.
                    MagicSegmentResponse(
                        offset=segment.offset, value=segment.value.hex()
                    )
                    for segment in signature.segments
                ]
                for signature in rule.signatures
            ],
        )


class ArtifactTypeSpecResponse(ApiResponse):
    key: ArtifactTypeKeyResponse
    title: str
    payload_schema: dict[str, object]
    authorable: bool = Field(default_factory=bool)
    field_projections: list[FieldProjectionResponse]
    materialized_json_type: MaterializedJsonType | None = None
    export_formats: list[ArtifactExportFormatResponse] = Field(
        default_factory=list,
    )
    extensions: list[str] = Field(default_factory=list)
    confirmation_rule: ConfirmationRuleResponse = Field(
        default_factory=ConfirmationRuleResponse,
    )
    bundle: ArtifactBundleContractResponse
    preview_kind: ArtifactPreviewKind = ArtifactPreviewKind.FILE

    @classmethod
    def from_spec(cls, spec: ArtifactTypeSpec) -> Self:
        return cls(
            key=ArtifactTypeKeyResponse(
                id=spec.key.id,
                schema_version=spec.key.schema_version,
            ),
            title=spec.title,
            payload_schema=artifact_payload_schema(spec),
            authorable=is_artifact_authorable(spec),
            field_projections=[
                FieldProjectionResponse(
                    path=list(projection.path),
                    target_artifact_type=ArtifactTypeKeyResponse(
                        id=projection.target.id,
                        schema_version=projection.target.schema_version,
                    ),
                    title=projection.title,
                )
                for projection in spec.field_projections
            ],
            materialized_json_type=spec.materialized_json_type,
            extensions=list(spec.extensions),
            confirmation_rule=ConfirmationRuleResponse.from_rule(
                spec.confirmation_rule
            ),
            export_formats=[
                ArtifactExportFormatResponse(
                    format=export_format.format,
                    content_type=export_format.content_type,
                    filename=export_format.filename,
                )
                for export_format in spec.export_formats
            ],
            bundle=ArtifactBundleContractResponse(
                format=spec.bundle.format,
                version=spec.bundle.version,
            ),
            preview_kind=spec.preview_kind,
        )


class ArtifactConversionKeyResponse(ApiResponse):
    id: str
    version: int

    @classmethod
    def from_key(cls, key: ArtifactConversionKey) -> Self:
        return cls(id=key.id, version=key.version)


class ArtifactConversionSpecResponse(ApiResponse):
    key: ArtifactConversionKeyResponse
    source_artifact_type: ArtifactTypeKeyResponse
    target_artifact_type: ArtifactTypeKeyResponse
    title: str

    @classmethod
    def from_conversion(cls, conversion: Conversion[Any, Any]) -> Self:
        source = conversion.source.spec.key
        target = conversion.target.spec.key
        return cls(
            key=ArtifactConversionKeyResponse(
                id=conversion.id, version=conversion.version
            ),
            source_artifact_type=ArtifactTypeKeyResponse(
                id=source.id, schema_version=source.schema_version
            ),
            target_artifact_type=ArtifactTypeKeyResponse(
                id=target.id, schema_version=target.schema_version
            ),
            title=conversion.title,
        )
