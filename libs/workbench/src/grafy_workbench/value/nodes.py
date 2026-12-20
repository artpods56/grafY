from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, StrictInt

from grafy_core.contracts.artifacts import (
    BOOLEAN_VALUE,
    INTEGER_VALUE,
    NUMBER_VALUE,
    BooleanValuePayload,
    IntegerValuePayload,
    NumberValuePayload,
)
from grafy_core.artifacts import (
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.nodes.config_ui import field_ui
from grafy_core.nodes import Binds, Ref, UserFacingNodeError
from grafy_core.plugins import NodeCachePolicy
from grafy_core.runtime.artifact_values import scalar_artifact

from grafy_workbench.value.declaration import VALUE


VALUE.register(scalar_artifact(INTEGER_VALUE, int, IntegerValuePayload))
VALUE.register(scalar_artifact(NUMBER_VALUE, float, NumberValuePayload))
VALUE.register(scalar_artifact(BOOLEAN_VALUE, bool, BooleanValuePayload))


class IntegerConfig(NodeConfig):
    value: StrictInt = Field(description="Integer emitted by the node.")


class IntegerInput(NodeInput):
    pass


class IntegerOutput(NodeOutput):
    value: Annotated[
        StrictInt,
        Field(title="Value", description="The configured integer value."),
    ]


@VALUE.function_node(
    operator_id="value.integer",
    version=1,
    title="Integer",
    cache_policy=NodeCachePolicy.EXACT,
)
async def integer(config: IntegerConfig, _inputs: IntegerInput) -> IntegerOutput:
    """Holds a whole number you type, for a later step to read."""
    return IntegerOutput(value=config.value)


class ValueCorrectionEntry(BaseModel):
    """The one correction of a single output.

    A single output has no item to key on, so the correction stays applied after the
    step runs again (``source_id`` stays empty). ``based_on`` is the reading that was
    corrected, which Review compares with the current one to flag a new reading. The
    names never say ``artifact_id``: portable transfer drops config keys with that name.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    source_id: str | None = Field(default=None, min_length=1, max_length=64)
    based_on: str = Field(min_length=1, max_length=64)


class ApplyCorrectionConfig(NodeConfig):
    entries: list[ValueCorrectionEntry] = Field(
        default_factory=list,
        max_length=1,
        description="The correction, when there is one.",
        json_schema_extra=field_ui(hidden=True),
    )


class ApplyCorrectionInput(NodeInput):
    item: Annotated[
        Ref[Any],
        Binds("T"),
        Field(title="Output", description="The output your correction applies to."),
    ]
    corrected: Annotated[
        Ref[Any] | None,
        Binds("T"),
        Field(title="Corrected", description="The correction saved in Review."),
    ] = None


class ApplyCorrectionOutput(NodeOutput):
    item: Annotated[
        Ref[Any],
        Binds("T"),
        Field(title="Checked", description="The output with your correction."),
    ]


@VALUE.function_node(
    operator_id="value.apply_correction",
    version=1,
    title="Corrections",
    cache_policy=NodeCachePolicy.EXACT,
    # Review places this step after an explicit confirm; the step library does not.
    listed=False,
)
async def apply_correction(
    config: ApplyCorrectionConfig, inputs: ApplyCorrectionInput
) -> ApplyCorrectionOutput:
    """Your correction from Review, applied to the output."""
    corrections = 0 if inputs.corrected is None else 1
    if len(config.entries) != corrections:
        raise UserFacingNodeError(
            f"This step holds {len(config.entries)} corrections but {corrections} "
            "corrected outputs. Remove the correction in Review and save it again."
        )
    if inputs.corrected is None:
        return ApplyCorrectionOutput(item=inputs.item)
    return ApplyCorrectionOutput(item=inputs.corrected)


ApplyCorrectionNode = VALUE.nodes[-1].node_class
