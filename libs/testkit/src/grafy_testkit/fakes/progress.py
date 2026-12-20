"""Collect node progress and check its display length."""

from uuid import uuid4

from grafy_core.nodes.context import NodeExecutionContext

HEADER_LIMIT = 42
ProgressEvent = tuple[str, int | None, int | None]


class Reporter:
    def __init__(self) -> None:
        self.events: list[ProgressEvent] = []

    async def report_progress(
        self,
        context: NodeExecutionContext,
        message: str,
        *,
        current: int | None,
        total: int | None,
        unit: str | None = None,
    ) -> None:
        del context
        self.events.append((message, current, total))


def context_for(reporter: Reporter) -> NodeExecutionContext:
    return NodeExecutionContext(
        workspace_id=uuid4(),
        project_id=uuid4(),
        graph_id="drafts",
        node_id="node-1",
        fingerprint="fp-1",
        progress_reporter=reporter,
    )


def messages_of(reporter: Reporter) -> list[str]:
    assert all(len(message) <= HEADER_LIMIT for message, _, _ in reporter.events)
    return [message for message, _, _ in reporter.events]
