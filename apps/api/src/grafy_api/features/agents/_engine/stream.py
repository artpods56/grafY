"""Read the model stream and resume it after deferred tool calls."""

from collections.abc import Awaitable, Callable, Sequence

from pydantic_ai import (
    Agent,
    DeferredToolRequests,
    DeferredToolResults,
    ExternalToolset,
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

from grafy_api.features.agents.context import (
    AgentContextReader,
    ContextBlock,
    instructions_with_context,
)
from grafy_api.features.agents.tool_definitions import (
    CREATE_ARTIFACT_DESCRIPTION,
    CREATE_ARTIFACT_SCHEMA,
    CREATE_ARTIFACT_TOOL,
)
from grafy_api.features.agents.toolbox import AgentToolbox
from grafy_api.features.agents._engine.running import RunningTurn


async def stream_turn(
    entry: RunningTurn,
    *,
    context_reader: AgentContextReader | None,
    call_tools: Callable[
        [RunningTurn, AgentToolbox, DeferredToolRequests],
        Awaitable[DeferredToolResults | None],
    ],
) -> str:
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
    blocks = await _read_context(entry, context_reader)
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
                        await _accept(entry, content)
                    elif part.part_kind == "thinking":
                        entry.thinking.append(content)
                elif isinstance(event, PartDeltaEvent):
                    # Reasoning is not the reply: it is kept apart, so it can be stored
                    # and shown collapsed, and never streams into the answer.
                    if isinstance(event.delta, TextPartDelta):
                        await _accept(entry, _part_text(event.delta.content_delta))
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
        deferred = await call_tools(entry, toolbox, result)
        if deferred is None:
            return ""
        prompt, history = None, messages


async def _read_context(
    entry: RunningTurn, context_reader: AgentContextReader | None
) -> Sequence[ContextBlock]:
    """The Agent's connected context as blocks, or none when nothing can say."""

    if (
        context_reader is None
        or entry.agent is None
        or entry.graph_document is None
        or not entry.agent.context
    ):
        return []
    turn = entry.turn
    return await context_reader.read(
        workspace_id=turn.workspace_id,
        project_id=turn.project_id,
        graph_id=turn.graph_id,
        agent=entry.agent,
        document=entry.graph_document,
    )


async def _accept(entry: RunningTurn, text: str) -> None:
    if not text:
        return
    entry.text.append(text)
    await entry.coalescer.offer(entry.partial, text)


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
