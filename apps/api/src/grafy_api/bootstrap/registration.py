"""Compose stored-object registration for the operator CLI."""

from grafy_core.contracts.files import BUILTIN_FILE_FORMATS, build_extension_table
from grafy_persistence.database import create_database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork

from grafy_api.bootstrap.families import build_application_registry
from grafy_api.bootstrap.storage import configured_file_storage
from grafy_api.features.artifacts.mutations import ArtifactMutations
from grafy_api.features.uploads.register_stored import (
    RegisteredStoredArtifact,
    register_stored,
)
from grafy_api.shared.settings import Settings


async def register_stored_object(
    resolved: Settings,
    *,
    workspace: str,
    object_key: str,
    filename: str,
    content_type: str | None,
    expected_sha256: str | None,
    library_name: str | None,
    dry_run: bool,
) -> RegisteredStoredArtifact:
    database = create_database(resolved.app.resolved_database_url)
    try:
        registry = build_application_registry()
        artifact_types = {
            (spec.key.id, spec.key.schema_version): spec
            for spec in (*BUILTIN_FILE_FORMATS, *registry.artifact_types)
        }
        extension_claims = build_extension_table(
            (spec.key, spec.extensions) for spec in artifact_types.values()
        )
        storage = configured_file_storage(resolved.storage, resolved.app.workspace)

        def uow_factory() -> SqlAlchemyUnitOfWork:
            return SqlAlchemyUnitOfWork(database.sessions, cleanups=database.cleanups)

        return await register_stored(
            mutations=ArtifactMutations(),
            uow_factory=uow_factory,
            storage=storage,
            storage_backend=resolved.storage.storage_backend,
            bucket=resolved.storage.storage_bucket,
            artifact_types=artifact_types,
            extension_claims=extension_claims,
            workspace=workspace,
            object_key=object_key,
            filename=filename,
            content_type=content_type,
            expected_sha256=expected_sha256,
            library_name=library_name,
            dry_run=dry_run,
        )
    finally:
        await database.dispose()
