from typing import override

from grafy_core.ports.output_checks import (
    OutputCheck,
    OutputCheckRepositoryPort,
    OutputPortRef,
)
from grafy_core.runtime.in_memory.store import InMemoryDataStore


class InMemoryOutputCheckRepository(OutputCheckRepositoryPort):
    def __init__(self, store: InMemoryDataStore) -> None:
        self._store = store

    @override
    async def list_for_output(self, output: OutputPortRef) -> list[OutputCheck]:
        return sorted(
            (
                check
                for (owner, _item_key), check in self._store.output_checks.items()
                if owner == output
            ),
            key=lambda check: check.item_key,
        )

    @override
    async def put(self, check: OutputCheck) -> None:
        self._store.output_checks[(check.output, check.item_key)] = check

    @override
    async def remove(self, output: OutputPortRef, item_key: str) -> None:
        self._store.output_checks.pop((output, item_key), None)
