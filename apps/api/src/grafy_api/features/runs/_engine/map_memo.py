"""Remember finished items from a mapped node execution."""

import copy
import logging
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Protocol

from grafy_core.artifacts import ArtifactRef, JsonObject
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.kernel.fingerprints import map_item_fingerprint
from grafy_core.kernel.results import StoredItemResult
from grafy_core.runtime.persistence import PersistedNodeOutput

logger = logging.getLogger(__name__)


class MapItemStore(Protocol):
    """Where a mapped step's finished items are remembered (the result store)."""

    async def get_item_result(
        self, item_fingerprint: str
    ) -> StoredItemResult | None: ...

    async def put_item_result(
        self,
        item_fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
        output_metadata: JsonObject,
    ) -> StoredItemResult: ...


@dataclass(frozen=True, slots=True)
class ItemMemo:
    """The item keys of one mapped step, and the store they are remembered in."""

    store: MapItemStore
    base: str
    index_sensitive: bool

    def key(self, mapped_refs: Mapping[str, ArtifactRef], index: int) -> str:
        return map_item_fingerprint(
            self.base,
            [str(ref.artifact_id) for ref in mapped_refs.values()],
            index=index if self.index_sensitive else None,
        )

    async def remember(
        self,
        key: str,
        result: PersistedNodeOutput,
        output_metadata: JsonObject,
    ) -> None:
        """Keep a finished item; a store that cannot keep it costs a re-read only."""

        outputs: dict[str, ArtifactOutputValue] = {}
        for name, value in result.values.items():
            if not isinstance(value, ArtifactRef):
                # The step fails on this output anyway; nothing worth keeping.
                return
            outputs[name] = value
        try:
            _ = await self.store.put_item_result(
                key, outputs, copy.deepcopy(output_metadata)
            )
        except Exception:
            logger.warning(
                "A finished map item could not be remembered; it will be read "
                "again next time",
                exc_info=True,
            )


__all__ = ["ItemMemo", "MapItemStore"]
