"""Create immutable table patches and diff their lineage."""

from __future__ import annotations

import asyncio
from typing import Literal, cast
from uuid import UUID

from grafy_core.artifacts import ArtifactObject, JsonObject
from grafy_core.contracts.table import TABLE_DATA, Table
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.runtime.table_storage import load_table_artifact

from grafy_api.features.artifacts.authoring import ArtifactAuthoringService
from grafy_api.features.artifacts.errors import (
    InvalidTablePatchError,
    TableContentConflictError,
    TablePatchLimitExceededError,
)
from grafy_api.features.artifacts.tables.diff import (
    MAX_LINEAGE_HOPS,
    PatchHop,
    compute_table_diff,
)
from grafy_api.features.artifacts.tables.patch_contracts import (
    PatchTableRequest,
    TableDiffResponse,
    TablePatchReceipt,
)
from grafy_api.features.artifacts.tables.patching import (
    PatchedTable,
    apply_table_patch,
)
from grafy_api.shared.failures import ArtifactContentUnavailableError

MAX_BASE_TABLE_BYTES = 16 * 1024 * 1024
MAX_BASE_TABLE_ROWS = 50_000
MAX_PATCHED_TABLE_BYTES = 4 * 1024 * 1024
MAX_PATCHED_TABLE_PAYLOAD_BYTES = MAX_PATCHED_TABLE_BYTES
MAX_PATCHED_TABLE_COLUMNS = 1_000
MAX_DIFF_TABLE_BYTES = 16 * 1024 * 1024
MAX_DIFF_CELLS = 5_000_000
MAX_DIFF_TABLE_CELLS = MAX_DIFF_CELLS


def _is_table(artifact: ArtifactObject) -> bool:
    return (
        artifact.artifact_type == TABLE_DATA.key.id
        and artifact.schema_version == TABLE_DATA.key.schema_version
    )


def _require_table(artifact: ArtifactObject) -> None:
    if not _is_table(artifact):
        raise InvalidTablePatchError(
            f"Artifact {artifact.id} is not a table.data@1 artifact"
        )


def _metadata_int(artifact: ArtifactObject, key: str) -> int | None:
    value = artifact.metadata.get(key)
    if not isinstance(value, int) or isinstance(value, bool) or value < 0:
        return None
    return value


def _parent_id(artifact: ArtifactObject) -> UUID | None:
    value = artifact.metadata.get("derived_from_artifact_id")
    if not isinstance(value, str):
        return None
    try:
        return UUID(value)
    except ValueError:
        return None


def _byte_limit_error(
    artifact: ArtifactObject, limit: int, action: str
) -> TablePatchLimitExceededError:
    return TablePatchLimitExceededError(
        f"Artifact {artifact.id} is {artifact.byte_size} bytes; "
        f"the {action} limit is {limit} bytes"
    )


def _patched_payload(
    table: Table, request: PatchTableRequest
) -> tuple[PatchedTable, JsonObject, int]:
    """Apply, validate, serialize and measure away from the event loop."""
    outcome = apply_table_patch(table, request.ops)
    try:
        payload = cast(JsonObject, outcome.table.model_dump(mode="json"))
        # Table bundles hash the logical Pydantic JSON, not inline-artifact JSON.
        byte_size = len(outcome.table.model_dump_json().encode("utf-8"))
    except (ValueError, TypeError, UnicodeError) as exc:
        raise InvalidTablePatchError(f"The patched table is invalid: {exc}") from exc
    return outcome, payload, byte_size


class ArtifactTablePatchService:
    """Patch and diff tables as the calling Workspace principal."""

    def __init__(
        self,
        uow: UnitOfWorkPort,
        storage: FileStoragePort,
        authoring: ArtifactAuthoringService,
    ) -> None:
        self._uow = uow
        self._storage = storage
        self._authoring = authoring

    async def _artifact(
        self, access: WorkspaceAccess, artifact_id: UUID
    ) -> ArtifactObject:
        async with self._uow as uow:
            stored = await uow.artifacts.get(access.workspace_id, artifact_id)
        if stored is None:
            raise NotFoundError("Artifact", str(artifact_id))
        return stored

    async def _artifact_or_none(
        self, access: WorkspaceAccess, artifact_id: UUID
    ) -> ArtifactObject | None:
        async with self._uow as uow:
            return await uow.artifacts.get(access.workspace_id, artifact_id)

    async def _load_table(self, artifact: ArtifactObject) -> Table:
        try:
            return await load_table_artifact(artifact, self._storage)
        except ArtifactContentUnavailableError:
            raise
        except Exception as exc:
            raise ArtifactContentUnavailableError(
                f"Could not load table artifact {artifact.id}"
            ) from exc

    def _check_base_limits(self, artifact: ArtifactObject) -> None:
        if artifact.byte_size is not None and artifact.byte_size > MAX_BASE_TABLE_BYTES:
            raise _byte_limit_error(artifact, MAX_BASE_TABLE_BYTES, "patch base")
        row_count = _metadata_int(artifact, "row_count")
        if row_count is not None and row_count > MAX_BASE_TABLE_ROWS:
            raise TablePatchLimitExceededError(
                f"Artifact {artifact.id} has {row_count} rows; "
                f"the patch base limit is {MAX_BASE_TABLE_ROWS} rows"
            )

    def _check_loaded_base_limits(self, table: Table, artifact: ArtifactObject) -> None:
        if len(table.rows) > MAX_BASE_TABLE_ROWS:
            raise TablePatchLimitExceededError(
                f"Artifact {artifact.id} has {len(table.rows)} rows; "
                f"the patch base limit is {MAX_BASE_TABLE_ROWS} rows"
            )

    async def patch(
        self,
        access: WorkspaceAccess,
        artifact_id: UUID,
        request: PatchTableRequest,
        *,
        authored_by: Literal["user", "agent"],
    ) -> TablePatchReceipt:
        access.require(WorkspaceCapability.EDIT_PROJECT)
        access.require(WorkspaceCapability.VIEW_ARTIFACTS)
        base = await self._artifact(access, artifact_id)
        _require_table(base)
        if request.expected_content_hash not in (None, base.sha256):
            raise TableContentConflictError(
                f"Artifact {base.id} has content hash {base.sha256}, "
                f"not {request.expected_content_hash}"
            )
        self._check_base_limits(base)
        table = await self._load_table(base)
        self._check_loaded_base_limits(table, base)
        outcome, payload, byte_size = await asyncio.to_thread(
            _patched_payload, table, request
        )
        if byte_size > MAX_PATCHED_TABLE_BYTES:
            raise TablePatchLimitExceededError(
                f"The patched table takes {byte_size} bytes; "
                f"the limit is {MAX_PATCHED_TABLE_BYTES} bytes"
            )
        if len(outcome.columns) > MAX_PATCHED_TABLE_COLUMNS:
            raise TablePatchLimitExceededError(
                f"The patched table has {len(outcome.columns)} columns; "
                f"the limit is {MAX_PATCHED_TABLE_COLUMNS}"
            )

        created, created_at = await self._authoring.create(
            access.workspace_id,
            artifact_type=base.artifact_type,
            schema_version=base.schema_version,
            payload=payload,
            author_id=access.actor.user_id,
            authored_by=authored_by,
            derived_from_artifact_id=base.id,
            title=request.title,
            extra_metadata=cast(
                JsonObject,
                {
                    "table_patch": {
                        "base_artifact_id": str(base.id),
                        "op_counts": outcome.op_counts,
                        "row_index_map": [
                            run.model_dump(mode="json") for run in outcome.row_index_map
                        ],
                        "added_row_indices": outcome.added_row_indices,
                        "modified_row_indices": outcome.modified_row_indices,
                        "deleted_base_row_indices": outcome.deleted_base_row_indices,
                        "delete_reasons": outcome.delete_reasons,
                        "column_renames": outcome.column_renames,
                        "added_columns": outcome.added_columns,
                        "deleted_columns": outcome.deleted_columns,
                        "note": request.note,
                    }
                },
            ),
        )
        return TablePatchReceipt(
            artifact_id=created.id,
            artifact_type=created.artifact_type,
            content_hash=created.sha256,
            derived_from_artifact_id=base.id,
            row_count=outcome.row_count,
            column_count=outcome.column_count,
            op_counts=outcome.op_counts,
            row_index_map=outcome.row_index_map,
            added_row_indices=outcome.added_row_indices,
            modified_row_indices=outcome.modified_row_indices,
            deleted_base_row_indices=outcome.deleted_base_row_indices,
            column_renames=outcome.column_renames,
            added_columns=outcome.added_columns,
            deleted_columns=outcome.deleted_columns,
            created_at=created_at,
        )

    async def _parent(
        self, access: WorkspaceAccess, target: ArtifactObject
    ) -> ArtifactObject:
        parent_id = _parent_id(target)
        if parent_id is None:
            raise InvalidTablePatchError(
                f"Artifact {target.id} has no valid derived_from_artifact_id; "
                "pass against explicitly"
            )
        parent = await self._artifact_or_none(access, parent_id)
        if parent is None or not _is_table(parent):
            raise InvalidTablePatchError(
                f"Artifact {target.id} has no table parent; pass against explicitly"
            )
        return parent

    async def _origin(
        self, access: WorkspaceAccess, target: ArtifactObject
    ) -> tuple[ArtifactObject, list[PatchHop]]:
        """Find the oldest usable table ancestor without loading its payload."""
        current = target
        seen: set[UUID] = {target.id}
        hops: list[PatchHop] = []
        while True:
            parent_id = _parent_id(current)
            if parent_id is None or parent_id in seen:
                break
            parent = await self._artifact_or_none(access, parent_id)
            if parent is None or not _is_table(parent):
                break
            if len(hops) >= MAX_LINEAGE_HOPS:
                raise InvalidTablePatchError(
                    "lineage exceeds maximum depth; pass against explicitly"
                )
            hops.append(
                PatchHop(
                    artifact_id=current.id,
                    row_count=_metadata_int(current, "row_count"),
                    metadata=current.metadata,
                )
            )
            seen.add(parent_id)
            current = parent
        if not hops:
            raise InvalidTablePatchError(
                f"Artifact {target.id} has no ancestor table artifact; "
                "pass against explicitly"
            )
        hops.reverse()
        return current, hops

    async def _hops_to_base(
        self,
        access: WorkspaceAccess,
        target: ArtifactObject,
        base_id: UUID,
    ) -> list[PatchHop] | None:
        """Collect a bounded target-to-base chain for an explicit diff.

        An explicit baseline need not be related. If the walk cannot reach it,
        the caller keeps the loaded tables and uses the deterministic matcher.
        """
        current = target
        seen: set[UUID] = {target.id}
        hops: list[PatchHop] = []
        while current.id != base_id:
            parent_id = _parent_id(current)
            if parent_id is None or parent_id in seen or len(hops) >= MAX_LINEAGE_HOPS:
                return None
            parent = await self._artifact_or_none(access, parent_id)
            if parent is None or not _is_table(parent):
                return None
            hops.append(
                PatchHop(
                    artifact_id=current.id,
                    row_count=_metadata_int(current, "row_count"),
                    metadata=current.metadata,
                )
            )
            seen.add(parent_id)
            current = parent
        hops.reverse()
        return hops

    def _check_diff_byte_limit(self, artifact: ArtifactObject) -> None:
        if artifact.byte_size is not None and artifact.byte_size > MAX_DIFF_TABLE_BYTES:
            raise _byte_limit_error(artifact, MAX_DIFF_TABLE_BYTES, "diff")

    def _check_diff_cells(self, base: Table, target: Table) -> None:
        cells = len(base.rows) * len(base.columns) + len(target.rows) * len(
            target.columns
        )
        if cells > MAX_DIFF_CELLS:
            raise TablePatchLimitExceededError(
                f"The two tables contain {cells} cells; "
                f"the diff limit is {MAX_DIFF_CELLS} cells"
            )

    def _check_diff_metadata_cells(
        self, base: ArtifactObject, target: ArtifactObject
    ) -> None:
        base_rows = _metadata_int(base, "row_count")
        base_columns = _metadata_int(base, "column_count")
        target_rows = _metadata_int(target, "row_count")
        target_columns = _metadata_int(target, "column_count")
        if None in (base_rows, base_columns, target_rows, target_columns):
            return
        cells = cast(int, base_rows) * cast(int, base_columns) + cast(
            int, target_rows
        ) * cast(int, target_columns)
        if cells > MAX_DIFF_CELLS:
            raise TablePatchLimitExceededError(
                f"The two tables contain {cells} cells; "
                f"the diff limit is {MAX_DIFF_CELLS} cells"
            )

    async def diff(
        self,
        access: WorkspaceAccess,
        artifact_id: UUID,
        *,
        against: UUID | None = None,
        baseline: Literal["parent", "origin"] = "parent",
        limit: int = 500,
    ) -> TableDiffResponse:
        access.require(WorkspaceCapability.VIEW_ARTIFACTS)
        if against is not None and baseline == "origin":
            raise InvalidTablePatchError(
                "Pass either against or baseline=origin, not both"
            )
        if limit < 1 or limit > 2000:
            raise InvalidTablePatchError("limit must be between 1 and 2000")
        target = await self._artifact(access, artifact_id)
        _require_table(target)

        hops: list[PatchHop] | None = None
        if against is not None:
            base = await self._artifact(access, against)
            _require_table(base)
            hops = await self._hops_to_base(access, target, base.id)
            if hops is None:
                # An explicit baseline without a real lineage chain must use
                # value matching, even if the target carries direct metadata.
                hops = []
        elif baseline == "parent":
            base = await self._parent(access, target)
            hops = [
                PatchHop(
                    artifact_id=target.id,
                    row_count=_metadata_int(target, "row_count"),
                    metadata=target.metadata,
                )
            ]
        else:
            base, hops = await self._origin(access, target)

        self._check_diff_byte_limit(base)
        self._check_diff_byte_limit(target)
        self._check_diff_metadata_cells(base, target)
        base_table = await self._load_table(base)
        target_table = await self._load_table(target)
        self._check_diff_cells(base_table, target_table)
        if hops:
            # The target's actual count is authoritative even if its metadata is
            # absent; intermediate hops still use their stored counts.
            hops = [
                *hops[:-1],
                PatchHop(
                    artifact_id=target.id,
                    row_count=len(target_table.rows),
                    metadata=target.metadata,
                ),
            ]
        return await asyncio.to_thread(
            compute_table_diff,
            base_table,
            target_table,
            base_artifact_id=base.id,
            target_artifact_id=target.id,
            target_metadata=target.metadata,
            limit=limit,
            hops=hops,
        )


__all__ = [
    "MAX_BASE_TABLE_BYTES",
    "MAX_BASE_TABLE_ROWS",
    "MAX_DIFF_CELLS",
    "MAX_DIFF_TABLE_BYTES",
    "MAX_DIFF_TABLE_CELLS",
    "MAX_PATCHED_TABLE_BYTES",
    "MAX_PATCHED_TABLE_COLUMNS",
    "MAX_PATCHED_TABLE_PAYLOAD_BYTES",
    "ArtifactTablePatchService",
]
