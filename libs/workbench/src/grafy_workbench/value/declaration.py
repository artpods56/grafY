from grafy_core.artifacts import ArtifactPreviewKind, ArtifactTypeKey, ArtifactTypeSpec
from grafy_core.plugins import Plugin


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
