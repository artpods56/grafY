"""Read the effective queue cells of a saved View without executing the step."""

from collections.abc import Sequence
from decimal import Decimal
from math import floor
from uuid import UUID

from grafy_core.contracts.table import TablePage, TableValue, TableValueType
from grafy_core.contracts.value_filters import ArtifactValueFilter, matches_value
from grafy_core.kernel.project import CanvasDocument
from grafy_core.ports.storage import FileStoragePort
from grafy_workbench.table.decisions import ReviewEvidence

from grafy_api.features.artifacts.tables.contracts import TableQueryPage
from grafy_api.features.reviews._engine.graph import (
    APPLY_DECISIONS_OPERATOR_ID,
    decisions_origin,
)
from grafy_api.features.reviews._engine.inputs import ReviewReader, RunResults
from grafy_api.features.reviews._engine.queue import mark_stale
from grafy_api.features.reviews.contracts import (
    ArtifactTableReader,
    ReviewDecisionRecord,
)


def effective_review_row(
    evidence: ReviewEvidence, key: str, decision: ReviewDecisionRecord | None
) -> tuple[int, dict[str, TableValue]]:
    index = evidence.group_indices[key][0]
    base = evidence.groups[key][0]
    if decision is None or decision.needs_review:
        return index, base
    row = dict(base)
    picked = decision.picked_candidate
    if picked and decision.picked_candidate_source == "group":
        position = evidence.group_index(key, picked)
        if position is not None:
            index = evidence.group_indices[key][position]
            row = dict(evidence.groups[key][position])
    if picked and decision.picked_candidate_source == "related" and evidence.candidates:
        position = evidence.related.get(key, {}).get(picked)
        if position is not None:
            candidate = evidence.candidates.rows[position]
            policy = evidence.policy
            for column in row:
                if (
                    column not in (policy.key_column, policy.candidate_key_column)
                    and column in candidate
                ):
                    row[column] = candidate[column]
            for target, source in (
                (policy.lon_column, policy.candidate_lon_column),
                (policy.lat_column, policy.candidate_lat_column),
            ):
                if target:
                    row[target] = candidate.get(source or target)
    for name, value in decision.field_overrides.items():
        if name in row:
            row[name] = value
    for column in evidence.item_columns:
        if column.id == evidence.lon_column:
            point = decision.decision_lon
        elif column.id == evidence.lat_column:
            point = decision.decision_lat
        else:
            continue
        if point is None:
            continue
        if column.value_type in (TableValueType.DECIMAL, TableValueType.TEXT):
            current = row.get(column.id)
            if isinstance(current, str):
                try:
                    if float(current) == point:
                        continue
                except ValueError:
                    pass
            row[column.id] = format(Decimal(str(point)).normalize(), "f")
        elif column.value_type == TableValueType.INTEGER:
            row[column.id] = floor(point + 0.5)
        else:
            row[column.id] = int(point) if point.is_integer() else point
    return index, row


class ReviewTablePages:
    def __init__(self, tables: ArtifactTableReader, storage: FileStoragePort) -> None:
        self._reader = ReviewReader(tables, storage)

    async def page(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        canvas: CanvasDocument,
        node_id: str,
        runs: RunResults | None,
        filters: Sequence[ArtifactValueFilter],
        focus: int | None,
        limit: int,
    ) -> TableQueryPage | None:
        node = next((node for node in canvas.nodes if node.id == node_id), None)
        if (
            node is None
            or node.kind != "builtin"
            or node.operator_id != APPLY_DECISIONS_OPERATOR_ID
        ):
            return None
        inputs = await self._reader.inputs(
            runs=runs,
            workspace_id=workspace_id,
            project_id=project_id,
            canvas=canvas,
            node=node,
        )
        evidence = inputs.evidence
        if evidence is None:
            return None
        _, records = await self._reader.decisions(
            workspace_id, decisions_origin(canvas, node_id)
        )
        current = mark_stale(records, evidence)
        offset = 0
        matches: list[tuple[int, dict[str, TableValue]]] = []
        for key in evidence.groups:
            index, row = effective_review_row(evidence, key, current.get(key))
            if not all(matches_value(row.get(item.column), item) for item in filters):
                continue
            if index == focus:
                offset = len(matches) // limit * limit
            matches.append((index, row))
        selected = matches[offset : offset + limit]
        return TableQueryPage(
            page=TablePage(
                columns=list(evidence.item_columns),
                rows=[row for _, row in selected],
                offset=offset,
                total_rows=len(matches),
            ),
            row_indices=[index for index, _ in selected],
            highlighted_row_indices=[],
        )
