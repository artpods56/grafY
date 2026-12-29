"""Model discovery and Chat Completions agree on the meaning of each level."""

from collections.abc import Mapping
from typing import Final, Literal, TypedDict, cast, get_args
from urllib.parse import urlsplit

from grafy_core.nodes.field_options import DependentChoices

ReasoningEffortLevel = Literal[
    "none", "minimal", "low", "medium", "high", "xhigh", "max"
]
ReasoningEffortChoice = Literal["default", ReasoningEffortLevel]

REASONING_EFFORT_LABELS: Final = {
    "default": "Default",
    "none": "Off",
    "minimal": "Minimal",
    "low": "Low",
    "medium": "Medium",
    "high": "High",
    "xhigh": "XHigh",
    "max": "Max",
}
REASONING_OPTIONS: Final = ("model", ("default", "low", "medium", "high"))
_LEVELS: Final = get_args(ReasoningEffortLevel)


def is_openrouter(url: str) -> bool:
    return urlsplit(url).hostname == "openrouter.ai"


def reasoning_choices(
    model: Mapping[str, object], *, openrouter: bool
) -> tuple[DependentChoices, ...]:
    """Distinguish an unknown catalogue from a known lack of effort selection."""

    raw = model.get("reasoning")
    if not isinstance(raw, dict):
        if not openrouter or "reasoning" in model:
            return ()
        # Dynamic routers may accept reasoning without naming an effort set.
        parameters = model.get("supported_parameters")
        if isinstance(parameters, list) and (
            "reasoning" in parameters or "reasoning_effort" in parameters
        ):
            return ()
        return (DependentChoices("reasoning_effort", ()),)
    info = cast(dict[str, object], raw)
    # OpenRouter specifies null for all efforts, omission for no effort selector.
    supported = info.get("supported_efforts", [])
    if supported is None:
        supported = _LEVELS
    elif not isinstance(supported, list):
        return ()
    elif any(not isinstance(level, str) for level in cast(list[object], supported)):
        return ()
    mandatory = info.get("mandatory") is True
    values = tuple(
        level
        for level in _LEVELS
        if level in supported and not (level == "none" and mandatory)
    )
    default = info.get("default_effort")
    enabled = info.get("default_enabled")
    label = None
    if not mandatory and (enabled is False or default == "none"):
        label = "Off"
    elif isinstance(default, str) and default in values:
        label = REASONING_EFFORT_LABELS[default]
    elif enabled is True or mandatory:
        label = "On"
    return (DependentChoices("reasoning_effort", values, label),)


class ReasoningParams(TypedDict, total=False):
    reasoning_effort: ReasoningEffortLevel
    extra_body: dict[str, object]


def reasoning_params(effort: ReasoningEffortChoice, endpoint: str) -> ReasoningParams:
    """Default omits both parameters. Off explicitly requests no reasoning."""

    if effort == "default":
        return {}
    if is_openrouter(endpoint):
        return {"extra_body": {"reasoning": {"effort": effort}}}
    return {"reasoning_effort": effort}
