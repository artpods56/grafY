"""The value types of a Project's one canvas: Graphs, steps, wires and cards.

They carry no revision and no filing. ``grafy_core.kernel.project.CanvasDocument``
holds them and owns the rules that span them, and the object that owns the document
is ``grafy_core.domain.projects.Project``.
"""

from collections.abc import Mapping, Set as AbstractSet
from math import isfinite
from types import MappingProxyType
from typing import Annotated, ClassVar, Literal, Self, cast

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
    field_serializer,
    field_validator,
    model_validator,
)

from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.artifacts.conversion_types import MAX_ARTIFACT_CONVERSION_HOPS
from grafy_core.contracts.value_filters import MAX_VALUE_FILTERS, ArtifactValueFilter

GraphIdentifier = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=255),
]


class GraphValue(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(
        extra="forbid",
        frozen=True,
        allow_inf_nan=False,
    )

    def __deepcopy__(self, memo: dict[int, object] | None = None) -> Self:
        """A frozen value has nothing to isolate, so a copy is the value itself.

        Its mappings are read-only proxies, which ``deepcopy`` cannot copy, and no holder
        can change what it shares: that is what lets a store keep a head by copying it.
        """
        del memo
        return self


class GraphPoint(GraphValue):
    x: float
    y: float


# Shared ceiling for layout axes: common browser/GPU max texture dimension.
# Larger DOM layers can fail to composite. Floors keep node chrome usable.
GRAPH_LAYOUT_DIMENSION_MAX = 16_384


def validate_graph_layout_dimensions(
    width: float | None,
    body_height: float | None,
    appendix_height: float | None,
) -> None:
    if width is None and body_height is None and appendix_height is None:
        raise ValueError(
            "Saved graph node layout must set at least one of width, "
            "body_height, or appendix_height"
        )


class GraphNodeLayout(GraphValue):
    """Canvas chrome sizes for a node shell and its artifact appendix."""

    width: float | None = Field(default=None, ge=260, le=GRAPH_LAYOUT_DIMENSION_MAX)
    body_height: float | None = Field(
        default=None, ge=96, le=GRAPH_LAYOUT_DIMENSION_MAX
    )
    appendix_height: float | None = Field(
        default=None, ge=120, le=GRAPH_LAYOUT_DIMENSION_MAX
    )

    @model_validator(mode="after")
    def require_at_least_one_dimension(self) -> Self:
        validate_graph_layout_dimensions(
            self.width, self.body_height, self.appendix_height
        )
        return self


class GraphPresentationCardLayout(GraphValue):
    """Canvas chrome sizes for an artifact card."""

    width: float | None = Field(default=None, ge=150, le=GRAPH_LAYOUT_DIMENSION_MAX)
    body_height: float | None = Field(
        default=None, ge=75, le=GRAPH_LAYOUT_DIMENSION_MAX
    )
    appendix_height: float | None = Field(
        default=None, ge=120, le=GRAPH_LAYOUT_DIMENSION_MAX
    )

    @model_validator(mode="after")
    def require_at_least_one_dimension(self) -> Self:
        validate_graph_layout_dimensions(
            self.width, self.body_height, self.appendix_height
        )
        return self


def _freeze_json(value: object) -> object:
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        if not isfinite(value):
            raise ValueError("Saved graph config numbers must be finite")
        return value
    if isinstance(value, Mapping):
        frozen: dict[str, object] = {}
        mapping = cast(Mapping[object, object], value)
        for key, item in mapping.items():
            if not isinstance(key, str):
                raise ValueError("Saved graph config object keys must be strings")
            frozen[key] = _freeze_json(item)
        return MappingProxyType(frozen)
    if isinstance(value, (list, tuple)):
        sequence = cast(list[object] | tuple[object, ...], value)
        return tuple(_freeze_json(item) for item in sequence)
    raise ValueError(
        f"Saved graph config values must be JSON-compatible, got {type(value).__name__}"
    )


def _thaw_json(value: object) -> object:
    if isinstance(value, Mapping):
        mapping = cast(Mapping[str, object], value)
        return {key: _thaw_json(item) for key, item in mapping.items()}
    if isinstance(value, tuple):
        sequence = cast(tuple[object, ...], value)
        return [_thaw_json(item) for item in sequence]
    return value


class GraphInputPlug(GraphValue):
    id: GraphIdentifier
    port: GraphIdentifier


class GraphArtifactTypeBinding(GraphValue):
    variable: GraphIdentifier
    artifact_type: ArtifactTypeKey

    @field_validator("artifact_type", mode="before")
    @classmethod
    def validate_artifact_type_shape(cls, value: object) -> object:
        if not isinstance(value, Mapping):
            return value
        raw = cast(Mapping[object, object], value)
        expected_fields = {"id", "schema_version"}
        if set(raw) != expected_fields:
            raise ValueError(
                "Saved graph artifact type binding must contain exactly id and "
                "schema_version"
            )
        return dict(raw)

    @field_validator("artifact_type")
    @classmethod
    def validate_artifact_type_key(
        cls,
        value: ArtifactTypeKey,
    ) -> ArtifactTypeKey:
        if value.id.strip() == "":
            raise ValueError("Saved graph bound artifact type id must not be empty")
        if value.id != value.id.strip():
            raise ValueError(
                "Saved graph bound artifact type id must not have surrounding "
                "whitespace"
            )
        if len(value.id) > 255:
            raise ValueError(
                "Saved graph bound artifact type id must be at most 255 characters"
            )
        if value.schema_version < 1:
            raise ValueError(
                "Saved graph bound artifact type schema version must be positive"
            )
        return value


GRAPH_NAME_MAX_LENGTH = 160

GraphName = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=GRAPH_NAME_MAX_LENGTH
    ),
]
RefreshGeneration = Annotated[int, Field(ge=0, strict=True)]


def _upper_color(value: object) -> object:
    return value.upper() if isinstance(value, str) else value


AnnotationColor = Annotated[
    str,
    BeforeValidator(_upper_color),
    StringConstraints(pattern=r"^#[0-9A-F]{6}$"),
]
DEFAULT_ANNOTATION_COLOR = "#475569"


class CanvasGraph(GraphValue):
    """A named frame on the canvas, and what a call node or a live tool runs.

    Its members name it in ``graph_id``, and its frame is drawn around them.
    ``empty_position`` is the frame's top-left corner while it has no member.
    """

    id: GraphIdentifier
    name: GraphName
    color: AnnotationColor = DEFAULT_ANNOTATION_COLOR
    empty_position: GraphPoint | None = None


GraphNodeKind = Literal["builtin", "module", "call"]


class CanvasNodeDraft(GraphValue):
    """A step to add. Without a position the canvas finds it a free place."""

    kind: GraphNodeKind
    id: GraphIdentifier
    operator_id: GraphIdentifier
    operator_version: int = Field(ge=1)
    graph_id: GraphIdentifier | None = None
    config: Mapping[str, object] = Field(default_factory=dict)
    position: GraphPoint | None = None
    layout: GraphNodeLayout | None = None
    input_plugs: tuple[GraphInputPlug, ...] = ()
    artifact_type_bindings: tuple[GraphArtifactTypeBinding, ...] = ()
    refresh_generation: RefreshGeneration = 0

    @field_validator("config")
    @classmethod
    def freeze_config(
        cls,
        value: Mapping[str, object],
    ) -> Mapping[str, object]:
        frozen = _freeze_json(value)
        if not isinstance(frozen, Mapping):
            raise ValueError("Saved graph node config must be an object")
        return cast(Mapping[str, object], frozen)

    @field_serializer("config")
    def serialize_config(self, value: Mapping[str, object]) -> dict[str, object]:
        thawed = _thaw_json(value)
        if not isinstance(thawed, dict):
            raise ValueError("Saved graph node config must be an object")
        return cast(dict[str, object], thawed)

    def config_dict(self) -> dict[str, object]:
        thawed = _thaw_json(self.config)
        if not isinstance(thawed, dict):
            raise ValueError("Saved graph node config must be an object")
        return cast(dict[str, object], thawed)

    @model_validator(mode="after")
    def validate_artifact_type_bindings(self) -> Self:
        variables = [binding.variable for binding in self.artifact_type_bindings]
        if len(variables) != len(set(variables)):
            raise ValueError(
                "Saved graph node artifact type binding variables must be unique"
            )
        return self

    def artifact_type_binding_map(self) -> dict[str, ArtifactTypeKey]:
        return {
            binding.variable: binding.artifact_type
            for binding in self.artifact_type_bindings
        }


class CanvasNode(CanvasNodeDraft):
    """One step. ``graph_id`` names the Graph it belongs to; None is a loose step.

    A call node has ``kind == "call"``, the called Graph's id in ``operator_id``
    and ``operator_version == 1``.
    """

    # Every value here is frozen, so narrowing the draft's field is safe.
    position: GraphPoint  # pyright: ignore[reportIncompatibleVariableOverride, reportGeneralTypeIssues]


class GraphProjection(GraphValue):
    path: tuple[GraphIdentifier, ...] = Field(min_length=1)


class GraphConversion(GraphValue):
    id: GraphIdentifier
    version: int = Field(ge=1)


class CanvasEdge(GraphValue):
    """A wire between two steps. Its ends may belong to different Graphs."""

    id: GraphIdentifier
    enabled: bool = True
    from_node: GraphIdentifier
    from_port: GraphIdentifier
    to_node: GraphIdentifier
    to_port: GraphIdentifier
    to_plug: GraphIdentifier | None = None
    collection_mode: Literal["direct", "map"] = "direct"
    projection: GraphProjection | None = None
    conversion_path: tuple[GraphConversion, ...] = Field(
        default=(),
        max_length=MAX_ARTIFACT_CONVERSION_HOPS,
    )
    route_offset: GraphPoint | None = None


OriginRole = Literal["constant", "example"]


class CanvasOrigin(GraphValue):
    """Exact artifact value held on one node input with no incoming edge.

    A ``constant`` is part of the Graph the step belongs to. An ``example`` feeds the
    step on the canvas only, so a call and a live tool see that input as open.
    """

    id: GraphIdentifier
    to_node: GraphIdentifier
    to_port: GraphIdentifier
    to_plug: GraphIdentifier | None = None
    value: ArtifactRef | ArtifactRefSequence
    role: OriginRole = "constant"
    # One owner per reference; None marks a cardless contribution: a Library item,
    # or a corrected artifact a Corrections step reads (ADR 0028).
    source_card_ids: tuple[GraphIdentifier | None, ...] | None = None
    collection_mode: Literal["direct", "map"] = "direct"
    conversion_path: tuple[GraphConversion, ...] = Field(
        default=(),
        max_length=MAX_ARTIFACT_CONVERSION_HOPS,
    )

    @model_validator(mode="after")
    def validate_source_card_ids(self) -> Self:
        if self.source_card_ids is None:
            return self
        count = (
            len(self.value.item_refs)
            if isinstance(self.value, ArtifactRefSequence)
            else 1
        )
        if len(self.source_card_ids) != count:
            raise ValueError(
                "source_card_ids must have one owner per artifact reference"
            )
        return self


def graph_input_slot(
    *,
    to_node: str,
    to_port: str,
    to_plug: str | None,
) -> tuple[str, str]:
    """Identify one satisfiable input position for an edge or origin."""
    return (to_node, to_plug if to_plug is not None else to_port)


class CardSourceOutput(GraphValue):
    """A card showing what one output port of a step produced."""

    kind: Literal["output"] = "output"
    node_id: GraphIdentifier
    port: GraphIdentifier
    # Optional field projection applied when previewing the output.
    projection: GraphProjection | None = None
    # Visual routing adjustment from the wire's natural midpoint.
    route_offset: GraphPoint | None = None


class CardSourceArtifact(GraphValue):
    """A card showing stored artifacts, which runs nothing.

    One reference shows one artifact; a sequence shows them in the order the card
    passes them on. The reference is kept even when the artifact is gone, so the card
    can show a missing state until the user removes it.
    """

    kind: Literal["artifact"] = "artifact"
    artifact_ref: ArtifactRef | ArtifactRefSequence


CardSource = Annotated[
    CardSourceOutput | CardSourceArtifact,
    Field(discriminator="kind"),
]


class CanvasCardDraft(GraphValue):
    """A card to add. Without a position the canvas finds it a free place."""

    id: GraphIdentifier
    graph_id: GraphIdentifier | None = None
    position: GraphPoint | None = None
    layout: GraphPresentationCardLayout | None = None
    mode: str | None = Field(default=None, max_length=255)
    title: str | None = Field(default=None, max_length=160)
    source: CardSource | None = None

    @field_validator("title", mode="before")
    @classmethod
    def normalize_title(cls, value: object) -> object:
        if isinstance(value, str):
            stripped = value.strip()
            return stripped or None
        return value

    @field_validator("id")
    @classmethod
    def validate_card_id(cls, value: str) -> str:
        if not value.startswith("card-"):
            raise ValueError("Card id must start with 'card-'")
        return value


class CanvasCard(CanvasCardDraft):
    """A card on the canvas. ``graph_id`` only puts it inside a Graph's frame."""

    position: GraphPoint  # pyright: ignore[reportIncompatibleVariableOverride, reportGeneralTypeIssues]


class GraphAnnotationLayout(GraphValue):
    """Axis-aligned size for a note on the canvas."""

    width: float = Field(ge=24, le=GRAPH_LAYOUT_DIMENSION_MAX)
    height: float = Field(ge=24, le=GRAPH_LAYOUT_DIMENSION_MAX)


class CanvasNote(GraphValue):
    """A text note. ``graph_id`` only puts it inside a Graph's frame."""

    id: GraphIdentifier
    graph_id: GraphIdentifier | None = None
    position: GraphPoint
    layout: GraphAnnotationLayout
    text: str = Field(default="", max_length=8_000)
    color: AnnotationColor = DEFAULT_ANNOTATION_COLOR

    @field_validator("id")
    @classmethod
    def validate_note_id(cls, value: str) -> str:
        if not value.startswith(("annotation-", "note-")):
            raise ValueError("Note id must start with 'annotation-' or 'note-'")
        return value


class GraphPresentationBindingMapping(GraphValue):
    source_field: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)
    ]
    target_field: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)
    ]


class GraphPresentationBinding(GraphValue):
    id: GraphIdentifier
    source_card_id: GraphIdentifier
    target_card_id: GraphIdentifier
    mappings: tuple[GraphPresentationBindingMapping, ...] = Field(max_length=8)
    effects: tuple[Literal["filter", "highlight", "focus"], ...] = Field(
        min_length=1,
        max_length=3,
    )
    empty_selection: Literal["show_all"] = "show_all"

    @field_validator("id")
    @classmethod
    def validate_binding_id(cls, value: str) -> str:
        if not value.startswith("card-binding-"):
            raise ValueError("Presentation binding id must start with 'card-binding-'")
        return value

    @model_validator(mode="after")
    def validate_binding_endpoints(self) -> Self:
        if self.source_card_id == self.target_card_id:
            raise ValueError("Presentation binding cannot target its source card")
        if len(self.effects) != len(set(self.effects)):
            raise ValueError("Presentation binding effects must be unique")
        return self


GRAPH_PRESENTATION_VIEW_TITLE_MAX_LENGTH = 120
GRAPH_PRESENTATION_VIEW_MODE_MAX_LENGTH = 64
GRAPH_PRESENTATION_VIEW_MAX_PANES = 8
PROJECT_VIEWS_MAX_COUNT = 100
GRAPH_PRESENTATION_VIEW_MIN_RATIO = 0.2
GRAPH_PRESENTATION_VIEW_MAX_RATIO = 0.8
# Matches the web's MAX_VISIBLE_COLUMN_COUNT.
GRAPH_PRESENTATION_VIEW_VISIBLE_COLUMNS_MAX_COUNT = 100
GRAPH_PRESENTATION_VIEW_COLUMN_ID_MAX_LENGTH = 255


class GraphPresentationViewSplitLeaf(GraphValue):
    kind: Literal["leaf"] = "leaf"
    pane_id: GraphIdentifier


class GraphPresentationViewSplitBranch(GraphValue):
    # Recursive models otherwise emit identical -Input/-Output schema duplicates in
    # Pydantic's OpenAPI pass, which cascades up through ProjectView and
    # CanvasDocument. Input and output shapes here are identical.
    model_config: ClassVar[ConfigDict] = ConfigDict(
        extra="forbid",
        frozen=True,
        allow_inf_nan=False,
        json_schema_mode_override="validation",
    )

    kind: Literal["split"] = "split"
    id: GraphIdentifier
    axis: Literal["row", "col"]
    ratio: float = Field(
        default=0.5,
        ge=GRAPH_PRESENTATION_VIEW_MIN_RATIO,
        le=GRAPH_PRESENTATION_VIEW_MAX_RATIO,
    )
    first: "GraphPresentationViewSplitNode"
    second: "GraphPresentationViewSplitNode"


GraphPresentationViewSplitNode = Annotated[
    GraphPresentationViewSplitLeaf | GraphPresentationViewSplitBranch,
    Field(discriminator="kind"),
]
GraphPresentationViewSplitBranch.model_rebuild()


class GraphPresentationViewPaneSourceOutput(GraphValue):
    kind: Literal["output"] = "output"
    node_id: GraphIdentifier
    port: GraphIdentifier


class GraphPresentationViewPaneSourceCard(GraphValue):
    kind: Literal["card"] = "card"
    card_id: GraphIdentifier


class GraphPresentationViewPaneSourceNode(GraphValue):
    kind: Literal["node"] = "node"
    node_id: GraphIdentifier


class GraphPresentationViewPaneSourceDecisionQueue(GraphValue):
    kind: Literal["decision-queue"] = "decision-queue"
    node_id: GraphIdentifier


GraphPresentationViewColumnId = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=GRAPH_PRESENTATION_VIEW_COLUMN_ID_MAX_LENGTH,
    ),
]


class GraphPresentationViewPaneSourceLiveTool(GraphValue):
    """A pane that runs one Graph, or one step, on what the user points at."""

    kind: Literal["live-tool"] = "live-tool"
    graph_id: GraphIdentifier | None = None
    node_id: GraphIdentifier | None = None
    target_map_pane_ids: tuple[GraphIdentifier, ...] | None = Field(
        default=None, max_length=GRAPH_PRESENTATION_VIEW_MAX_PANES
    )
    paused: bool = Field(default_factory=bool)
    query_name_column: GraphPresentationViewColumnId | None = None
    query_lon_column: GraphPresentationViewColumnId | None = None
    query_lat_column: GraphPresentationViewColumnId | None = None
    # Look up by name alone: the query sends no coordinates even when the item
    # table has columns for them.
    query_ignore_coordinates: bool = Field(default_factory=bool)
    output_port: GraphIdentifier | None = None
    # Which column of a result table plays each role, for a tool whose table
    # names them differently. None leaves the choice to the client.
    output_id_column: GraphPresentationViewColumnId | None = None
    output_label_column: GraphPresentationViewColumnId | None = None
    output_lon_column: GraphPresentationViewColumnId | None = None
    output_lat_column: GraphPresentationViewColumnId | None = None

    @model_validator(mode="after")
    def validate_tool(self) -> Self:
        if self.graph_id is None and self.node_id is None:
            raise ValueError("A live tool needs a graph_id or node_id")
        targets = self.target_map_pane_ids or ()
        if len(set(targets)) != len(targets):
            raise ValueError("Live tool target map pane ids must be unique")
        return self


class GraphPresentationViewPaneSourceReviewSlot(GraphValue):
    kind: Literal["review-slot"] = "review-slot"
    role: Literal["source", "output"]


class GraphPresentationViewPaneSourceFlow(GraphValue):
    kind: Literal["flow"] = "flow"


GraphPresentationViewPaneSource = Annotated[
    GraphPresentationViewPaneSourceOutput
    | GraphPresentationViewPaneSourceCard
    | GraphPresentationViewPaneSourceNode
    | GraphPresentationViewPaneSourceDecisionQueue
    | GraphPresentationViewPaneSourceLiveTool
    | GraphPresentationViewPaneSourceReviewSlot
    | GraphPresentationViewPaneSourceFlow,
    Field(discriminator="kind"),
]

GraphPresentationViewSyncMode = Literal["follow", "filter", "off"]


class GraphPresentationViewPane(GraphValue):
    id: GraphIdentifier
    source: GraphPresentationViewPaneSource
    mode: str | None = Field(
        default=None, max_length=GRAPH_PRESENTATION_VIEW_MODE_MAX_LENGTH
    )
    sync_mode: GraphPresentationViewSyncMode | None = None
    # The pane's ordered visible table columns; None means "the renderer's
    # default", and an explicit empty list normalizes to that same None.
    visible_columns: tuple[GraphPresentationViewColumnId, ...] | None = Field(
        default=None,
        max_length=GRAPH_PRESENTATION_VIEW_VISIBLE_COLUMNS_MAX_COUNT,
    )

    filters: tuple[ArtifactValueFilter, ...] | None = Field(
        default=None,
        max_length=MAX_VALUE_FILTERS,
        description="Table conditions combined with AND. Omit value for is_empty and is_not_empty.",
    )

    @field_validator("filters")
    @classmethod
    def normalize_filters(
        cls, value: tuple[ArtifactValueFilter, ...] | None
    ) -> tuple[ArtifactValueFilter, ...] | None:
        return value or None

    @field_validator("mode", mode="before")
    @classmethod
    def normalize_mode(cls, value: object) -> object:
        if isinstance(value, str):
            stripped = value.strip()
            return stripped or None
        return value

    @field_validator("visible_columns", mode="after")
    @classmethod
    def validate_visible_columns(
        cls, value: tuple[str, ...] | None
    ) -> tuple[str, ...] | None:
        if value is None:
            return None
        if not value:
            return None
        if len(value) != len(set(value)):
            raise ValueError(
                "Presentation view pane visible_columns must not repeat a column id"
            )
        return value


GraphPresentationViewCoordinatorKind = Literal[
    "none", "sequence-review", "decision-queue"
]


class ProjectView(GraphValue):
    """A saved layout of panes over the Project's results."""

    id: GraphIdentifier
    title: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True,
            min_length=1,
            max_length=GRAPH_PRESENTATION_VIEW_TITLE_MAX_LENGTH,
        ),
    ]
    root: GraphPresentationViewSplitNode
    panes: tuple[GraphPresentationViewPane, ...] = Field(
        min_length=1, max_length=GRAPH_PRESENTATION_VIEW_MAX_PANES
    )
    coordinator_kind: GraphPresentationViewCoordinatorKind = "none"
    coordinator_node_id: GraphIdentifier | None = None
    coordinator_port: GraphIdentifier | None = None

    @field_validator("id")
    @classmethod
    def validate_view_id(cls, value: str) -> str:
        if not value.startswith("view-"):
            raise ValueError("Presentation view id must start with 'view-'")
        return value

    @model_validator(mode="after")
    def validate_split_and_coordinator(self) -> Self:
        pane_ids = [pane.id for pane in self.panes]
        if len(pane_ids) != len(set(pane_ids)):
            raise ValueError(f"Presentation view {self.id} pane ids must be unique")
        known_pane_ids = set(pane_ids)
        for pane in self.panes:
            if pane.source.kind != "live-tool":
                continue
            for target in pane.source.target_map_pane_ids or ():
                if target == pane.id or target not in known_pane_ids:
                    raise ValueError(
                        f"Live tool {pane.id} has invalid target pane {target}"
                    )
        leaf_pane_ids: set[str] = set()
        split_ids: set[str] = set()
        stack: list[GraphPresentationViewSplitNode] = [self.root]
        while stack:
            node = stack.pop()
            if node.kind == "leaf":
                if node.pane_id in leaf_pane_ids:
                    raise ValueError(
                        f"Presentation view {self.id} places pane {node.pane_id} "
                        "in more than one split leaf"
                    )
                leaf_pane_ids.add(node.pane_id)
            else:
                if node.id in split_ids:
                    raise ValueError(
                        f"Presentation view {self.id} has duplicate split id {node.id}"
                    )
                split_ids.add(node.id)
                stack.append(node.first)
                stack.append(node.second)
        if split_ids & known_pane_ids:
            raise ValueError(
                f"Presentation view {self.id} split ids must not collide with pane ids"
            )
        orphan_pane_ids = known_pane_ids - leaf_pane_ids
        if orphan_pane_ids:
            raise ValueError(
                f"Presentation view {self.id} pane {sorted(orphan_pane_ids)[0]} is "
                "not placed in the view's split tree"
            )
        dangling_leaf_pane_ids = leaf_pane_ids - known_pane_ids
        if dangling_leaf_pane_ids:
            raise ValueError(
                f"Presentation view {self.id} split tree references missing pane "
                f"{sorted(dangling_leaf_pane_ids)[0]}"
            )
        if self.coordinator_kind == "none":
            if (
                self.coordinator_node_id is not None
                or self.coordinator_port is not None
            ):
                raise ValueError(
                    f"Presentation view {self.id} without a coordinator must not "
                    "name one"
                )
        elif self.coordinator_kind == "decision-queue":
            if self.coordinator_node_id is None or self.coordinator_port is not None:
                raise ValueError(
                    f"Presentation view {self.id} decision-queue coordinator "
                    "needs a node and no port"
                )
        elif self.coordinator_node_id is None or self.coordinator_port is None:
            raise ValueError(
                f"Presentation view {self.id} sequence-review coordinator needs "
                "a node and a port"
            )
        return self


def pane_source_node_id(
    source: GraphPresentationViewPaneSource,
) -> GraphIdentifier | None:
    """The step a pane points at; a card, a review slot and a flow tile have none."""
    if (
        source.kind == "output"
        or source.kind == "node"
        or source.kind == "decision-queue"
        or source.kind == "live-tool"
    ):
        return source.node_id
    return None


def _prune_split_node(
    node: GraphPresentationViewSplitNode,
    dropped_pane_ids: set[str],
) -> GraphPresentationViewSplitNode | None:
    """The split tree without its dropped panes, collapsing empty branches."""
    if node.kind == "leaf":
        return None if node.pane_id in dropped_pane_ids else node
    first = _prune_split_node(node.first, dropped_pane_ids)
    second = _prune_split_node(node.second, dropped_pane_ids)
    if first is None:
        return second
    if second is None:
        return first
    return node.model_copy(update={"first": first, "second": second})


def _prune_map_targets(
    pane: GraphPresentationViewPane, dropped: set[str]
) -> GraphPresentationViewPane:
    source = pane.source
    if source.kind != "live-tool" or not source.target_map_pane_ids:
        return pane
    # An empty tuple means results only. None would opt back into automatic targeting.
    targets = tuple(
        target for target in source.target_map_pane_ids if target not in dropped
    )
    return pane.model_copy(
        update={"source": source.model_copy(update={"target_map_pane_ids": targets})}
    )


def _named_result_cards(
    cards: tuple[CanvasCard, ...],
) -> dict[tuple[str, str], str | None]:
    """Only a uniquely named card showing the entire output can stand in for it."""
    card_by_output: dict[tuple[str, str], str | None] = {}
    for card in cards:
        source = card.source
        if not card.title or source is None or source.kind != "output":
            continue
        if source.projection is not None:
            continue
        key = (source.node_id, source.port)
        card_by_output[key] = None if key in card_by_output else card.id
    return card_by_output


def prune_views(
    views: tuple[ProjectView, ...],
    *,
    cards: tuple[CanvasCard, ...],
    removed_node_ids: AbstractSet[str] = frozenset(),
    removed_card_ids: AbstractSet[str] = frozenset(),
    removed_graph_ids: AbstractSet[str] = frozenset(),
) -> tuple[ProjectView, ...]:
    """The views without the panes that lost what they show.

    ``cards`` are the cards as they were before the removal, still naming their
    sources: an output pane whose step goes away moves to the card that shows it.
    """
    card_by_output = _named_result_cards(cards)
    pruned: list[ProjectView] = []
    for view in views:
        lost_coordinator = (
            view.coordinator_node_id is not None
            and view.coordinator_node_id in removed_node_ids
        )
        if lost_coordinator:
            view = view.model_copy(
                update={
                    "coordinator_kind": "none",
                    "coordinator_node_id": None,
                    "coordinator_port": None,
                }
            )
        dropped_pane_ids: set[str] = set()
        rebound: dict[str, GraphPresentationViewPane] = {}
        for pane in view.panes:
            source = pane.source
            if source.kind == "review-slot" and lost_coordinator:
                dropped_pane_ids.add(pane.id)
                continue
            if source.kind == "output" and source.node_id in removed_node_ids:
                card_id = card_by_output.get((source.node_id, source.port))
                if card_id is not None and card_id not in removed_card_ids:
                    rebound[pane.id] = pane.model_copy(
                        update={
                            "source": GraphPresentationViewPaneSourceCard(
                                card_id=card_id
                            )
                        }
                    )
                    continue
            if source.kind == "card" and source.card_id in removed_card_ids:
                dropped_pane_ids.add(pane.id)
            if source.kind == "live-tool" and source.graph_id in removed_graph_ids:
                dropped_pane_ids.add(pane.id)
            if pane_source_node_id(source) in removed_node_ids:
                dropped_pane_ids.add(pane.id)
        if not dropped_pane_ids and not rebound:
            pruned.append(view)
            continue
        new_root = _prune_split_node(view.root, dropped_pane_ids)
        surviving_panes = tuple(
            _prune_map_targets(rebound.get(pane.id, pane), dropped_pane_ids)
            for pane in view.panes
            if pane.id not in dropped_pane_ids
        )
        if new_root is None or not surviving_panes:
            continue
        pruned.append(
            view.model_copy(update={"root": new_root, "panes": surviving_panes})
        )
    return tuple(pruned)


# ``grafy_workbench`` imports ``GraphNode`` by this name, and a node's implementation
# digest covers the bytes of its module. Renaming the import there would forget every
# stored result, so the name stays (ADR 0041).
GraphNode = CanvasNode
