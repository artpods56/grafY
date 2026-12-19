"""``OutputCheckService``: Checked marks are written together and unwritten by name.

Run with ``--noconftest`` if you like: it builds an in-memory unit of work and needs
nothing from shared fixtures.
"""

from datetime import UTC, datetime
from uuid import UUID

import pytest

from grafy_core.application.output_checks import (
    MAX_OUTPUT_CHECK_WRITES,
    OutputCheckService,
    OutputCheckWrite,
)
from grafy_core.domain.errors import ValidationError
from grafy_core.ports.output_checks import OutputCheck, OutputPortRef
from grafy_core.runtime.in_memory import InMemoryUnitOfWork

ANNA = UUID(int=0xA)
BEN = UUID(int=0xB)
READING_ONE = UUID(int=0x1)
READING_TWO = UUID(int=0x2)
T1 = datetime(2026, 12, 1, 10, tzinfo=UTC)
T2 = datetime(2026, 12, 1, 11, tzinfo=UTC)
OUTPUT = OutputPortRef(
    workspace_id=UUID(int=0x77),
    project_id=UUID(int=0x88),
    graph_id="main",
    node_id="read",
    port="text",
)


@pytest.fixture
def service() -> tuple[OutputCheckService, InMemoryUnitOfWork]:
    uow = InMemoryUnitOfWork()
    return OutputCheckService(lambda: uow), uow


async def test_marks_are_written_together_and_read_back_in_key_order(
    service: tuple[OutputCheckService, InMemoryUnitOfWork],
) -> None:
    checks, uow = service

    await checks.put_checks(
        OUTPUT,
        [
            OutputCheckWrite(item_key="scan-2", seen_artifact_id=READING_ONE),
            OutputCheckWrite(
                item_key="index:4",
                seen_artifact_id=READING_TWO,
                source_sequence_id="seq-1",
            ),
        ],
        actor_user_id=ANNA,
        now=T1,
    )

    assert await checks.list_checks(OUTPUT) == [
        OutputCheck(
            output=OUTPUT,
            item_key="index:4",
            source_sequence_id="seq-1",
            seen_artifact_id=READING_TWO,
            checked_by_user_id=ANNA,
            checked_at=T1,
        ),
        OutputCheck(
            output=OUTPUT,
            item_key="scan-2",
            source_sequence_id=None,
            seen_artifact_id=READING_ONE,
            checked_by_user_id=ANNA,
            checked_at=T1,
        ),
    ]
    assert uow.commit_count == 1


async def test_checking_again_replaces_the_mark_and_null_removes_it(
    service: tuple[OutputCheckService, InMemoryUnitOfWork],
) -> None:
    checks, _ = service
    await checks.put_checks(
        OUTPUT,
        [
            OutputCheckWrite(item_key="scan-1", seen_artifact_id=READING_ONE),
            OutputCheckWrite(item_key="scan-2", seen_artifact_id=READING_ONE),
        ],
        actor_user_id=ANNA,
        now=T1,
    )

    await checks.put_checks(
        OUTPUT,
        [
            OutputCheckWrite(item_key="scan-1", seen_artifact_id=READING_TWO),
            OutputCheckWrite(item_key="scan-2", seen_artifact_id=None),
            OutputCheckWrite(item_key="never-marked", seen_artifact_id=None),
        ],
        actor_user_id=BEN,
        now=T2,
    )

    [kept] = await checks.list_checks(OUTPUT)
    assert (kept.item_key, kept.seen_artifact_id, kept.checked_by_user_id) == (
        "scan-1",
        READING_TWO,
        BEN,
    )
    assert kept.checked_at == T2


@pytest.mark.parametrize(
    "writes",
    [
        [],
        [OutputCheckWrite(item_key="", seen_artifact_id=READING_ONE)],
        [OutputCheckWrite(item_key="x" * 81, seen_artifact_id=READING_ONE)],
        [
            OutputCheckWrite(item_key="scan-1", seen_artifact_id=READING_ONE),
            OutputCheckWrite(item_key="scan-1", seen_artifact_id=None),
        ],
        # A position means nothing without the list it was read from.
        [OutputCheckWrite(item_key="index:3", seen_artifact_id=READING_ONE)],
        [
            OutputCheckWrite(item_key=f"scan-{index}", seen_artifact_id=READING_ONE)
            for index in range(MAX_OUTPUT_CHECK_WRITES + 1)
        ],
    ],
)
async def test_a_malformed_batch_writes_nothing(
    service: tuple[OutputCheckService, InMemoryUnitOfWork],
    writes: list[OutputCheckWrite],
) -> None:
    checks, uow = service

    with pytest.raises(ValidationError):
        await checks.put_checks(OUTPUT, writes, actor_user_id=ANNA)

    assert await checks.list_checks(OUTPUT) == []
    assert uow.commit_count == 0


async def test_unmarking_a_position_needs_no_list(
    service: tuple[OutputCheckService, InMemoryUnitOfWork],
) -> None:
    checks, _ = service
    await checks.put_checks(
        OUTPUT,
        [
            OutputCheckWrite(
                item_key="index:3",
                seen_artifact_id=READING_ONE,
                source_sequence_id="seq-1",
            )
        ],
        actor_user_id=ANNA,
    )

    await checks.put_checks(
        OUTPUT,
        [OutputCheckWrite(item_key="index:3", seen_artifact_id=None)],
        actor_user_id=ANNA,
    )

    assert await checks.list_checks(OUTPUT) == []
