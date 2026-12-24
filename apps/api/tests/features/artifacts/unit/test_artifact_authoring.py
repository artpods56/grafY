from collections.abc import Mapping
from pathlib import Path
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from grafy_api.features.artifacts.authoring import ArtifactAuthoringService
from grafy_api.features.artifacts.errors import InvalidArtifactPayloadError
from grafy_api.features.catalog.snapshot import CatalogSnapshot
from grafy_core.contracts.artifacts import TEXT_VALUE
from grafy_core.contracts.ocr import TiffPage
from grafy_core.domain.errors import NotFoundError
from grafy_core.artifacts import ArtifactObject, ArtifactTypeKey, ArtifactTypeSpec
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_storage import LocalFileObjectStore
from grafy_workbench.catalog import build_builtin_registry


async def test_schema_only_artifacts_are_validated_and_appended(tmp_path: Path) -> None:
    spec = ArtifactTypeSpec(
        key=ArtifactTypeKey("example.document", 2),
        title="Document",
        payload_schema={
            "type": "object",
            "required": ["name"],
            "properties": {"name": {"type": "string"}},
        },
    )
    uow = InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path)
    values = ArtifactValues(
        (), uow=uow, storage=storage, bucket="artifacts", storage_backend="local"
    )
    service = ArtifactAuthoringService(
        uow,
        storage,
        {(spec.key.id, spec.key.schema_version): spec},
        values,
        bucket="artifacts",
        storage_backend="local",
    )
    workspace = UUID(int=1)
    author = UUID(int=2)
    source = ArtifactObject(
        workspace_id=workspace,
        artifact_type=TEXT_VALUE.key.id,
        schema_version=TEXT_VALUE.key.schema_version,
        content_type="application/json",
        inline_payload={"value": "source"},
    )
    async with uow as uow:
        await uow.artifacts.add(source)
        await uow.commit()

    async def create(payload: Mapping[str, object]) -> ArtifactObject:
        artifact, created_at = await service.create(
            workspace,
            artifact_type="example.document",
            schema_version=2,
            payload=dict(payload),
            author_id=author,
            authored_by="user",
            derived_from_artifact_id=source.id,
            title="Draft",
        )
        assert artifact.metadata["created_at"] == created_at.isoformat()
        return artifact

    with pytest.raises(InvalidArtifactPayloadError):
        await create({"name": 9})
    async with uow as uow:
        assert await uow.artifacts.list_by_type(workspace, spec.key) == []

    first = await create({"name": "Test"})
    second = await create({"name": "Test"})
    assert first.id != second.id
    assert first.sha256 is not None and first.sha256 == second.sha256
    async with uow as uow:
        stored = await uow.artifacts.get(workspace, second.id)
        original = await uow.artifacts.get(workspace, source.id)
    assert original is not None and original.inline_payload == {"value": "source"}
    assert stored is not None
    assert stored.inline_payload == {"name": "Test"}
    assert stored.content_type == "application/json"
    assert stored.metadata["derived_from_artifact_id"] == str(source.id)
    assert stored.metadata["authored_by"] == "user"
    assert stored.metadata["authored_by_user_id"] == str(author)
    assert stored.metadata["title"] == "Draft"


async def test_raw_json_is_authorable_from_the_builtin_catalog(tmp_path: Path) -> None:
    catalog = CatalogSnapshot.from_registry(build_builtin_registry())
    artifact_types = {
        (spec.key.id, spec.key.schema_version): spec for spec in catalog.artifact_types
    }
    uow = InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path)
    values = ArtifactValues(
        (), uow=uow, storage=storage, bucket="artifacts", storage_backend="local"
    )
    service = ArtifactAuthoringService(
        uow,
        storage,
        artifact_types,
        values,
        bucket="artifacts",
        storage_backend="local",
    )
    workspace_id = UUID(int=1)
    source, _ = await service.create(
        workspace_id,
        artifact_type="json.raw",
        schema_version=1,
        payload={"value": [1, False, None], "embedded": '{"keep":"string"}'},
        author_id=UUID(int=2),
        authored_by="user",
    )
    revised, _ = await service.create(
        workspace_id,
        artifact_type="json.raw",
        schema_version=1,
        payload={"value": [2, False, None], "embedded": '{"keep":"string"}'},
        author_id=UUID(int=2),
        authored_by="user",
        derived_from_artifact_id=source.id,
    )
    assert revised.id != source.id
    assert revised.inline_payload == {
        "value": [2, False, None],
        "embedded": '{"keep":"string"}',
    }
    async with uow as uow:
        stored_source = await uow.artifacts.get(workspace_id, source.id)
    assert stored_source is not None
    assert stored_source.inline_payload == {
        "value": [1, False, None],
        "embedded": '{"keep":"string"}',
    }


@pytest.mark.parametrize("tool", [True, False])
@pytest.mark.parametrize("matching", [True, False])
async def test_virtual_raster_authoring_checks_page_bounds(
    tmp_path: Path, tool: bool, matching: bool
) -> None:
    registry = build_builtin_registry()
    uow = InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path)
    values = ArtifactValues(
        registry.artifacts,
        uow=uow,
        storage=storage,
        bucket="artifacts",
        storage_backend="local",
    )
    service = ArtifactAuthoringService(
        uow,
        storage,
        {(s.key.id, s.key.schema_version): s for s in registry.artifact_types},
        values,
        bucket="artifacts",
        storage_backend="local",
        open_page=AsyncMock(return_value=TiffPage(22, 101, AsyncMock(), "a" * 64, 0)),
    )
    ws = UUID(int=1)
    source = ArtifactObject(
        workspace_id=ws,
        artifact_type="file.tiff",
        schema_version=1,
        content_type="image/tiff",
    )
    async with uow:
        await uow.artifacts.add(source)
        await uow.commit()
    payload: dict[str, object] = {
        "source": source.ref().model_dump(mode="json"),
        "window": {
            "page": 0,
            "col": 12 if matching else 13,
            "row": 1,
            "width": 10,
            "height": 100,
        },
    }

    if tool:
        write = service.tool_argument(
            ws, artifact_type="image.virtual_raster", schema_version=1, payload=payload
        )
    else:
        write = service.create(
            ws,
            artifact_type="image.virtual_raster",
            schema_version=1,
            payload=payload,
            author_id=UUID(int=2),
            authored_by="user",
        )

    if matching:
        await write
        async with uow:
            stored = await uow.artifacts.list_by_type(
                ws, ArtifactTypeKey("image.virtual_raster", 1)
            )
        assert len(stored) == 1
    else:
        with pytest.raises(InvalidArtifactPayloadError, match="beyond"):
            await write


@pytest.mark.parametrize("tool", [True, False])
async def test_virtual_raster_cannot_borrow_a_mask_from_another_workspace(
    tmp_path: Path, tool: bool
) -> None:
    registry = build_builtin_registry()
    uow = InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path)
    values = ArtifactValues(
        registry.artifacts,
        uow=uow,
        storage=storage,
        bucket="artifacts",
        storage_backend="local",
    )
    service = ArtifactAuthoringService(
        uow,
        storage,
        {(s.key.id, s.key.schema_version): s for s in registry.artifact_types},
        values,
        bucket="artifacts",
        storage_backend="local",
    )
    source = ArtifactObject(
        workspace_id=UUID(int=1),
        artifact_type="file.tiff",
        schema_version=1,
        content_type="image/tiff",
    )
    features = ArtifactObject(
        workspace_id=UUID(int=2),
        artifact_type="geo.feature_collection",
        schema_version=1,
        content_type="application/json",
    )
    async with uow:
        await uow.artifacts.add(source)
        await uow.artifacts.add(features)
        await uow.commit()
    payload: dict[str, object] = {
        "source": source.ref().model_dump(mode="json"),
        "masks": [{"features": features.ref().model_dump(mode="json")}],
    }

    with pytest.raises(NotFoundError):
        if tool:
            await service.tool_argument(
                source.workspace_id,
                artifact_type="image.virtual_raster",
                schema_version=1,
                payload=payload,
            )
        else:
            await service.create(
                source.workspace_id,
                artifact_type="image.virtual_raster",
                schema_version=1,
                payload=payload,
                author_id=UUID(int=3),
                authored_by="user",
            )


async def test_extra_metadata_never_supplies_reserved_keys(tmp_path: Path) -> None:
    uow = InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path)
    service = ArtifactAuthoringService(
        uow,
        storage,
        {(TEXT_VALUE.key.id, TEXT_VALUE.key.schema_version): TEXT_VALUE},
        ArtifactValues(
            (), uow=uow, storage=storage, bucket="artifacts", storage_backend="local"
        ),
        bucket="artifacts",
        storage_backend="local",
    )

    artifact, created_at = await service.create(
        UUID(int=1),
        artifact_type=TEXT_VALUE.key.id,
        schema_version=TEXT_VALUE.key.schema_version,
        payload={"value": "Draft"},
        author_id=UUID(int=2),
        authored_by="agent",
        extra_metadata={
            "region_patch": {"note": "kept"},
            "authored_by": "user",
            "authored_by_user_id": "forged",
            "created_at": "forged",
            "title": "forged",
            "derived_from_artifact_id": "forged",
        },
    )

    assert artifact.metadata == {
        "region_patch": {"note": "kept"},
        "authored_by": "agent",
        "authored_by_user_id": str(UUID(int=2)),
        "created_at": created_at.isoformat(),
    }
