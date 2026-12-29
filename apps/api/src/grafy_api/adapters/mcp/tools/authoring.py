"""Whole-Graph authoring and raw command batches.

``author_graph`` builds a Graph with ``GraphBuilder`` against the live node catalog
and writes it onto the shared canvas in one batch; the canvas tools (``grafy_api.adapters.mcp.tools.canvas``) make
the small edits a user makes by hand. ``apply_project_commands`` is the escape hatch
for any command the task-shaped tools do not cover.
"""

from collections.abc import Mapping
from typing import Annotated, Any, Final, Literal
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import (
    CardHandle,
    GraphBuilder,
    NodeHandle,
    place_new_items,
    replace_graph_contents,
)
from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence
from grafy_core.domain.collaboration import PROJECT_COMMAND_ADAPTER, ProjectCommand
from grafy_core.domain.graph_documents import GraphConversion, GraphPoint
from pydantic import Field, ValidationError

from grafy_api.adapters.mcp.context import (
    EDIT,
    IDEMPOTENT_EDIT,
    ToolModel,
    dump,
    grafy,
    new_graph_id,
    tool,
    type_key,
)


class PortRef(ToolModel):
    node: str = Field(description="Node id within the graph")
    port: str = Field(description="Port name on that node")


class ArtifactSpec(ToolModel):
    artifact_id: UUID
    artifact_type: str = Field(
        description="Artifact type with version, for example 'file.tiff@1'"
    )
    content_hash: str | None = Field(
        default=None,
        description=(
            "The artifact's sha256 (`artifact.sha256` in list_library). Omit it for "
            "a Library artifact and it is looked up"
        ),
    )


class NodeSpec(ToolModel):
    id: str = Field(description="Node id, unique on the whole canvas")
    operator_id: str
    operator_version: int | None = Field(
        default=None,
        description="Pin a version. When several exist, the default is the sole visible version.",
    )
    config: dict[str, Any] = Field(default_factory=dict)
    bindings: dict[str, str] = Field(
        default_factory=dict,
        description="Artifact type variable bindings, variable -> 'type@version'",
    )
    x: float | None = None
    y: float | None = None


class ConversionSpec(ToolModel):
    id: str
    version: int = Field(ge=1)


class ConnectionSpec(ToolModel):
    source: PortRef
    target: PortRef
    collection_mode: Literal["direct", "map"] = "direct"
    conversion_path: list[ConversionSpec] = Field(default_factory=list[ConversionSpec])


class OriginSpec(ToolModel):
    """Feed stored artifacts through a source card, created automatically if omitted."""

    target: PortRef
    artifacts: list[ArtifactSpec] = Field(
        min_length=1,
        description="One artifact, or several to form an ordered sequence",
    )
    as_sequence: bool = Field(
        default=False, description="Pass a single artifact as a one-item sequence"
    )
    card: str | None = Field(
        default=None, description="Id of a standalone card in `cards` that owns it"
    )
    collection_mode: Literal["direct", "map"] = "direct"
    conversion_path: list[ConversionSpec] = Field(default_factory=list[ConversionSpec])


class CardSpec(ToolModel):
    """An artifact card: shows a stored artifact, or follows one node output."""

    id: str = Field(
        description="Card id, unique on the canvas; must start with 'card-'"
    )
    artifacts: list[ArtifactSpec] = Field(
        default_factory=list[ArtifactSpec], description="Standalone card content"
    )
    follows: PortRef | None = Field(
        default=None, description="Output card: the node output it shows"
    )
    projection: list[str] = Field(
        default_factory=list, description="Nested field path shown by an output card"
    )
    x: float | None = None
    y: float | None = None


class CardBindingSpec(ToolModel):
    """Selecting rows or features on one card filters/highlights another."""

    source_card: str
    target_card: str
    fields: dict[str, str] = Field(
        min_length=1, description="source field -> target field that must be equal"
    )
    effects: list[Literal["filter", "highlight", "focus"]] = Field(
        default_factory=lambda: ["highlight", "focus"], min_length=1
    )


type Hashes = Mapping[UUID, str | None]


def artifact_ref(spec: ArtifactSpec, hashes: Hashes) -> ArtifactRef:
    """The exact reference: an origin naming a different hash is not the artifact."""
    content_hash = spec.content_hash
    if content_hash is None:
        if spec.artifact_id not in hashes:
            raise ToolError(
                f"Artifact {spec.artifact_id} is not in the Library; pass its "
                "content_hash"
            )
        content_hash = hashes[spec.artifact_id]
    return ArtifactRef.from_key(
        artifact_id=spec.artifact_id,
        key=type_key(spec.artifact_type),
        content_hash=content_hash,
    )


def artifact_value(
    specs: list[ArtifactSpec], hashes: Hashes, *, as_sequence: bool
) -> ArtifactRef | ArtifactRefSequence:
    refs = [artifact_ref(spec, hashes) for spec in specs]
    if len(refs) == 1 and not as_sequence:
        return refs[0]
    key = type_key(specs[0].artifact_type)
    for spec in specs[1:]:
        if type_key(spec.artifact_type) != key:
            raise ToolError("Every artifact in one sequence must share its type")
    return ArtifactRefSequence.from_key(key=key, item_refs=refs)


def needs_library_hashes(specs: list[ArtifactSpec]) -> bool:
    for spec in specs:
        if spec.content_hash is None:
            return True
    return False


def point(x: float | None, y: float | None) -> GraphPoint | None:
    if x is None or y is None:
        return None
    return GraphPoint(x=x, y=y)


def conversions(specs: list[ConversionSpec]) -> tuple[GraphConversion, ...]:
    return tuple(GraphConversion(id=spec.id, version=spec.version) for spec in specs)


def _add_nodes(builder: GraphBuilder, nodes: list[NodeSpec]) -> dict[str, NodeHandle]:
    handles: dict[str, NodeHandle] = {}
    for spec in nodes:
        handles[spec.id] = builder.add_catalog_node(
            spec.operator_id,
            spec.config,
            operator_version=spec.operator_version,
            bindings={name: type_key(value) for name, value in spec.bindings.items()},
            position=point(spec.x, spec.y),
            node_id=spec.id,
        )
    return handles


def _node(handles: Mapping[str, NodeHandle], ref: PortRef) -> NodeHandle:
    handle = handles.get(ref.node)
    if handle is None:
        raise ToolError(f"No node {ref.node!r} in this graph spec")
    return handle


def _card(cards: Mapping[str, CardHandle], card_id: str) -> CardHandle:
    card = cards.get(card_id)
    if card is None:
        raise ToolError(f"No card {card_id!r} in this graph spec")
    return card


def _mapped_inputs_first(connections: list[ConnectionSpec]) -> list[ConnectionSpec]:
    """The connections, with those mapped into a step before those that read it.

    The builder needs to know that a step runs once per item before its outputs
    can be connected as lists, and a spec may list its connections in any order.
    Direct connections keep their relative order, because a variadic input receives
    its values in that order.
    """
    mapped_into: dict[str, list[ConnectionSpec]] = {}
    for connection in connections:
        if connection.collection_mode == "map":
            mapped_into.setdefault(connection.target.node, []).append(connection)

    ordered: list[ConnectionSpec] = []

    def add(connection: ConnectionSpec) -> None:
        # Popped first, so a cycle ends here and the builder reports it.
        for feed in mapped_into.pop(connection.source.node, []):
            add(feed)
        if not any(added is connection for added in ordered):
            ordered.append(connection)

    for connection in connections:
        add(connection)
    return ordered


async def author_graph(
    project_id: UUID,
    nodes: list[NodeSpec],
    connections: list[ConnectionSpec] | None = None,
    origins: list[OriginSpec] | None = None,
    cards: list[CardSpec] | None = None,
    card_bindings: list[CardBindingSpec] | None = None,
    graph_id: Annotated[
        str | None,
        Field(description="The Graph to replace, or the id of a new one"),
    ] = None,
    graph_name: Annotated[
        str | None,
        Field(description="Name on the frame. Without graph_id: a new Graph"),
    ] = None,
    checkpoint: bool = True,
    open_inputs: Annotated[
        bool,
        Field(
            description=(
                "Leave required inputs unconnected; they become this Graph's inputs"
            )
        ),
    ] = False,
) -> dict[str, Any]:
    """Create or replace one named Graph on the canvas from a spec, validated against
    the catalog. Everything outside that Graph stays as it is.

    Nodes, connections and origins are checked for operator identity, config
    schema, port shapes and artifact types before anything is sent. The Graph is
    then written in one validated batch (add or replace) and, by default,
    checkpointed. Cards show artifacts on the canvas: give `artifacts` for a
    standalone card or `follows` for a card that shows a node output. An origin
    with artifacts gets a source card automatically. Give `card` to select a
    particular card. A list uses one card for the whole sequence. To change part
    of an existing Graph, use the canvas tools instead (add_nodes, connect, ...).

    Leave out `x` and `y`: a new Graph is laid out by its data flow on free canvas.
    When you replace a Graph, a node that keeps its id keeps its place, its wires to
    other Graphs and its results, and new ones go inside the frame. `arrange_canvas`
    tidies it afterwards. Notes in the Graph stay.

    For a Graph to run as one step, set `open_inputs`: whatever it leaves
    unconnected becomes its ports when a call node runs it (`add_call_node`).
    """
    if graph_id is None and graph_name is None:
        raise ToolError("Give graph_name for a new Graph, or graph_id to replace one")
    all_artifacts = [
        artifact
        for spec in [*(cards or []), *(origins or [])]
        for artifact in spec.artifacts
    ]
    async with grafy() as (client, workspace_id):
        hashes: dict[UUID, str | None] = {}
        if needs_library_hashes(all_artifacts):
            for item in await client.library.list(workspace_id):
                hashes[item.artifact.artifact_id] = item.artifact.sha256
        catalog = await client.catalog.get(workspace_id)
        builder = GraphBuilder(catalog)
        handles = _add_nodes(builder, nodes)
        card_handles: dict[str, CardHandle] = {}
        for card in cards or []:
            if (card.follows is None) == (not card.artifacts):
                raise ToolError(
                    f"Card {card.id!r} needs exactly one of artifacts or follows"
                )
            position = point(card.x, card.y)
            if card.follows is not None:
                card_handles[card.id] = builder.add_output_card(
                    _node(handles, card.follows).output(card.follows.port),
                    position=position,
                    projection=card.projection,
                    card_id=card.id,
                )
            else:
                card_handles[card.id] = builder.add_artifact_card(
                    artifact_value(card.artifacts, hashes, as_sequence=False),
                    position=position,
                    card_id=card.id,
                )
        # Before the connections: a mapped origin turns its step's outputs into the
        # lists a connection may read.
        for origin in origins or []:
            target = _node(handles, origin.target).input(origin.target.port)
            source = (
                _card(card_handles, origin.card)
                if origin.card is not None
                else artifact_value(
                    origin.artifacts, hashes, as_sequence=origin.as_sequence
                )
            )
            builder.place(
                target,
                source,
                conversion_path=conversions(origin.conversion_path),
                collection_mode=origin.collection_mode,
            )
        for connection in _mapped_inputs_first(connections or []):
            builder.connect(
                _node(handles, connection.source).output(connection.source.port),
                _node(handles, connection.target).input(connection.target.port),
                conversion_path=conversions(connection.conversion_path),
                collection_mode=connection.collection_mode,
            )
        for binding in card_bindings or []:
            _ = builder.bind_cards(
                _card(card_handles, binding.source_card),
                _card(card_handles, binding.target_card),
                binding.fields,
                effects=binding.effects,
            )
        contents = builder.build(open_inputs=open_inputs)
        unpositioned = {
            spec.id
            for spec in [*nodes, *(cards or [])]
            if point(spec.x, spec.y) is None
        }
        # Include implicit source cards in the same layout as the new nodes.
        unpositioned.update(
            card.id for card in contents.cards if card.id not in card_handles
        )
        head = await client.projects.head(workspace_id, project_id)
        canvas = head.document
        written_id = graph_id or new_graph_id(canvas, graph_name or "")
        after = replace_graph_contents(
            canvas,
            written_id,
            contents,
            name=graph_name,
            keep_place_of=unpositioned,
        )
        standing = {item.id for item in (*canvas.nodes, *canvas.cards)}
        after = place_new_items(after, unpositioned - standing, catalog)
        head = await client.projects.save_canvas(
            workspace_id, project_id, head=head, canvas=after, checkpoint=checkpoint
        )
    return {
        "project_id": str(head.project_id),
        "graph_id": written_id,
        "collaboration_sequence": head.collaboration_sequence,
        "checkpoint_revision": head.checkpoint_revision,
        "checkpointed": head.collaboration_sequence == head.checkpoint_sequence,
    }


async def apply_project_commands(
    project_id: UUID,
    commands: Annotated[
        list[dict[str, Any]],
        Field(
            min_length=1,
            description=(
                "Project commands, each with a `kind`: rename_project; create_graph, "
                "rename_graph, update_graph_style, move_empty_graph, "
                "assign_to_graph, dissolve_graph, remove_graph; add_node, "
                "duplicate_nodes, move_nodes, remove_nodes, refresh_node, "
                "update_node_configuration, update_node_layout, "
                "set_node_input_plugs, "
                "update_node_configuration_and_input_plugs, "
                "set_node_artifact_type_binding, "
                "clear_node_artifact_type_binding; add_edge, update_edge, "
                "remove_edges; add_origin, update_origin, remove_origins; "
                "add_card, update_card, move_cards, remove_cards; "
                "upsert_binding, remove_bindings; add_note, update_note, "
                "move_notes, remove_notes; upsert_view, remove_view; "
                "replace_canvas. Items name their Graph in `graph_id`, or null"
            ),
        ),
    ],
    checkpoint: bool = False,
) -> dict[str, Any]:
    """Apply raw project commands as one batch, accepted or rejected as a whole.

    For add_origin and update_origin, omit source_card_ids to have the SDK
    supply the source card. Use the saved origin from get_project as expected_origin.
    Prefer the canvas tools; this is for a command none of them covers.
    """
    try:
        parsed: list[ProjectCommand] = [
            PROJECT_COMMAND_ADAPTER.validate_python(command) for command in commands
        ]
    except ValidationError as exc:
        raise ToolError(f"Invalid project command: {exc}") from exc
    async with grafy() as (client, workspace_id):
        submitted = await client.projects.apply(
            workspace_id, project_id, parsed, checkpoint=checkpoint
        )
    return {
        "receipt": dump(submitted.receipt),
        "collaboration_sequence": submitted.head.collaboration_sequence,
        "checkpoint_revision": submitted.head.checkpoint_revision,
    }


async def checkpoint_project(project_id: UUID) -> dict[str, Any]:
    """Record the live head as a new immutable checkpoint (a restore point)."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        if head.collaboration_sequence == head.checkpoint_sequence:
            return {"checkpoint_revision": head.checkpoint_revision, "new": False}
        head = await client.projects.checkpoint(workspace_id, project_id, head=head)
    return {"checkpoint_revision": head.checkpoint_revision, "new": True}


TOOLS: Final = (
    tool(author_graph, EDIT, tags={"authoring"}),
    tool(apply_project_commands, EDIT, tags={"authoring"}),
    tool(checkpoint_project, IDEMPOTENT_EDIT, tags={"authoring", "history"}),
)
