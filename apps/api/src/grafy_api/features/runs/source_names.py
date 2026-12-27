"""Names of the origins bound to a Run's targets at admission."""

from collections.abc import Callable, Sequence
from uuid import UUID

from grafy_core.artifacts import ArtifactRefSequence
from grafy_core.kernel.expansion import upstream_closure
from grafy_core.kernel.instances import ExpandedGraph, InstanceKey
from grafy_core.kernel.project import CanvasDocument
from grafy_core.ports.runs import RunUnitOfWorkPort


async def snapshot_source_names(
    uow_factory: Callable[[], RunUnitOfWorkPort],
    workspace_id: UUID,
    document: CanvasDocument,
    graph: ExpandedGraph,
    targets: Sequence[InstanceKey],
) -> tuple[str, ...]:
    # Follow the demand, including cached dependencies. Expansion has already
    # replaced a called Graph's example inputs with the caller's actual values.
    reached = upstream_closure(graph, targets)
    titles = {card.id: card.title for card in document.cards if card.title}
    sources: dict[str | UUID, None] = {}
    for key in graph.order:
        if key not in reached:
            continue
        for origin in graph.instances[key].origins:
            value = origin.value
            refs = (
                value.item_refs if isinstance(value, ArtifactRefSequence) else (value,)
            )
            for index, ref in enumerate(refs):
                owner = (
                    origin.source_card_ids[index] if origin.source_card_ids else None
                )
                title = titles.get(owner) if owner else None
                sources[title or ref.artifact_id] = None

    ids = [source for source in sources if isinstance(source, UUID)]
    names: dict[UUID, str] = {}
    if ids:
        async with uow_factory() as uow:
            names = await uow.artifacts.get_source_names(workspace_id, ids)

    labels: dict[str, None] = {}
    for source in sources:
        name = source if isinstance(source, str) else names.get(source)
        if name:
            labels[name] = None
    return tuple(labels)
