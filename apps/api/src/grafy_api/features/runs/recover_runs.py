"""Interrupt unfinished Runs during API owner startup."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime

from grafy_core.domain.runs import Run
from grafy_core.ports.runs import RunUnitOfWorkPort

#: What a Run says when this process stopped watching it mid-flight.
INTERRUPTED_ERROR = "the API owner restarted while this Run was running"


@dataclass(frozen=True, slots=True)
class RecoverRuns:
    uow_factory: Callable[[], RunUnitOfWorkPort]

    async def run(self) -> list[Run]:
        """Mark every unfinished Run interrupted, and leave the results alone.

        In-flight computations died with the process that held them. Stored
        results did not, so the next Run resumes from the fresh frontier instead
        of recomputing what this one already produced.
        """
        async with self.uow_factory() as uow:
            runs = await uow.runs.interrupt_unfinished(
                at=datetime.now(UTC),
                error=INTERRUPTED_ERROR,
            )
            await uow.commit()
        return runs
