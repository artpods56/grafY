import asyncio
from typing import Annotated, Any, final, override

from pydantic import Field

from grafy_core.artifacts import NoConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.contracts.table import Table
from grafy_core.nodes import (
    Binds,
    Node,
    NodeExecutionContext,
    RefSequence,
)
from grafy_core.plugins import NodeCachePolicy
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_workbench.sequence.declaration import SEQUENCES
from grafy_workbench.sequence_index import sequence_filenames, sequence_table


class SequenceToTableInput(NodeInput):
    items: Annotated[RefSequence[Any], Binds("T"), Field(title="Ordered list")]


class SequenceToTableOutput(NodeOutput):
    table: Table = Field(title="Items")


def _index(names: list[str | None]) -> tuple[Table, list[PortExplicitLineage]]:
    table = sequence_table(names)
    # Each input is a separate artifact. Item zero identifies that whole member.
    mappings = [
        PortExplicitLineage(
            input_port="items", input_index=i, item_kind="item", pairs=((i, 0),)
        )
        for i in range(len(names))
    ]
    return table, mappings


@SEQUENCES.node(
    operator_id="sequence.to_table",
    version=1,
    title="List items in a table",
    cache_policy=NodeCachePolicy.EXACT,
    factory=lambda ctx: SequenceToTableNode(ctx.values),
)
@final
class SequenceToTableNode(Node[NoConfig, SequenceToTableInput, SequenceToTableOutput]):
    """List each item's position starting at 1 and its original filename when available. Join on position to follow the source items in Stage."""

    def __init__(self, values: ArtifactValues | None) -> None:
        self._values = values

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: NoConfig,
        inputs: SequenceToTableInput,
        /,
    ) -> SequenceToTableOutput:
        names = await sequence_filenames(
            inputs.items, self._values, context.workspace_id
        )
        table, mappings = await asyncio.to_thread(_index, names)
        context.record_lineage("table", output_kind="row", mappings=mappings)
        return SequenceToTableOutput(table=table)
