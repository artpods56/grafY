"""Register an already-stored object as a Workspace Library artifact.

Large rasters (such as multi-gigabyte BigTIFF COGs) exceed browser and single-PUT
S3 upload limits. Operators copy those objects into the deployment's storage
bucket directly (for example via ``mc cp``) and run this module to validate the
stored bytes, compute their authoritative SHA-256, and create the Library
``ArtifactObject`` row in PostgreSQL or SQLite without starting the API server.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from collections.abc import Sequence

from grafy_core.file_contracts import BUILTIN_FILE_FORMATS, build_extension_table
from grafy_persistence.database import create_database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork

from grafy_api.features.artifacts.mutations import ArtifactMutations
from grafy_api.bootstrap.families import build_application_registry
from grafy_api.bootstrap.storage import configured_file_storage
from grafy_api.shared.settings import Settings, get_settings

from .features.uploads.register_stored import register_stored


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m grafy_api.register_stored_artifact",
        description=(
            "Validate an object already stored in the deployment's artifact bucket "
            "and register it in a Workspace Library."
        ),
    )
    parser.add_argument(
        "--workspace",
        required=True,
        help="Target Workspace slug (e.g. 'ihpan') or UUID.",
    )
    parser.add_argument(
        "--object-key",
        required=True,
        help="Relative object key inside GRAFY_STORAGE_BUCKET (e.g. 'objects/<name>').",
    )
    parser.add_argument(
        "--filename",
        required=True,
        help="Original filename used for format detection and Library provenance.",
    )
    parser.add_argument(
        "--content-type",
        default=None,
        help="Optional explicit MIME type (defaults from filename / resolved type).",
    )
    parser.add_argument(
        "--expected-sha256",
        default=None,
        help="Optional 64-char hex SHA-256 to cross-check against stored bytes.",
    )
    parser.add_argument(
        "--library-name",
        default=None,
        help="Optional display name in the Library (defaults to --filename).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Inspect and hash the stored object without writing a database row.",
    )
    return parser


async def _run_cli(args: argparse.Namespace, settings: Settings | None = None) -> int:
    resolved = settings or get_settings()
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

        result = await register_stored(
            mutations=ArtifactMutations(),
            uow_factory=uow_factory,
            storage=storage,
            storage_backend=resolved.storage.storage_backend,
            bucket=resolved.storage.storage_bucket,
            artifact_types=artifact_types,
            extension_claims=extension_claims,
            workspace=args.workspace,
            object_key=args.object_key,
            filename=args.filename,
            content_type=args.content_type,
            expected_sha256=args.expected_sha256,
            library_name=args.library_name,
            dry_run=args.dry_run,
        )
    finally:
        await database.dispose()

    print(json.dumps(result.to_json_dict(), indent=2, sort_keys=True))
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    try:
        return asyncio.run(_run_cli(args))
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
