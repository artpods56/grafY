"""Node progress tolerates missing and synchronous reporters."""

from unittest.mock import MagicMock

from grafy_core.nodes import emit_node_progress


class SyncProgress:
    def __init__(self) -> None:
        self.messages: list[str] = []

    def progress(
        self,
        message: str,
        *,
        current: int | None = None,
        total: int | None = None,
    ) -> None:
        del current, total
        self.messages.append(message)


async def test_emit_is_a_no_op_without_a_reporter() -> None:
    await emit_node_progress(None, "Calling LLM…")
    await emit_node_progress(object(), "Calling LLM…")
    await emit_node_progress(MagicMock(), "Calling LLM…")
    sync = SyncProgress()
    await emit_node_progress(sync, "Parsing response…", current=1, total=2)
    assert sync.messages == ["Parsing response…"]
