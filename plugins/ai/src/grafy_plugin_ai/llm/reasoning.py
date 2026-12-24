"""How much an OpenAI-compatible model may think before it answers.

Chat Completions carries this as the `reasoning_effort` parameter. It is a
reasoning-model-only knob: a plain model rejects it outright, so the choice
carries an explicit "send nothing" option rather than a null level.
"""

from typing import Final, Literal

__all__ = [
    "REASONING_EFFORT_LABELS",
    "ReasoningEffortChoice",
    "ReasoningEffortLevel",
    "reasoning_effort_param",
]

#: The levels every reasoning-capable OpenAI-compatible gateway accepts.
#: OpenAI's wider set (`none`, `minimal`, `xhigh`, `max`) is deliberately absent:
#: gateways disagree about those and an unsupported one is an HTTP 400.
ReasoningEffortLevel = Literal["low", "medium", "high"]

#: A configured level, or `default` to leave the parameter off the request. This
#: stays one flat `Literal` on purpose: a union of two of them makes Pydantic emit
#: an `anyOf` of a `const` and an `enum`, which no config control reads as a choice.
ReasoningEffortChoice = Literal["default", "low", "medium", "high"]

#: Segment captions for the config control, in the order it shows them.
REASONING_EFFORT_LABELS: Final = {
    "default": "Default",
    "low": "Low",
    "medium": "Medium",
    "high": "High",
}


def reasoning_effort_param(
    effort: ReasoningEffortChoice,
) -> ReasoningEffortLevel | None:
    """The level to put on the request, or `None` to name no level at all.

    `default` must send nothing rather than a null: non-reasoning models reject
    the parameter in either form, and saved graphs predating it stay byte-identical.
    """

    if effort == "default":
        return None
    return effort
