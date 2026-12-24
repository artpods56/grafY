from grafy_core.artifacts import ArtifactPreviewKind, ArtifactTypeKey, ArtifactTypeSpec
from grafy_core.contracts.artifacts import (
    BOOLEAN_VALUE,
    INTEGER_VALUE,
    NUMBER_VALUE,
    BooleanValuePayload,
    IntegerValuePayload,
    NumberValuePayload,
)
from grafy_core.plugins import Plugin
from grafy_core.runtime.artifact_values import scalar_artifact


VALUE = Plugin(
    slug="value",
    title="Value",
)


RAW_JSON = ArtifactTypeSpec(
    key=ArtifactTypeKey("json.raw", 1),
    title="Raw JSON",
    payload_schema={"type": "object"},
    preview_kind=ArtifactPreviewKind.TEXT,
)
VALUE.register_artifact_type(RAW_JSON)
VALUE.register(scalar_artifact(INTEGER_VALUE, int, IntegerValuePayload))
VALUE.register(scalar_artifact(NUMBER_VALUE, float, NumberValuePayload))
VALUE.register(scalar_artifact(BOOLEAN_VALUE, bool, BooleanValuePayload))
