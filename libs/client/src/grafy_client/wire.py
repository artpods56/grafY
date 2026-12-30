# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, JsonValue


def _non_null(value: object) -> object:
    # Some optional properties have a server-side default but do not allow null.
    if value is None:
        raise ValueError("Omit this property to use the server default")
    return value


class AddCardCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    card: CanvasCardDraft
    kind: Literal["add_card"] = "add_card"


class AddEdgeCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    edge: CanvasEdge
    kind: Literal["add_edge"] = "add_edge"


class AddFeatureOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    geometry: dict[str, JsonValue] | None
    id: str | int | None = None
    op: Literal["add"]
    properties: Annotated[dict[str, GeoPropertyValue], Field(max_length=100)] = Field(
        default_factory=dict
    )


class AddNodeCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["add_node"] = "add_node"
    node: CanvasNodeDraft


class AddNoteCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["add_note"] = "add_note"
    note: CanvasNote_Input


class AddOriginCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["add_origin"] = "add_origin"
    origin: CanvasOrigin


class AddRegionOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    angle_deg: Annotated[float, Field(ge=-90.0, le=90.0)] = 0.0
    box: (
        Annotated[tuple[float, float, float, float], Field(min_length=4, max_length=4)]
        | None
    ) = None
    op: Literal["add"]
    polygon: PixelPolygon | None = None
    text: Annotated[str, Field(max_length=1024)] | None = None


class AddTableColumnOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    default: TablePatchValue = None
    name: Annotated[str, Field(min_length=1, max_length=255)]
    op: Literal["add_column"]
    title: Annotated[str, Field(min_length=1, max_length=1024)] | None = None
    type: TableValueType = "text"


class AddTableRowOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    insert_at: Annotated[int, Field(ge=0.0)] | None = None
    op: Literal["add_row"]
    values: Annotated[dict[str, TablePatchValue], Field(max_length=1000)] = Field(
        default_factory=dict
    )


class AdjustRegionBoxOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dx: Annotated[float, Field(ge=-500.0, le=500.0)] = 0.0
    dy: Annotated[float, Field(ge=-500.0, le=500.0)] = 0.0
    expand_bottom: Annotated[float, Field(ge=-200.0, le=500.0)] = 0.0
    expand_left: Annotated[float, Field(ge=-200.0, le=500.0)] = 0.0
    expand_right: Annotated[float, Field(ge=-200.0, le=500.0)] = 0.0
    expand_top: Annotated[float, Field(ge=-200.0, le=500.0)] = 0.0
    index: Annotated[int, Field(ge=0.0)]
    op: Literal["adjust"]
    rotate_deg: Annotated[float, Field(ge=-45.0, le=45.0)] = 0.0


class AdminOperatorStatusResponse(BaseModel):
    is_operator: bool


class AdminUserResponse(BaseModel):
    active: bool
    display_name: str | None
    email: str | None
    id: UUID
    updated_at: datetime


class ApiUploadTargetResponse(BaseModel):
    expires_at: datetime
    headers: dict[str, str] = Field(default_factory=dict)
    kind: Literal["api"] = "api"
    method: str
    upload_id: str
    url: str


class ArtifactBundleContractResponse(BaseModel):
    format: Literal["inline-json", "table-bundle", "binary-file", "object-set"]
    version: Annotated[int, Field(ge=1.0)]


class ArtifactConversionKeyResponse(BaseModel):
    id: str
    version: int


class ArtifactConversionSpecResponse(BaseModel):
    key: ArtifactConversionKeyResponse
    source_artifact_type: ArtifactTypeKeyResponse
    target_artifact_type: ArtifactTypeKeyResponse
    title: str


class ArtifactExactMatchRow(BaseModel):
    model_config = ConfigDict(extra="forbid")
    values: Annotated[
        dict[str, ArtifactInteractionScalar], Field(min_length=1, max_length=8)
    ]


class ArtifactExportFormatResponse(BaseModel):
    content_type: str
    filename: str
    format: str


type ArtifactInteractionScalar = str | int | float | bool | None

type ArtifactOutputValue = ArtifactRef | ArtifactRefSequence

type ArtifactPreviewKind = Literal[
    "image",
    "tiff",
    "tiff-text",
    "pdf",
    "table",
    "map",
    "html-page",
    "markdown",
    "text",
    "file",
    "eval-result",
    "eval-summary",
    "eval-comparison",
]


class ArtifactRef(BaseModel):
    artifact_id: UUID
    artifact_type: str
    content_hash: str | None = None
    schema_version: int


class ArtifactRefSequence(BaseModel):
    artifact_type: str
    index_key: str = "order_index"
    item_refs: list[ArtifactRef]
    metadata: dict[str, JsonValue] = Field(default_factory=dict)
    ordered: bool = True
    schema_version: int
    sequence_id: Annotated[UUID | None, BeforeValidator(_non_null)] = None


class ArtifactSourceNamesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_ids: Annotated[list[UUID], Field(min_length=1, max_length=1000)]


class ArtifactSourceNamesResponse(BaseModel):
    names: dict[str, str]


class ArtifactSummaryResponse(BaseModel):
    artifact_id: UUID
    artifact_type: str
    byte_size: int | None = None
    content_type: str
    content_url: str | None = None
    download_formats: list[ArtifactExportFormatResponse] = Field(default_factory=list)
    metadata: dict[str, JsonValue] = Field(default_factory=dict)
    schema_version: int
    sha256: str | None = None
    text: str | None = None


class ArtifactTypeKey(BaseModel):
    id: str
    schema_version: int


class ArtifactTypeKeyResponse(BaseModel):
    id: str
    schema_version: Annotated[int, Field(ge=1.0)]


class ArtifactTypeSpecResponse(BaseModel):
    authorable: Annotated[bool | None, BeforeValidator(_non_null)] = None
    bundle: ArtifactBundleContractResponse
    confirmation_rule: Annotated[
        ConfirmationRuleResponse | None, BeforeValidator(_non_null)
    ] = None
    export_formats: list[ArtifactExportFormatResponse] = Field(default_factory=list)
    extensions: list[str] = Field(default_factory=list)
    field_projections: list[FieldProjectionResponse]
    key: ArtifactTypeKeyResponse
    materialized_json_type: Literal["string", "integer", "number", "boolean"] | None = (
        None
    )
    payload_schema: dict[str, JsonValue]
    preview_kind: ArtifactPreviewKind = "file"
    title: str


class ArtifactValueFilter(BaseModel):
    model_config = ConfigDict(extra="forbid")
    column: Annotated[str, Field(min_length=1, max_length=255)]
    op: Literal[
        "eq",
        "ne",
        "contains",
        "lt",
        "lte",
        "gt",
        "gte",
        "in",
        "not_in",
        "is_empty",
        "is_not_empty",
    ]
    value: (
        FilterScalar
        | Annotated[list[FilterScalar], Field(min_length=1, max_length=64)]
        | None
    ) = None


class AssignProjectFolderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    folder_id: UUID | None


class AssignToGraphCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    assignments: Annotated[list[GraphMemberAssignment], Field(min_length=1)]
    graph_id: Annotated[str, Field(min_length=1, max_length=255)] | None
    kind: Literal["assign_to_graph"] = "assign_to_graph"


class Body_submit_feedback_v1_feedback_post(BaseModel):
    report: str
    screenshot: str | None = None


class CallGraphToolRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    arguments: list[CallNodeToolArgument] = []
    outputs: list[Annotated[str, Field(min_length=1, max_length=255)]] = []


class CallNodeToolArgument(BaseModel):
    model_config = ConfigDict(extra="forbid")
    conversion_path: Annotated[list[GraphConversion], Field(max_length=8)] = []
    inline: InlineToolArgument | None = None
    to_plug: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    to_port: Annotated[str, Field(min_length=1, max_length=255)]
    value: ArtifactRef | ArtifactRefSequence | None = None


class CallNodeToolRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    arguments: list[CallNodeToolArgument] = []
    call_path: list[Annotated[str, Field(min_length=1, max_length=255)]] = []
    config_overrides: dict[str, JsonValue] = Field(default_factory=dict)
    outputs: list[Annotated[str, Field(min_length=1, max_length=255)]] = []


class CallNodeToolResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fingerprint: str
    output_fingerprints: dict[str, str] | None = None
    outputs: dict[str, ArtifactOutputValue]


class CanvasCard(BaseModel):
    model_config = ConfigDict(extra="forbid")
    graph_id: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    id: Annotated[str, Field(min_length=1, max_length=255)]
    layout: GraphPresentationCardLayout | None = None
    mode: Annotated[str, Field(max_length=255)] | None = None
    position: GraphPoint
    source: (
        Annotated[CardSourceOutput | CardSourceArtifact, Field(discriminator="kind")]
        | None
    ) = None
    title: Annotated[str, Field(max_length=160)] | None = None


class CanvasCardDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    graph_id: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    id: Annotated[str, Field(min_length=1, max_length=255)]
    layout: GraphPresentationCardLayout | None = None
    mode: Annotated[str, Field(max_length=255)] | None = None
    position: GraphPoint | None = None
    source: (
        Annotated[CardSourceOutput | CardSourceArtifact, Field(discriminator="kind")]
        | None
    ) = None
    title: Annotated[str, Field(max_length=160)] | None = None


class CanvasCardPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    layout: GraphPresentationCardLayout | None = None
    mode: Annotated[str, Field(max_length=255)] | None = None
    source: (
        Annotated[CardSourceOutput | CardSourceArtifact, Field(discriminator="kind")]
        | None
    ) = None
    title: Annotated[str, Field(max_length=160)] | None = None


class CanvasDocument_Input(BaseModel):
    model_config = ConfigDict(extra="forbid")
    bindings: list[GraphPresentationBinding] = []
    cards: list[CanvasCard] = []
    edges: list[CanvasEdge] = []
    graphs: list[CanvasGraph_Input] = []
    nodes: list[CanvasNode] = []
    notes: list[CanvasNote_Input] = []
    origins: list[CanvasOrigin] = []
    schema_version: Literal[8] = 8
    views: Annotated[list[ProjectView], Field(max_length=100)] = []


class CanvasDocument_Output(BaseModel):
    model_config = ConfigDict(extra="forbid")
    bindings: list[GraphPresentationBinding] = []
    cards: list[CanvasCard] = []
    edges: list[CanvasEdge] = []
    graphs: list[CanvasGraph_Output] = []
    nodes: list[CanvasNode] = []
    notes: list[CanvasNote_Output] = []
    origins: list[CanvasOrigin] = []
    schema_version: Literal[8] = 8
    views: Annotated[list[ProjectView], Field(max_length=100)] = []


class CanvasEdge(BaseModel):
    model_config = ConfigDict(extra="forbid")
    collection_mode: Literal["direct", "map"] = "direct"
    conversion_path: Annotated[list[GraphConversion], Field(max_length=8)] = []
    enabled: bool = True
    from_node: Annotated[str, Field(min_length=1, max_length=255)]
    from_port: Annotated[str, Field(min_length=1, max_length=255)]
    id: Annotated[str, Field(min_length=1, max_length=255)]
    projection: GraphProjection | None = None
    route_offset: GraphPoint | None = None
    to_node: Annotated[str, Field(min_length=1, max_length=255)]
    to_plug: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    to_port: Annotated[str, Field(min_length=1, max_length=255)]


class CanvasGraph_Input(BaseModel):
    model_config = ConfigDict(extra="forbid")
    color: str = "#475569"
    empty_position: GraphPoint | None = None
    id: Annotated[str, Field(min_length=1, max_length=255)]
    name: Annotated[str, Field(min_length=1, max_length=160)]


class CanvasGraph_Output(BaseModel):
    model_config = ConfigDict(extra="forbid")
    color: Annotated[str, Field(pattern="^#[0-9A-F]{6}$")] = "#475569"
    empty_position: GraphPoint | None = None
    id: Annotated[str, Field(min_length=1, max_length=255)]
    name: Annotated[str, Field(min_length=1, max_length=160)]


type CanvasMemberKind = Literal["node", "card", "note"]


class CanvasNode(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_type_bindings: list[GraphArtifactTypeBinding] = []
    config: dict[str, JsonValue] = Field(default_factory=dict)
    graph_id: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    id: Annotated[str, Field(min_length=1, max_length=255)]
    input_plugs: list[GraphInputPlug] = []
    kind: Literal["builtin", "module", "call"]
    layout: GraphNodeLayout | None = None
    operator_id: Annotated[str, Field(min_length=1, max_length=255)]
    operator_version: Annotated[int, Field(ge=1.0)]
    position: GraphPoint
    refresh_generation: Annotated[int, Field(ge=0.0)] = 0


class CanvasNodeDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_type_bindings: list[GraphArtifactTypeBinding] = []
    config: dict[str, JsonValue] = Field(default_factory=dict)
    graph_id: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    id: Annotated[str, Field(min_length=1, max_length=255)]
    input_plugs: list[GraphInputPlug] = []
    kind: Literal["builtin", "module", "call"]
    layout: GraphNodeLayout | None = None
    operator_id: Annotated[str, Field(min_length=1, max_length=255)]
    operator_version: Annotated[int, Field(ge=1.0)]
    position: GraphPoint | None = None
    refresh_generation: Annotated[int, Field(ge=0.0)] = 0


class CanvasNote_Input(BaseModel):
    model_config = ConfigDict(extra="forbid")
    color: str = "#475569"
    graph_id: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    id: Annotated[str, Field(min_length=1, max_length=255)]
    layout: GraphAnnotationLayout
    position: GraphPoint
    text: Annotated[str, Field(max_length=8000)] = ""


class CanvasNote_Output(BaseModel):
    model_config = ConfigDict(extra="forbid")
    color: Annotated[str, Field(pattern="^#[0-9A-F]{6}$")] = "#475569"
    graph_id: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    id: Annotated[str, Field(min_length=1, max_length=255)]
    layout: GraphAnnotationLayout
    position: GraphPoint
    text: Annotated[str, Field(max_length=8000)] = ""


class CanvasNotePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    color: str | None = None
    layout: GraphAnnotationLayout | None = None
    text: Annotated[str, Field(max_length=8000)] | None = None


class CanvasOrigin(BaseModel):
    model_config = ConfigDict(extra="forbid")
    collection_mode: Literal["direct", "map"] = "direct"
    conversion_path: Annotated[list[GraphConversion], Field(max_length=8)] = []
    id: Annotated[str, Field(min_length=1, max_length=255)]
    role: Literal["constant", "example"] = "constant"
    source_card_ids: (
        list[Annotated[str, Field(min_length=1, max_length=255)] | None] | None
    ) = None
    to_node: Annotated[str, Field(min_length=1, max_length=255)]
    to_plug: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    to_port: Annotated[str, Field(min_length=1, max_length=255)]
    value: ArtifactRef | ArtifactRefSequence


class CardSourceArtifact(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_ref: ArtifactRef | ArtifactRefSequence
    kind: Literal["artifact"] = "artifact"


class CardSourceOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["output"] = "output"
    node_id: Annotated[str, Field(min_length=1, max_length=255)]
    port: Annotated[str, Field(min_length=1, max_length=255)]
    projection: GraphProjection | None = None
    route_offset: GraphPoint | None = None


type CatalogArea = Literal[
    "documents", "ai", "maps", "tables", "images", "quality", "graph"
]


class CatalogAreaResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    slug: CatalogArea
    title: str


class CatalogPackResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    always_on: bool
    description: str
    includes_project_graphs: bool
    operator_count: int
    provider_count: int
    slug: str
    subscribed: bool
    title: str


class CatalogTaskLinkResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source: str
    source_port: str
    target: str
    target_port: str


class CatalogTaskResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    area: CatalogArea
    assembly: list[str]
    catalog_visible: bool
    description: str
    engine_contracts: list[ServiceContractKeyResponse]
    includes_project_graphs: bool
    links: list[CatalogTaskLinkResponse]
    operator_ids: list[str]
    pack_slugs: list[str]
    slug: str
    title: str


class CheckpointProjectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_room_epoch: UUID
    expected_sequence: Annotated[int, Field(ge=0.0)]


class CheckpointProjectResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    checkpoint_revision: int
    head: ProjectHeadResponse


class ClearNodeArtifactTypeBindingCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_binding: GraphArtifactTypeBinding
    kind: Literal["clear_node_artifact_type_binding"] = (
        "clear_node_artifact_type_binding"
    )
    node_id: str
    variable: str


type CommandReceiptOutcome = Literal["accepted", "idempotent_replay"]


class ConfirmationRuleResponse(BaseModel):
    rule: Literal["magic", "json", "json_document", "none"] = "none"
    signatures: list[list[MagicSegmentResponse]] = Field(default_factory=list)


class CopyExactHeadRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    command_id: UUID
    expected_room_epoch: UUID
    expected_sequence: Annotated[int, Field(ge=0.0)]
    name: Annotated[str, Field(min_length=1, max_length=160)] | None = None
    project_id: UUID
    source_project_id: UUID
    source_workspace_id: UUID


class CreateArtifactRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_type: str
    derived_from_artifact_id: UUID | None = None
    payload: dict[str, JsonValue]
    schema_version: Annotated[int, Field(ge=1.0)] = 1
    title: str | None = None


class CreateArtifactResponse(BaseModel):
    artifact_id: UUID
    artifact_type: str
    content_hash: str | None = None
    created_at: datetime
    derived_from_artifact_id: UUID | None
    schema_version: int


class CreateCredentialRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    field_option_filters: FieldOptionFilters | None = None
    label: Annotated[str, Field(min_length=1, max_length=160)]
    provider_kind: Annotated[str, Field(pattern="^[a-z][a-z0-9_]{0,127}$")]
    save_if_unverified: bool = False
    value: Annotated[str, Field(repr=False)]
    verify: bool = True
    verify_config: dict[str, JsonValue] = Field(default_factory=dict)


class CreateGraphCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    color: str = "#475569"
    empty_position: GraphPoint | None = None
    graph_id: Annotated[str, Field(min_length=1, max_length=255)]
    kind: Literal["create_graph"] = "create_graph"
    member_assignments: list[GraphMemberAssignment] = []
    name: Annotated[str, Field(min_length=1, max_length=160)]


class CreateLibraryFolderRequest(BaseModel):
    name: Annotated[str, Field(min_length=1, max_length=160)]
    parent_id: UUID | None


class CreateProjectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    command_id: UUID | None = None
    document: CanvasDocument_Input | None = None
    name: Annotated[str, Field(min_length=1, max_length=160)]
    project_id: UUID | None = None


class CreateUploadRequest(BaseModel):
    byte_size: Annotated[int, Field(ge=0.0, le=2147483648.0)]
    content_type: Annotated[str, Field(max_length=255)] | None = None
    filename: Annotated[str, Field(min_length=1, max_length=255)]


class CredentialListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    credentials: list[CredentialResponse]


class CredentialResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_url: str | None = None
    created_at: datetime
    curatable_fields: list[str] = Field(default_factory=list)
    field_option_filters: dict[str, list[str]] = Field(default_factory=dict)
    id: UUID
    key_hint: str | None
    label: str
    provider_kind: str
    supports_verification: bool
    updated_at: datetime
    usable: bool
    verification_hint: str | None
    verification_message: str | None
    verification_status: CredentialVerificationStatus
    verified_at: datetime | None


class CredentialVerificationFailureDetail(BaseModel):
    model_config = ConfigDict(extra="forbid")
    can_save_unverified: bool
    verification: CredentialVerificationResponse


class CredentialVerificationFailureResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    detail: CredentialVerificationFailureDetail


class CredentialVerificationResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    account_hint: str | None
    message: str
    status: CredentialVerificationStatus


type CredentialVerificationStatus = Literal[
    "unverified", "valid", "invalid", "unreachable", "egress_blocked", "unsupported"
]

type DecisionStatus = Literal[
    "approved", "picked", "manual_pin", "edited", "rejected", "proposed", "handback"
]


class DeleteFeatureOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    index: Annotated[int, Field(ge=0.0)]
    op: Literal["delete"]


class DeleteRegionOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    index: Annotated[int, Field(ge=0.0)]
    op: Literal["delete"]
    reason: Annotated[str, Field(max_length=255)] | None = None


class DeleteTableColumnOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, Field(min_length=1, max_length=255)]
    op: Literal["delete_column"]


class DeleteTableRowOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    op: Literal["delete_row"]
    reason: Annotated[str, Field(min_length=1, max_length=500)] | None = None
    row_index: Annotated[int, Field(ge=0.0)]


class DependentChoicesResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    default_label: str | None = None
    field: str
    values: list[str]


class DiffAddedRegion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    index: int
    polygon: PixelPolygon
    reading_text: str | None
    text: str | None


class DiffDeletedRegion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    index: int
    merged_into: int | None
    polygon: PixelPolygon
    reading_text: str | None
    reason: str | None
    text: str | None


class DiffModifiedRegion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_centerline: PixelPolyline | None = None
    base_index: int
    base_polygon: PixelPolygon
    base_reading_text: str | None
    base_text: str | None
    geometry_changed: bool
    target_centerline: PixelPolyline | None = None
    target_index: int
    target_polygon: PixelPolygon
    target_reading_text: str | None
    target_text: str | None
    text_changed: bool


class DissolveGraphCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_member_ids: list[Annotated[str, Field(min_length=1, max_length=255)]]
    graph_id: Annotated[str, Field(min_length=1, max_length=255)]
    kind: Literal["dissolve_graph"] = "dissolve_graph"


class DuplicateNodesCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    duplicates: Annotated[list[NodeDuplicate], Field(min_length=1)]
    kind: Literal["duplicate_nodes"] = "duplicate_nodes"


class DynamicPortDeclaration(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_type: ArtifactTypeKey
    description: str | None = None
    name: Annotated[str, Field(min_length=1, max_length=255)]
    required: bool = True
    shape: PortShape = "one"
    title: str | None = None


class DynamicPortManifest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    inputs: Annotated[list[DynamicPortDeclaration], Field(max_length=256)] = []
    outputs: Annotated[list[DynamicPortDeclaration], Field(max_length=256)] = []


class EvidenceSource(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_id: UUID | None = None
    candidate_id: Annotated[str, Field(max_length=255)] | None = None
    content_hash: Annotated[str, Field(max_length=128)] | None = None
    kind: Literal["source_region", "candidate", "table_row", "artifact", "external"]
    label: Annotated[str, Field(min_length=1, max_length=255)]
    page: Annotated[int, Field(ge=0.0, le=1023.0)] | None = None
    quote: Annotated[str, Field(max_length=2000)] | None = None
    region: EvidenceSourceRegion | None = None
    row_index: Annotated[int, Field(ge=0.0)] | None = None
    url: Annotated[str, Field(max_length=2048)] | None = None


class EvidenceSourceRegion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    height: Annotated[int, Field(ge=1.0)]
    width: Annotated[int, Field(ge=1.0)]
    x: Annotated[int, Field(ge=0.0)]
    y: Annotated[int, Field(ge=0.0)]


type FailureCode = Literal[
    "missing_key",
    "key_rejected",
    "missing_engine",
    "missing_input",
    "items_failed",
    "provider_unavailable",
    "invalid_setting",
    "conversion_failed",
    "step_reported",
    "interrupted",
    "internal",
]


class FeedbackClient(BaseModel):
    model_config = ConfigDict(extra="forbid")
    color_scheme: Literal["light", "dark"]
    device_pixel_ratio: Annotated[float, Field(le=16.0, gt=0.0)]
    user_agent: Annotated[str, Field(max_length=512)]
    viewport_height: Annotated[int, Field(ge=1.0, le=100000.0)]
    viewport_width: Annotated[int, Field(ge=1.0, le=100000.0)]


class FeedbackElement(BaseModel):
    model_config = ConfigDict(extra="forbid")
    canvas_item_id: Annotated[str, Field(max_length=200)] | None = None
    label: Annotated[str, Field(max_length=200)] | None = None
    rect: FeedbackRect
    role: Annotated[str, Field(max_length=64)] | None = None
    selector: Annotated[str, Field(min_length=1, max_length=1000)]
    tag: Annotated[str, Field(min_length=1, max_length=32)]
    test_id: Annotated[str, Field(max_length=200)] | None = None
    text: Annotated[str, Field(max_length=500)] | None = None


class FeedbackIssueRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    body: Annotated[str, Field(min_length=1, max_length=20000)]
    include_screenshot: bool
    operator_instructions: Annotated[str, Field(max_length=4000)] = ""
    title: Annotated[str, Field(min_length=1, max_length=256)]


type FeedbackKind = Literal["bug", "idea", "other"]


class FeedbackReceiptResponse(BaseModel):
    created_at: datetime
    id: UUID


class FeedbackRect(BaseModel):
    model_config = ConfigDict(extra="forbid")
    height: Annotated[float, Field(ge=0.0)]
    width: Annotated[float, Field(ge=0.0)]
    x: float
    y: float


class FeedbackReportListResponse(BaseModel):
    issue_repository: str | None
    items: list[FeedbackReportResponse]
    next_before: datetime | None


class FeedbackReportResponse(BaseModel):
    client: FeedbackClient
    created_at: datetime
    element: FeedbackElement | None
    github_issue_url: str | None
    id: UUID
    kind: FeedbackKind
    message: str
    page_path: str
    reporter: FeedbackReporterResponse | None
    resolved_at: datetime | None
    screenshot: FeedbackScreenshotResponse | None
    status: FeedbackStatus
    workspace: FeedbackWorkspaceResponse | None


class FeedbackReportUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    github_issue_url: (
        Annotated[str, Field(max_length=500, pattern="^https://github\\.com/\\S+$")]
        | None
    ) = None
    status: FeedbackStatus | None = None


class FeedbackReporterResponse(BaseModel):
    display_name: str | None
    email: str | None
    id: UUID


class FeedbackScreenshotResponse(BaseModel):
    byte_size: int
    content_type: str


type FeedbackStatus = Literal["open", "resolved"]


class FeedbackWorkspaceResponse(BaseModel):
    id: UUID
    name: str
    slug: str


type FieldOptionFilters = dict[str, Annotated[list[str], Field(max_length=200)]]

type FieldOptionsStatus = Literal[
    "ok",
    "unconfigured",
    "invalid_credential",
    "unreachable",
    "egress_blocked",
    "unsupported",
]


class FieldProjectionResponse(BaseModel):
    path: list[str]
    target_artifact_type: ArtifactTypeKeyResponse
    title: str


type FilterScalar = Annotated[str, Field(max_length=1024)] | int | float | bool

type GeoArtifactKind = Literal[
    "feature_collection", "raster_scan", "map_layer", "map_document"
]

type GeoBounds = Annotated[
    tuple[float, float, float, float], Field(min_length=4, max_length=4)
]


class GeoCategorizedPointStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    categories: Annotated[list[GeoPointCategory], Field(min_length=1, max_length=128)]
    category_property: Annotated[str, Field(min_length=1, max_length=1024)]
    kind: Literal["categorized_points"]
    label: GeoLabelStyle | None


type GeoCategoryValue = str | int | float | bool


class GeoExactFeatureResponse(BaseModel):
    feature: dict[str, JsonValue]
    feature_index: Annotated[int, Field(ge=0.0)]
    source_artifact_id: UUID


class GeoFeatureQueryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rows: Annotated[list[ArtifactExactMatchRow], Field(min_length=1, max_length=50)]


class GeoFeatureQueryResponse(BaseModel):
    artifact_id: UUID
    bounds: GeoBounds | None
    matched_feature_count: Annotated[int, Field(ge=0.0)]
    source_artifact_ids: list[UUID]


class GeoFillStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    color: Annotated[str, Field(pattern="^#[0-9a-fA-F]{6}$")]
    enabled: bool
    opacity: Annotated[float, Field(ge=0.0, le=1.0)]


class GeoJsonRenderSourceResponse(BaseModel):
    artifact_id: UUID
    bounds: GeoBounds | None
    data_url: str
    feature_count: Annotated[int, Field(ge=0.0)]
    fields: list[GeoPropertyFieldResponse] = Field(default_factory=list)
    kind: Literal["geojson"] = "geojson"


class GeoLabelStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    color: Annotated[str, Field(pattern="^#[0-9a-fA-F]{6}$")]
    halo_color: Annotated[str, Field(pattern="^#[0-9a-fA-F]{6}$")]
    halo_width: Annotated[float, Field(ge=0.0, le=16.0)]
    property: Annotated[str, Field(min_length=1, max_length=1024)]
    size: Annotated[float, Field(ge=6.0, le=72.0)]


class GeoLineStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    color: Annotated[str, Field(pattern="^#[0-9a-fA-F]{6}$")]
    enabled: bool
    opacity: Annotated[float, Field(ge=0.0, le=1.0)]
    width: Annotated[float, Field(ge=0.0, le=64.0)]


class GeoPatchReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid")
    added_indices: list[int]
    artifact_id: UUID
    artifact_type: str
    bounds: (
        Annotated[tuple[float, float, float, float], Field(min_length=4, max_length=4)]
        | None
    )
    content_hash: str | None
    created_at: datetime
    deleted_base_indices: list[int]
    derived_from_artifact_id: UUID
    modified_indices: list[int]
    op_counts: dict[str, int]
    total_features: int


class GeoPointCategory(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Annotated[
        str, Field(min_length=1, max_length=64, pattern="^[A-Za-z][A-Za-z0-9_-]*$")
    ]
    max_zoom: Annotated[int, Field(ge=0.0, le=24.0)]
    min_zoom: Annotated[int, Field(ge=0.0, le=24.0)]
    point: GeoPointStyle
    title: Annotated[str, Field(min_length=1, max_length=1024)]
    values: Annotated[list[GeoCategoryValue], Field(min_length=1, max_length=128)]


class GeoPointStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    color: Annotated[str, Field(pattern="^#[0-9a-fA-F]{6}$")]
    enabled: bool
    opacity: Annotated[float, Field(ge=0.0, le=1.0)]
    radius: Annotated[float, Field(ge=0.0, le=128.0)]
    stroke_color: Annotated[str, Field(pattern="^#[0-9a-fA-F]{6}$")]
    stroke_width: Annotated[float, Field(ge=0.0, le=32.0)]


class GeoPropertyFieldResponse(BaseModel):
    id: Annotated[str, Field(min_length=1, max_length=255)]
    title: Annotated[str, Field(min_length=1, max_length=1024)]
    value_type: GeoPropertyValueType


type GeoPropertyValue = (
    Annotated[str, Field(max_length=4096)] | int | float | bool | None
)

type GeoPropertyValueType = Literal[
    "text", "integer", "number", "boolean", "null", "mixed", "unknown"
]


class GeoRasterRenderSourceResponse(BaseModel):
    artifact_id: UUID | None
    attribution: str | None = None
    bounds: GeoBounds
    kind: Literal["raster"] = "raster"
    tilejson_url: str


class GeoRasterStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    brightness_max: Annotated[float, Field(ge=0.0, le=1.0)]
    brightness_min: Annotated[float, Field(ge=0.0, le=1.0)]
    contrast: Annotated[float, Field(ge=-1.0, le=1.0)]
    hue: Annotated[float, Field(ge=0.0, le=359.0)]
    kind: Literal["raster"]
    opacity: Annotated[float, Field(ge=0.0, le=1.0)]
    resampling: Literal["linear", "nearest"]
    saturation: Annotated[float, Field(ge=-1.0, le=1.0)]


class GeoRasterTileJsonResponse(BaseModel):
    attribution: str | None = None
    bounds: GeoBounds
    maxzoom: Annotated[int, Field(ge=0.0, le=24.0)]
    minzoom: Annotated[int, Field(ge=0.0, le=24.0)]
    name: str
    scheme: Literal["xyz"] = "xyz"
    tilejson: Literal["3.0.0"] = "3.0.0"
    tiles: Annotated[list[str], Field(min_length=1)]


class GeoRenderLayerResponse(BaseModel):
    id: str
    max_zoom: Annotated[int, Field(ge=0.0, le=24.0)]
    min_zoom: Annotated[int, Field(ge=0.0, le=24.0)]
    opacity: Annotated[float, Field(ge=0.0, le=1.0)]
    source: Annotated[
        GeoJsonRenderSourceResponse | GeoRasterRenderSourceResponse,
        Field(discriminator="kind"),
    ]
    style: Annotated[
        GeoVectorStyle | GeoCategorizedPointStyle | GeoRasterStyle,
        Field(discriminator="kind"),
    ]
    title: str
    visible: bool


class GeoRenderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_ids: Annotated[list[UUID], Field(min_length=1, max_length=64)]
    basemap: Literal["openstreetmap", "none"] = "openstreetmap"


class GeoRenderResponse(BaseModel):
    artifact_id: UUID
    basemap: Literal["openstreetmap", "none"]
    initial_bounds: GeoBounds | None
    kind: GeoArtifactKind
    layers: list[GeoRenderLayerResponse]


class GeoVectorStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fill: GeoFillStyle
    kind: Literal["vector"]
    label: GeoLabelStyle | None
    line: GeoLineStyle
    outline: GeoLineStyle
    point: GeoPointStyle


class GpkgLayerSummary(BaseModel):
    crs: str | None
    feature_count: int | None
    geometry_type: str
    name: str
    readable: bool
    title: str


class GpkgLayersResponse(BaseModel):
    layers: list[GpkgLayerSummary]


class GraphAnnotationLayout(BaseModel):
    model_config = ConfigDict(extra="forbid")
    height: Annotated[float, Field(ge=24.0, le=16384.0)]
    width: Annotated[float, Field(ge=24.0, le=16384.0)]


class GraphArtifactTypeBinding(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_type: ArtifactTypeKey
    variable: Annotated[str, Field(min_length=1, max_length=255)]


class GraphConversion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Annotated[str, Field(min_length=1, max_length=255)]
    version: Annotated[int, Field(ge=1.0)]


class GraphInputPlug(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Annotated[str, Field(min_length=1, max_length=255)]
    port: Annotated[str, Field(min_length=1, max_length=255)]


class GraphMemberAssignment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_graph_id: Annotated[str, Field(min_length=1, max_length=255)] | None
    id: Annotated[str, Field(min_length=1, max_length=255)]
    kind: CanvasMemberKind


class GraphNodeLayout(BaseModel):
    model_config = ConfigDict(extra="forbid")
    appendix_height: Annotated[float, Field(ge=120.0, le=16384.0)] | None = None
    body_height: Annotated[float, Field(ge=96.0, le=16384.0)] | None = None
    width: Annotated[float, Field(ge=260.0, le=16384.0)] | None = None


class GraphPoint(BaseModel):
    model_config = ConfigDict(extra="forbid")
    x: float
    y: float


class GraphPresentationBinding(BaseModel):
    model_config = ConfigDict(extra="forbid")
    effects: Annotated[
        list[Literal["filter", "highlight", "focus"]], Field(min_length=1, max_length=3)
    ]
    empty_selection: Literal["show_all"] = "show_all"
    id: Annotated[str, Field(min_length=1, max_length=255)]
    mappings: Annotated[list[GraphPresentationBindingMapping], Field(max_length=8)]
    source_card_id: Annotated[str, Field(min_length=1, max_length=255)]
    target_card_id: Annotated[str, Field(min_length=1, max_length=255)]


class GraphPresentationBindingMapping(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_field: Annotated[str, Field(min_length=1, max_length=255)]
    target_field: Annotated[str, Field(min_length=1, max_length=255)]


class GraphPresentationCardLayout(BaseModel):
    model_config = ConfigDict(extra="forbid")
    appendix_height: Annotated[float, Field(ge=120.0, le=16384.0)] | None = None
    body_height: Annotated[float, Field(ge=75.0, le=16384.0)] | None = None
    width: Annotated[float, Field(ge=150.0, le=16384.0)] | None = None


class GraphPresentationViewPane(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filters: Annotated[list[ArtifactValueFilter], Field(max_length=8)] | None = None
    id: Annotated[str, Field(min_length=1, max_length=255)]
    mode: Annotated[str, Field(max_length=64)] | None = None
    source: Annotated[
        GraphPresentationViewPaneSourceOutput
        | GraphPresentationViewPaneSourceCard
        | GraphPresentationViewPaneSourceNode
        | GraphPresentationViewPaneSourceDecisionQueue
        | GraphPresentationViewPaneSourceLiveTool
        | GraphPresentationViewPaneSourceReviewSlot
        | GraphPresentationViewPaneSourceFlow,
        Field(discriminator="kind"),
    ]
    sync_mode: Literal["follow", "filter", "off"] | None = None
    visible_columns: (
        Annotated[
            list[Annotated[str, Field(min_length=1, max_length=255)]],
            Field(max_length=100),
        ]
        | None
    ) = None


class GraphPresentationViewPaneSourceCard(BaseModel):
    model_config = ConfigDict(extra="forbid")
    card_id: Annotated[str, Field(min_length=1, max_length=255)]
    kind: Literal["card"] = "card"


class GraphPresentationViewPaneSourceDecisionQueue(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["decision-queue"] = "decision-queue"
    node_id: Annotated[str, Field(min_length=1, max_length=255)]


class GraphPresentationViewPaneSourceFlow(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["flow"] = "flow"


class GraphPresentationViewPaneSourceLiveTool(BaseModel):
    model_config = ConfigDict(extra="forbid")
    graph_id: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    kind: Literal["live-tool"] = "live-tool"
    node_id: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    output_id_column: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    output_label_column: Annotated[str, Field(min_length=1, max_length=255)] | None = (
        None
    )
    output_lat_column: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    output_lon_column: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    output_port: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    paused: Annotated[bool | None, BeforeValidator(_non_null)] = None
    query_ignore_coordinates: Annotated[bool | None, BeforeValidator(_non_null)] = None
    query_lat_column: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    query_lon_column: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    query_name_column: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    target_map_pane_ids: (
        Annotated[
            list[Annotated[str, Field(min_length=1, max_length=255)]],
            Field(max_length=8),
        ]
        | None
    ) = None


class GraphPresentationViewPaneSourceNode(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["node"] = "node"
    node_id: Annotated[str, Field(min_length=1, max_length=255)]


class GraphPresentationViewPaneSourceOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["output"] = "output"
    node_id: Annotated[str, Field(min_length=1, max_length=255)]
    port: Annotated[str, Field(min_length=1, max_length=255)]


class GraphPresentationViewPaneSourceReviewSlot(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["review-slot"] = "review-slot"
    role: Literal["source", "output"]


class GraphPresentationViewSplitBranch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    axis: Literal["row", "col"]
    first: Annotated[
        GraphPresentationViewSplitLeaf | GraphPresentationViewSplitBranch,
        Field(discriminator="kind"),
    ]
    id: Annotated[str, Field(min_length=1, max_length=255)]
    kind: Literal["split"] = "split"
    ratio: Annotated[float, Field(ge=0.2, le=0.8)] = 0.5
    second: Annotated[
        GraphPresentationViewSplitLeaf | GraphPresentationViewSplitBranch,
        Field(discriminator="kind"),
    ]


class GraphPresentationViewSplitLeaf(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["leaf"] = "leaf"
    pane_id: Annotated[str, Field(min_length=1, max_length=255)]


class GraphProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: Annotated[
        list[Annotated[str, Field(min_length=1, max_length=255)]], Field(min_length=1)
    ]


class HTTPValidationError(BaseModel):
    detail: list[ValidationError] = Field(default_factory=list)


type Identifier = Annotated[str, Field(min_length=1, max_length=255)]


class ImageFrame(BaseModel):
    model_config = ConfigDict(extra="forbid")
    col: Annotated[int, Field(ge=0.0)]
    height: Annotated[int, Field(gt=0.0)]
    row: Annotated[int, Field(ge=0.0)]
    width: Annotated[int, Field(gt=0.0)]


class ImageInfoResponse(BaseModel):
    bounds_wgs84: GeoBounds | None = None
    extent: ImageFrame | None = None
    frame: ImageFrame | None = None
    georeferenced: bool = False
    has_alpha: bool
    height: Annotated[int, Field(gt=0.0)]
    max_level: Annotated[int, Field(ge=0.0, le=31.0)]
    min_level: Annotated[int, Field(ge=0.0)]
    page_count: Annotated[int, Field(ge=1.0, le=1024.0)]
    tile_format: Literal["jpg", "png"]
    tile_size: Literal[256, 512]
    width: Annotated[int, Field(gt=0.0)]


class ImageUploadItemResponse(BaseModel):
    artifact_id: UUID | None = None
    artifact_type: str | None = None
    byte_size: int
    filename: str
    notice: str | None = None
    upload_key: str


class ImportProjectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    command_id: UUID | None = None
    document: CanvasDocument_Input
    format: Literal["grafy.project"]
    format_version: Literal[4]
    name: Annotated[str, Field(min_length=1, max_length=160)]
    project_id: UUID | None = None


class ImportProjectResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project: ProjectResponse
    warnings: list[ProjectImportWarning] = Field(default_factory=list)


class InlineToolArgument(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_type: str
    payload: dict[str, JsonValue]
    schema_version: int = 1


class InspectTiffRegionsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    focus_padding_px: Annotated[int, Field(ge=16.0, le=512.0)] = 120
    focus_region_indices: (
        Annotated[
            list[Annotated[int, Field(ge=0.0)]], Field(min_length=1, max_length=20)
        ]
        | None
    ) = None
    grid_step_px: Annotated[int, Field(ge=25.0, le=500.0)] | None = None
    height: Annotated[int, Field(ge=1.0)] | None = None
    highlight_indices: Annotated[
        list[Annotated[int, Field(ge=0.0)]], Field(max_length=50)
    ] = Field(default_factory=list)
    max_edge: Annotated[int, Field(ge=256.0, le=1024.0)] = 1024
    show_grid: bool = True
    show_labels: Literal["index", "index_and_text", "none"] = "index"
    use_preprocessed_raster: bool = False
    width: Annotated[int, Field(ge=1.0)] | None = None
    x: Annotated[int, Field(ge=0.0)] | None = None
    y: Annotated[int, Field(ge=0.0)] | None = None


class InspectTiffRegionsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    inspection: TiffRegionInspection
    png_base64: str


class InspectionContext(BaseModel):
    model_config = ConfigDict(extra="forbid")
    active_pane_id: Annotated[str, Field(max_length=255)] | None = None
    captured_at: Annotated[str, Field(max_length=64)] | None = None
    graph_id: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    panes: Annotated[list[ViewSessionPane], Field(max_length=8)] = []
    view_id: Annotated[str, Field(min_length=1, max_length=255)]
    view_title: Annotated[str, Field(max_length=255)] | None = None
    view_version: Annotated[str, Field(max_length=128)] | None = None


class InstanceHistoryEntryResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    current: bool
    fingerprint: str
    id: UUID
    outputs: dict[str, ArtifactOutputValue] | None
    recorded_at: datetime
    run_id: UUID | None
    settings: dict[str, JsonValue] | None
    started_by: RunStarterResponse | None


class InstanceHistoryResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    entries: list[InstanceHistoryEntryResponse]


class InstanceKeyResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    call_path: list[str]
    map_index: Annotated[int, Field(ge=0.0)] | None = None
    node_id: str
    project_id: UUID


class InstanceResultResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    created_at: datetime | None
    instance: InstanceStateResponse
    outputs: dict[str, ArtifactOutputValue] | None
    result_fingerprint: str | None


class InstanceResultsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_ids: Annotated[
        list[Annotated[str, Field(min_length=1, max_length=255)]],
        Field(min_length=1, max_length=100),
    ]


type InstanceState = Literal["fresh", "stale", "queued", "running", "failed"]


class InstanceStateListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    instances: list[InstanceStateResponse]


class InstanceStateResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    error: str | None
    error_code: FailureCode | None
    error_detail: dict[str, JsonValue] | None
    fingerprint: str
    key: InstanceKeyResponse
    last_result_fingerprint: str | None
    state: InstanceState


type Label = Annotated[str, Field(max_length=1024)]


class LibraryFolderListResponse(BaseModel):
    folders: list[LibraryFolderResponse]


class LibraryFolderResponse(BaseModel):
    created_at: datetime
    folder_id: UUID
    name: str
    parent_id: UUID | None
    updated_at: datetime
    workspace_id: UUID


class LibraryItemResponse(BaseModel):
    artifact: ArtifactSummaryResponse
    folder_id: UUID | None = None
    name: str
    provenance: LibraryProvenanceResponse


class LibraryListResponse(BaseModel):
    items: list[LibraryItemResponse]


class LibraryProvenanceResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    call_path: list[str] = []
    graph_id: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    graph_title: Annotated[str, Field(min_length=1, max_length=160)] | None = None
    item_index: Annotated[int, Field(ge=0.0)] | None = None
    map_index: Annotated[int, Field(ge=0.0)] | None = None
    name: Annotated[str, Field(min_length=1, max_length=160)] | None = None
    node_id: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    node_title: Annotated[str, Field(min_length=1, max_length=160)] | None = None
    original_filename: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    output_port: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    project_id: UUID | None = None
    project_title: Annotated[str, Field(min_length=1, max_length=160)] | None = None
    result_fingerprint: Annotated[str, Field(pattern="^[0-9a-f]{64}$")] | None = None
    saved_at: datetime
    source: LibrarySource


type LibrarySource = Literal["instance", "upload", "authored"]


class LineageItemLocatorModel(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    index: Annotated[int, Field(ge=0.0)] | None = None
    kind: Literal["row", "feature", "region", "page", "item"]


class MagicSegmentResponse(BaseModel):
    offset: int
    value: str


class MergeRegionsOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    indices: Annotated[
        list[Annotated[int, Field(ge=0.0)]], Field(min_length=2, max_length=8)
    ]
    op: Literal["merge"]
    text: Annotated[str, Field(max_length=1024)] | None = None


class MoveCardPosition(BaseModel):
    model_config = ConfigDict(extra="forbid")
    card_id: str
    x: float
    y: float


class MoveCardsCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["move_cards"] = "move_cards"
    positions: Annotated[list[MoveCardPosition], Field(min_length=1)]


class MoveEmptyGraphCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    graph_id: Annotated[str, Field(min_length=1, max_length=255)]
    kind: Literal["move_empty_graph"] = "move_empty_graph"
    position: GraphPoint


class MoveLibraryArtifactsRequest(BaseModel):
    artifact_ids: Annotated[list[UUID], Field(min_length=1, max_length=200)]
    folder_id: UUID | None


class MoveLibraryFolderRequest(BaseModel):
    parent_id: UUID | None


class MoveNodePosition(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_id: str
    x: float
    y: float


class MoveNodesCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["move_nodes"] = "move_nodes"
    positions: Annotated[list[MoveNodePosition], Field(min_length=1)]


class MoveNotePosition(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note_id: str
    x: float
    y: float


class MoveNotesCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["move_notes"] = "move_notes"
    positions: Annotated[list[MoveNotePosition], Field(min_length=1)]


class MovePointOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    index: Annotated[int, Field(ge=0.0)]
    lat: Annotated[float, Field(ge=-90.0, le=90.0)]
    lon: Annotated[float, Field(ge=-180.0, le=180.0)]
    op: Literal["move_point"]


class NodeDuplicate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node: CanvasNodeDraft
    source_node_id: Annotated[str, Field(min_length=1, max_length=255)]


class NodeFieldOptionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dependent_choices: list[DependentChoicesResponse] = Field(default_factory=list)
    label: str | None = None
    value: str


class NodeFieldOptionsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    curated: bool = False
    message: str | None = None
    options: list[NodeFieldOptionResponse]
    status: FieldOptionsStatus
    total_count: int
    truncated: bool


class NodeRegistryResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    areas: list[CatalogAreaResponse]
    artifact_conversions: list[ArtifactConversionSpecResponse]
    artifact_types: list[ArtifactTypeSpecResponse]
    nodes: list[NodeSpecResponse]
    packs: list[CatalogPackResponse]
    plugins: list[PluginSpecResponse]
    service_contracts: list[ServiceContractResponse] = Field(default_factory=list)
    tasks: list[CatalogTaskResponse]


class NodeSecretInputResponse(BaseModel):
    config_dependencies: list[str]
    curatable_fields: list[str] = Field(default_factory=list)
    description: str | None = None
    name: str
    provider_kind: str
    supports_verification: bool
    title: str


type NodeSecretResolutionReason = Literal[
    "contract_unavailable", "invalid_configuration"
]


class NodeSecretResolutionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_id: str
    reason: NodeSecretResolutionReason
    status: Literal["unresolved"]


type NodeSecretSource = Literal["shared_credential", "deployment_default", "none"]


class NodeSecretStatusResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    configured: bool
    deployment_default_available: bool = False
    effective_credential_id: UUID | None = None
    effective_credential_label: str | None = None
    effective_source: NodeSecretSource = "none"
    effective_verification_status: CredentialVerificationStatus | None = None
    name: str
    node_id: str
    provider_kind: str = "generic"
    shared_binding_mode: SharedCredentialBindingMode | Literal["none"] = "none"
    shared_credential_id: UUID | None = None
    shared_credential_label: str | None = None
    shared_credential_missing: bool = False
    supports_verification: bool = False


class NodeSpecResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    catalog_visible: bool = True
    config_input_ports: list[PortResponse] = Field(default_factory=list)
    config_schema: dict[str, JsonValue]
    description: str
    dynamic_ports_config_field: str | None = None
    has_http_egress: Annotated[bool | None, BeforeValidator(_non_null)] = None
    input_schema: dict[str, JsonValue]
    inputs: list[PortResponse]
    operator_id: str
    operator_version: int
    origin: Literal["builtin"] = "builtin"
    output_schema: dict[str, JsonValue]
    outputs: list[PortResponse]
    pack_slugs: list[str]
    plugin_slug: str
    role: Literal["operator", "provider"] = "operator"
    runnable: bool = True
    secret_inputs: list[NodeSecretInputResponse] = Field(default_factory=list)
    task_slugs: list[str]
    title: str


class OutputCheckAuthorResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: str | None
    id: UUID


class OutputCheckListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    checks: list[OutputCheckResponse]


class OutputCheckResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    checked_at: datetime
    checked_by: OutputCheckAuthorResponse | None
    item_key: str
    seen_artifact_id: UUID
    source_sequence_id: str | None


class OutputCheckWriteItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    item_key: Annotated[str, Field(min_length=1, max_length=80)]
    seen_artifact_id: UUID | None
    source_sequence_id: Annotated[str, Field(min_length=1, max_length=64)] | None = None


class PatchGeoFeaturesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_content_hash: str | None = None
    note: Annotated[str, Field(max_length=1000)] | None = None
    ops: Annotated[
        list[
            Annotated[
                DeleteFeatureOp
                | MovePointOp
                | SetPropertiesOp
                | SetGeometryOp
                | AddFeatureOp,
                Field(discriminator="op"),
            ]
        ],
        Field(min_length=1, max_length=100),
    ]
    title: Annotated[str, Field(max_length=255)] | None = None


class PatchTableRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_content_hash: str | None = None
    note: Annotated[str, Field(max_length=1000)] | None = None
    ops: Annotated[list[TablePatchOp], Field(min_length=1, max_length=100)]
    title: Annotated[str, Field(max_length=255)] | None = None


class PatchTiffRegionsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_content_hash: str | None = None
    note: Annotated[str, Field(max_length=1000)] | None = None
    ops: Annotated[
        list[
            Annotated[
                DeleteRegionOp
                | SetRegionTextOp
                | AdjustRegionBoxOp
                | SetRegionPolygonOp
                | MergeRegionsOp
                | SplitRegionOp
                | AddRegionOp,
                Field(discriminator="op"),
            ]
        ],
        Field(min_length=1, max_length=100),
    ]
    preview_crop: InspectTiffRegionsRequest | None = None
    title: Annotated[str, Field(max_length=255)] | None = None


class PatchTiffRegionsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    preview: InspectTiffRegionsResponse | None = None
    preview_error: str | None = None
    receipt: TiffRegionPatchReceipt


class PdfInfoResponse(BaseModel):
    page_count: Annotated[int, Field(ge=1.0, le=1024.0)]


class PersonalAccessTokenCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expires_at: datetime
    label: Annotated[str, Field(min_length=1, max_length=160)]
    scopes: Annotated[list[PersonalAccessTokenScope], Field(min_length=1, max_length=9)]


class PersonalAccessTokenCreatedResponse(BaseModel):
    created_at: datetime
    expires_at: datetime
    id: UUID
    label: str
    last_used_at: datetime | None
    public_prefix: str
    revoked_at: datetime | None
    scopes: list[WorkspaceCapability]
    token: Annotated[str, Field(repr=False)]
    workspace_id: UUID


class PersonalAccessTokenResponse(BaseModel):
    created_at: datetime
    expires_at: datetime
    id: UUID
    label: str
    last_used_at: datetime | None
    public_prefix: str
    revoked_at: datetime | None
    scopes: list[WorkspaceCapability]
    workspace_id: UUID


type PersonalAccessTokenScope = Literal[
    "view_project",
    "view_artifacts",
    "view_runs",
    "create_project",
    "edit_project",
    "checkpoint_project",
    "start_run",
    "cancel_run",
    "manage_secrets",
]

type PixelCoordinate = Annotated[float, Field(ge=0.0)]

type PixelPoint = Annotated[
    tuple[PixelCoordinate, PixelCoordinate], Field(min_length=2, max_length=2)
]

type PixelPolygon = Annotated[list[PixelPoint], Field(min_length=3)]

type PixelPolyline = Annotated[list[PixelPoint], Field(min_length=2, max_length=512)]


class PluginSpecResponse(BaseModel):
    entry_kind: Literal["plugin"] = "plugin"
    origin: Literal["builtin"] = "builtin"
    slug: str
    title: str


class PortResponse(BaseModel):
    accepted_shapes: list[PortShape]
    agent_default: Literal["hidden"] | None = None
    also_accepts: list[ArtifactTypeKeyResponse] = Field(default_factory=list)
    artifact_type: ArtifactTypeKeyResponse | None = None
    artifact_type_variable: (
        Annotated[str, Field(min_length=1, max_length=255)] | None
    ) = None
    config_field: str | None = None
    description: str | None = None
    direction: Literal["input", "output"]
    exclusive_group: str | None = None
    instance_plugs: bool = False
    kind: Literal["artifact", "service"] = "artifact"
    name: str
    required: bool = True
    requires_input: str | None = None
    requires_service_feature: RequiresServiceFeatureResponse | None = None
    review: TableReviewHints | None = None
    service_contracts: list[ServiceContractKeyResponse] = Field(default_factory=list)
    service_features: list[ServiceContractFeaturesResponse] = Field(
        default_factory=list
    )
    shape: PortShape
    shape_field: str | None = None
    title: str | None = None
    variadic: bool = False


type PortShape = Literal["one", "many"]


class ProblemDetails(BaseModel):
    code: str
    detail: str
    error_id: UUID
    instance: str
    status: int
    title: str
    type: str


class ProjectBrowserCreatorResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: str | None
    id: UUID


class ProjectBrowserFolderResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID
    name: str


class ProjectBrowserItemResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    archived: bool
    archived_at: datetime | None
    creator: ProjectBrowserCreatorResponse | None
    draft_pending: bool
    edge_count: int
    folder: ProjectBrowserFolderResponse | None
    graph_count: int
    id: UUID
    last_opened_at: datetime | None
    location: ProjectBrowserLocationResponse
    name: str
    node_count: int
    revision: int
    starred: bool
    updated_at: datetime


class ProjectBrowserListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    projects: list[ProjectBrowserItemResponse]


class ProjectBrowserLocationResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID
    kind: WorkspaceKind
    name: str
    slug: str


class ProjectCheckpointListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    checkpoints: list[ProjectCheckpointSummaryResponse]


class ProjectCheckpointResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    created_at: datetime
    document: CanvasDocument_Output
    name: str
    revision: int


class ProjectCheckpointSummaryResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    created_at: datetime
    name: str
    revision: int


class ProjectCommandReceiptResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    accepted_sequence: int
    command_id: UUID
    deduplicated: bool
    outcome: CommandReceiptOutcome
    room_epoch: UUID


class ProjectExportResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    document: CanvasDocument_Output
    format: Literal["grafy.project"] = "grafy.project"
    format_version: Literal[4] = 4
    name: str


class ProjectFolderListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    folders: list[ProjectFolderResponse]


class ProjectFolderResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    created_at: datetime
    id: UUID
    name: str
    updated_at: datetime


class ProjectFolderWriteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, Field(min_length=1, max_length=160)]


class ProjectHeadResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    checkpoint_revision: int
    checkpoint_sequence: int
    collaboration_sequence: int
    document: CanvasDocument_Output
    name: str
    project_id: UUID
    room_epoch: UUID
    updated_at: datetime


class ProjectImportWarning(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: Literal[
        "unknown_operator",
        "stripped_origins",
        "stripped_artifact_cards",
        "stripped_legacy_config_keys",
        "stripped_corrections",
        "credentials_required",
    ]
    graph_id: str | None = None
    message: str
    node_id: str | None = None
    operator_id: str | None = None
    operator_version: int | None = None


class ProjectListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    projects: list[ProjectSummaryResponse]


class ProjectNodeSecretsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    head_sequence: int
    project_id: UUID
    secrets: list[NodeSecretStatusResponse]
    unresolved_nodes: list[NodeSecretResolutionResponse]


class ProjectOrganizationResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    archived: bool
    archived_at: datetime | None
    folder_id: UUID | None
    updated_at: datetime


class ProjectResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    created_at: datetime
    id: UUID
    name: str
    updated_at: datetime


class ProjectSummaryResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    draft_pending: bool
    edge_count: int
    graph_count: int
    id: UUID
    name: str
    node_count: int
    revision: int
    updated_at: datetime


class ProjectView(BaseModel):
    model_config = ConfigDict(extra="forbid")
    coordinator_kind: Literal["none", "sequence-review", "decision-queue"] = "none"
    coordinator_node_id: Annotated[str, Field(min_length=1, max_length=255)] | None = (
        None
    )
    coordinator_port: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    id: Annotated[str, Field(min_length=1, max_length=255)]
    panes: Annotated[list[GraphPresentationViewPane], Field(min_length=1, max_length=8)]
    root: Annotated[
        GraphPresentationViewSplitLeaf | GraphPresentationViewSplitBranch,
        Field(discriminator="kind"),
    ]
    title: Annotated[str, Field(min_length=1, max_length=120)]


class ProposalEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confidence: Annotated[float, Field(ge=0.0, le=1.0)] | None = None
    sources: Annotated[list[EvidenceSource], Field(max_length=16)] = []
    summary: Annotated[str, Field(min_length=1, max_length=2000)]


class ProposeReviewDecisionsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    proposals: Annotated[list[ReviewProposalItem], Field(min_length=1, max_length=50)]
    session_id: UUID | None = None


class ProposeReviewDecisionsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    content_hash: str
    counts: ReviewQueueCountsResponse
    decisions_artifact_id: UUID
    proposed_keys: list[str]


class PutOutputChecksRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: Annotated[list[OutputCheckWriteItem], Field(min_length=1, max_length=500)]
    node_id: Annotated[str, Field(min_length=1, max_length=255)]
    port: Annotated[str, Field(min_length=1, max_length=255)]


class PythonAddInputEdge(BaseModel):
    model_config = ConfigDict(extra="forbid")
    collection_mode: Literal["direct", "map"] = "direct"
    conversion_path: Annotated[list[GraphConversion], Field(max_length=8)] = []
    from_node: Annotated[str, Field(min_length=1, max_length=255)]
    from_port: Annotated[str, Field(min_length=1, max_length=255)]


class PythonAddInputOrigin(BaseModel):
    model_config = ConfigDict(extra="forbid")
    collection_mode: Literal["direct", "map"] = "direct"
    conversion_path: Annotated[list[GraphConversion], Field(max_length=8)] = []
    role: Literal["constant", "example"] = "constant"
    source_card_ids: (
        list[Annotated[str, Field(min_length=1, max_length=255)] | None] | None
    ) = None
    value: ArtifactRef | ArtifactRefSequence


class PythonAddInputRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_type: ArtifactTypeKeyResponse
    command_id: UUID | None = None
    connect_from: PythonAddInputEdge | None = None
    name_hint: str
    observed_room_epoch: UUID | None = None
    observed_sequence: Annotated[int, Field(ge=0.0)] | None = None
    origin: PythonAddInputOrigin | None = None
    required: bool = True
    shape: PortShape = "one"


class PythonAddInputResponse(BaseModel):
    code: str
    code_sha256: str
    diff: PythonPortDiff
    edge_id: str | None
    input_name: str
    origin_id: str | None
    ports: DynamicPortManifest
    room_epoch: UUID
    sequence: int


class PythonApplyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: Annotated[str, Field(max_length=262144)]
    command_id: UUID | None = None
    observed_room_epoch: UUID | None = None
    observed_sequence: Annotated[int, Field(ge=0.0)] | None = None
    renames: PythonPortRenames | None = None


class PythonApplyResponse(BaseModel):
    code: str
    code_sha256: str
    diff: PythonPortDiff
    ports: DynamicPortManifest
    room_epoch: UUID
    sequence: int


class PythonDiagnostic(BaseModel):
    code: str
    column: int | None = None
    end_column: int | None = None
    end_line: int | None = None
    line: int | None = None
    message: str


class PythonPortDiff(BaseModel):
    model_config = ConfigDict(extra="forbid")
    added_inputs: list[str] = []
    added_outputs: list[str] = []
    affected_cards: list[PythonPortImpact] = Field(default_factory=list)
    affected_edges: list[PythonPortImpact] = Field(default_factory=list)
    affected_origins: list[PythonPortImpact] = Field(default_factory=list)
    affected_views: list[PythonPortImpact] = Field(default_factory=list)
    removed_inputs: list[str] = []
    removed_outputs: list[str] = []
    renamed_inputs: dict[str, str] = Field(default_factory=dict)
    renamed_outputs: dict[str, str] = Field(default_factory=dict)


class PythonPortImpact(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["rewritten", "broken"]
    direction: Literal["input", "output"]
    id: str
    new_port: str | None
    pane_id: str | None = None
    port: str


class PythonPortRenames(BaseModel):
    model_config = ConfigDict(extra="forbid")
    inputs: dict[str, str] = Field(default_factory=dict)
    outputs: dict[str, str] = Field(default_factory=dict)


class PythonPreview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code_sha256: str
    diagnostics: list[PythonDiagnostic]
    diff: PythonPortDiff
    ports: DynamicPortManifest | None
    room_epoch: UUID
    sequence: int
    valid: bool


class PythonPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: Annotated[str, Field(max_length=262144)]
    renames: PythonPortRenames | None = None


class PythonRenamePortRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    command_id: UUID | None = None
    direction: Literal["input", "output"]
    new_name: str
    observed_room_epoch: UUID | None = None
    observed_sequence: Annotated[int, Field(ge=0.0)] | None = None
    old_name: str


class PythonRenamePortResponse(BaseModel):
    code: str
    code_sha256: str
    diff: PythonPortDiff
    ports: DynamicPortManifest
    rewritten_cards: list[str]
    rewritten_edges: list[str]
    rewritten_origins: list[str]
    rewritten_views: list[str]
    room_epoch: UUID
    sequence: int


class RefreshNodeCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_generation: Annotated[int, Field(ge=0.0)]
    kind: Literal["refresh_node"] = "refresh_node"
    node_id: Annotated[str, Field(min_length=1, max_length=255)]


class RelatedLineageArtifactResponse(BaseModel):
    artifact_id: UUID
    artifact_type: str
    has_record_lineage: bool
    hops: int
    relationship: Literal["downstream", "upstream", "sibling", "linked"]
    roles: list[str] = Field(default_factory=list)
    via_input_ports: list[str] = Field(default_factory=list)


class RelatedLineageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_id: UUID
    candidate_artifact_ids: Annotated[list[UUID], Field(max_length=256)] = Field(
        default_factory=list
    )
    max_hops: Annotated[int, Field(ge=1.0, le=16.0)] = 8


class RelatedLineageResponse(BaseModel):
    artifact_id: UUID
    related: list[RelatedLineageArtifactResponse]


class RemoveBindingsCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    binding_ids: Annotated[list[str], Field(min_length=1)]
    kind: Literal["remove_bindings"] = "remove_bindings"


class RemoveCardsCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    card_ids: Annotated[list[str], Field(min_length=1)]
    kind: Literal["remove_cards"] = "remove_cards"


class RemoveEdgesCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    edge_ids: Annotated[list[str], Field(min_length=1)]
    kind: Literal["remove_edges"] = "remove_edges"


class RemoveGraphCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_member_ids: list[Annotated[str, Field(min_length=1, max_length=255)]]
    graph_id: Annotated[str, Field(min_length=1, max_length=255)]
    kind: Literal["remove_graph"] = "remove_graph"


class RemoveNodesCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["remove_nodes"] = "remove_nodes"
    node_ids: Annotated[list[str], Field(min_length=1)]


class RemoveNotesCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["remove_notes"] = "remove_notes"
    note_ids: Annotated[list[str], Field(min_length=1)]


class RemoveOriginsCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["remove_origins"] = "remove_origins"
    origin_ids: Annotated[list[str], Field(min_length=1)]


class RemoveViewCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["remove_view"] = "remove_view"
    view_id: str


class RenameGraphCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_name: Annotated[str, Field(min_length=1, max_length=160)]
    graph_id: Annotated[str, Field(min_length=1, max_length=255)]
    kind: Literal["rename_graph"] = "rename_graph"
    name: Annotated[str, Field(min_length=1, max_length=160)]


class RenameLibraryArtifactRequest(BaseModel):
    name: Annotated[str, Field(min_length=1, max_length=160)]


class RenameLibraryFolderRequest(BaseModel):
    name: Annotated[str, Field(min_length=1, max_length=160)]


class RenameProjectCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_name: str
    kind: Literal["rename_project"] = "rename_project"
    name: str


class RenameTableColumnOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    new_name: Annotated[str, Field(min_length=1, max_length=255)]
    new_title: Annotated[str, Field(min_length=1, max_length=1024)] | None = None
    old_name: Annotated[str, Field(min_length=1, max_length=255)]
    op: Literal["rename_column"]


class ReplaceCanvasCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    document: CanvasDocument_Input
    kind: Literal["replace_canvas"] = "replace_canvas"


class RequiresServiceFeatureResponse(BaseModel):
    feature: str
    input_port: str


class ResolveLineageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    graph_artifact_ids: Annotated[list[UUID], Field(max_length=256)] = Field(
        default_factory=list
    )
    items: Annotated[list[LineageItemLocatorModel], Field(min_length=1, max_length=500)]
    max_hops: Annotated[int, Field(ge=1.0, le=16.0)] = 8
    source_artifact_id: UUID
    target_artifact_ids: Annotated[list[UUID], Field(min_length=1, max_length=64)]


class ResolveLineageResponse(BaseModel):
    source_artifact_id: UUID
    targets: dict[str, ResolvedLineageTargetResponse]


class ResolvedLineageMatchResponse(BaseModel):
    artifact_id: UUID
    id: str | None = None
    index: int | None = None
    kind: Literal["row", "feature", "region", "page", "item"]
    layer_id: str | None = None
    roles: list[str] = Field(default_factory=list)


class ResolvedLineageTargetResponse(BaseModel):
    artifact_id: UUID
    artifact_type: str
    hops: int | None = None
    matches: list[ResolvedLineageMatchResponse] = Field(default_factory=list)
    relationship: Literal[
        "self", "downstream", "upstream", "sibling", "linked", "unrelated"
    ]
    status: Literal["resolved", "artifact_only", "unrelated"]


class ReviewDecisionChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    based_on_hash: Annotated[str, Field(pattern="^[a-f0-9]{64}$")]
    decision_lat: Annotated[float, Field(ge=-90.0, le=90.0)] | None = None
    decision_lon: Annotated[float, Field(ge=-180.0, le=180.0)] | None = None
    decision_note: Annotated[str, Field(max_length=4000)] | None = None
    decision_status: DecisionStatus
    field_overrides: dict[str, JsonValue] = Field(default_factory=dict)
    picked_candidate: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    picked_candidate_source: Literal["group", "related"] | None = None
    record_key: Annotated[str, Field(min_length=1, max_length=255)]


class ReviewDecisionRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")
    based_on_hash: Annotated[str, Field(pattern="^[a-f0-9]{64}$")]
    decided_at: str = ""
    decided_by: str | None = None
    decision_lat: float | None = None
    decision_lon: float | None = None
    decision_note: str | None = None
    decision_status: DecisionStatus
    evidence: ProposalEvidence | None = None
    field_overrides: dict[str, JsonValue] = Field(default_factory=dict)
    inspection_context: InspectionContext | None = None
    needs_review: bool = False
    picked_candidate: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    picked_candidate_source: Literal["group", "related"] | None = None
    record_key: str


class ReviewDecisionsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    candidates_artifact_id: UUID | None
    counts: ReviewQueueCountsResponse
    decisions: list[ReviewDecisionRecord]
    decisions_artifact_id: UUID | None
    evidence_hashes: dict[str, ReviewEvidenceHashes]
    group_candidate_ids: list[str]
    item_keys: list[str]
    items_artifact_id: UUID | None
    node_id: str
    project_id: UUID
    related_candidate_keys: list[
        Annotated[tuple[str | None, str | None], Field(min_length=2, max_length=2)]
    ]
    waiting_for: Literal["items", "candidates"] | None = None


class ReviewEvidenceHashes(BaseModel):
    model_config = ConfigDict(extra="forbid")
    item: Annotated[str, Field(pattern="^[a-f0-9]{64}$")]
    related: dict[str, Annotated[str, Field(pattern="^[a-f0-9]{64}$")]]


class ReviewHandbackRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note: Annotated[str, Field(min_length=1, max_length=4000)]
    record_key: Annotated[str, Field(min_length=1, max_length=255)]


class ReviewHandbackResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    content_hash: str
    decision: ReviewDecisionRecord
    decisions_artifact_id: UUID


class ReviewProposalItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    based_on_hash: Annotated[str, Field(pattern="^[a-f0-9]{64}$")] | None = None
    evidence: ProposalEvidence | None = None
    field_overrides: dict[str, JsonValue] = Field(default_factory=dict)
    inspection_context: InspectionContext | None = None
    lat: Annotated[float, Field(ge=-90.0, le=90.0)] | None = None
    lon: Annotated[float, Field(ge=-180.0, le=180.0)] | None = None
    note: Annotated[str, Field(max_length=4000)] | None = None
    picked_candidate: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    picked_candidate_source: Literal["group", "related"] | None = None
    record_key: Annotated[str, Field(min_length=1, max_length=255)]


class ReviewQueueCountsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    handback: int
    pending: int
    proposed: int
    rejected: int
    total: int
    verified: int


class RowRun(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_start: Annotated[int, Field(ge=0.0)]
    count: Annotated[int, Field(ge=1.0)]
    target_start: Annotated[int, Field(ge=0.0)]


class RunDetailResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    created_at: datetime
    error: str | None
    error_code: FailureCode | None
    error_detail: dict[str, JsonValue] | None
    finished_at: datetime | None
    id: UUID
    project_id: UUID
    scope_graph_id: str | None
    source_names: list[str] | None = None
    started_by: RunStarterResponse | None
    started_by_user_id: UUID | None
    status: RunStatus
    steps: list[RunStep]
    targets: list[RunTargetRequest]
    workspace_id: UUID


class RunListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    runs: list[RunResponse]


class RunResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    created_at: datetime
    error: str | None
    error_code: FailureCode | None
    error_detail: dict[str, JsonValue] | None
    finished_at: datetime | None
    id: UUID
    project_id: UUID
    scope_graph_id: str | None
    source_names: list[str] | None = None
    started_by: RunStarterResponse | None
    started_by_user_id: UUID | None
    status: RunStatus
    targets: list[RunTargetRequest]
    workspace_id: UUID


class RunStarterResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: str | None
    id: UUID


type RunStatus = Literal["running", "succeeded", "failed", "cancelled", "interrupted"]


class RunStep(BaseModel):
    call_path: list[str]
    expected_ms: int | None = None
    finished_at: datetime | None = None
    needs: list[int]
    node_id: str
    operator_id: str
    ordinal: int
    started_at: datetime | None = None
    status: Literal[
        "pending",
        "running",
        "succeeded",
        "failed",
        "cancelled",
        "skipped",
        "interrupted",
        "cached",
    ] = "pending"


class RunTargetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    call_path: list[Annotated[str, Field(min_length=1, max_length=255)]] = []
    node_id: Annotated[str, Field(min_length=1, max_length=255)]


class SaveArtifactRequest(BaseModel):
    artifact_id: UUID
    name: Annotated[str, Field(min_length=1, max_length=160)]


class SaveInstanceArtifactRequest(BaseModel):
    call_path: list[Annotated[str, Field(min_length=1, max_length=255)]] = []
    item_index: Annotated[int, Field(ge=0.0)] | None = None
    map_index: Annotated[int, Field(ge=0.0)] | None = None
    name: Annotated[str, Field(min_length=1, max_length=160)]
    node_id: Annotated[str, Field(min_length=1, max_length=255)]
    output_port: Annotated[str, Field(min_length=1, max_length=255)]
    project_id: UUID
    result_fingerprint: Annotated[str, Field(pattern="^[0-9a-f]{64}$")]


class SaveUploadedArtifactRequest(BaseModel):
    artifact_id: UUID
    original_filename: Annotated[str, Field(min_length=1, max_length=255)]


class ServiceContractFeaturesResponse(BaseModel):
    contract: ServiceContractKeyResponse
    features: list[str]


class ServiceContractKeyResponse(BaseModel):
    id: str
    version: Annotated[int, Field(ge=1.0)]


class ServiceContractResponse(BaseModel):
    id: str
    title: str
    version: Annotated[int, Field(ge=1.0)]


class SessionResponse(BaseModel):
    created_at: datetime
    current: bool
    display_name: str | None
    email: str | None
    expires_at: datetime
    id: UUID
    last_used_at: datetime | None
    revoked_at: datetime | None
    user_id: UUID


class SetGeometryOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    geometry: dict[str, JsonValue] | None
    index: Annotated[int, Field(ge=0.0)]
    op: Literal["set_geometry"]


class SetNodeArtifactTypeBindingCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    binding: GraphArtifactTypeBinding
    expected_binding: GraphArtifactTypeBinding | None = None
    kind: Literal["set_node_artifact_type_binding"] = "set_node_artifact_type_binding"
    node_id: str


class SetNodeInputPlugsCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_plug_ids: list[str]
    input_plugs: list[GraphInputPlug]
    kind: Literal["set_node_input_plugs"] = "set_node_input_plugs"
    node_id: str


class SetPackSubscriptionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    subscribed: bool


class SetPropertiesOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    index: Annotated[int, Field(ge=0.0)]
    op: Literal["set_properties"]
    properties: Annotated[dict[str, GeoPropertyValue], Field(max_length=100)] = Field(
        default_factory=dict
    )
    remove: Annotated[
        list[Annotated[str, Field(min_length=1, max_length=255)]], Field(max_length=100)
    ] = Field(default_factory=list)


class SetRegionPolygonOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    index: Annotated[int, Field(ge=0.0)]
    op: Literal["set_polygon"]
    polygon: PixelPolygon


class SetRegionTextOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    index: Annotated[int, Field(ge=0.0)]
    op: Literal["set_text"]
    text: Annotated[str, Field(max_length=1024)] | None


class SetTableCellOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    column: Annotated[str, Field(min_length=1, max_length=255)]
    op: Literal["set_cell"]
    row_index: Annotated[int, Field(ge=0.0)]
    value: TablePatchValue


type SharedCredentialBindingMode = Literal["credential", "deployment_default"]


class SharedCredentialBindingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    credential_id: UUID | None = None
    expected_head_sequence: Annotated[int, Field(ge=0.0)]
    mode: SharedCredentialBindingMode | Literal["none"]


class SourceInfoResponse(BaseModel):
    bounds_wgs84: GeoBounds | None = None
    georeferenced: bool = False
    height: Annotated[int, Field(gt=0.0)]
    max_output_edge: Annotated[int, Field(gt=0.0)]
    max_region_pixels: Annotated[int, Field(gt=0.0)]
    media_type: str
    page: Annotated[int, Field(ge=0.0)]
    page_count: Annotated[int, Field(ge=1.0, le=1024.0)]
    source_kind: SourceKind
    width: Annotated[int, Field(gt=0.0)]


type SourceKind = Literal["tiff", "raster", "pdf"]


class SplitRegionOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    axis: Literal["major", "minor"] = "major"
    index: Annotated[int, Field(ge=0.0)]
    op: Literal["split"]
    ratio: Annotated[float, Field(gt=0.1, lt=0.9)] = 0.5
    texts: (
        Annotated[
            tuple[
                Annotated[str, Field(max_length=1024)] | None,
                Annotated[str, Field(max_length=1024)] | None,
            ],
            Field(min_length=2, max_length=2),
        ]
        | None
    ) = None


class StartRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    graph_id: Annotated[str, Field(min_length=1, max_length=255)] | None = None
    targets: list[RunTargetRequest] = []


class StartedRunResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    created_at: datetime
    error: str | None
    error_code: FailureCode | None
    error_detail: dict[str, JsonValue] | None
    finished_at: datetime | None
    id: UUID
    project_id: UUID
    scope_graph_id: str | None
    skipped_node_ids: list[str]
    source_names: list[str] | None = None
    started_by: RunStarterResponse | None
    started_by_user_id: UUID | None
    status: RunStatus
    targets: list[RunTargetRequest]
    workspace_id: UUID


type StatusFilter = Literal[
    "pending",
    "proposed",
    "handback",
    "verified",
    "rejected",
    "approved",
    "picked",
    "manual_pin",
    "edited",
]


class StorageUploadTargetResponse(BaseModel):
    expires_at: datetime
    headers: Annotated[dict[str, str], Field(repr=False)]
    kind: Literal["storage"] = "storage"
    method: str
    upload_id: str
    url: Annotated[str, Field(repr=False)]


class SubmitProjectCommandRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    command_id: UUID
    commands: Annotated[
        list[
            Annotated[
                RenameProjectCommand
                | CreateGraphCommand
                | RenameGraphCommand
                | UpdateGraphStyleCommand
                | MoveEmptyGraphCommand
                | AssignToGraphCommand
                | DissolveGraphCommand
                | RemoveGraphCommand
                | AddNodeCommand
                | DuplicateNodesCommand
                | RemoveNodesCommand
                | MoveNodesCommand
                | UpdateNodeConfigurationCommand
                | UpdateNodeLayoutCommand
                | SetNodeInputPlugsCommand
                | UpdateNodeConfigurationAndInputPlugsCommand
                | SetNodeArtifactTypeBindingCommand
                | ClearNodeArtifactTypeBindingCommand
                | RefreshNodeCommand
                | AddEdgeCommand
                | UpdateEdgeCommand
                | RemoveEdgesCommand
                | AddOriginCommand
                | UpdateOriginCommand
                | RemoveOriginsCommand
                | AddCardCommand
                | UpdateCardCommand
                | MoveCardsCommand
                | RemoveCardsCommand
                | UpsertBindingCommand
                | RemoveBindingsCommand
                | AddNoteCommand
                | UpdateNoteCommand
                | MoveNotesCommand
                | RemoveNotesCommand
                | UpsertViewCommand
                | RemoveViewCommand
                | ReplaceCanvasCommand,
                Field(discriminator="kind"),
            ]
        ],
        Field(min_length=1),
    ]
    observed_sequence: Annotated[int, Field(ge=0.0)]
    room_epoch: UUID


class SubmitProjectCommandResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    head: ProjectHeadResponse
    receipt: ProjectCommandReceiptResponse


class SubmitReviewDecisionsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    changes: list[ReviewDecisionChange]
    expected_decisions_artifact_id: UUID | None
    reset_keys: list[str]


class SubmitReviewDecisionsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    collaboration_sequence: int
    content_hash: str
    decisions: list[ReviewDecisionRecord]
    decisions_artifact_id: UUID
    room_epoch: UUID


class TableCellPreviewResponse(BaseModel):
    display: str | float | bool | None
    original_length: Annotated[int, Field(ge=0.0)] | None = None
    truncated: bool


class TableCellResponse(BaseModel):
    column_id: str
    encoding: Literal["native", "integer", "json"] = "native"
    row_index: Annotated[int, Field(ge=0.0)]
    value: str | float | bool | None


class TableColumnResponse(BaseModel):
    id: str
    identity_hint: TableIdentityHint | None = None
    title: str
    value_type: TableValueType


class TableDiffCell(BaseModel):
    model_config = ConfigDict(extra="forbid")
    after: TableCellPreviewResponse
    base_column: str
    base_row_index: Annotated[int, Field(ge=0.0)]
    before: TableCellPreviewResponse
    column: str
    row_index: Annotated[int, Field(ge=0.0)]


class TableDiffColumns(BaseModel):
    model_config = ConfigDict(extra="forbid")
    added: list[str]
    removed: list[str]
    renamed: list[TableRenamedColumn]
    retyped: list[TableRetypedColumn]


class TableDiffResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    added_rows: list[TableDiffRow]
    base_artifact_id: UUID
    columns: TableDiffColumns
    deleted_rows: list[TableDiffRow]
    method: Literal["patch_metadata", "matched"]
    modified_cells: list[TableDiffCell]
    summary: TableDiffSummary
    target_artifact_id: UUID
    truncated: bool


class TableDiffRow(BaseModel):
    model_config = ConfigDict(extra="forbid")
    cells: dict[str, TableCellPreviewResponse]
    cells_truncated: bool
    reason: str | None = None
    row_index: Annotated[int, Field(ge=0.0)]


class TableDiffSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")
    added_rows: Annotated[int, Field(ge=0.0)]
    base_rows: Annotated[int, Field(ge=0.0)]
    deleted_rows: Annotated[int, Field(ge=0.0)]
    modified_cells: Annotated[int, Field(ge=0.0)]
    modified_rows: Annotated[int, Field(ge=0.0)]
    target_rows: Annotated[int, Field(ge=0.0)]
    unchanged_rows: Annotated[int, Field(ge=0.0)]


class TableExactMatchGroup(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rows: Annotated[list[ArtifactExactMatchRow], Field(min_length=1, max_length=50)]


type TableIdentityHint = Literal[
    "natural_key", "content_hash", "ordinal", "run_metadata"
]


class TablePageResponse(BaseModel):
    column_limit: Annotated[int, Field(ge=1.0)]
    column_offset: Annotated[int, Field(ge=0.0)]
    columns: list[TableColumnResponse]
    highlighted_row_indices: list[int] = Field(default_factory=list)
    limit: Annotated[int, Field(ge=1.0)]
    offset: Annotated[int, Field(ge=0.0)]
    row_indices: list[int] = Field(default_factory=list)
    rows: list[dict[str, TableCellPreviewResponse]]
    total_columns: Annotated[int, Field(ge=0.0)]
    total_rows: Annotated[int, Field(ge=0.0)]


type TablePatchOp = Annotated[
    SetTableCellOp
    | UpdateTableRowOp
    | AddTableRowOp
    | DeleteTableRowOp
    | AddTableColumnOp
    | RenameTableColumnOp
    | DeleteTableColumnOp,
    Field(discriminator="op"),
]


class TablePatchReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid")
    added_columns: list[str]
    added_row_indices: list[int]
    artifact_id: UUID
    artifact_type: str
    column_count: int
    column_renames: dict[str, str]
    content_hash: str | None
    created_at: datetime
    deleted_base_row_indices: list[int]
    deleted_columns: list[str]
    derived_from_artifact_id: UUID
    modified_row_indices: list[int]
    op_counts: dict[str, int]
    row_count: int
    row_index_map: list[RowRun]


type TablePatchValue = (
    str | int | float | bool | list[JsonValue] | dict[str, JsonValue] | None
)


class TableQueryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    column_ids: (
        Annotated[
            list[Annotated[str, Field(min_length=1, max_length=255)]],
            Field(min_length=1, max_length=100),
        ]
        | None
    ) = None
    column_limit: Annotated[int, Field(ge=1.0, le=100.0)] = 25
    column_offset: Annotated[int, Field(ge=0.0)] = 0
    filter_groups: Annotated[list[TableExactMatchGroup], Field(max_length=8)] = Field(
        default_factory=list
    )
    filter_row_indices: (
        Annotated[list[Annotated[int, Field(ge=0.0)]], Field(max_length=5000)] | None
    ) = None
    focus_row_index: Annotated[int, Field(ge=0.0)] | None = None
    highlight_groups: Annotated[list[TableExactMatchGroup], Field(max_length=8)] = (
        Field(default_factory=list)
    )
    highlight_row_indices: (
        Annotated[list[Annotated[int, Field(ge=0.0)]], Field(max_length=5000)] | None
    ) = None
    limit: Annotated[int, Field(ge=1.0, le=100.0)] = 50
    max_cell_characters: Annotated[int, Field(ge=32.0, le=2000.0)] = 256
    offset: Annotated[int, Field(ge=0.0)] = 0
    session_filters: Annotated[list[ArtifactValueFilter], Field(max_length=8)] = Field(
        default_factory=list
    )
    value_filters: Annotated[list[ArtifactValueFilter], Field(max_length=8)] = Field(
        default_factory=list
    )


class TableRenamedColumn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base: str
    target: str


class TableRetypedColumn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    after: TableValueType
    before: TableValueType
    column: str


class TableReviewHints(BaseModel):
    candidate_id_column: str | None = None
    candidate_key_column: str | None = None
    candidate_port: str | None = None
    ignored_candidate_columns: list[str] = []
    ignored_item_columns: list[str] = []
    key_column: str


class TableRowTextArtifact(BaseModel):
    artifact: ArtifactRef | None
    row_index: Annotated[int, Field(ge=0.0)]


class TableSchemaResponse(BaseModel):
    columns: list[TableColumnResponse]
    total_rows: Annotated[int, Field(ge=0.0)]


class TableTextArtifactsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    column_id: Annotated[str, Field(min_length=1)]
    limit: Annotated[int, Field(ge=1.0, le=100.0)] = 100
    offset: Annotated[int, Field(ge=0.0)] = 0


class TableTextArtifactsResponse(BaseModel):
    rows: list[TableRowTextArtifact]
    total_rows: Annotated[int, Field(ge=0.0)]


type TableValueType = Literal[
    "text",
    "integer",
    "number",
    "decimal",
    "boolean",
    "date",
    "datetime",
    "json",
    "binary",
    "unknown",
    "mixed",
]


class TiffPixelWindow(BaseModel):
    model_config = ConfigDict(extra="forbid")
    col: Annotated[int, Field(ge=0.0)]
    height: Annotated[int, Field(gt=0.0)]
    page: Annotated[int, Field(ge=0.0)]
    row: Annotated[int, Field(ge=0.0)]
    width: Annotated[int, Field(gt=0.0)]


class TiffRegionCrop(BaseModel):
    model_config = ConfigDict(extra="forbid")
    height: Annotated[int, Field(ge=1.0)]
    output_height: Annotated[int, Field(ge=1.0)]
    output_width: Annotated[int, Field(ge=1.0)]
    scale: float
    width: Annotated[int, Field(ge=1.0)]
    x: int
    y: int


class TiffRegionDiffResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    added: list[DiffAddedRegion]
    base_artifact_id: UUID
    base_artifact_type: str
    deleted: list[DiffDeletedRegion]
    method: Literal["patch_metadata", "matched"]
    modified: list[DiffModifiedRegion]
    summary: TiffRegionDiffSummary
    target_artifact_id: UUID
    target_artifact_type: str


class TiffRegionDiffSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")
    added: int
    base_total: int
    deleted: int
    modified: int
    target_total: int
    unchanged: int


class TiffRegionInspection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_id: UUID
    artifact_type: str
    content_hash: str | None
    crop: TiffRegionCrop
    detail: Literal["native", "overview"]
    drawn_on: Literal["source", "raster"]
    suggested_tiles: list[TiffRegionTile]
    tiles_truncated: bool
    total_regions: int
    visible_regions: list[VisibleTiffRegion]
    visible_truncated: bool
    window: TiffPixelWindow


class TiffRegionPatchReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid")
    added_indices: list[int]
    artifact_id: UUID
    artifact_type: str
    content_hash: str | None
    created_at: datetime
    deleted_base_indices: list[int]
    derived_from_artifact_id: UUID
    index_map: list[int | None]
    modified_indices: list[int]
    op_counts: dict[str, int]
    total_regions: int


class TiffRegionTile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    height: int
    region_count: int
    width: int
    x: int
    y: int


class UpdateCardCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    card_id: str
    expected: CanvasCardPatch
    kind: Literal["update_card"] = "update_card"
    patch: CanvasCardPatch


class UpdateCredentialRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    field_option_filters: FieldOptionFilters | None = None
    label: Annotated[str, Field(min_length=1, max_length=160)] | None = None
    save_if_unverified: bool = False
    value: Annotated[str | None, Field(repr=False)] = None
    verify: bool = True
    verify_config: dict[str, JsonValue] | None = None


class UpdateEdgeCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    edge: CanvasEdge
    expected_edge: CanvasEdge
    kind: Literal["update_edge"] = "update_edge"


class UpdateGraphStyleCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    color: str
    expected_color: str
    graph_id: Annotated[str, Field(min_length=1, max_length=255)]
    kind: Literal["update_graph_style"] = "update_graph_style"


class UpdateNodeConfigurationAndInputPlugsCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    config: dict[str, JsonValue]
    expected_config: dict[str, JsonValue]
    expected_plug_ids: list[str]
    input_plugs: list[GraphInputPlug]
    kind: Literal["update_node_configuration_and_input_plugs"] = (
        "update_node_configuration_and_input_plugs"
    )
    node_id: str


class UpdateNodeConfigurationCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_value: JsonValue | None = None
    field: str
    kind: Literal["update_node_configuration"] = "update_node_configuration"
    node_id: str
    value: JsonValue


class UpdateNodeLayoutCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_layout: GraphNodeLayout | None = None
    kind: Literal["update_node_layout"] = "update_node_layout"
    layout: GraphNodeLayout | None
    node_id: str


class UpdateNoteCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected: CanvasNotePatch
    kind: Literal["update_note"] = "update_note"
    note_id: str
    patch: CanvasNotePatch


class UpdateOriginCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_origin: CanvasOrigin
    kind: Literal["update_origin"] = "update_origin"
    origin: CanvasOrigin


class UpdateTableRowOp(BaseModel):
    model_config = ConfigDict(extra="forbid")
    op: Literal["update_row"]
    row_index: Annotated[int, Field(ge=0.0)]
    values: Annotated[dict[str, TablePatchValue], Field(min_length=1, max_length=1000)]


type UploadTargetResponse = Annotated[
    ApiUploadTargetResponse | StorageUploadTargetResponse, Field(discriminator="kind")
]


class UpsertBindingCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    binding: GraphPresentationBinding
    expected_binding: GraphPresentationBinding | None = None
    kind: Literal["upsert_binding"] = "upsert_binding"


class UpsertViewCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_view: ProjectView | None = None
    kind: Literal["upsert_view"] = "upsert_view"
    view: ProjectView


class UserProjectStateResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    last_opened_at: datetime | None
    starred: bool


class UserResponse(BaseModel):
    active: bool
    display_name: str | None
    email: str | None
    id: UUID


class ValidationError(BaseModel):
    ctx: dict[str, JsonValue] = Field(default_factory=dict)
    input: JsonValue = None
    loc: list[str | int]
    msg: str
    type: str


class VerifyCandidateCredentialRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    config: dict[str, JsonValue] = Field(default_factory=dict)
    provider_kind: Annotated[str, Field(pattern="^[a-z][a-z0-9_]{0,127}$")]
    value: Annotated[str, Field(repr=False)]


class VerifyNodeSecretRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    value: Annotated[str | None, Field(repr=False)] = None


class VerifySavedCredentialRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    config: dict[str, JsonValue] = Field(default_factory=dict)


class ViewSessionCandidate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Identifier
    label: Label
    lat: Annotated[float, Field(ge=-90.0, le=90.0)] | None = None
    lon: Annotated[float, Field(ge=-180.0, le=180.0)] | None = None
    score: float | None = None


class ViewSessionCandidates(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_id: UUID | None = None
    error: Annotated[str, Field(max_length=512)] | None = None
    fingerprint: Identifier | None = None
    output_port: Identifier | None = None
    revision: int
    rows: Annotated[list[ViewSessionCandidate], Field(max_length=100)] = []
    status: Literal["pending", "ready", "failed"]


class ViewSessionCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    active_pane_id: Identifier | None = None
    view_id: Identifier


class ViewSessionImageViewport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    height: Annotated[float, Field(le=1.0, gt=0.0)]
    kind: Literal["image"]
    page: Annotated[int, Field(ge=0.0, le=1023.0)] = 0
    width: Annotated[float, Field(le=1.0, gt=0.0)]
    x: Annotated[float, Field(ge=0.0, le=1.0)]
    y: Annotated[float, Field(ge=0.0, le=1.0)]


class ViewSessionItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: Identifier | None = None
    index: Annotated[int, Field(ge=0.0)] | None = None
    kind: Literal["row", "feature", "region", "page", "item"]
    label: Label | None = None


class ViewSessionMapViewport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    bearing: Annotated[float, Field(ge=-360.0, le=360.0)] = 0
    center: Annotated[
        tuple[
            Annotated[float, Field(ge=-180.0, le=180.0)],
            Annotated[float, Field(ge=-90.0, le=90.0)],
        ],
        Field(min_length=2, max_length=2),
    ]
    kind: Literal["map"]
    zoom: Annotated[float, Field(ge=0.0, le=24.0)]


class ViewSessionPane(BaseModel):
    model_config = ConfigDict(extra="forbid")
    candidates: ViewSessionCandidates | None
    filters: list[ArtifactValueFilter]
    pane_id: Identifier
    selection: ViewSessionSelection | None
    viewport: Viewport | None


class ViewSessionPanePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    candidates: ViewSessionResult | None = None
    filters: Annotated[list[ArtifactValueFilter], Field(max_length=8)] | None = None
    pane_id: Identifier
    selection: ViewSessionSelection | None = None
    viewport: Viewport | None = None


class ViewSessionPatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    active_pane_id: Identifier | None = None
    expected_revision: Annotated[int, Field(ge=1.0)]
    panes: Annotated[list[ViewSessionPanePatch], Field(max_length=8)] = []


class ViewSessionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    active_pane_id: str | None
    expires_at: datetime
    panes: list[ViewSessionPane]
    revision: int
    session_id: UUID
    view_id: str
    view_title: str


class ViewSessionResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_id: UUID | None = None
    error: Annotated[str, Field(max_length=512)] | None = None
    fingerprint: Identifier | None = None
    output_port: Identifier | None = None
    rows: Annotated[list[ViewSessionCandidate], Field(max_length=100)] = []
    status: Literal["pending", "ready", "failed"]


class ViewSessionSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    artifact_id: UUID | None = None
    items: Annotated[list[ViewSessionItem], Field(min_length=1, max_length=64)]


type Viewport = Annotated[
    ViewSessionMapViewport | ViewSessionImageViewport, Field(discriminator="kind")
]


class VisibleTiffRegion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    bbox: Annotated[
        tuple[float, float, float, float], Field(min_length=4, max_length=4)
    ]
    centerline: PixelPolyline | None = None
    clipped: bool
    index: int
    polygon: PixelPolygon
    reading_confidence: float | None
    reading_model: str | None
    reading_text: str | None
    score: float | None
    text: str | None


class WorkbenchErrorResponse(BaseModel):
    detail: str


type WorkspaceCapability = Literal[
    "view_project",
    "view_artifacts",
    "view_runs",
    "join_project_room",
    "publish_presence",
    "create_project",
    "edit_project",
    "submit_decisions",
    "checkpoint_project",
    "start_run",
    "cancel_run",
    "manage_secrets",
    "delete_project",
    "manage_packs",
    "manage_members",
    "rename_workspace",
]


class WorkspaceCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Annotated[str, Field(min_length=1, max_length=160)]
    slug: Annotated[str, Field(min_length=1, max_length=80)]


class WorkspaceInvitationCandidatePersonResponse(BaseModel):
    display_name: str | None
    email: str | None
    user_id: UUID


class WorkspaceInvitationCandidateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: Annotated[str, Field(min_length=3, max_length=320)]


class WorkspaceInvitationCandidateResponse(BaseModel):
    recipient: WorkspaceInvitationCandidatePersonResponse


class WorkspaceInvitationCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: Annotated[str, Field(min_length=3, max_length=320)]
    expected_user_id: UUID | None = None
    role: WorkspaceRole


class WorkspaceInvitationOwnerResponse(BaseModel):
    created_at: datetime
    expires_at: datetime
    id: UUID
    recipient: WorkspaceInvitationPersonResponse
    role: WorkspaceRole
    status: WorkspaceInvitationStatus


class WorkspaceInvitationPersonResponse(BaseModel):
    display_name: str | None
    email: str | None


class WorkspaceInvitationRecipientResponse(BaseModel):
    created_at: datetime
    expires_at: datetime
    id: UUID
    invited_by: WorkspaceInvitationPersonResponse
    role: WorkspaceRole
    status: WorkspaceInvitationStatus
    workspace: WorkspaceInvitationWorkspaceResponse


type WorkspaceInvitationStatus = Literal[
    "pending", "accepted", "declined", "cancelled", "expired"
]


class WorkspaceInvitationWorkspaceResponse(BaseModel):
    id: UUID
    name: str
    slug: str


type WorkspaceKind = Literal["personal", "shared"]


class WorkspaceMemberResponse(BaseModel):
    authorization_version: int
    can_submit_decisions: bool
    revoked_at: datetime | None
    role: WorkspaceRole
    user: UserResponse


class WorkspaceMemberRoleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    can_submit_decisions: bool | None = None
    role: WorkspaceRole


class WorkspaceResponse(BaseModel):
    capabilities: list[WorkspaceCapability]
    id: UUID
    kind: WorkspaceKind
    name: str
    role: WorkspaceRole
    slug: str


type WorkspaceRole = Literal["viewer", "editor", "owner"]
