import json
from pathlib import Path
from typing import cast

from grafy_client import (
    ActiveAgentTurn,
    AgentConversation,
    AgentConversationEvent,
    AgentConversationEvents,
    AgentModel,
    AgentTurn,
    CanvasRenderMeta,
    CatalogConversion,
    CatalogConversionKey,
    CatalogNode,
    CatalogPack,
    CatalogPort,
    CommandReceipt,
    CredentialVerification,
    GeoFeatureMatch,
    GeoRender,
    ImageInfo,
    InstanceHistory,
    InstanceHistoryEntry,
    InstanceKey,
    InstanceResult,
    InstanceState,
    LibraryFolder,
    NodeCatalog,
    NodeSecretDetail,
    NodeSecretResolution,
    PaneRenderMeta,
    Project,
    ProjectCheckpoint,
    ProjectCheckpointSummary,
    ProjectFolder,
    ProjectHead,
    ProjectNodeSecrets,
    ProjectOrganization,
    ProjectSummary,
    ProposeReviewDecisionsResponse,
    RenderedPaneSummary,
    RenderRect,
    ReviewDecisionRecord,
    ReviewDecisionsResponse,
    ReviewEvidenceHashes,
    ReviewHandbackResponse,
    ReviewProposalItem,
    Run,
    RunStarter,
    SourceInfo,
    TableCell,
    TableCellValue,
    TableColumn,
    TablePage,
    TableSchema,
    UploadItem,
    UploadTarget,
    UserProjectState,
    ViewRenderMeta,
    ViewSession,
    Workspace,
    WorldBounds,
)
from pydantic import BaseModel


def _resolve_schema_ref(
    document: dict[str, object],
    reference: str,
) -> dict[str, object]:
    if not reference.startswith("#/"):
        raise AssertionError(f"Unsupported external schema reference {reference!r}")
    components = reference.removeprefix("#/").split("/")
    resolved_mapping = document
    for index, component in enumerate(components):
        resolved = resolved_mapping[component]
        if index == len(components) - 1:
            return cast(dict[str, object], resolved)
        resolved_mapping = cast(dict[str, object], resolved)
    raise AssertionError(f"Empty schema reference {reference!r}")


def _wire_shape(
    fragment: dict[str, object],
    document: dict[str, object],
) -> tuple[object, ...]:
    reference = fragment.get("$ref")
    if isinstance(reference, str):
        return _wire_shape(_resolve_schema_ref(document, reference), document)

    any_of = fragment.get("anyOf")
    if isinstance(any_of, list):
        alternatives = {
            _wire_shape(cast(dict[str, object], alternative), document)
            for alternative in cast(list[object], any_of)
        }
        return ("union", *sorted(alternatives, key=repr))

    schema_type = fragment.get("type")
    if schema_type == "array":
        if "prefixItems" in fragment:
            entries = cast(list[dict[str, object]], fragment["prefixItems"])
            return ("tuple", *(_wire_shape(entry, document) for entry in entries))
        items = cast(dict[str, object], fragment["items"])
        return ("array", _wire_shape(items, document))
    if schema_type == "string":
        return ("string", fragment.get("format"))
    if isinstance(schema_type, str):
        return (schema_type,)
    return ("any",)


def _operation_json_schema_ref(
    operation: dict[str, object],
    *,
    status: str,
) -> object:
    responses = cast(dict[str, object], operation["responses"])
    response = cast(dict[str, object], responses[status])
    content = cast(dict[str, object], response["content"])
    media_type = cast(dict[str, object], content["application/json"])
    return media_type["schema"]


def _operation_request_schema_ref(
    operation: dict[str, object],
    *,
    media_type: str,
) -> object:
    request_body = cast(dict[str, object], operation["requestBody"])
    content = cast(dict[str, object], request_body["content"])
    media = cast(dict[str, object], content[media_type])
    return media["schema"]


def _assert_schema_target(actual: object, expected: object) -> None:
    if isinstance(expected, str):
        assert actual == {"$ref": f"#/components/schemas/{expected}"}
        return
    kind, name = cast(tuple[str, str], expected)
    if kind == "array":
        actual_dict = cast(dict[str, object], actual)
        assert actual_dict["type"] == "array"
        assert actual_dict["items"] == {"$ref": f"#/components/schemas/{name}"}
        return
    if kind == "nullable":
        actual_dict = cast(dict[str, object], actual)
        any_of = cast(list[object], actual_dict["anyOf"])
        assert set(map(repr, any_of)) == {
            repr({"$ref": f"#/components/schemas/{name}"}),
            repr({"type": "null"}),
        }
        return
    raise AssertionError(f"Unsupported expected schema target {expected!r}")


def test_python_client_operations_match_checked_in_openapi() -> None:
    repo_root = Path(__file__).resolve().parents[4]
    schema = cast(
        dict[str, object],
        json.loads((repo_root / "apps/web/openapi/grafy.json").read_text()),
    )
    paths = cast(dict[str, dict[str, object]], schema["paths"])

    base = "/v1/workspaces/{workspace_id}/projects"
    run_base = base + "/{project_id}/runs"
    sessions = base + "/{project_id}/view-sessions"
    session = sessions + "/{session_id}"
    artifacts = "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}"
    reviews = base + "/{project_id}/graphs/{graph_id}/reviews/{node_id}"
    secrets_base = (
        base + "/{project_id}/graphs/{graph_id}/nodes/{node_id}/secrets/{name}"
    )
    library_base = "/v1/workspaces/{workspace_id}/library"
    agent_base = base + "/{project_id}/graphs/{graph_id}/agents/{agent_id}"
    operations: tuple[
        tuple[str, str, tuple[str, object] | None, str, object | None], ...
    ] = (
        (
            "/v1/workspaces/{workspace_id}/nodes",
            "get",
            None,
            "200",
            "NodeRegistryResponse",
        ),
        (
            "/v1/workspaces/{workspace_id}/packs",
            "get",
            None,
            "200",
            ("array", "CatalogPackResponse"),
        ),
        (
            "/v1/workspaces/{workspace_id}/uploads",
            "post",
            ("application/json", "CreateUploadRequest"),
            "201",
            "UploadTargetResponse",
        ),
        (
            "/v1/workspaces/{workspace_id}/project-folders",
            "get",
            None,
            "200",
            "ProjectFolderListResponse",
        ),
        (
            "/v1/workspaces/{workspace_id}/project-folders",
            "post",
            ("application/json", "ProjectFolderWriteRequest"),
            "201",
            "ProjectFolderResponse",
        ),
        (
            "/v1/workspaces/{workspace_id}/project-folders/{folder_id}",
            "patch",
            ("application/json", "ProjectFolderWriteRequest"),
            "200",
            "ProjectFolderResponse",
        ),
        (
            "/v1/workspaces/{workspace_id}/project-folders/{folder_id}",
            "delete",
            None,
            "204",
            None,
        ),
        (
            base,
            "post",
            ("application/json", "CreateProjectRequest"),
            "201",
            "ProjectResponse",
        ),
        (base, "get", None, "200", "ProjectListResponse"),
        (
            base + "/copies",
            "post",
            ("application/json", "CopyExactHeadRequest"),
            "201",
            "ProjectResponse",
        ),
        (
            "/v1/workspaces/{workspace_id}/uploads/{upload_id}/complete",
            "post",
            None,
            "200",
            "ImageUploadItemResponse",
        ),
        (artifacts + "/table/schema", "get", None, "200", "TableSchemaResponse"),
        (artifacts + "/table/page", "get", None, "200", "TablePageResponse"),
        (
            artifacts + "/table/query",
            "post",
            ("application/json", "TableQueryRequest"),
            "200",
            "TablePageResponse",
        ),
        (artifacts + "/table/cell", "get", None, "200", "TableCellResponse"),
        (artifacts + "/image/info", "get", None, "200", "ImageInfoResponse"),
        (
            sessions,
            "post",
            ("application/json", "ViewSessionCreateRequest"),
            "201",
            "ViewSessionResponse",
        ),
        (session, "get", None, "200", "ViewSessionResponse"),
        (
            session,
            "patch",
            ("application/json", "ViewSessionPatchRequest"),
            "200",
            "ViewSessionResponse",
        ),
        (session, "delete", None, "204", None),
        (
            reviews + "/decisions",
            "get",
            None,
            "200",
            "ReviewDecisionsResponse",
        ),
        (
            reviews + "/proposals",
            "post",
            ("application/json", "ProposeReviewDecisionsRequest"),
            "200",
            "ProposeReviewDecisionsResponse",
        ),
        (
            reviews + "/decisions/handback",
            "post",
            ("application/json", "ReviewHandbackRequest"),
            "200",
            "ReviewHandbackResponse",
        ),
        (artifacts + "/source/info", "get", None, "200", "SourceInfoResponse"),
        (artifacts + "/geo/render", "get", None, "200", "GeoRenderResponse"),
        (
            artifacts + "/geo/query",
            "post",
            ("application/json", "GeoFeatureQueryRequest"),
            "200",
            "GeoFeatureQueryResponse",
        ),
        (
            artifacts + "/regions/inspect",
            "post",
            ("application/json", "InspectTiffRegionsRequest"),
            "200",
            "InspectTiffRegionsResponse",
        ),
        (
            artifacts + "/regions/patch",
            "post",
            ("application/json", "PatchTiffRegionsRequest"),
            "201",
            "PatchTiffRegionsResponse",
        ),
        (
            artifacts + "/regions/diff",
            "get",
            None,
            "200",
            "TiffRegionDiffResponse",
        ),
        (
            artifacts + "/geo/patch",
            "post",
            ("application/json", "PatchGeoFeaturesRequest"),
            "201",
            "GeoPatchReceipt",
        ),
        (
            library_base + "/artifacts",
            "get",
            None,
            "200",
            "LibraryListResponse",
        ),
        (
            library_base + "/artifacts/{artifact_id}",
            "delete",
            None,
            "204",
            None,
        ),
        (
            library_base + "/folders",
            "get",
            None,
            "200",
            "LibraryFolderListResponse",
        ),
        (
            library_base + "/folders",
            "post",
            ("application/json", "CreateLibraryFolderRequest"),
            "201",
            "LibraryFolderResponse",
        ),
        (
            library_base + "/folders/{folder_id}",
            "patch",
            ("application/json", "RenameLibraryFolderRequest"),
            "200",
            "LibraryFolderResponse",
        ),
        (
            library_base + "/folders/{folder_id}",
            "delete",
            None,
            "204",
            None,
        ),
        (
            library_base + "/folders/{folder_id}/parent",
            "put",
            ("application/json", "MoveLibraryFolderRequest"),
            "200",
            "LibraryFolderResponse",
        ),
        (
            library_base + "/placements",
            "put",
            ("application/json", "MoveLibraryArtifactsRequest"),
            "204",
            None,
        ),
        (base + "/{project_id}", "get", None, "200", "ProjectResponse"),
        (
            base + "/{project_id}/folder",
            "put",
            ("application/json", "AssignProjectFolderRequest"),
            "200",
            "ProjectOrganizationResponse",
        ),
        (
            base + "/{project_id}/archive",
            "put",
            None,
            "200",
            "ProjectOrganizationResponse",
        ),
        (
            base + "/{project_id}/archive",
            "delete",
            None,
            "200",
            "ProjectOrganizationResponse",
        ),
        (
            base + "/{project_id}/star",
            "put",
            None,
            "200",
            "UserProjectStateResponse",
        ),
        (
            base + "/{project_id}/star",
            "delete",
            None,
            "200",
            "UserProjectStateResponse",
        ),
        (base + "/{project_id}/head", "get", None, "200", "ProjectHeadResponse"),
        (
            base + "/{project_id}/commands",
            "post",
            ("application/json", "SubmitProjectCommandRequest"),
            "200",
            "SubmitProjectCommandResponse",
        ),
        (
            base + "/{project_id}/checkpoints",
            "get",
            None,
            "200",
            "ProjectCheckpointListResponse",
        ),
        (
            base + "/{project_id}/checkpoints",
            "post",
            ("application/json", "CheckpointProjectRequest"),
            "200",
            "CheckpointProjectResponse",
        ),
        (
            base + "/{project_id}/checkpoints/{revision}",
            "get",
            None,
            "200",
            "ProjectCheckpointResponse",
        ),
        (
            base + "/{project_id}/checkpoints/{revision}/restore",
            "post",
            ("application/json", "CheckpointProjectRequest"),
            "200",
            "CheckpointProjectResponse",
        ),
        (
            base + "/{project_id}/node-secrets",
            "get",
            None,
            "200",
            "ProjectNodeSecretsResponse",
        ),
        (
            secrets_base + "/shared-binding",
            "put",
            ("application/json", "SharedCredentialBindingRequest"),
            "200",
            "NodeSecretStatusResponse",
        ),
        (
            secrets_base + "/verify",
            "post",
            ("application/json", ("nullable", "VerifyNodeSecretRequest")),
            "200",
            "CredentialVerificationResponse",
        ),
        (
            run_base,
            "post",
            ("application/json", "StartRunRequest"),
            "201",
            "RunResponse",
        ),
        (run_base + "/{run_id}", "get", None, "200", "RunResponse"),
        (run_base + "/{run_id}/cancel", "post", None, "200", "RunResponse"),
        (run_base, "get", None, "200", "RunListResponse"),
        (
            base + "/{project_id}/graphs/{graph_id}/instances",
            "get",
            None,
            "200",
            "InstanceStateListResponse",
        ),
        (
            base + "/{project_id}/instance-result",
            "get",
            None,
            "200",
            "InstanceResultResponse",
        ),
        (
            base + "/{project_id}/instance-history",
            "get",
            None,
            "200",
            "InstanceHistoryResponse",
        ),
        (
            agent_base + "/conversations",
            "post",
            ("application/json", "StartAgentConversationRequest"),
            "201",
            "AgentConversationResponse",
        ),
        (
            agent_base + "/conversations",
            "get",
            None,
            "200",
            "AgentConversationListResponse",
        ),
        (
            agent_base + "/conversations/{conversation_id}",
            "get",
            None,
            "200",
            "AgentConversationResponse",
        ),
        (
            agent_base + "/conversations/{conversation_id}/turns",
            "post",
            ("application/json", "SendAgentTurnRequest"),
            "201",
            "AgentTurnResponse",
        ),
        (
            agent_base + "/conversations/{conversation_id}/active-turn",
            "get",
            None,
            "200",
            ("nullable", "ActiveAgentTurnResponse"),
        ),
        (
            agent_base + "/conversations/{conversation_id}/events",
            "get",
            None,
            "200",
            "AgentConversationEventListResponse",
        ),
        (
            agent_base + "/conversations/{conversation_id}/cancel",
            "post",
            ("application/json", ("nullable", "CancelAgentTurnRequest")),
            "200",
            "AgentTurnResponse",
        ),
        (
            agent_base + "/model",
            "get",
            None,
            "200",
            "AgentModelResponse",
        ),
    )
    for path, method, request_contract, status, response_model in operations:
        operation = cast(dict[str, object], paths[path][method])
        security = cast(list[dict[str, object]], operation["security"])
        assert {"HTTPBearer": []} in security
        if response_model is None:
            responses = cast(dict[str, object], operation["responses"])
            assert status in responses
        else:
            _assert_schema_target(
                _operation_json_schema_ref(operation, status=status),
                response_model,
            )
        if request_contract is not None:
            media_type, request_model = request_contract
            _assert_schema_target(
                _operation_request_schema_ref(
                    operation,
                    media_type=media_type,
                ),
                request_model,
            )

    components = cast(dict[str, object], schema["components"])
    models = cast(dict[str, dict[str, object]], components["schemas"])
    request_models: tuple[
        tuple[str, dict[str, tuple[object, ...]], frozenset[str]],
        ...,
    ] = (
        (
            "CreateUploadRequest",
            {
                "filename": ("string", None),
                "byte_size": ("integer",),
                "content_type": ("union", ("null",), ("string", None)),
            },
            frozenset({"filename", "byte_size"}),
        ),
        (
            "StartRunRequest",
            {"graph_id": ("string", None), "targets": ("array", ("object",))},
            frozenset({"graph_id"}),
        ),
        # ``text`` is required but nullable: an explicit null clears the region
        # text, so the SDK must never drop the key from the payload.
        (
            "SetRegionTextOp",
            {
                "op": ("string", None),
                "index": ("integer",),
                "text": ("union", ("null",), ("string", None)),
            },
            frozenset({"op", "index", "text"}),
        ),
    )
    for model_name, expected_properties, expected_required in request_models:
        request_schema = models[model_name]
        request_properties = cast(
            dict[str, dict[str, object]],
            request_schema["properties"],
        )
        assert set(request_properties) == set(expected_properties), model_name
        assert set(cast(list[str], request_schema.get("required", []))) == set(
            expected_required
        ), model_name
        for field_name, expected_shape in expected_properties.items():
            assert _wire_shape(request_properties[field_name], schema) == (
                expected_shape
            ), f"{model_name}.{field_name}"

    wire_models: tuple[
        tuple[type[BaseModel], str, frozenset[str]],
        ...,
    ] = (
        (NodeCatalog, "NodeRegistryResponse", frozenset()),
        (CatalogNode, "NodeSpecResponse", frozenset()),
        (CatalogPack, "CatalogPackResponse", frozenset()),
        (CatalogPort, "PortResponse", frozenset()),
        (CatalogConversion, "ArtifactConversionSpecResponse", frozenset()),
        (CatalogConversionKey, "ArtifactConversionKeyResponse", frozenset()),
        (Project, "ProjectResponse", frozenset()),
        (ProjectHead, "ProjectHeadResponse", frozenset({"document"})),
        (CommandReceipt, "ProjectCommandReceiptResponse", frozenset()),
        (UploadItem, "ImageUploadItemResponse", frozenset()),
        (Run, "RunResponse", frozenset()),
        (RunStarter, "RunStarterResponse", frozenset()),
        (InstanceKey, "InstanceKeyResponse", frozenset()),
        (InstanceState, "InstanceStateResponse", frozenset()),
        (InstanceResult, "InstanceResultResponse", frozenset({"outputs"})),
        (
            InstanceHistoryEntry,
            "InstanceHistoryEntryResponse",
            frozenset({"outputs"}),
        ),
        (InstanceHistory, "InstanceHistoryResponse", frozenset()),
        (Workspace, "WorkspaceResponse", frozenset()),
        (ProjectSummary, "ProjectSummaryResponse", frozenset()),
        # One client model reads both target kinds; the storage kind only makes
        # `headers` required, which the client defaults to empty.
        (UploadTarget, "ApiUploadTargetResponse", frozenset()),
        (TableColumn, "TableColumnResponse", frozenset()),
        (TableSchema, "TableSchemaResponse", frozenset()),
        (TableCell, "TableCellPreviewResponse", frozenset()),
        (TablePage, "TablePageResponse", frozenset({"rows"})),
        (GeoRender, "GeoRenderResponse", frozenset({"initial_bounds", "layers"})),
        (GeoFeatureMatch, "GeoFeatureQueryResponse", frozenset({"bounds"})),
        (ProjectFolder, "ProjectFolderResponse", frozenset()),
        (ProjectOrganization, "ProjectOrganizationResponse", frozenset()),
        (UserProjectState, "UserProjectStateResponse", frozenset()),
        (ProjectCheckpointSummary, "ProjectCheckpointSummaryResponse", frozenset()),
        (ProjectCheckpoint, "ProjectCheckpointResponse", frozenset({"document"})),
        (NodeSecretDetail, "NodeSecretStatusResponse", frozenset()),
        (NodeSecretResolution, "NodeSecretResolutionResponse", frozenset()),
        (ProjectNodeSecrets, "ProjectNodeSecretsResponse", frozenset()),
        (CredentialVerification, "CredentialVerificationResponse", frozenset()),
        (LibraryFolder, "LibraryFolderResponse", frozenset()),
        (TableCellValue, "TableCellResponse", frozenset()),
        (ImageInfo, "ImageInfoResponse", frozenset({"bounds_wgs84"})),
        (ViewSession, "ViewSessionResponse", frozenset()),
        (ReviewDecisionRecord, "ReviewDecisionRecord", frozenset()),
        (ReviewEvidenceHashes, "ReviewEvidenceHashes", frozenset()),
        (ReviewDecisionsResponse, "ReviewDecisionsResponse", frozenset()),
        (ReviewProposalItem, "ReviewProposalItem", frozenset()),
        (
            ProposeReviewDecisionsResponse,
            "ProposeReviewDecisionsResponse",
            frozenset(),
        ),
        (ReviewHandbackResponse, "ReviewHandbackResponse", frozenset()),
        (SourceInfo, "SourceInfoResponse", frozenset({"bounds_wgs84"})),
        (AgentConversation, "AgentConversationResponse", frozenset()),
        (AgentConversationEvent, "AgentConversationEventResponse", frozenset()),
        (AgentConversationEvents, "AgentConversationEventListResponse", frozenset()),
        (AgentTurn, "AgentTurnResponse", frozenset()),
        (ActiveAgentTurn, "ActiveAgentTurnResponse", frozenset()),
        (AgentModel, "AgentModelResponse", frozenset()),
    )
    for client_model, openapi_name, opaque_fields in wire_models:
        client_schema = cast(
            dict[str, object],
            client_model.model_json_schema(),
        )
        openapi_schema = models[openapi_name]
        client_properties = cast(
            dict[str, dict[str, object]],
            client_schema["properties"],
        )
        openapi_properties = cast(
            dict[str, dict[str, object]],
            openapi_schema["properties"],
        )
        assert set(client_properties) == set(openapi_properties), openapi_name
        assert set(cast(list[str], client_schema.get("required", []))) == set(
            cast(list[str], openapi_schema.get("required", []))
        ), openapi_name
        for field_name in client_properties.keys() - opaque_fields:
            assert _wire_shape(
                client_properties[field_name],
                client_schema,
            ) == _wire_shape(
                openapi_properties[field_name],
                schema,
            ), f"{openapi_name}.{field_name}"


def test_client_decodes_the_catalogs_ocr_feature_contracts() -> None:
    from grafy_api.bootstrap.families import build_application_registry
    from grafy_api.features.catalog.packs import CatalogPolicy
    from grafy_api.features.catalog.schemas import NodeRegistryResponse
    from grafy_api.features.catalog.snapshot import CatalogSnapshot
    from grafy_shared.config.catalog import CatalogOverrides

    registry = build_application_registry()
    snapshot = CatalogSnapshot.from_registry(registry)
    policy = CatalogPolicy(registry, CatalogOverrides())
    response = NodeRegistryResponse.from_snapshot(
        snapshot, policy, frozenset(policy.default_workspace_pack_slugs)
    )
    catalog = NodeCatalog.model_validate_json(response.model_dump_json())
    nodes = {node.operator_id: node for node in catalog.nodes}
    ocr = nodes["ocr.read_document"]
    assert ocr.role == "operator"
    assert ocr.pack_slugs == ("document_ocr",)
    assert catalog.packs[1].slug == "document_ocr"
    assert catalog.packs[1].provider_count == 3
    engine = next(port for port in ocr.inputs if port.name == "engine")
    (contract,) = engine.service_contracts
    assert (contract.id, contract.version) == ("ocr.document", 1)

    regions = next(port for port in ocr.outputs if port.name == "regions")
    requirement = regions.requires_service_feature
    assert requirement is not None
    assert (requirement.input_port, requirement.feature) == ("engine", "regions")

    reducto = nodes["reducto.ocr.provider"]
    assert reducto.role == "provider"
    (output,) = reducto.outputs
    assert output.name == "engine"
    (declaration,) = output.service_features
    assert declaration.contract == contract
    assert declaration.features == ("blocks",)


def test_source_view_header_model_matches_the_api_model() -> None:
    """The description rides in a header, so no OpenAPI component pins it."""
    from grafy_api.features.artifacts.source.contracts import (
        SourcePlacementResponse,
        SourceRegionResponse,
        SourceViewResponse,
    )
    from grafy_client import SourcePlacement, SourceRegion, SourceViewMeta

    for client_model, api_model in (
        (SourceViewMeta, SourceViewResponse),
        (SourceRegion, SourceRegionResponse),
        (SourcePlacement, SourcePlacementResponse),
    ):
        client_schema = client_model.model_json_schema()
        api_schema = api_model.model_json_schema()
        assert set(client_schema["properties"]) == set(api_schema["properties"])
        assert set(client_schema.get("required", [])) == set(
            api_schema.get("required", [])
        )


def test_render_routes_answer_a_png_the_bearer_may_look_at() -> None:
    """Headless renders ride three GET routes; their description rides in a header."""
    repo_root = Path(__file__).resolve().parents[4]
    schema = cast(
        dict[str, object],
        json.loads((repo_root / "apps/web/openapi/grafy.json").read_text()),
    )
    paths = cast(dict[str, dict[str, object]], schema["paths"])
    graph_base = "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}"
    for path in (
        graph_base + "/render",
        graph_base + "/views/{view_id}/render",
        graph_base + "/views/{view_id}/panes/{pane_id}/render",
    ):
        assert path in paths, path
        operation = cast(dict[str, object], paths[path]["get"])
        security = cast(list[dict[str, object]], operation["security"])
        assert {"HTTPBearer": []} in security
        responses = cast(dict[str, object], operation["responses"])
        response = cast(dict[str, object], responses["200"])
        content = cast(dict[str, object], response["content"])
        assert "image/png" in content, path


def test_render_header_models_match_the_api_models() -> None:
    """Like the source view, the render description has no OpenAPI component.

    The API-side models arrive with the render routes of the same issue, so they
    are imported by name: before they land this test fails, after they land it
    pins the two schemas together.
    """
    from importlib import import_module

    renders_models = import_module("grafy_api.features.renders.models")
    client_models: tuple[type[BaseModel], ...] = (
        CanvasRenderMeta,
        ViewRenderMeta,
        PaneRenderMeta,
        RenderedPaneSummary,
        RenderRect,
        WorldBounds,
    )
    api_model_names: tuple[str, ...] = (
        "CanvasRenderMeta",
        "ViewRenderMeta",
        "PaneRenderMeta",
        "RenderedPaneSummary",
        "RenderRect",
        "WorldBoundsResponse",
    )
    for client_model, api_model_name in zip(
        client_models, api_model_names, strict=True
    ):
        api_model = getattr(renders_models, api_model_name)
        client_schema = client_model.model_json_schema()
        api_schema = api_model.model_json_schema()
        assert set(client_schema["properties"]) == set(api_schema["properties"])
        assert set(client_schema.get("required", [])) == set(
            api_schema.get("required", [])
        )
