"""The Corrections step of a single output: ``value.apply_correction@1`` (spec §8.3).

A single output has one item, so its correction stays applied after the producer runs
again; Review compares ``based_on`` with the new reading to flag it.
"""

from uuid import UUID, uuid4

import pytest

from grafy_core.artifacts import ArtifactRef, ArtifactTypeKey
from grafy_core.nodes import NodeExecutionContext, PortShape
from grafy_core.plugins import NodeCachePolicy, PluginRegistry
from grafy_core.runtime.execution import NodeRunError, NodeRuntime
from grafy_core.runtime.materialization import InputMaterializer
from grafy_core.runtime.persistence import OutputPersister, PersistedNodeOutput
from grafy_workbench.value.plugin import VALUE
from grafy_workbench.value.nodes import ApplyCorrectionNode

WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000902")
TEXT = ArtifactTypeKey("example.text", 1)


def _ref() -> ArtifactRef:
    return ArtifactRef.from_key(artifact_id=uuid4(), key=TEXT)


async def _apply(
    item: ArtifactRef,
    corrected: ArtifactRef | None,
    entries: list[dict[str, object]],
) -> ArtifactRef:
    inputs: dict[str, object] = {"item": item}
    if corrected is not None:
        inputs["corrected"] = corrected
    result = await NodeRuntime(
        materializer=InputMaterializer(), persister=OutputPersister()
    ).run_node(
        ApplyCorrectionNode(),
        NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="corrections"),
        inputs,
        {"entries": entries},
        artifact_type_bindings={"T": TEXT},
    )
    assert isinstance(result, PersistedNodeOutput)
    output = result["item"]
    assert isinstance(output, ArtifactRef)
    return output


def test_the_step_is_a_cached_single_step_with_hidden_entries() -> None:
    registry = PluginRegistry()
    registry.install(VALUE)
    registry.freeze()
    registration = registry.node_registration("value.apply_correction", 1)

    assert registration.title == "Corrections"
    assert registration.cache_policy is NodeCachePolicy.EXACT
    assert registration.listed is False
    ports = ApplyCorrectionNode.input_contract.ports
    assert ports["item"].required is True
    assert ports["item"].shape is PortShape.ONE
    assert ports["corrected"].required is False
    assert ports["corrected"].accepts == ports["item"].accepts
    output = ApplyCorrectionNode.output_contract.ports["item"]
    assert output.produces == ports["item"].accepts
    schema = ApplyCorrectionNode.config_contract.model.model_json_schema()
    assert schema["properties"]["entries"]["x-grafy-hidden"] is True
    assert schema["properties"]["entries"]["maxItems"] == 1


async def test_the_correction_replaces_the_output_and_stays_after_a_new_reading() -> (
    None
):
    first, fixed, second = _ref(), _ref(), _ref()
    entries: list[dict[str, object]] = [{"based_on": str(first.artifact_id)}]

    assert await _apply(first, fixed, entries) == fixed
    assert await _apply(second, fixed, entries) == fixed


async def test_no_correction_passes_the_output_through() -> None:
    item = _ref()

    assert await _apply(item, None, []) == item


@pytest.mark.parametrize("with_corrected", [True, False])
async def test_the_entry_and_the_corrected_output_must_line_up(
    with_corrected: bool,
) -> None:
    entries: list[dict[str, object]] = (
        [] if with_corrected else [{"based_on": str(uuid4())}]
    )

    with pytest.raises(NodeRunError, match="Remove the correction in Review"):
        await _apply(_ref(), _ref() if with_corrected else None, entries)
