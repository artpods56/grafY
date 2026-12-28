"""Artifact lineage routes: multi-hop resolve, related ranking, tenancy (ADR 0031).

The pipeline under test is the production shape: a historical register and
an OCR table flow through ``match_places`` and ``apply_decisions`` into a
feature collection that a map document composes through a map layer. Clicking
one matched row must reach the exact map feature downstream and the exact
register row and OCR region upstream, and nothing may leak across Workspaces.
"""

import asyncio
import json
from collections.abc import Iterator
from dataclasses import dataclass
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from typing import cast
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from grafy_api.features.artifacts.dependencies import artifact_lineage_service
from grafy_api.features.artifacts.lineage.service import ArtifactLineageService
from grafy_api.features.artifacts.router import router as artifacts_router
from grafy_api.shared.auth_dependencies import (
    browser_actor,
    identity_service,
    workspace_actor,
)
from grafy_client import wire
from grafy_core.artifacts import ArtifactObject, JsonObject
from grafy_core.artifacts.lineage import (
    ExplicitLineageMapping,
    IdentityLineageMapping,
    LineageSource,
    RecordLineageDescriptor,
    RecordLineageDocument,
)
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_core.ports.storage import SaveFileCommand
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_storage import LocalFileObjectStore
from grafy_testkit.api.sdk import TestSDK

WORKSPACE_ID = UUID("00000000-0000-0000-0000-0000000000e1")
OTHER_WORKSPACE_ID = UUID("00000000-0000-0000-0000-0000000000e2")
TEST_USER_ID = UUID(int=1)

REGISTER_ID = UUID("00000000-0000-4000-8000-0000000000f1")
OCR_ID = UUID("00000000-0000-4000-8000-0000000000f2")
MATCHED_ID = UUID("00000000-0000-4000-8000-0000000000f3")
RESOLVED_ID = UUID("00000000-0000-4000-8000-0000000000f4")
FEATURES_ID = UUID("00000000-0000-4000-8000-0000000000f5")
LAYER_ID = UUID("00000000-0000-4000-8000-0000000000f6")
DOCUMENT_ID = UUID("00000000-0000-4000-8000-0000000000f7")
LEGACY_ID = UUID("00000000-0000-4000-8000-0000000000f8")
ISLAND_ID = UUID("00000000-0000-4000-8000-0000000000f9")
FOREIGN_ID = UUID("00000000-0000-4000-8000-0000000000fa")
LINKS_ID = UUID("00000000-0000-4000-8000-0000000000fb")
FOREIGN_LINKS_ID = UUID("00000000-0000-4000-8000-0000000000fc")


class _AllowAllIdentityService:
    async def authorize(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        capability: WorkspaceCapability,
    ) -> WorkspaceAccess:
        del capability
        return WorkspaceAccess(
            actor=actor,
            workspace_id=workspace_id,
            membership=WorkspaceMembership(
                workspace_id=workspace_id,
                user_id=actor.user_id,
                role=WorkspaceRole.OWNER,
            ),
        )


@dataclass(frozen=True, slots=True)
class _SeededLineage:
    register: ArtifactObject
    ocr: ArtifactObject
    matched: ArtifactObject
    resolved: ArtifactObject
    features: ArtifactObject
    layer: ArtifactObject
    document: ArtifactObject
    legacy: ArtifactObject
    island: ArtifactObject
    foreign: ArtifactObject


def _vector_style() -> JsonObject:
    return cast(
        JsonObject,
        {
            "kind": "vector",
            "fill": {"enabled": True, "color": "#2563eb", "opacity": 0.4},
            "line": {
                "enabled": True,
                "color": "#2563eb",
                "opacity": 1.0,
                "width": 2.0,
            },
            "outline": {
                "enabled": True,
                "color": "#111827",
                "opacity": 0.8,
                "width": 1.0,
            },
            "point": {
                "enabled": True,
                "color": "#dc2636",
                "opacity": 0.9,
                "radius": 7.0,
                "stroke_color": "#ffffff",
                "stroke_width": 1.5,
            },
            "label": {
                "property": "name",
                "color": "#111827",
                "size": 12.0,
                "halo_color": "#ffffff",
                "halo_width": 1.0,
            },
        },
    )


def _provenance_entry(artifact_id: UUID, artifact_type: str) -> JsonObject:
    return cast(
        JsonObject,
        {
            "artifact_id": str(artifact_id),
            "artifact_type": artifact_type,
            "schema_version": 1,
        },
    )


def _artifact(
    workspace_id: UUID,
    artifact_id: UUID,
    artifact_type: str,
    *,
    metadata: JsonObject | None = None,
    inline_payload: JsonObject | None = None,
) -> ArtifactObject:
    content = json.dumps(
        inline_payload if inline_payload is not None else {},
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return ArtifactObject(
        workspace_id=workspace_id,
        artifact_type=artifact_type,
        schema_version=1,
        content_type="application/json",
        storage_backend="inline" if inline_payload is not None else "local",
        bucket=None if inline_payload is not None else "test",
        object_key=None if inline_payload is not None else f"objects/{artifact_id}",
        inline_payload=inline_payload,
        byte_size=len(content),
        sha256=sha256(content).hexdigest(),
        metadata=metadata if metadata is not None else {},
        id=artifact_id,
    )


async def _record_lineage_metadata(
    storage: LocalFileObjectStore,
    workspace_id: UUID,
    document: RecordLineageDocument,
) -> JsonObject:
    """Store one sidecar and return its metadata descriptor."""

    content = json.dumps(
        document.model_dump(mode="json"),
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    digest = sha256(content).hexdigest()
    object_key = f"workspaces/{workspace_id}/artifacts/lineage/{digest}.json"
    await storage.save(
        SaveFileCommand(
            bucket="test",
            path=object_key,
            stream=BytesIO(content),
            content_type="application/json",
            metadata={"artifact_kind": "record_lineage", "sha256": digest},
            allow_overwrite=True,
        )
    )
    descriptor = RecordLineageDescriptor(
        bucket="test",
        object_key=object_key,
        byte_size=len(content),
        sha256=digest,
        output_kind=document.output_kind,
        source_artifact_ids=[str(source.artifact_id) for source in document.sources],
    )
    return cast(JsonObject, descriptor.model_dump(mode="json"))


def _matches_document() -> RecordLineageDocument:
    """One row per register/OCR pair; register row 2 matched two OCR regions."""

    return RecordLineageDocument(
        output_kind="row",
        sources=[
            LineageSource(
                input_port="register",
                artifact_id=REGISTER_ID,
                artifact_type="table.data",
                schema_version=1,
                item_kind="row",
            ),
            LineageSource(
                input_port="places",
                artifact_id=OCR_ID,
                artifact_type="table.data",
                schema_version=1,
                item_kind="region",
            ),
        ],
        mappings=[
            ExplicitLineageMapping(
                source_index=0,
                pairs=[(0, 0), (1, 1), (2, 2), (3, 2)],
                role="reference",
            ),
            ExplicitLineageMapping(
                source_index=1,
                pairs=[(0, 1), (1, 3), (2, 1), (3, 4)],
                role="candidate",
            ),
        ],
    )


def _resolved_document() -> RecordLineageDocument:
    """Accepted matches keep their order as a 1:1 slice."""

    return RecordLineageDocument(
        output_kind="row",
        sources=[
            LineageSource(
                input_port="matches",
                artifact_id=MATCHED_ID,
                artifact_type="table.matches",
                schema_version=1,
                item_kind="row",
            ),
        ],
        mappings=[IdentityLineageMapping(source_index=0, count=3)],
    )


def _features_document() -> RecordLineageDocument:
    """One feature per accepted match."""

    return RecordLineageDocument(
        output_kind="feature",
        sources=[
            LineageSource(
                input_port="decisions",
                artifact_id=RESOLVED_ID,
                artifact_type="table.resolved",
                schema_version=1,
                item_kind="row",
            ),
        ],
        mappings=[IdentityLineageMapping(source_index=0, count=3)],
    )


async def _seed(
    unit_of_work: InMemoryUnitOfWork,
    storage: LocalFileObjectStore,
) -> _SeededLineage:
    matched_lineage = await _record_lineage_metadata(
        storage, WORKSPACE_ID, _matches_document()
    )
    resolved_lineage = await _record_lineage_metadata(
        storage, WORKSPACE_ID, _resolved_document()
    )
    features_lineage = await _record_lineage_metadata(
        storage, WORKSPACE_ID, _features_document()
    )
    register = _artifact(WORKSPACE_ID, REGISTER_ID, "table.data")
    ocr = _artifact(WORKSPACE_ID, OCR_ID, "table.data")
    matched = _artifact(
        WORKSPACE_ID,
        MATCHED_ID,
        "table.matches",
        metadata=cast(
            JsonObject,
            {
                "provenance": {
                    "register": [_provenance_entry(REGISTER_ID, "table.data")],
                    "places": [_provenance_entry(OCR_ID, "table.data")],
                },
                "record_lineage": matched_lineage,
            },
        ),
    )
    resolved = _artifact(
        WORKSPACE_ID,
        RESOLVED_ID,
        "table.resolved",
        metadata=cast(
            JsonObject,
            {
                "provenance": {
                    "matches": [_provenance_entry(MATCHED_ID, "table.matches")],
                },
                "record_lineage": resolved_lineage,
            },
        ),
    )
    features = _artifact(
        WORKSPACE_ID,
        FEATURES_ID,
        "geo.feature_collection",
        metadata=cast(
            JsonObject,
            {
                "provenance": {
                    "decisions": [_provenance_entry(RESOLVED_ID, "table.resolved")],
                },
                "record_lineage": features_lineage,
            },
        ),
    )
    layer_payload = cast(
        JsonObject,
        {
            "title": "Matched places",
            "visible": True,
            "opacity": 1.0,
            "min_zoom": 0,
            "max_zoom": 22,
            "source": {
                "kind": "feature_collection",
                "artifact": {
                    "artifact_id": str(FEATURES_ID),
                    "artifact_type": "geo.feature_collection",
                    "schema_version": 1,
                },
            },
            "style": _vector_style(),
        },
    )
    layer = _artifact(
        WORKSPACE_ID,
        LAYER_ID,
        "geo.map_layer",
        inline_payload=layer_payload,
    )
    document_payload = cast(
        JsonObject,
        {
            "layers": [
                {
                    "artifact_id": str(LAYER_ID),
                    "artifact_type": "geo.map_layer",
                    "schema_version": 1,
                }
            ],
            "basemap": "openstreetmap",
            "initial_bounds": None,
        },
    )
    document = _artifact(
        WORKSPACE_ID,
        DOCUMENT_ID,
        "geo.map_document",
        inline_payload=document_payload,
    )
    legacy = _artifact(
        WORKSPACE_ID,
        LEGACY_ID,
        "table.export",
        metadata=cast(
            JsonObject,
            {
                "provenance": {
                    "register": [_provenance_entry(REGISTER_ID, "table.data")],
                },
            },
        ),
    )
    island = _artifact(WORKSPACE_ID, ISLAND_ID, "table.data")
    foreign = _artifact(OTHER_WORKSPACE_ID, FOREIGN_ID, "table.data")
    links = RecordLineageDocument(
        relation=True,
        output_kind="row",
        sources=[
            LineageSource(
                input_port=port,
                artifact_id=artifact_id,
                artifact_type="table.data",
                schema_version=1,
                item_kind="row",
            )
            for port, artifact_id in (("left", REGISTER_ID), ("right", ISLAND_ID))
        ],
        mappings=[
            ExplicitLineageMapping(source_index=0, pairs=[(0, 2), (1, 2)], role="left"),
            ExplicitLineageMapping(
                source_index=1, pairs=[(0, 3), (1, 5)], role="right"
            ),
        ],
    )
    for workspace_id, links_id in (
        (WORKSPACE_ID, LINKS_ID),
        (OTHER_WORKSPACE_ID, FOREIGN_LINKS_ID),
    ):
        descriptor = await _record_lineage_metadata(storage, workspace_id, links)
        link_table = _artifact(
            workspace_id,
            links_id,
            "table.data",
            metadata={"record_lineage": descriptor},
        )
        async with unit_of_work as uow:
            await uow.artifacts.add(link_table)
            await uow.commit()
    seeded = _SeededLineage(
        register=register,
        ocr=ocr,
        matched=matched,
        resolved=resolved,
        features=features,
        layer=layer,
        document=document,
        legacy=legacy,
        island=island,
        foreign=foreign,
    )
    for artifact in (
        register,
        ocr,
        matched,
        resolved,
        features,
        layer,
        document,
        legacy,
        island,
        foreign,
    ):
        async with unit_of_work as uow:
            await uow.artifacts.add(artifact)
            await uow.commit()
    return seeded


@pytest.fixture
def lineage_client(
    tmp_path: Path,
) -> Iterator[tuple[TestSDK, _SeededLineage]]:
    unit_of_work = InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path / "objects")
    seeded = asyncio.run(_seed(unit_of_work, storage))
    lineage = ArtifactLineageService(unit_of_work, storage)
    application = FastAPI()
    application.dependency_overrides[artifact_lineage_service] = lambda: lineage
    application.dependency_overrides[identity_service] = (
        lambda: _AllowAllIdentityService()
    )
    application.dependency_overrides[browser_actor] = lambda: ActorContext(
        user_id=TEST_USER_ID,
        credential_reference="test-session",
    )
    application.dependency_overrides[workspace_actor] = lambda: ActorContext(
        user_id=TEST_USER_ID,
        credential_reference="test-session",
    )
    application.include_router(artifacts_router, prefix="/v1")
    with TestClient(application) as client:
        yield TestSDK(client), seeded


def _resolve_url(workspace_id: UUID = WORKSPACE_ID) -> str:
    return f"/v1/workspaces/{workspace_id}/artifacts/lineage/resolve"


def _related_url(workspace_id: UUID = WORKSPACE_ID) -> str:
    return f"/v1/workspaces/{workspace_id}/artifacts/lineage/related"


@pytest.mark.parametrize(
    ("graph_ids", "expected"),
    [([LINKS_ID], [3, 5]), ([], []), ([FOREIGN_LINKS_ID], [])],
)
def test_link_navigation_requires_a_relation_in_the_workspace_and_graph(
    lineage_client: tuple[TestSDK, _SeededLineage],
    graph_ids: list[UUID],
    expected: list[int],
) -> None:
    api, seeded = lineage_client
    request = wire.ResolveLineageRequest(
        source_artifact_id=seeded.register.id,
        items=[wire.LineageItemLocatorModel(kind="row", index=2)],
        target_artifact_ids=[seeded.island.id],
        graph_artifact_ids=graph_ids,
    )

    response = api.artifacts.resolve_artifact_lineage(
        workspace_id=WORKSPACE_ID, body=request
    )

    target = response.data.targets[str(seeded.island.id)]
    assert target.relationship == ("linked" if expected else "unrelated")
    assert [item.index for item in target.matches] == expected


def test_split_suggestions_distinguish_explicit_links_from_provenance(
    lineage_client: tuple[TestSDK, _SeededLineage],
) -> None:
    api, seeded = lineage_client
    request = wire.RelatedLineageRequest(
        artifact_id=seeded.island.id,
        candidate_artifact_ids=[LINKS_ID, seeded.register.id],
    )

    response = api.artifacts.get_related_artifact_lineage(
        workspace_id=WORKSPACE_ID, body=request
    )

    related = {item.artifact_id: item for item in response.data.related}
    assert related[LINKS_ID].relationship == "downstream"
    assert related[seeded.register.id].relationship == "linked"
    assert related[seeded.register.id].has_record_lineage


def test_row_click_resolves_map_feature_and_upstream_sources(
    lineage_client: tuple[TestSDK, _SeededLineage],
) -> None:
    api, seeded = lineage_client
    response = api.artifacts.resolve_artifact_lineage(
        workspace_id=WORKSPACE_ID,
        body=wire.ResolveLineageRequest.model_validate(
            {
                "source_artifact_id": str(seeded.matched.id),
                "items": [{"kind": "row", "index": 2}],
                "target_artifact_ids": [
                    str(seeded.document.id),
                    str(seeded.register.id),
                    str(seeded.ocr.id),
                    str(seeded.matched.id),
                ],
                "graph_artifact_ids": [
                    str(seeded.resolved.id),
                    str(seeded.features.id),
                    str(seeded.layer.id),
                ],
            }
        ),
    )
    assert response.status_code == 200
    body = response.data
    assert body.source_artifact_id == seeded.matched.id
    targets = body.targets
    target_payloads = response.response.json()["targets"]

    map_target = targets[str(seeded.document.id)]
    assert map_target.artifact_type == "geo.map_document"
    assert map_target.status == "resolved"
    assert map_target.relationship == "downstream"
    assert map_target.hops == 2
    assert target_payloads[str(seeded.document.id)]["matches"] == [
        {
            "artifact_id": str(seeded.features.id),
            "layer_id": str(seeded.layer.id),
            "kind": "feature",
            "index": 2,
            "id": None,
            "roles": [],
        }
    ]

    register_target = targets[str(seeded.register.id)]
    assert register_target.status == "resolved"
    assert register_target.relationship == "upstream"
    assert register_target.hops == 1
    assert target_payloads[str(seeded.register.id)]["matches"] == [
        {
            "artifact_id": str(seeded.register.id),
            "layer_id": None,
            "kind": "row",
            "index": 2,
            "id": None,
            "roles": ["reference"],
        }
    ]

    ocr_target = targets[str(seeded.ocr.id)]
    assert ocr_target.status == "resolved"
    assert ocr_target.relationship == "upstream"
    assert ocr_target.hops == 1
    assert target_payloads[str(seeded.ocr.id)]["matches"] == [
        {
            "artifact_id": str(seeded.ocr.id),
            "layer_id": None,
            "kind": "region",
            "index": 1,
            "id": None,
            "roles": ["candidate"],
        }
    ]

    self_target = targets[str(seeded.matched.id)]
    assert self_target.status == "resolved"
    assert self_target.relationship == "self"
    assert self_target.hops == 0
    assert self_target.matches[0].index == 2


def test_feature_click_resolves_back_to_every_source_row(
    lineage_client: tuple[TestSDK, _SeededLineage],
) -> None:
    api, seeded = lineage_client
    response = api.artifacts.resolve_artifact_lineage(
        workspace_id=WORKSPACE_ID,
        body=wire.ResolveLineageRequest.model_validate(
            {
                "source_artifact_id": str(seeded.features.id),
                "items": [{"kind": "feature", "index": 2}],
                "target_artifact_ids": [
                    str(seeded.resolved.id),
                    str(seeded.matched.id),
                    str(seeded.register.id),
                    str(seeded.ocr.id),
                ],
                "graph_artifact_ids": [],
            }
        ),
    )
    assert response.status_code == 200
    targets = response.data.targets
    target_payloads = response.response.json()["targets"]

    resolved_target = targets[str(seeded.resolved.id)]
    assert resolved_target.status == "resolved"
    assert resolved_target.relationship == "upstream"
    assert resolved_target.hops == 1
    assert target_payloads[str(seeded.resolved.id)]["matches"] == [
        {
            "artifact_id": str(seeded.resolved.id),
            "layer_id": None,
            "kind": "row",
            "index": 2,
            "id": None,
            "roles": [],
        }
    ]

    matched_target = targets[str(seeded.matched.id)]
    assert matched_target.status == "resolved"
    assert matched_target.relationship == "upstream"
    assert matched_target.hops == 2
    assert matched_target.matches[0].kind == "row"
    assert matched_target.matches[0].index == 2

    register_target = targets[str(seeded.register.id)]
    assert register_target.status == "resolved"
    assert register_target.relationship == "upstream"
    assert register_target.hops == 3
    assert target_payloads[str(seeded.register.id)]["matches"] == [
        {
            "artifact_id": str(seeded.register.id),
            "layer_id": None,
            "kind": "row",
            "index": 2,
            "id": None,
            "roles": ["reference"],
        }
    ]

    ocr_target = targets[str(seeded.ocr.id)]
    assert ocr_target.status == "resolved"
    assert ocr_target.relationship == "upstream"
    assert ocr_target.hops == 3
    assert target_payloads[str(seeded.ocr.id)]["matches"] == [
        {
            "artifact_id": str(seeded.ocr.id),
            "layer_id": None,
            "kind": "region",
            "index": 1,
            "id": None,
            "roles": ["candidate"],
        }
    ]


def test_related_ranks_pipeline_artifacts_and_excludes_unrelated(
    lineage_client: tuple[TestSDK, _SeededLineage],
) -> None:
    api, seeded = lineage_client
    response = api.artifacts.get_related_artifact_lineage(
        workspace_id=WORKSPACE_ID,
        body=wire.RelatedLineageRequest.model_validate(
            {
                "artifact_id": str(seeded.matched.id),
                "candidate_artifact_ids": [
                    str(seeded.register.id),
                    str(seeded.ocr.id),
                    str(seeded.resolved.id),
                    str(seeded.features.id),
                    str(seeded.document.id),
                    str(seeded.island.id),
                ],
            }
        ),
    )
    assert response.status_code == 200
    body = response.data
    assert body.artifact_id == seeded.matched.id
    related = {
        entry["artifact_id"]: entry for entry in response.response.json()["related"]
    }
    assert len(related) == len(body.related)
    assert str(seeded.island.id) not in related

    assert related[str(seeded.register.id)] == {
        "artifact_id": str(seeded.register.id),
        "artifact_type": "table.data",
        "relationship": "upstream",
        "hops": 1,
        "has_record_lineage": True,
        "roles": ["reference"],
        "via_input_ports": ["register"],
    }
    assert related[str(seeded.ocr.id)] == {
        "artifact_id": str(seeded.ocr.id),
        "artifact_type": "table.data",
        "relationship": "upstream",
        "hops": 1,
        "has_record_lineage": True,
        "roles": ["candidate"],
        "via_input_ports": ["places"],
    }
    assert related[str(seeded.resolved.id)] == {
        "artifact_id": str(seeded.resolved.id),
        "artifact_type": "table.resolved",
        "relationship": "downstream",
        "hops": 1,
        "has_record_lineage": True,
        "roles": [],
        "via_input_ports": ["matches"],
    }
    assert related[str(seeded.features.id)] == {
        "artifact_id": str(seeded.features.id),
        "artifact_type": "geo.feature_collection",
        "relationship": "downstream",
        "hops": 2,
        "has_record_lineage": True,
        "roles": [],
        "via_input_ports": ["matches", "decisions"],
    }
    # The map document is a container: it relates through the feature
    # collection one of its layers draws, so it surfaces as downstream with
    # record lineage even though it carries no sidecar of its own.
    assert related[str(seeded.document.id)] == {
        "artifact_id": str(seeded.document.id),
        "artifact_type": "geo.map_document",
        "relationship": "downstream",
        "hops": 2,
        "has_record_lineage": True,
        "roles": [],
        "via_input_ports": ["matches", "decisions"],
    }


def test_map_document_is_downstream_of_its_own_feature_collection(
    lineage_client: tuple[TestSDK, _SeededLineage],
) -> None:
    """The spec's container edge case: the map holding the active collection."""

    api, seeded = lineage_client
    response = api.artifacts.get_related_artifact_lineage(
        workspace_id=WORKSPACE_ID,
        body=wire.RelatedLineageRequest.model_validate(
            {
                "artifact_id": str(seeded.features.id),
                "candidate_artifact_ids": [
                    str(seeded.document.id),
                    str(seeded.layer.id),
                    str(seeded.register.id),
                ],
            }
        ),
    )
    assert response.status_code == 200
    body = response.data
    related = {str(entry.artifact_id): entry for entry in body.related}
    # The core ranks a container through its layer sources; the winning
    # endpoint is the feature collection itself, so the route to it is zero
    # hops long and carries record lineage.
    document_entry = related[str(seeded.document.id)]
    assert document_entry.relationship == "downstream"
    assert document_entry.has_record_lineage is True
    assert document_entry.hops == 0
    layer_entry = related[str(seeded.layer.id)]
    assert layer_entry.relationship == "downstream"
    assert layer_entry.has_record_lineage is True
    assert layer_entry.hops == 0
    register_entry = related[str(seeded.register.id)]
    assert register_entry.relationship == "upstream"
    assert register_entry.has_record_lineage is True
    assert register_entry.hops == 3
    assert register_entry.roles == ["reference"]
    assert register_entry.via_input_ports == [
        "decisions",
        "matches",
        "register",
    ]


def test_lineage_never_leaks_across_workspaces(
    lineage_client: tuple[TestSDK, _SeededLineage],
) -> None:
    api, seeded = lineage_client

    resolve_from_foreign = api.raw.post(
        _resolve_url(),
        json={
            "source_artifact_id": str(seeded.foreign.id),
            "items": [{"kind": "row", "index": 0}],
            "target_artifact_ids": [str(seeded.register.id)],
        },
    )
    assert resolve_from_foreign.status_code == 404

    resolve_with_foreign_target = api.artifacts.resolve_artifact_lineage(
        workspace_id=WORKSPACE_ID,
        body=wire.ResolveLineageRequest.model_validate(
            {
                "source_artifact_id": str(seeded.matched.id),
                "items": [{"kind": "row", "index": 2}],
                "target_artifact_ids": [
                    str(seeded.register.id),
                    str(seeded.foreign.id),
                ],
            }
        ),
    )
    assert resolve_with_foreign_target.status_code == 200
    targets = resolve_with_foreign_target.data.targets
    assert targets[str(seeded.register.id)].status == "resolved"
    assert resolve_with_foreign_target.response.json()["targets"][
        str(seeded.foreign.id)
    ] == {
        "artifact_id": str(seeded.foreign.id),
        "artifact_type": "unknown",
        "status": "unrelated",
        "relationship": "unrelated",
        "hops": None,
        "matches": [],
    }

    related_from_foreign = api.raw.post(
        _related_url(),
        json={
            "artifact_id": str(seeded.foreign.id),
            "candidate_artifact_ids": [str(seeded.register.id)],
        },
    )
    assert related_from_foreign.status_code == 404

    related_with_foreign_candidate = api.artifacts.get_related_artifact_lineage(
        workspace_id=WORKSPACE_ID,
        body=wire.RelatedLineageRequest.model_validate(
            {
                "artifact_id": str(seeded.matched.id),
                "candidate_artifact_ids": [
                    str(seeded.register.id),
                    str(seeded.foreign.id),
                ],
            }
        ),
    )
    assert related_with_foreign_candidate.status_code == 200
    related_body = related_with_foreign_candidate.data
    related_ids = {str(entry.artifact_id) for entry in related_body.related}
    assert str(seeded.register.id) in related_ids
    assert str(seeded.foreign.id) not in related_ids


def test_legacy_artifact_reports_artifact_only_lineage(
    lineage_client: tuple[TestSDK, _SeededLineage],
) -> None:
    api, seeded = lineage_client

    resolve = api.artifacts.resolve_artifact_lineage(
        workspace_id=WORKSPACE_ID,
        body=wire.ResolveLineageRequest.model_validate(
            {
                "source_artifact_id": str(seeded.register.id),
                "items": [{"kind": "row", "index": 2}],
                "target_artifact_ids": [
                    str(seeded.legacy.id),
                    str(seeded.matched.id),
                ],
            }
        ),
    )
    assert resolve.status_code == 200
    targets = resolve.data.targets
    target_payloads = resolve.response.json()["targets"]
    legacy_target = targets[str(seeded.legacy.id)]
    assert legacy_target.status == "artifact_only"
    assert legacy_target.relationship == "downstream"
    assert legacy_target.hops == 1
    assert target_payloads[str(seeded.legacy.id)]["matches"] == []
    matched_target = targets[str(seeded.matched.id)]
    assert matched_target.status == "resolved"
    assert matched_target.relationship == "downstream"
    # Register row 2 produced two matches (outputs 2 and 3), so the
    # downstream step reports both.
    assert target_payloads[str(seeded.matched.id)]["matches"] == [
        {
            "artifact_id": str(seeded.matched.id),
            "layer_id": None,
            "kind": "row",
            "index": 2,
            "id": None,
            "roles": ["reference"],
        },
        {
            "artifact_id": str(seeded.matched.id),
            "layer_id": None,
            "kind": "row",
            "index": 3,
            "id": None,
            "roles": ["reference"],
        },
    ]

    related = api.artifacts.get_related_artifact_lineage(
        workspace_id=WORKSPACE_ID,
        body=wire.RelatedLineageRequest.model_validate(
            {
                "artifact_id": str(seeded.register.id),
                "candidate_artifact_ids": [
                    str(seeded.legacy.id),
                    str(seeded.matched.id),
                ],
            }
        ),
    )
    assert related.status_code == 200
    related_body = related.data
    related_by_id = {str(entry.artifact_id): entry for entry in related_body.related}
    legacy_entry = related_by_id[str(seeded.legacy.id)]
    assert legacy_entry.relationship == "downstream"
    assert legacy_entry.hops == 1
    assert legacy_entry.has_record_lineage is False
    matched_entry = related_by_id[str(seeded.matched.id)]
    assert matched_entry.relationship == "downstream"
    assert matched_entry.hops == 1
    assert matched_entry.has_record_lineage is True


def test_lineage_requests_validate_strictly(
    lineage_client: tuple[TestSDK, _SeededLineage],
) -> None:
    api, seeded = lineage_client
    ambiguous_locator = api.raw.post(
        _resolve_url(),
        json={
            "source_artifact_id": str(seeded.matched.id),
            "items": [{"kind": "row", "index": 2, "id": "row-2"}],
            "target_artifact_ids": [str(seeded.register.id)],
        },
    )
    assert ambiguous_locator.status_code == 422
    unknown_field = api.raw.post(
        _related_url(),
        json={
            "artifact_id": str(seeded.matched.id),
            "candidate_artifact_ids": [],
            "include_everything": True,
        },
    )
    assert unknown_field.status_code == 422
