"""Read and write the versioned table that holds Review decisions."""

import json
import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, cast
from uuid import UUID

from grafy_core.application.collaboration.outcomes import RegisterArtifact
from grafy_core.artifacts import ArtifactObject, JsonObject
from grafy_core.domain.identity import ActorContext
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.contracts.table import (
    TABLE_DATA,
    Table,
    TableValueType,
)
from grafy_workbench.table.decisions import (
    DECISION_AT_COL,
    DECISION_BASED_ON_COL,
    DECISION_BY_COL,
    DECISION_CANDIDATE_COL,
    DECISION_CANDIDATE_SOURCE_COL,
    DECISION_CONTEXT_COL,
    DECISION_EVIDENCE_COL,
    DECISION_KEY_COL,
    DECISION_LAT_COL,
    DECISION_LON_COL,
    DECISION_NOTE_COL,
    DECISION_PATCH_COL,
    DECISION_STATUS_COL,
)

from grafy_api.features.reviews.contracts import ArtifactAuthoring, ReviewDecisionRecord
from grafy_api.features.reviews.errors import ReviewConflictError

DECISIONS_TABLE_COLUMNS: tuple[tuple[str, str, TableValueType], ...] = (
    (DECISION_KEY_COL, "Record key", TableValueType.TEXT),
    (DECISION_STATUS_COL, "Decision status", TableValueType.TEXT),
    (DECISION_CANDIDATE_COL, "Picked candidate", TableValueType.TEXT),
    (DECISION_CANDIDATE_SOURCE_COL, "Picked candidate source", TableValueType.TEXT),
    (DECISION_LON_COL, "Decision longitude", TableValueType.NUMBER),
    (DECISION_LAT_COL, "Decision latitude", TableValueType.NUMBER),
    (DECISION_NOTE_COL, "Decision note", TableValueType.TEXT),
    (DECISION_PATCH_COL, "Field overrides", TableValueType.JSON),
    (DECISION_BASED_ON_COL, "Based on hash", TableValueType.TEXT),
    (DECISION_BY_COL, "Decided by", TableValueType.TEXT),
    (DECISION_AT_COL, "Decided at", TableValueType.TEXT),
    (DECISION_EVIDENCE_COL, "Evidence", TableValueType.JSON),
    (DECISION_CONTEXT_COL, "Inspection context", TableValueType.JSON),
)


def canonicalize(value: Any) -> Any:
    """Normalize field overrides before writing the decisions table."""
    if value is None or isinstance(value, bool | str):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            return None
        return int(value) if value.is_integer() else value
    if isinstance(value, int):
        return value
    if isinstance(value, list):
        return [canonicalize(item) for item in cast("list[Any]", value)]
    if isinstance(value, dict):
        typed = cast("dict[str, Any]", value)
        return {key: canonicalize(item) for key, item in sorted(typed.items())}
    return None


def records_for_merge(table: Table) -> dict[str, ReviewDecisionRecord]:
    """Read an existing human or proposal table without dropping unknown data."""

    columns = {column.id for column in table.columns}
    fixed = {column for column, _, _ in DECISIONS_TABLE_COLUMNS}
    if (
        not {DECISION_KEY_COL, DECISION_STATUS_COL, DECISION_BASED_ON_COL}
        <= columns
        <= fixed
    ):
        raise ReviewConflictError(
            "The existing decisions table has an unsupported schema"
        )
    records: dict[str, ReviewDecisionRecord] = {}
    for row in table.rows:
        values = dict(row)
        try:
            for column in (
                DECISION_PATCH_COL,
                DECISION_EVIDENCE_COL,
                DECISION_CONTEXT_COL,
            ):
                cell = row.get(column)
                if isinstance(cell, str):
                    values[column] = json.loads(cell)
            if values.get(DECISION_AT_COL) is None:
                values[DECISION_AT_COL] = ""
            if values.get(DECISION_PATCH_COL) is None:
                values[DECISION_PATCH_COL] = {}
            record = ReviewDecisionRecord.model_validate(values)
        except ValueError as exc:
            raise ReviewConflictError(
                "The existing decisions table contains unreadable data"
            ) from exc
        if not record.record_key.strip() or record.record_key in records:
            raise ReviewConflictError("The existing decisions table has ambiguous keys")
        records[record.record_key] = record
    return records


@dataclass(frozen=True, slots=True)
class DecisionWriter:
    authoring: ArtifactAuthoring

    async def prepare(
        self,
        *,
        workspace_id: UUID,
        actor: ActorContext,
        node_id: str,
        records: Mapping[str, ReviewDecisionRecord],
        prior_artifact_id: UUID | None,
    ) -> tuple[ArtifactObject, RegisterArtifact]:
        payload: JsonObject = {
            "columns": [
                {"id": column_id, "title": title, "value_type": value_type.value}
                for column_id, title, value_type in DECISIONS_TABLE_COLUMNS
            ],
            "rows": [
                {
                    DECISION_KEY_COL: record.record_key,
                    DECISION_STATUS_COL: record.decision_status,
                    DECISION_CANDIDATE_COL: record.picked_candidate,
                    DECISION_CANDIDATE_SOURCE_COL: record.picked_candidate_source,
                    DECISION_LON_COL: record.decision_lon,
                    DECISION_LAT_COL: record.decision_lat,
                    DECISION_NOTE_COL: record.decision_note,
                    DECISION_PATCH_COL: canonicalize(record.field_overrides),
                    DECISION_BASED_ON_COL: record.based_on_hash,
                    DECISION_BY_COL: record.decided_by,
                    DECISION_AT_COL: record.decided_at,
                    DECISION_EVIDENCE_COL: (
                        record.evidence.model_dump(mode="json")
                        if record.evidence is not None
                        else None
                    ),
                    DECISION_CONTEXT_COL: (
                        record.inspection_context.model_dump(mode="json")
                        if record.inspection_context is not None
                        else None
                    ),
                }
                for record in sorted(records.values(), key=lambda item: item.record_key)
            ],
        }
        prepared = await self.authoring.prepare(
            workspace_id,
            artifact_type=TABLE_DATA.key.id,
            schema_version=TABLE_DATA.key.schema_version,
            payload=payload,
            author_id=actor.user_id,
            authored_by=(
                "agent" if actor.personal_access_token_id is not None else "user"
            ),
            derived_from_artifact_id=prior_artifact_id,
            title=f"Review decisions · {node_id}",
        )

        async def register(uow: UnitOfWorkPort) -> ArtifactObject:
            return await self.authoring.append(uow, prepared)

        return prepared.artifact, register
