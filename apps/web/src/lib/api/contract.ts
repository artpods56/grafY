import type { components, paths } from "./generated/grafy";

type Schemas = components["schemas"];

export type Session = Schemas["SessionResponse"];
export type User = Schemas["UserResponse"];
export type Workspace = Schemas["WorkspaceResponse"];
export type WorkspaceCreateRequest = Schemas["WorkspaceCreateRequest"];
export type WorkspaceMember = Schemas["WorkspaceMemberResponse"];
export type WorkspaceMemberRoleRequest = Schemas["WorkspaceMemberRoleRequest"];
export type WorkspaceInvitationCandidateRequest =
  Schemas["WorkspaceInvitationCandidateRequest"];
export type WorkspaceInvitationCandidate =
  Schemas["WorkspaceInvitationCandidateResponse"];
export type WorkspaceInvitationCreateRequest =
  Schemas["WorkspaceInvitationCreateRequest"];
export type WorkspaceInvitation = Schemas["WorkspaceInvitationOwnerResponse"];
export type WorkspaceInvitationForRecipient =
  Schemas["WorkspaceInvitationRecipientResponse"];
export type WorkspaceCapability = Schemas["WorkspaceCapability"];
export type UserProjectState = Schemas["UserProjectStateResponse"];
export type WorkspaceRole = Schemas["WorkspaceRole"];
export type PersonalAccessToken = Schemas["PersonalAccessTokenResponse"];
export type PersonalAccessTokenCreated =
  Schemas["PersonalAccessTokenCreatedResponse"];
export type PersonalAccessTokenCreateRequest =
  Schemas["PersonalAccessTokenCreateRequest"];

export type ArtifactTypeKey = Schemas["ArtifactTypeKeyResponse"];
export type ArtifactTypeSpec = Schemas["ArtifactTypeSpecResponse"];
export type ArtifactPreviewKind = Schemas["ArtifactPreviewKind"];
export type ArtifactConversionSpec = Schemas["ArtifactConversionSpecResponse"];
export type FieldProjection = Schemas["FieldProjectionResponse"];
export type Port = Schemas["PortResponse"];
export type ServiceContractKey = Schemas["ServiceContractKeyResponse"];
export type ServiceContract = Schemas["ServiceContractResponse"];
export type NodeSpec = Schemas["NodeSpecResponse"];
export type PluginSpec = Schemas["PluginSpecResponse"];

export type ArtifactRef = Schemas["ArtifactRef"];
export type ArtifactRefSequence = Schemas["ArtifactRefSequence"];
export type ArtifactOutputValue = Schemas["ArtifactOutputValue"];
export type ArtifactSummary = Schemas["ArtifactSummaryResponse"];
export type ArtifactValueFilter = Schemas["ArtifactValueFilter"];
export type CreateArtifactRequest = Schemas["CreateArtifactRequest"];
export type CreateArtifactResponse = Schemas["CreateArtifactResponse"];
export type ArtifactExportFormat = Schemas["ArtifactExportFormatResponse"];
type ThumbnailRoute =
  paths["/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/thumbnail"]["get"];
/** Longest sides the thumbnail route renders; pick the smallest that covers the display size. */
export type ThumbnailEdge = NonNullable<
  NonNullable<ThumbnailRoute["parameters"]["query"]>["edge"]
>;
type ImageInfoRoute =
  paths["/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/image/info"]["get"];
export type ImageInfo =
  ImageInfoRoute["responses"][200]["content"]["application/json"];
type ImageTileRoute =
  paths["/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/image/tiles/{z}/{x}/{y}.{extension}"]["get"];

type PdfInfoRoute =
  paths["/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/pdf/info"]["get"];
export type PdfInfo =
  PdfInfoRoute["responses"][200]["content"]["application/json"];
export type ImageTile = Pick<
  ImageTileRoute["parameters"]["path"],
  "z" | "x" | "y" | "extension"
>;

export type TablePage = Schemas["TablePageResponse"];
export type TableCell = Schemas["TableCellResponse"];
export type TableSchema = Schemas["TableSchemaResponse"];
export type TableIdentityHint = TableSchema["columns"][number]["identity_hint"];
export type TableTextArtifacts = Schemas["TableTextArtifactsResponse"];
export type GeoBounds = Schemas["GeoBounds"];
export type GeoRenderFillStyle = Schemas["GeoFillStyle"];
export type GeoRenderLineStyle = Schemas["GeoLineStyle"];
export type GeoRenderPointStyle = Schemas["GeoPointStyle"];
export type GeoRenderPointCategory = Schemas["GeoPointCategory"];
export type GeoRenderLabelStyle = Schemas["GeoLabelStyle"];
export type GeoRenderVectorStyle = Schemas["GeoVectorStyle"];
export type GeoRenderCategorizedPointStyle =
  Schemas["GeoCategorizedPointStyle"];
export type GeoRenderRasterStyle = Schemas["GeoRasterStyle"];
export type GeoRenderLayer = Schemas["GeoRenderLayerResponse"];
export type GeoRenderDescriptor = Schemas["GeoRenderResponse"];
export type GeoRenderRequest = Schemas["GeoRenderRequest"];
export type GeoExactFeature = Schemas["GeoExactFeatureResponse"];
export type GeoFeatureQuery = Schemas["GeoFeatureQueryResponse"];
export type LineageItemLocator = Schemas["LineageItemLocatorModel"];
export type ResolveLineageRequest = Schemas["ResolveLineageRequest"];
export type ResolvedLineageMatch = Schemas["ResolvedLineageMatchResponse"];
export type ResolvedLineageTarget = Schemas["ResolvedLineageTargetResponse"];
export type ResolveLineageResponse = Schemas["ResolveLineageResponse"];
export type RelatedLineageRequest = Schemas["RelatedLineageRequest"];
export type RelatedLineageArtifact = Schemas["RelatedLineageArtifactResponse"];
export type RelatedLineageResponse = Schemas["RelatedLineageResponse"];

// --- Graph documents -------------------------------------------------------
// A Graph is the unit of authoring. It always lives inside a Project, so a
// document never travels alone: the Project document carries every Graph.

export type SavedGraphDocument = Schemas["GraphDocument"];
export type SavedGraphNode = Schemas["GraphNode"];
/**
 * One Agent on the canvas (ADR 0021): its name, instructions, model choice and place.
 *
 * It is document content, not a node — an Agent's conversations are a separate, append-only
 * record, and this is only what the card says it is.
 */
export type SavedGraphAgent = Schemas["GraphAgent"];

export type AgentEvent = Schemas["AgentConversationEventResponse"];
export type AgentConversationListResponse =
  Schemas["AgentConversationListResponse"];
export type AgentConversationResponse = Schemas["AgentConversationResponse"];
export type StartAgentConversationRequest =
  Schemas["StartAgentConversationRequest"];
export type AgentConversationEventListResponse =
  Schemas["AgentConversationEventListResponse"];
export type ActiveAgentTurnResponse = Schemas["ActiveAgentTurnResponse"];
export type SendAgentTurnRequest = Schemas["SendAgentTurnRequest"];
export type AgentTurnResponse = Schemas["AgentTurnResponse"];
export type CancelAgentTurnRequest = Schemas["CancelAgentTurnRequest"];
export type ForkAgentConversationRequest =
  Schemas["ForkAgentConversationRequest"];
export type AgentModelResponse = Schemas["AgentModelResponse"];
export type AgentKeyResponse = Schemas["AgentKeyResponse"];
export type SetAgentKeyRequest = Schemas["SetAgentKeyRequest"];
export type ToolCallPayload = Schemas["ToolCallPayload"];
export type ToolResultArtifact = Schemas["ToolResultArtifact"];
export type ToolResultPayload = Schemas["ToolResultPayload"];
export type ConfirmationRequestedPayload =
  Schemas["ConfirmationRequestedPayload"];
export type AssistantThinkingPayload = Schemas["AssistantThinkingPayload"];
export type SavedGraphEdge = Schemas["GraphEdge"];
export type SavedGraphOrigin = Schemas["GraphOrigin"];
export type GraphPresentationDocument = Schemas["GraphPresentationDocument"];

/** A Graph inside a Project document: its own id, name and document. */
export type GraphDefinition = Schemas["GraphDefinition-Output"];
export type ReviewDecisionsResponse = Schemas["ReviewDecisionsResponse"];
export type SubmitReviewDecisionsRequest =
  Schemas["SubmitReviewDecisionsRequest"];
export type SubmitReviewDecisionsResponse =
  Schemas["SubmitReviewDecisionsResponse"];
export type OutputCheck = Schemas["OutputCheckResponse"];
export type OutputCheckList = Schemas["OutputCheckListResponse"];
export type OutputCheckWrite = Schemas["OutputCheckWriteItem"];

/**
 * The authoring view of one Graph inside a Project. The revision is the
 * Project's collaboration sequence, which is what a save is compared against.
 */
export interface SavedGraph {
  readonly id: string;
  readonly name: string;
  readonly revision: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly document: SavedGraphDocument;
}

// --- Projects --------------------------------------------------------------

export type Project = Schemas["ProjectResponse"];
export type ProjectSummary = Schemas["ProjectSummaryResponse"];
export type CreateProjectRequest = Schemas["CreateProjectRequest"];
export type ProjectHead = Schemas["ProjectHeadResponse"];
/** The room's name for the head the author's document is projected from. */
export type CollaborativeHead = ProjectHead;

export type SubmitProjectCommandRequest =
  Schemas["SubmitProjectCommandRequest"];
export type SubmitProjectCommandResponse =
  Schemas["SubmitProjectCommandResponse"];
/** One entry of a Project command batch: a project-level command or one inside a Graph. */
export type ProjectCommand = SubmitProjectCommandRequest["commands"][number];
export type InGraphCommand = Schemas["InGraphCommand"];
/** A command addressed to one Graph, without its Project wrapper. */
export type GraphCommandInput = InGraphCommand["command"];

export type CheckpointProjectRequest = Schemas["CheckpointProjectRequest"];
export type CheckpointProjectResponse = Schemas["CheckpointProjectResponse"];
export type ProjectCheckpointList = Schemas["ProjectCheckpointListResponse"];
export type ProjectCheckpoint = Schemas["ProjectCheckpointResponse"];
export type ProjectCheckpointSummary =
  Schemas["ProjectCheckpointSummaryResponse"];

export type CopyExactHeadRequest = Schemas["CopyExactHeadRequest"];
export type ProjectExport = Schemas["ProjectExportResponse"];
export type ImportProjectRequest = Schemas["ImportProjectRequest"];
export type ProjectImportWarning = Schemas["ProjectImportWarning"];
export type ImportProjectResponse = Schemas["ImportProjectResponse"];

export type ProjectBrowserList = Schemas["ProjectBrowserListResponse"];
/** One row of the `/me/projects` feed, with star, archive, folder and last opened. */
export type ProjectBrowserItem = Schemas["ProjectBrowserItemResponse"];
export type ProjectFolder = Schemas["ProjectFolderResponse"];
export type ProjectFolderList = Schemas["ProjectFolderListResponse"];
export type ProjectOrganization = Schemas["ProjectOrganizationResponse"];
export type SavedGraphSummary = ProjectSummary;
/** The `/me/projects` feed: every Project this person can reach, by workspace. */
export type ProjectList = Schemas["ProjectListResponse"];

// --- View sessions ---------------------------------------------------------

export type ViewSnapshot = Schemas["ViewSessionResponse"];
export type ViewSessionImageViewport = Schemas["ViewSessionImageViewport"];
export type ViewSessionMapViewport = Schemas["ViewSessionMapViewport"];
export type ViewSessionSelection = Schemas["ViewSessionSelection"];
export type DecisionStatus = Schemas["DecisionStatus"];
export type ViewSessionPane = Schemas["ViewSessionPane"];
export type ReviewDecisionRecord = Schemas["ReviewDecisionRecord"];
export type ViewSessionCandidates = Schemas["ViewSessionCandidates"];
export type ViewSessionCandidate = Schemas["ViewSessionCandidate"];

// --- Runs and instances ----------------------------------------------------
// A Run is a demand for freshness, not an execution history entry. Results
// belong to the node instance that produced them and are addressed by
// (project, graph, call path, node).

export type RunStatus = Schemas["RunStatus"];
export type Run = Schemas["RunResponse"];
export type RunList = Schemas["RunListResponse"];
export type RunTargetInput = Schemas["RunTargetRequest"];
export type StartRunRequest = Schemas["StartRunRequest"];
export type CallGraphToolRequest = Schemas["CallGraphToolRequest"];
export type InlineToolArgument = Schemas["InlineToolArgument"];
export type CallNodeToolArgument = Schemas["CallNodeToolArgument"];
export type CallNodeToolRequest = Schemas["CallNodeToolRequest"];
export type CallNodeToolResponse = Schemas["CallNodeToolResponse"];
/** Why a Run or an instance failed (B1); clients read unknown codes as `internal`. */
export type FailureCode = Schemas["FailureCode"];
/** Who started a Run: `display_name` is null for a former member. */
export type RunStarter = Schemas["RunStarterResponse"];

/**
 * One step of an edge's conversion path, as the Graph stores it.
 *
 * The client used to send a run request that carried edges, origins and pinned
 * values; the head is the request now, so these are stored-Graph shapes rather
 * than input shapes.
 */
export type GraphConversion = Schemas["GraphConversion"];

/** One input plug of a stored node: which port of the operator it stands for. */
export type GraphInputPlug = Schemas["GraphInputPlug"];

/** A projected read of an upstream field, as the Graph stores it. */
export type GraphProjectionShape = Schemas["GraphProjection"];

/** How an edge feeds its target: one value, or one per item of a map. */
export type EdgeCollectionMode = SavedGraphEdge["collection_mode"];

/**
 * One Graph as a person authors it: its name beside its document.
 *
 * A Project holds the Graphs, so this is not a save request of its own — it is
 * the unit a `replace_document` command carries and the unit the canvas edits.
 */
export interface GraphDraft {
  readonly name: string;
  readonly document: SavedGraphDocument;
}

/** @deprecated use EdgeCollectionMode. */
export type RunEdgeCollectionMode = EdgeCollectionMode;
/** @deprecated use GraphProjectionShape. */
export type RunEdgeProjectionInput = GraphProjectionShape;
/** @deprecated use GraphInputPlug. */
export type InputPlugInput = GraphInputPlug;
/** @deprecated use SavedGraphNode. */
export type RunNodeInput = SavedGraphNode;
/** @deprecated use GraphConversion. */
export type ArtifactConversionInput = GraphConversion;
/** @deprecated use the conversion path of a stored edge. */
export type ArtifactConversionPathInput = readonly GraphConversion[];
/** @deprecated a saved Graph is authored, not posted whole. */
export type CreateSavedGraphRequest = GraphDraft;
// GraphNodeSecrets is gone rather than aliased. A name that puts Graph where the
// API puts Project is not merely untidy: it is what made a hook importing
// getGraphNodeSecrets look plausible for a whole port cycle while the route had
// moved under the Project.

export type InstanceKey = Schemas["InstanceKeyResponse"];
export type InstanceStateName = Schemas["InstanceState"];
export type InstanceState = Schemas["InstanceStateResponse"];
export type InstanceStateList = Schemas["InstanceStateListResponse"];
export type InstanceResultsRequest = Schemas["InstanceResultsRequest"];
export type InstanceResult = Schemas["InstanceResultResponse"];
export type InstanceHistory = Schemas["InstanceHistoryResponse"];
export type InstanceHistoryEntry = Schemas["InstanceHistoryEntryResponse"];

/**
 * One artifact of a stored result, as the canvas sees it. A stored result
 * carries artifact *references*; the bytes and their export formats live behind
 * the artifact routes, so a reference is enough to render a card and the card
 * reaches `/artifacts/{id}/content` for the bytes themselves.
 */
export interface RunPortArtifact {
  readonly artifact_id: string;
  readonly artifact_type: string;
  readonly schema_version: number;
  readonly content_hash: string | null;
}

/**
 * One output port of a stored result. Derived from an InstanceResult's
 * `outputs` map; the canvas reads runs through this shape.
 */
export interface RunPortOutput {
  readonly port: string;
  readonly kind: "single" | "sequence";
  readonly artifacts: readonly RunPortArtifact[];
  readonly value: ArtifactOutputValue;
}

/** One node instance's state plus the outputs of the result it last produced. */
export interface RunNodeResult {
  readonly node_id: string;
  readonly status: "succeeded" | "failed" | "skipped";
  readonly error: string | null;
  readonly outputs: readonly RunPortOutput[];
  readonly result_fingerprint: string | null;
  readonly created_at: string | null;
}

/** The state of a node instance the canvas renders on a card. */
export type RunExecutionNodeStatus = InstanceStateName;

/** The Project's active Runs, as the room reports them. */
export interface ActiveRunSummary {
  readonly run_id: string;
  readonly graph_id: string;
  readonly targets: readonly RunTargetInput[];
  readonly starter: {
    readonly actor_id: string;
    readonly display_name: string;
    readonly color: string;
  } | null;
  readonly started_at: string;
  readonly cancellable: boolean;
}

// --- Node fields -----------------------------------------------------------

export type NodeFieldOptionsStatus = Schemas["FieldOptionsStatus"];
export type NodeFieldOption = Schemas["NodeFieldOptionResponse"];
export type NodeFieldOptions = Schemas["NodeFieldOptionsResponse"];

// --- Secrets ---------------------------------------------------------------

export type Credential = Schemas["CredentialResponse"];
export type CredentialVerification = Schemas["CredentialVerificationResponse"];
export type CredentialVerificationStatus =
  Schemas["CredentialVerificationStatus"];
export type CreateCredential = Schemas["CreateCredentialRequest"];
export type UpdateCredential = Schemas["UpdateCredentialRequest"];
export type SharedCredentialBinding = Schemas["SharedCredentialBindingRequest"];
export type CredentialVerificationConfig = NonNullable<
  CreateCredential["verify_config"]
>;
export type CredentialListResponse = Schemas["CredentialListResponse"];
export type VerifyCandidateCredentialRequest =
  Schemas["VerifyCandidateCredentialRequest"];
export type VerifySavedCredentialRequest =
  Schemas["VerifySavedCredentialRequest"];
export type VerifyNodeSecretRequest = Schemas["VerifyNodeSecretRequest"];

export type NodeSecretStatus = Schemas["NodeSecretStatusResponse"];
export type ProjectNodeSecrets = Schemas["ProjectNodeSecretsResponse"];

// --- Catalog ---------------------------------------------------------------

export type CatalogPack = Schemas["CatalogPackResponse"];
export type CatalogTask = Schemas["CatalogTaskResponse"];
export type CatalogArea = Schemas["CatalogAreaResponse"];
export type SetPackSubscriptionRequest = Schemas["SetPackSubscriptionRequest"];

export type NodeRegistry =
  paths["/v1/workspaces/{workspace_id}/nodes"]["get"]["responses"][200]["content"]["application/json"];

// --- Library ---------------------------------------------------------------

export type LibraryItem = Schemas["LibraryItemResponse"];
export type LibraryList = Schemas["LibraryListResponse"];
export type LibraryFolder = Schemas["LibraryFolderResponse"];
export type RenameLibraryArtifactRequest =
  Schemas["RenameLibraryArtifactRequest"];
export type SaveInstanceArtifactRequest =
  Schemas["SaveInstanceArtifactRequest"];
export type SaveArtifactRequest = Schemas["SaveArtifactRequest"];
export type SaveUploadedArtifactRequest =
  Schemas["SaveUploadedArtifactRequest"];

// --- Uploads ---------------------------------------------------------------

export type UploadResponse = Schemas["ImageUploadItemResponse"];
export type UploadTarget = Schemas["UploadTargetResponse"];

// --- Feedback --------------------------------------------------------------

export type FeedbackKind = Schemas["FeedbackKind"];
export type FeedbackStatus = Schemas["FeedbackStatus"];
export type FeedbackElement = Schemas["FeedbackElement"];
export type FeedbackClient = Schemas["FeedbackClient"];
export type FeedbackReceipt = Schemas["FeedbackReceiptResponse"];
export type FeedbackReport = Schemas["FeedbackReportResponse"];
export type FeedbackReportList = Schemas["FeedbackReportListResponse"];
export type FeedbackReportUpdate = Schemas["FeedbackReportUpdate"];
export type FeedbackIssueRequest = Schemas["FeedbackIssueRequest"];
export type AdminOperatorStatus = Schemas["AdminOperatorStatusResponse"];

/**
 * The JSON the browser sends in the `report` form field of `POST /v1/feedback`.
 * The route reads it from a multipart field, so the schema does not name it.
 */
export interface FeedbackReportSubmission {
  readonly kind: FeedbackKind;
  readonly message: string;
  readonly page_path: string;
  readonly workspace_id: string | null;
  readonly element: FeedbackElement | null;
  readonly client: FeedbackClient;
}
