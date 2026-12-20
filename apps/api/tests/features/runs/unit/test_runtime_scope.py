"""One concurrency budget per Workspace and Project, shared by overlapping Runs."""

import asyncio
from pathlib import Path

import pytest
from grafy_core.domain.runs import RunStatus, RunTarget
from grafy_core.kernel.project import ProjectDocument
from grafy_testkit.api.run_harness import (
    OTHER_PROJECT_ID,
    OTHER_WORKSPACE_ID,
    PROJECT_ID,
    WORKSPACE_ID,
    harness,
    main_graph,
)


async def test_overlapping_starts_share_only_the_same_workspace_and_project(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(graphs=(main_graph(),)),
        other_project=ProjectDocument(graphs=(main_graph(),)),
    )
    target = RunTarget(node_id="value", call_path=())
    keys = [
        (WORKSPACE_ID, PROJECT_ID),
        (WORKSPACE_ID, PROJECT_ID),
        (OTHER_WORKSPACE_ID, PROJECT_ID),
        (WORKSPACE_ID, OTHER_PROJECT_ID),
    ]
    try:
        runs = await asyncio.gather(
            *(
                service.start(
                    workspace_id=workspace, project_id=project, targets=[target]
                )
                for workspace, project in keys
            )
        )
        assert sorted(service.builder.built) == sorted(set(keys))
        service.release("value")
        for run in runs:
            assert (await service.finished(run.id)).status is RunStatus.SUCCEEDED
        assert service.runner.calls == ["value"] * 3
    finally:
        await service.close()
