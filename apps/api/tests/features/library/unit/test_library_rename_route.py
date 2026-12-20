"""Renaming a Library file (slice 09, B2).

A Library item is an artifact the Workspace saved, and the name it shows comes
from provenance that is frozen when it is saved. A rename is stored beside the
provenance, so every reader of the Library sees the new name while what the item
is and where it came from stay as they were. Only an editor renames, a token
narrowed below editing cannot, and an artifact that is not this Workspace's
Library item is not found.
"""

from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import pytest
from fastapi import FastAPI
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_api.features.artifacts.mutations import ArtifactMutations
from grafy_api.features.library.dependencies import library_service
from grafy_api.features.library.router import router
from grafy_api.features.library.service import LibraryService
from grafy_api.shared.auth_dependencies import identity_service, workspace_actor
from grafy_client import GrafyClient, wire
from grafy_core.artifacts import ArtifactObject, LibraryProvenance
from grafy_core.contracts.artifacts import TEXT_VALUE
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspacePatPrincipal,
    WorkspaceRole,
)
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_storage import LocalFileObjectStore
from grafy_testkit.api.sdk import asgi_client

WORKSPACE = UUID(int=901)
OTHER_WORKSPACE = UUID(int=902)
ACTOR = ActorContext(user_id=UUID(int=903))
SAVED_AT = datetime(2026, 12, 1, 12, tzinfo=UTC)


class Identity:
    role = WorkspaceRole.EDITOR

    async def authorize(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        capability: WorkspaceCapability,
    ) -> WorkspaceAccess:
        access = WorkspaceAccess(
            actor=actor,
            workspace_id=workspace_id,
            membership=WorkspaceMembership(
                workspace_id=workspace_id, user_id=actor.user_id, role=self.role
            ),
        )
        access.require(capability)
        return access


@dataclass
class Library:
    client: GrafyClient
    app: FastAPI
    identity: Identity
    authored: ArtifactObject
    uploaded: ArtifactObject
    foreign: ArtifactObject
    unsaved: ArtifactObject

    def path(self, artifact: ArtifactObject) -> str:
        return f"/v1/workspaces/{WORKSPACE}/library/artifacts/{artifact.id}"


@pytest.fixture
async def library(tmp_path: Path) -> AsyncIterator[Library]:
    uow = InMemoryUnitOfWork()
    authored = ArtifactObject(
        workspace_id=WORKSPACE,
        artifact_type=TEXT_VALUE.key.id,
        schema_version=TEXT_VALUE.key.schema_version,
        content_type="application/json",
        storage_backend="inline",
        inline_payload={"value": "Minutes of the meeting"},
        metadata={"download_name": "minutes.json"},
        library_provenance=LibraryProvenance.from_authored(
            saved_at=SAVED_AT, name="Draft"
        ),
    )
    uploaded = ArtifactObject(
        workspace_id=WORKSPACE,
        artifact_type=TEXT_VALUE.key.id,
        schema_version=TEXT_VALUE.key.schema_version,
        content_type="application/json",
        storage_backend="inline",
        inline_payload={"value": "Minutes of the meeting"},
        metadata={"download_name": "minutes.json"},
        library_provenance=LibraryProvenance.from_upload(
            saved_at=SAVED_AT, original_filename="scan-0001.json"
        ),
    )
    foreign = ArtifactObject(
        workspace_id=OTHER_WORKSPACE,
        artifact_type=TEXT_VALUE.key.id,
        schema_version=TEXT_VALUE.key.schema_version,
        content_type="application/json",
        storage_backend="inline",
        inline_payload={"value": "Minutes of the meeting"},
        metadata={"download_name": "minutes.json"},
        library_provenance=LibraryProvenance.from_authored(
            saved_at=SAVED_AT, name="Theirs"
        ),
    )
    unsaved = ArtifactObject(
        workspace_id=WORKSPACE,
        artifact_type=TEXT_VALUE.key.id,
        schema_version=TEXT_VALUE.key.schema_version,
        content_type="application/json",
        storage_backend="inline",
        inline_payload={"value": "Minutes of the meeting"},
        metadata={"download_name": "minutes.json"},
        library_provenance=None,
    )
    async with uow as entered:
        for artifact in (authored, uploaded, foreign, unsaved):
            await entered.artifacts.add(artifact)
        await entered.commit()
    specs = {(TEXT_VALUE.key.id, TEXT_VALUE.key.schema_version): TEXT_VALUE}
    storage = LocalFileObjectStore(tmp_path)
    service = LibraryService(
        uow,
        ArtifactContentService(uow, storage, specs),
        specs,
        artifact_removal=ArtifactMutations(),
    )
    identity = Identity()
    app = FastAPI()
    app.include_router(router, prefix="/v1")
    app.dependency_overrides[library_service] = lambda: service
    app.dependency_overrides[identity_service] = lambda: identity
    app.dependency_overrides[workspace_actor] = lambda: ACTOR
    register_http_error_handlers(app)
    async with asgi_client(app) as client:
        yield Library(client, app, identity, authored, uploaded, foreign, unsaved)


async def test_a_rename_shows_in_the_library_and_keeps_the_provenance(
    library: Library,
) -> None:
    response = await library.client.endpoints.library.rename_library_artifact(
        artifact_id=library.authored.id,
        workspace_id=WORKSPACE,
        body=wire.RenameLibraryArtifactRequest(name="  Board minutes  "),
    )

    assert response.status_code == 200, response.text
    item = response.data
    assert item.name == "Board minutes"
    assert item.artifact.artifact_id == library.authored.id
    # The provenance is what the item was saved as, and a rename is not that.
    assert item.provenance.name == "Draft"
    assert item.provenance.source == "authored"
    names_response = await library.client.endpoints.library.list_library_artifacts(
        workspace_id=WORKSPACE
    )
    assert names_response.status_code == 200, names_response.text
    names = {item.artifact.artifact_id: item.name for item in names_response.data.items}
    assert names[library.authored.id] == "Board minutes"
    assert names[library.uploaded.id] == "minutes.json"


async def test_an_uploaded_file_can_be_renamed_and_names_may_repeat(
    library: Library,
) -> None:
    # An upload's provenance may not carry a name at all; the rename still holds.
    for artifact in (library.uploaded, library.authored):
        response = await library.client.endpoints.library.rename_library_artifact(
            artifact_id=artifact.id,
            workspace_id=WORKSPACE,
            body=wire.RenameLibraryArtifactRequest(name="Scan"),
        )
        assert response.status_code == 200, response.text

    names_response = await library.client.endpoints.library.list_library_artifacts(
        workspace_id=WORKSPACE
    )
    assert names_response.status_code == 200, names_response.text
    names = {item.artifact.artifact_id: item.name for item in names_response.data.items}
    assert names[library.uploaded.id] == "Scan"
    assert names[library.authored.id] == "Scan"


async def test_renaming_again_replaces_the_name(library: Library) -> None:
    for name in ("First", "Second"):
        response = await library.client.endpoints.library.rename_library_artifact(
            artifact_id=library.authored.id,
            workspace_id=WORKSPACE,
            body=wire.RenameLibraryArtifactRequest(name=name),
        )
        assert response.status_code == 200, response.text

    updated_names_response = (
        await library.client.endpoints.library.list_library_artifacts(
            workspace_id=WORKSPACE
        )
    )
    assert updated_names_response.status_code == 200, updated_names_response.text
    updated_names = {
        item.artifact.artifact_id: item.name
        for item in updated_names_response.data.items
    }

    assert updated_names[library.authored.id] == "Second"


@pytest.mark.parametrize("which", ["foreign", "unsaved", "missing"])
async def test_what_is_not_this_workspaces_library_item_is_not_found(
    library: Library, which: str
) -> None:
    path = {
        "foreign": library.path(library.foreign),
        "unsaved": library.path(library.unsaved),
        "missing": f"/v1/workspaces/{WORKSPACE}/library/artifacts/{UUID(int=999)}",
    }[which]

    response = await library.client.raw.patch(path, json={"name": "Taken"})

    assert response.status_code == 404
    assert library.foreign.library_name is None
    assert library.unsaved.library_name is None


async def test_a_viewer_cannot_rename(library: Library) -> None:
    library.identity.role = WorkspaceRole.VIEWER

    response = await library.client.raw.patch(
        library.path(library.authored), json={"name": "Mine now"}
    )

    assert response.status_code == 403
    assert library.authored.library_name is None


async def test_a_token_narrowed_below_editing_cannot_rename(library: Library) -> None:
    library.app.dependency_overrides[workspace_actor] = lambda: WorkspacePatPrincipal(
        actor=ACTOR,
        workspace_id=WORKSPACE,
        capabilities=frozenset({WorkspaceCapability.VIEW_ARTIFACTS}),
        token_id=UUID(int=904),
    )

    refused = await library.client.raw.patch(
        library.path(library.authored), json={"name": "Through a token"}
    )

    assert refused.status_code == 403
    assert library.authored.library_name is None

    library.app.dependency_overrides[workspace_actor] = lambda: WorkspacePatPrincipal(
        actor=ACTOR,
        workspace_id=WORKSPACE,
        capabilities=frozenset({WorkspaceCapability.EDIT_PROJECT}),
        token_id=UUID(int=905),
    )
    allowed = await library.client.endpoints.library.rename_library_artifact(
        artifact_id=library.authored.id,
        workspace_id=WORKSPACE,
        body=wire.RenameLibraryArtifactRequest(name="Through a token"),
    )
    assert allowed.status_code == 200, allowed.text


@pytest.mark.parametrize("name", ["", "   ", "x" * 161])
async def test_a_name_must_be_one_to_160_characters(
    library: Library, name: str
) -> None:
    response = await library.client.raw.patch(
        library.path(library.authored), json={"name": name}
    )

    assert response.status_code == 422
    assert library.authored.library_name is None
