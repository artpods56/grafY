"""The task one turn runs in: stream, call tools, and write how it ended.

A cancel does not cancel this task. The turn is asked to stop, unwinds the run, keeps the
text that had arrived, writes the terminal outcome and closes the client it opened, so a
cancel that races a finishing answer leaves one record of how it ended rather than two.
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable, Sequence
from contextlib import suppress
from dataclasses import replace
from datetime import UTC, datetime
from uuid import uuid4

from grafy_core.domain.agent_conversations import (
    AgentConversationEvent,
    AgentConversationEventPayload,
    AssistantMessagePayload,
    ConfirmationRequestedPayload,
    ToolCallPayload,
    ToolResultPayload,
)
from grafy_core.domain.agent_turns import AgentTurnStatus
from grafy_core.ports.agent_turns import AgentTurnUnitOfWorkPort
from pydantic_ai import (
    Agent,
    DeferredToolRequests,
    DeferredToolResults,
    ExternalToolset,
    RunCancelled,
    ToolDefinition,
)
from pydantic_ai.messages import (
    ModelMessage,
    PartDeltaEvent,
    PartStartEvent,
    TextPartDelta,
    ThinkingPartDelta,
)
from pydantic_ai.run import AgentRunResultEvent

from grafy_api.features.agents.events import AgentTextPartial
from grafy_api.features.agents.publishing import AgentTextPartialCoalescer

from ..context import AgentContextReader, ContextBlock, instructions_with_context
from ..contracts import INTERRUPTED_DETAIL, MAX_AGENT_TURN_TOOL_CALLS
from ..errors import redact_agent_turn_error
from ..toolbox import (
    CREATE_ARTIFACT_DESCRIPTION,
    CREATE_ARTIFACT_SCHEMA,
    CREATE_ARTIFACT_TOOL,
    AgentToolbox,
)
from .notifications import TurnNotifications, announce
from .outcomes import finished, record_outcome, thinking_payload
from .running import RunningTurn

logger = logging.getLogger(__name__)


class TurnRunner:
    """Runs one admitted turn to its ending. Holds no turns of its own."""

    def __init__(
        self,
        *,
        uow_factory: Callable[[], AgentTurnUnitOfWorkPort],
        notifications: TurnNotifications,
        publish_partial: Callable[[AgentTextPartial], Awaitable[None]],
        partial_interval_seconds: float,
        clock: Callable[[], float],
        context_reader: AgentContextReader | None,
    ) -> None:
        self._uow_factory = uow_factory
        self._notifications = notifications
        self._publish_partial = publish_partial
        self._partial_interval_seconds = partial_interval_seconds
        self._clock = clock
        self._context_reader = context_reader

    def coalescer(self) -> AgentTextPartialCoalescer:
        """A fresh coalescer for one message's worth of streamed text."""

        return AgentTextPartialCoalescer(
            publish=self._publish_partial,
            interval_seconds=self._partial_interval_seconds,
            clock=self._clock,
        )

    async def run(self, entry: RunningTurn) -> None:
        """Stream one turn, then store what it produced and how it ended.

        A cancel does not cancel this task, so the terminal write happens in a task that
        can finish the database work it started. Any other failure ends the same way: keep
        the text that arrived, record the outcome, close the client. A turn that fails
        before any text exists writes only the outcome — an empty assistant message is not
        history, and the payload union would be right to refuse one.
        """

        status = AgentTurnStatus.COMPLETED
        detail: str | None = None
        final_text: str | None = None
        try:
            final_text = await self._stream(entry)
        except asyncio.CancelledError:
            # Somebody cancelled the task itself: a shutdown that ran out of patience. What
            # streamed is still worth keeping, and the turn did not finish.
            status = entry.stop_requested or AgentTurnStatus.INTERRUPTED
            await self._finish(
                entry,
                status,
                text=entry.received_text,
                thinking=entry.received_thinking,
                detail=INTERRUPTED_DETAIL,
            )
            logger.warning("agent_turn_task_cancelled turn_id=%s", entry.turn.id)
            raise
        except RunCancelled:
            status = entry.stop_requested or AgentTurnStatus.CANCELLED
            if status is AgentTurnStatus.INTERRUPTED:
                # The owner stopped this one, not the person in the thread, and the receipt
                # says so: the same account a restart leaves behind, whichever way the stop
                # was delivered.
                detail = INTERRUPTED_DETAIL
        except Exception as error:  # noqa: BLE001 - any model failure ends the turn failed
            status = AgentTurnStatus.FAILED
            detail = redact_agent_turn_error(
                f"{type(error).__name__}: {error}", entry.secrets
            )
            # The log carries the redacted account, the same text stored on the turn: the
            # credential this process dialled with is already replaced in it. Without the
            # message a provider's 400 ("System message must be at the beginning") is
            # invisible to whoever runs the API.
            logger.warning(
                "agent_turn_model_failed turn_id=%s conversation_id=%s error_class=%s "
                "detail=%s",
                entry.turn.id,
                entry.turn.conversation_id,
                type(error).__name__,
                detail,
            )

        if status is AgentTurnStatus.COMPLETED and final_text:
            # The run's own result is authoritative over the accumulated deltas: it is what
            # the SDK says the message was, and a provider that ends a response without a
            # closing chunk would otherwise store less than the model sent.
            entry.text = [final_text]

        await self._finish(
            entry,
            status,
            text=entry.received_text,
            thinking=entry.received_thinking,
            detail=detail,
        )

    async def _stream(self, entry: RunningTurn) -> str:
        """The turn's pydantic-ai runs: the model speaks, may call tools, and speaks again.

        With no tools this is one run whose text goes to the coalescer as it arrives. With
        tools the model's calls end a run (they are external: the run stops at them), the
        calls are executed through the kernel and stored, and a new run resumes with the
        results, until the model answers in text, the turn has made as many calls as it may
        unprompted, or it is stopped. What the model said before calling is stored as its
        own message, ahead of its calls, so the conversation reads in the order it happened.
        """

        toolbox = entry.toolbox
        # What is connected to the Agent is read now, once, so one turn works from one
        # consistent view of it. A page may name those artifacts.
        blocks = await self._read_context(entry)
        if toolbox is not None:
            toolbox.allow(ref for block in blocks for ref in block.artifacts)
        agent: Agent[None, str | DeferredToolRequests] = Agent(
            entry.model.chat_model,
            # The instructions are the receipt's snapshot, so the canvas can move and this
            # turn still says what it was told.
            instructions=instructions_with_context(entry.turn.instructions, blocks),
            toolsets=[ExternalToolset(_definitions(toolbox))] if toolbox else None,
            output_type=[str, DeferredToolRequests] if toolbox else str,
        )
        prompt: str | None = entry.user_text
        history = entry.history
        deferred: DeferredToolResults | None = None
        while True:
            result: str | DeferredToolRequests = ""
            messages: list[ModelMessage] = history
            async with agent.run_stream_events(
                prompt,
                message_history=history,
                deferred_tool_results=deferred,
                cancellation_token=entry.token,
            ) as events:
                async for event in events:
                    if isinstance(event, PartStartEvent):
                        # The first characters of a message arrive here rather than as a
                        # delta whenever a provider sends a complete part before streaming
                        # the rest. A reader that only followed deltas would start every
                        # answer one chunk late, and so would the stored message.
                        part = event.part
                        content = _part_text(getattr(part, "content", ""))
                        if part.part_kind == "text":
                            await self._accept(entry, content)
                        elif part.part_kind == "thinking":
                            entry.thinking.append(content)
                    elif isinstance(event, PartDeltaEvent):
                        # Reasoning is not the reply: it is kept apart, so it can be stored
                        # and shown collapsed, and never streams into the answer.
                        if isinstance(event.delta, TextPartDelta):
                            await self._accept(
                                entry, _part_text(event.delta.content_delta)
                            )
                        elif isinstance(event.delta, ThinkingPartDelta):
                            entry.thinking.append(_part_text(event.delta.content_delta))
                    elif isinstance(event, AgentRunResultEvent):
                        # The run's own answer, which the SDK says in full: the accumulated
                        # deltas are what the readers saw, this is what the message was.
                        result = event.result.output
                        messages = event.result.all_messages()
            if not isinstance(result, DeferredToolRequests):
                return result
            if toolbox is None:
                raise RuntimeError("the model called a tool this turn was not given")
            deferred = await self._call_tools(entry, toolbox, result)
            if deferred is None:
                return ""
            prompt, history = None, messages

    async def _read_context(self, entry: RunningTurn) -> Sequence[ContextBlock]:
        """The Agent's connected context as blocks, or none when nothing can say."""

        if (
            self._context_reader is None
            or entry.agent is None
            or entry.graph_document is None
            or not entry.agent.context
        ):
            return []
        turn = entry.turn
        return await self._context_reader.read(
            workspace_id=turn.workspace_id,
            project_id=turn.project_id,
            graph_id=turn.graph_id,
            agent=entry.agent,
            document=entry.graph_document,
        )

    async def _call_tools(
        self,
        entry: RunningTurn,
        toolbox: AgentToolbox,
        requests: DeferredToolRequests,
    ) -> DeferredToolResults | None:
        """Run the calls one response asked for, and answer them. ``None`` ends the turn.

        What was said so far and the calls themselves are stored before anything runs, so a
        turn that dies mid-call leaves the call on record rather than nothing. The batch
        that would take the turn past its limit is neither run nor stored: the confirmation
        request stands in for it, and the person's reply starts the next turn from the
        results already there.
        """

        calls = [
            ToolCallPayload(
                call_id=call.tool_call_id,
                tool_id=(
                    prepared.link.id
                    if (prepared := toolbox.tool(call.tool_name)) is not None
                    else call.tool_name
                ),
                tool_name=call.tool_name,
                arguments=call.args_as_dict(),
            )
            for call in requests.calls
        ]
        said = await self._take_segment(entry)
        if entry.tool_calls + len(calls) > MAX_AGENT_TURN_TOOL_CALLS:
            await self._append_events(
                entry,
                [
                    *said,
                    ConfirmationRequestedPayload(
                        tool_calls=entry.tool_calls, limit=MAX_AGENT_TURN_TOOL_CALLS
                    ),
                ],
            )
            return None
        await self._append_events(entry, [*said, *calls])
        entry.tool_calls += len(calls)
        entry.tool_work = asyncio.gather(*(toolbox.execute(call) for call in calls))
        try:
            results: list[ToolResultPayload] = await entry.tool_work
        except asyncio.CancelledError:
            task = asyncio.current_task()
            if (
                entry.stop_requested is not None
                and task is not None
                and task.cancelling() == 0
            ):
                # The stop came through `RunningTurn.request_stop`, which withdrew the
                # calls, and not from somebody cancelling this task: it is a stop, not a
                # shutdown.
                raise RunCancelled("the turn was stopped during a tool call") from None
            raise
        finally:
            entry.tool_work = None
        await self._append_events(entry, results)
        return DeferredToolResults(
            calls={
                result.call_id: (
                    result.model_view
                    if result.ok
                    else f"The tool call failed: {result.error or 'no reason given'}"
                )
                for result in results
            }
        )

    async def _take_segment(
        self, entry: RunningTurn
    ) -> list[AgentConversationEventPayload]:
        """Close the text the model has said so far, as a message of its own.

        The readers are told the last of the stream, the stored message will replace it, and
        the next stretch of text starts a message of its own, so a turn that talks, calls and
        talks again is three things in the conversation and not one run-on paragraph.
        """

        await self._publish_final(entry)
        text = entry.received_text
        thinking = entry.received_thinking
        entry.text = []
        entry.thinking = []
        entry.published_chars = 0
        message_id = uuid4()
        entry.message_id = message_id
        entry.partial = replace(entry.partial, message_id=message_id, offset=0, text="")
        entry.coalescer = self.coalescer()
        return [
            *([thinking_payload(thinking)] if thinking else []),
            *([AssistantMessagePayload(text=text)] if text else []),
        ]

    async def _append_events(
        self,
        entry: RunningTurn,
        payloads: Sequence[AgentConversationEventPayload],
    ) -> None:
        """Append events to the conversation while the turn is still the one running.

        The turn row is read in the same transaction: a turn that was cancelled has had its
        ending written already, and an event appended behind its ending would read as
        something that happened after the turn was over.
        """

        if not payloads:
            return
        turn = entry.turn
        at = datetime.now(UTC)
        appended: list[AgentConversationEvent] = []
        async with self._uow_factory() as uow:
            current = await uow.agent_turns.get(turn.workspace_id, turn.id)
            if current is None or current.status is not AgentTurnStatus.RUNNING:
                await uow.rollback()
                return
            store = uow.agent_conversations
            conversation = await store.lock(turn.workspace_id, turn.conversation_id)
            if conversation is None:
                await uow.rollback()
                return
            for payload in payloads:
                event = conversation.event(turn_id=turn.id, payload=payload, at=at)
                await store.append(event)
                appended.append(event)
                conversation = conversation.appended(at=at)
            await uow.commit()
        for event in appended:
            self._notifications.publish(announce(turn, event))

    async def _accept(self, entry: RunningTurn, text: str) -> None:
        if not text:
            return
        entry.text.append(text)
        await entry.coalescer.offer(entry.partial, text)

    async def _finish(
        self,
        entry: RunningTurn,
        status: AgentTurnStatus,
        *,
        text: str,
        thinking: str = "",
        detail: str | None,
    ) -> None:
        """Write one turn's ending, once, whoever else is trying to end it.

        The order is deliberate. The tail of the stream is published before the durable
        event exists, so a reader sees the last text and then the message, never a complete
        message replaced by a partial one. Then the receipt's conditional move out of
        ``running`` picks the single writer of the ending, and only that writer appends.
        The model client goes back on every path, including the one where the database
        write itself failed.
        """

        try:
            await self._publish_final(entry)
            recorded = await record_outcome(
                self._uow_factory,
                entry.turn,
                status,
                text=text,
                thinking=thinking,
                detail=detail,
            )
        finally:
            with suppress(Exception):
                await entry.model.aclose()
        if recorded is None:
            logger.info(
                "agent_turn_outcome_already_recorded turn_id=%s attempted_status=%s",
                entry.turn.id,
                status.value,
            )
            return
        wrote, events = recorded
        # The stored answer and its ending are told before the turn is called finished, so a
        # reader that stops on `turn_finished` has been told everything the conversation now
        # holds. The buffered text went out ahead of both, in `_publish_final`.
        for event in events:
            self._notifications.publish(announce(wrote, event))
        self._notifications.publish(finished(wrote))

    async def _publish_final(self, entry: RunningTurn) -> None:
        """Flush what is buffered, for the last time. A lost frame loses only the frame."""

        try:
            await entry.coalescer.close(entry.partial)
        except Exception:
            logger.exception(
                "agent_turn_partial_flush_failed turn_id=%s", entry.turn.id
            )
        entry.published_chars = entry.coalescer.published_chars


def _definitions(toolbox: AgentToolbox | None) -> list[ToolDefinition]:
    """The tools a model is shown: external, so the run stops at a call and Grafy runs it."""

    if toolbox is None:
        return []
    definitions = [
        ToolDefinition(
            name=tool.link.name,
            description=tool.description,
            parameters_json_schema=dict(tool.json_schema),
            kind="external",
        )
        for tool in toolbox.tools
    ]
    # A person's own tool of this name is the one they meant.
    if toolbox.tool(CREATE_ARTIFACT_TOOL) is None:
        definitions.append(
            ToolDefinition(
                name=CREATE_ARTIFACT_TOOL,
                description=CREATE_ARTIFACT_DESCRIPTION,
                parameters_json_schema=CREATE_ARTIFACT_SCHEMA,
                kind="external",
            )
        )
    return definitions


def _part_text(value: object) -> str:
    """The characters a streamed part carries, when it carries characters.

    A content delta is a string for a text part and a structure for the multimodal and
    thinking parts this runtime does not store yet, so anything that is not text contributes
    nothing here rather than being coerced into the message.
    """

    return value if isinstance(value, str) else ""


__all__ = ["TurnRunner"]
