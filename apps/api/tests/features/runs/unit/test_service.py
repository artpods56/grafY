"""Run service concurrency limits."""

from pathlib import Path

import pytest
from grafy_api.features.runs.service import RunService
from grafy_core.kernel.project import ProjectDocument
from grafy_testkit.api.run_harness import (
    FakeComputationRunnerFactory,
    FakeProjectDocumentSource,
    FakeResultStoreFactory,
    FakeRunEvents,
    FakeRunner,
    FakeUnitOfWorkFactory,
    build_catalog,
    facts_factory,
    main_graph,
)


def test_the_concurrency_budget_must_be_at_least_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    catalog = build_catalog(tmp_path, monkeypatch)

    for concurrency in (0, -1):
        with pytest.raises(ValueError, match="concurrency"):
            RunService(
                documents=FakeProjectDocumentSource(
                    ProjectDocument(graphs=(main_graph(),))
                ),
                uow_factory=FakeUnitOfWorkFactory(),
                result_store_factory=FakeResultStoreFactory(),
                facts=facts_factory(catalog),
                runners=FakeComputationRunnerFactory(FakeRunner()),
                events=FakeRunEvents(),
                concurrency=concurrency,
            )
