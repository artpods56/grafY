from fastapi import APIRouter, HTTPException

from grafy_api.features.artifacts.dependencies import (
    ArtifactLineageDependency,
)
from grafy_api.features.artifacts.http import ViewArtifacts
from grafy_api.features.artifacts.lineage.contracts import (
    RelatedLineageArtifactResponse,
    RelatedLineageRequest,
    RelatedLineageResponse,
    ResolvedLineageTargetResponse,
    ResolveLineageRequest,
    ResolveLineageResponse,
)
from grafy_api.features.artifacts.schemas import WorkbenchErrorResponse
from grafy_api.shared.failures import (
    ArtifactContentUnavailableError,
)

router = APIRouter()


@router.post(
    "/artifacts/lineage/resolve",
    response_model=ResolveLineageResponse,
    responses={
        404: {
            "model": WorkbenchErrorResponse,
            "description": "Source artifact not found",
        },
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
    },
)
async def resolve_artifact_lineage(
    body: ResolveLineageRequest,
    service: ArtifactLineageDependency,
    access: ViewArtifacts,
) -> ResolveLineageResponse:
    """Propagate selected items onto target artifacts across the graph (ADR 0031)."""
    try:
        resolved = await service.resolve(
            access.workspace_id,
            source_artifact_id=body.source_artifact_id,
            items=[locator.as_item_locator() for locator in body.items],
            target_artifact_ids=body.target_artifact_ids,
            graph_artifact_ids=body.graph_artifact_ids,
            max_hops=body.max_hops,
        )
    except ArtifactContentUnavailableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    if resolved is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    return ResolveLineageResponse(
        source_artifact_id=body.source_artifact_id,
        targets={
            str(target_id): ResolvedLineageTargetResponse.from_target(target)
            for target_id, target in resolved.items()
        },
    )


@router.post(
    "/artifacts/lineage/related",
    response_model=RelatedLineageResponse,
    responses={
        404: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact not found",
        },
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
    },
)
async def get_related_artifact_lineage(
    body: RelatedLineageRequest,
    service: ArtifactLineageDependency,
    access: ViewArtifacts,
) -> RelatedLineageResponse:
    """Rank candidate artifacts by how they relate to the active artifact."""
    try:
        related = await service.related(
            access.workspace_id,
            artifact_id=body.artifact_id,
            candidate_artifact_ids=body.candidate_artifact_ids,
            max_hops=body.max_hops,
        )
    except ArtifactContentUnavailableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    if related is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    return RelatedLineageResponse(
        artifact_id=body.artifact_id,
        related=[RelatedLineageArtifactResponse.from_entry(entry) for entry in related],
    )
