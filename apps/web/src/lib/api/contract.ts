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
export type ArtifactSourceNamesRequest = Schemas["ArtifactSourceNamesRequest"];
export type ArtifactSourceNamesResponse =
  Schemas["ArtifactSourceNamesResponse"];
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
export type TiffRegionDiff = Schemas["TiffRegionDiffResponse"];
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
export type GpkgLayerSummary = Schemas["GpkgLayerSummary"];
export type GpkgLayersResponse = Schemas["GpkgLayersResponse"];
export type LineageItemLocator = Schemas["LineageItemLocatorModel"];
export type ResolveLineageRequest = Schemas["ResolveLineageRequest"];
export type ResolvedLineageMatch = Schemas["ResolvedLineageMatchResponse"];
export type ResolvedLineageTarget = Schemas["ResolvedLineageTargetResponse"];
export type ResolveLineageResponse = Schemas["ResolveLineageResponse"];
export type RelatedLineageRequest = Schemas["RelatedLineageRequest"];
export type RelatedLineageArtifact = Schemas["RelatedLineageArtifactResponse"];
export type RelatedLineageResponse = Schemas["RelatedLineageResponse"];

// --- The canvas ------------------------------------------------------------
// A Project is one flat canvas (ADR 0041). A Graph is a named frame on it:
// steps, cards and notes say which frame holds them with their `graph_id`.

export type CanvasDocument = Schemas["CanvasDocument-Output"];
export type CanvasGraph = Schemas["CanvasGraph-Output"];
export type CanvasNode = Schemas["CanvasNode"];
export type CanvasEdge = Schemas["CanvasEdge"];
export type CanvasOrigin = Schemas["CanvasOrigin"];
export type CanvasCard = Schemas["CanvasCard"];
export type CanvasCardSource = NonNullable<CanvasCard["source"]>;
export type CanvasCardPatch = Schemas["CanvasCardPatch"];
export type CanvasNote = Schemas["CanvasNote-Output"];
export type CanvasNotePatch = Schemas["CanvasNotePatch"];
/** One line from a card's rows to an input, by the columns that fill it. */
export type CanvasBinding = Schemas["GraphPresentationBinding"];
export type CanvasMemberKind = Schemas["CanvasMemberKind"];
export type GraphMemberAssignment = Schemas["GraphMemberAssignment"];
export type CanvasPoint = CanvasNode["position"];
export type ProjectView = Schemas["ProjectView"];
export type ProjectViewPane = Schemas["GraphPresentationViewPane"];

export type ReviewDecisionsResponse = Schemas["ReviewDecisionsResponse"];
export type SubmitReviewDecisionsRequest =
  Schemas["SubmitReviewDecisionsRequest"];
export type SubmitReviewDecisionsResponse =
  Schemas["SubmitReviewDecisionsResponse"];
export type OutputCheck = Schemas["OutputCheckResponse"];
export type OutputCheckList = Schemas["OutputCheckListResponse"];
export type OutputCheckWrite = Schemas["OutputCheckWriteItem"];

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
/** One entry of a Project command batch, applied in order with the others. */
export type ProjectCommand = SubmitProjectCommandRequest["commands"][number];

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
// (project, call path, node).

export type RunStatus = Schemas["RunStatus"];
export type Run = Schemas["RunResponse"];
/** The Run just started, with the steps a Run of the whole canvas left out. */
export type StartedRun = Schemas["StartedRunResponse"];
export type RunDetail = Schemas["RunDetailResponse"];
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

/** One step of an edge's conversion path, as the canvas stores it. */
export type GraphConversion = Schemas["GraphConversion"];

/** One input plug of a stored node: which port of the operator it stands for. */
export type GraphInputPlug = Schemas["GraphInputPlug"];

/** A projected read of an upstream field, as the canvas stores it. */
export type GraphProjectionShape = Schemas["GraphProjection"];

/** How an edge feeds its target: one value, or one per item of a map. */
export type EdgeCollectionMode = CanvasEdge["collection_mode"];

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
  /** The Graph the Run was started on, or null for picked steps or the whole canvas. */
  readonly scope_graph_id: string | null;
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

export type LibraryProvenance = Schemas["LibraryProvenanceResponse"];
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

export type PythonPreviewRequest = Schemas["PythonPreviewRequest"];
export type PythonPreview = Schemas["PythonPreview"];
export type PythonApplyRequest = Schemas["PythonApplyRequest"];
export type PythonApplyResponse = Schemas["PythonApplyResponse"];
export type PythonAddInputRequest = Schemas["PythonAddInputRequest"];
export type PythonAddInputResponse = Schemas["PythonAddInputResponse"];
export type PythonRenamePortRequest = Schemas["PythonRenamePortRequest"];
export type PythonRenamePortResponse = Schemas["PythonRenamePortResponse"];
export type PythonDiagnostic = Schemas["PythonDiagnostic"];
