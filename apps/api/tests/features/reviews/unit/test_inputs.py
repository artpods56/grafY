from datetime import UTC, datetime
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.graph_documents import CanvasEdge, CanvasNode, GraphPoint
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import CanvasDocument
from grafy_core.kernel.results import StoredResult
from grafy_core.kernel.state import InstanceState

from grafy_api.features.reviews._engine.inputs import ReviewReader, RunResults
from grafy_api.features.reviews.errors import ReviewConflictError
from grafy_api.features.runs.contracts import InstanceStateSnapshot


@pytest.mark.parametrize(
    ("defect", "detail"),
    [
        ("result", "Missing upstream review result"),
        ("port", "Invalid candidates input"),
        ("type", "Invalid candidates input"),
        ("artifact", "Missing candidates artifact"),
        ("manifest", "Cannot read the current candidates table"),
    ],
)
async def test_broken_materialization_is_a_conflict(defect: str, detail: str) -> None:
    project_id, workspace_id = uuid4(), uuid4()
    node = CanvasNode(
        kind="builtin",
        id="review",
        operator_id="table.apply_decisions",
        operator_version=1,
        position=GraphPoint(x=0, y=0),
    )
    edge = CanvasEdge(
        id="matches",
        from_node="source",
        from_port="resolved",
        to_node=node.id,
        to_port="candidates",
    )
    source = node.model_copy(update={"id": "source"})
    canvas = CanvasDocument(nodes=(source, node), edges=(edge,))
    snapshot = InstanceStateSnapshot(
        key=InstanceKey(str(project_id), (), "source"),
        state=InstanceState.FRESH,
        fingerprint="stored",
        last_result_fingerprint="stored",
    )
    artifact = ArtifactObject(
        workspace_id=workspace_id,
        artifact_type="scalar.text" if defect == "type" else "table.data",
        schema_version=1,
        content_type="application/json",
    )
    result = StoredResult(
        fingerprint="stored",
        outputs={} if defect == "port" else {"resolved": artifact.ref()},
        created_at=datetime.now(UTC),
    )
    runs = Mock(spec=RunResults)
    runs.instance_states.return_value = [snapshot]
    runs.instance_result.return_value = (
        snapshot,
        None if defect == "result" else result,
    )
    tables = AsyncMock()
    tables.get.return_value = None if defect == "artifact" else artifact
    reader = ReviewReader(tables, Mock())

    with pytest.raises(ReviewConflictError) as failure:
        await reader.inputs(
            runs=runs,
            workspace_id=workspace_id,
            project_id=project_id,
            canvas=canvas,
            node=node,
        )

    assert failure.value.detail == detail
