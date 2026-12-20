"""The value types of one Graph's canvas: nodes, edges, origins and presentation.

These are the shape a single Graph is drawn with. They carry no identity, no
revision and no filing: the aggregate that owns them is a Project Graph, in
``grafy_core.kernel.project.GraphDefinition``, and the object that holds them is
``grafy_core.domain.projects.Project``.
"""

import re
from collections.abc import Collection, Mapping
from math import isfinite
from types import MappingProxyType
from typing import Annotated, ClassVar, Literal, Self, cast
from uuid import UUID

from pydantic import (
    AnyHttpUrl,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationInfo,
    field_serializer,
    field_validator,
    model_validator,
)

from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.artifacts.conversion_types import MAX_ARTIFACT_CONVERSION_HOPS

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


class GraphPresentationViewerLayout(GraphValue):
    """Canvas chrome sizes for a presentation viewer / artifact card."""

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


GraphNodeKind = Literal["builtin", "module", "call"]


class GraphNode(GraphValue):
    kind: GraphNodeKind
    id: GraphIdentifier
    operator_id: GraphIdentifier
    operator_version: int = Field(ge=1)
    config: Mapping[str, object] = Field(default_factory=dict)
    position: GraphPoint
    layout: GraphNodeLayout | None = None
    input_plugs: tuple[GraphInputPlug, ...] = ()
    artifact_type_bindings: tuple[GraphArtifactTypeBinding, ...] = ()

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


class GraphProjection(GraphValue):
    path: tuple[GraphIdentifier, ...] = Field(min_length=1)


class GraphConversion(GraphValue):
    id: GraphIdentifier
    version: int = Field(ge=1)


class GraphEdge(GraphValue):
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


class GraphOrigin(GraphValue):
    """Exact artifact value held on one node input with no incoming edge."""

    id: GraphIdentifier
    to_node: GraphIdentifier
    to_port: GraphIdentifier
    to_plug: GraphIdentifier | None = None
    value: ArtifactRef | ArtifactRefSequence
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


class GraphPresentationViewer(GraphValue):
    id: GraphIdentifier
    position: GraphPoint
    layout: GraphPresentationViewerLayout | None = None
    mode: str | None = Field(default=None, max_length=255)
    title: str | None = Field(default=None, max_length=160)
    # A node-less card: it presents persisted artifacts and executes nothing.
    # One reference shows one artifact; a sequence shows them in the order the
    # card passes them on. The reference is kept even when the artifact is gone,
    # so the card can show a missing state until the user removes it. It is
    # never a link target.
    artifact_ref: ArtifactRef | ArtifactRefSequence | None = None

    @field_validator("title", mode="before")
    @classmethod
    def normalize_title(cls, value: object) -> object:
        if isinstance(value, str):
            stripped = value.strip()
            return stripped or None
        return value

    @field_validator("id")
    @classmethod
    def validate_viewer_id(cls, value: str) -> str:
        if not value.startswith("artifact-viewer-"):
            raise ValueError(
                "Presentation viewer id must start with 'artifact-viewer-'"
            )
        return value


AnnotationKind = Literal["text", "section"]
AnnotationColor = Annotated[
    str,
    StringConstraints(pattern=r"^#[0-9A-Fa-f]{6}$"),
]
DEFAULT_ANNOTATION_COLOR = "#475569"


class GraphAnnotationLayout(GraphValue):
    """Axis-aligned size for a presentation annotation on the canvas."""

    width: float = Field(ge=24, le=GRAPH_LAYOUT_DIMENSION_MAX)
    height: float = Field(ge=24, le=GRAPH_LAYOUT_DIMENSION_MAX)


class GraphPresentationAnnotation(GraphValue):
    """A canvas note or a named graph's frame, stored as a section."""

    id: GraphIdentifier
    kind: AnnotationKind
    position: GraphPoint
    layout: GraphAnnotationLayout
    text: str = Field(default="", max_length=8_000)
    title: str = Field(default="", max_length=200)
    color: AnnotationColor = DEFAULT_ANNOTATION_COLOR
    # Omission preserves old documents byte-for-byte. An explicit empty list
    # is a graph without members and must never capture nearby cards.
    member_ids: tuple[GraphIdentifier, ...] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )

    @field_validator("id")
    @classmethod
    def validate_annotation_id(cls, value: str) -> str:
        if not value.startswith("annotation-"):
            raise ValueError("Presentation annotation id must start with 'annotation-'")
        return value

    @field_validator("color", mode="before")
    @classmethod
    def canonicalize_annotation_color(cls, value: object) -> object:
        if isinstance(value, str):
            return value.upper()
        return value

    @model_validator(mode="after")
    def validate_words_for_kind(self) -> Self:
        if self.kind != "text" and self.text != "":
            # Only a note carries a body, and not even blank space.
            raise ValueError(
                f"Presentation annotation {self.id} of kind {self.kind!r} "
                "must not carry text"
            )
        if self.kind != "section" and self.title != "":
            raise ValueError(
                f"Presentation annotation {self.id} of kind {self.kind!r} "
                "must not carry a title"
            )
        if self.kind != "section" and self.member_ids is not None:
            raise ValueError("Only a section may have graph members")
        return self


def _prune_graph_members(
    annotations: tuple[GraphPresentationAnnotation, ...], removed_ids: set[str]
) -> tuple[GraphPresentationAnnotation, ...]:
    updated: list[GraphPresentationAnnotation] = []
    for annotation in annotations:
        members = annotation.member_ids
        if not members or removed_ids.isdisjoint(members):
            updated.append(annotation)
            continue
        kept = tuple(member for member in members if member not in removed_ids)
        updated.append(annotation.model_copy(update={"member_ids": kept}))
    return tuple(updated)


class GraphPresentationLink(GraphValue):
    id: GraphIdentifier
    source_node_id: GraphIdentifier
    source_port_name: GraphIdentifier
    target_viewer_id: GraphIdentifier
    # Optional field projection applied when previewing the linked output.
    projection: GraphProjection | None = None
    # Visual routing adjustment from the link's natural midpoint.
    route_offset: GraphPoint | None = None

    @field_validator("id")
    @classmethod
    def validate_link_id(cls, value: str) -> str:
        if not value.startswith("artifact-viewer-edge-"):
            raise ValueError(
                "Presentation link id must start with 'artifact-viewer-edge-'"
            )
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
    source_viewer_id: GraphIdentifier
    target_viewer_id: GraphIdentifier
    mappings: tuple[GraphPresentationBindingMapping, ...] = Field(max_length=8)
    effects: tuple[Literal["filter", "highlight", "focus"], ...] = Field(
        min_length=1,
        max_length=3,
    )
    empty_selection: Literal["show_all"] = "show_all"

    @field_validator("id")
    @classmethod
    def validate_binding_id(cls, value: str) -> str:
        if not value.startswith("artifact-viewer-binding-"):
            raise ValueError(
                "Presentation binding id must start with 'artifact-viewer-binding-'"
            )
        return value

    @model_validator(mode="after")
    def validate_binding_endpoints(self) -> Self:
        if self.source_viewer_id == self.target_viewer_id:
            raise ValueError("Presentation binding cannot target its source viewer")
        if len(self.effects) != len(set(self.effects)):
            raise ValueError("Presentation binding effects must be unique")
        return self


GRAPH_PRESENTATION_VIEW_TITLE_MAX_LENGTH = 120
GRAPH_PRESENTATION_VIEW_MODE_MAX_LENGTH = 64
GRAPH_PRESENTATION_VIEW_MAX_PANES = 8
GRAPH_PRESENTATION_VIEWS_MAX_COUNT = 20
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
    # Pydantic's OpenAPI pass, which cascades up through GraphPresentationDocument
    # and GraphDocument. Input and output shapes here are identical.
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


class GraphPresentationView(GraphValue):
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


def _pane_source_node_id(
    source: GraphPresentationViewPaneSource,
) -> GraphIdentifier | None:
    """The step a pane's source points at; a card, review slot, or flow tile has none."""
    if (
        source.kind == "output"
        or source.kind == "node"
        or source.kind == "decision-queue"
        or (source.kind == "live-tool" and source.graph_id is None)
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
    viewers: tuple[GraphPresentationViewer, ...],
    links: tuple[GraphPresentationLink, ...],
) -> dict[tuple[str, str], str | None]:
    """Only a uniquely named card showing the entire output can stand in for it."""
    named = {
        viewer.id for viewer in viewers if viewer.title and viewer.artifact_ref is None
    }
    cards: dict[tuple[str, str], str | None] = {}
    for link in links:
        if link.target_viewer_id not in named or link.projection is not None:
            continue
        key = (link.source_node_id, link.source_port_name)
        cards[key] = None if key in cards else link.target_viewer_id
    return cards


def _prune_views(
    views: tuple[GraphPresentationView, ...],
    *,
    removed_node_ids: set[str],
    removed_viewer_ids: set[str],
    removed_graph_id: str | None = None,
    viewers: tuple[GraphPresentationViewer, ...] = (),
    links: tuple[GraphPresentationLink, ...] = (),
) -> tuple[GraphPresentationView, ...]:
    """Keep independent panes and bind legacy outputs before their links vanish."""
    cards = _named_result_cards(viewers, links)
    pruned: list[GraphPresentationView] = []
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
                card_id = cards.get((source.node_id, source.port))
                if card_id is not None and card_id not in removed_viewer_ids:
                    rebound[pane.id] = pane.model_copy(
                        update={
                            "source": GraphPresentationViewPaneSourceCard(
                                card_id=card_id
                            )
                        }
                    )
                    continue
            if source.kind == "card":
                if source.card_id in removed_viewer_ids:
                    dropped_pane_ids.add(pane.id)
                continue
            if source.kind == "live-tool" and source.graph_id is not None:
                if source.graph_id == removed_graph_id:
                    dropped_pane_ids.add(pane.id)
                continue
            node_id = _pane_source_node_id(source)
            if node_id is not None and node_id in removed_node_ids:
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


class GraphPresentationDocument(GraphValue):
    viewers: tuple[GraphPresentationViewer, ...] = ()
    links: tuple[GraphPresentationLink, ...] = ()
    bindings: tuple[GraphPresentationBinding, ...] = ()
    annotations: tuple[GraphPresentationAnnotation, ...] = ()
    views: tuple[GraphPresentationView, ...] = Field(
        default=(),
        max_length=GRAPH_PRESENTATION_VIEWS_MAX_COUNT,
    )

    @model_validator(mode="after")
    def validate_presentation(self) -> Self:
        viewer_ids = [viewer.id for viewer in self.viewers]
        if len(viewer_ids) != len(set(viewer_ids)):
            raise ValueError("Presentation viewer ids must be unique")
        known_viewers = set(viewer_ids)
        artifact_viewers = {
            viewer.id for viewer in self.viewers if viewer.artifact_ref is not None
        }

        link_ids = [link.id for link in self.links]
        if len(link_ids) != len(set(link_ids)):
            raise ValueError("Presentation link ids must be unique")
        linked_viewers: set[str] = set()
        for link in self.links:
            if link.target_viewer_id not in known_viewers:
                raise ValueError(
                    f"Presentation link {link.id} references missing viewer "
                    f"{link.target_viewer_id}"
                )
            if link.target_viewer_id in artifact_viewers:
                raise ValueError(
                    f"Presentation link {link.id} cannot target artifact card "
                    f"{link.target_viewer_id}"
                )
            if link.target_viewer_id in linked_viewers:
                raise ValueError(
                    f"Presentation viewer {link.target_viewer_id} accepts at most "
                    "one link"
                )
            linked_viewers.add(link.target_viewer_id)

        binding_ids = [binding.id for binding in self.bindings]
        if len(binding_ids) != len(set(binding_ids)):
            raise ValueError("Presentation binding ids must be unique")
        for binding in self.bindings:
            if binding.source_viewer_id not in known_viewers:
                raise ValueError(
                    f"Presentation binding {binding.id} references missing source "
                    f"viewer {binding.source_viewer_id}"
                )
            if binding.target_viewer_id not in known_viewers:
                raise ValueError(
                    f"Presentation binding {binding.id} references missing target "
                    f"viewer {binding.target_viewer_id}"
                )

        annotation_ids = [annotation.id for annotation in self.annotations]
        if len(annotation_ids) != len(set(annotation_ids)):
            raise ValueError("Presentation annotation ids must be unique")
        frames = {a.id for a in self.annotations if a.kind == "section"}
        assigned: set[str] = set()
        for annotation in self.annotations:
            for member in annotation.member_ids or ():
                if member in frames:
                    raise ValueError("A named graph cannot contain a graph frame")
                if member in assigned:
                    raise ValueError(f"Card {member} already has a graph membership")
                assigned.add(member)

        view_ids = [view.id for view in self.views]
        if len(view_ids) != len(set(view_ids)):
            raise ValueError("Presentation view ids must be unique")
        for view in self.views:
            for pane in view.panes:
                if (
                    pane.source.kind == "card"
                    and pane.source.card_id not in known_viewers
                ):
                    raise ValueError(
                        f"Presentation view {view.id} pane {pane.id} references "
                        f"missing card {pane.source.card_id}"
                    )
        return self

    def prune_for_removed_graph(self, graph_id: str) -> Self:
        views = _prune_views(
            self.views,
            removed_node_ids=set(),
            removed_viewer_ids=set(),
            removed_graph_id=graph_id,
        )
        return self if views == self.views else self.model_copy(update={"views": views})

    def prune_for_removed_nodes(
        self,
        removed_node_ids: set[str],
    ) -> "GraphPresentationDocument":
        if not removed_node_ids:
            return self
        return GraphPresentationDocument(
            viewers=self.viewers,
            links=tuple(
                link
                for link in self.links
                if link.source_node_id not in removed_node_ids
            ),
            bindings=self.bindings,
            annotations=_prune_graph_members(self.annotations, removed_node_ids),
            views=_prune_views(
                self.views,
                removed_node_ids=removed_node_ids,
                removed_viewer_ids=set(),
                viewers=self.viewers,
                links=self.links,
            ),
        )

    def prune_for_removed_viewers(
        self,
        removed_viewer_ids: set[str],
    ) -> "GraphPresentationDocument":
        if not removed_viewer_ids:
            return self
        return GraphPresentationDocument(
            viewers=tuple(
                viewer for viewer in self.viewers if viewer.id not in removed_viewer_ids
            ),
            links=tuple(
                link
                for link in self.links
                if link.target_viewer_id not in removed_viewer_ids
            ),
            bindings=tuple(
                binding
                for binding in self.bindings
                if binding.source_viewer_id not in removed_viewer_ids
                and binding.target_viewer_id not in removed_viewer_ids
            ),
            annotations=_prune_graph_members(self.annotations, removed_viewer_ids),
            views=_prune_views(
                self.views,
                removed_node_ids=set(),
                removed_viewer_ids=removed_viewer_ids,
            ),
        )


def empty_presentation() -> GraphPresentationDocument:
    return GraphPresentationDocument()


SAVED_GRAPH_SCHEMA_VERSION = 7


class DeploymentAgentModel(GraphValue):
    kind: Literal["deployment"] = "deployment"


class CustomAgentModel(GraphValue):
    kind: Literal["custom"] = "custom"
    endpoint: str = Field(min_length=1, max_length=2048)
    model: GraphIdentifier

    @field_validator("endpoint")
    @classmethod
    def validate_endpoint(cls, value: str) -> str:
        from grafy_core.providers.egress import validated_public_destination

        return str(
            validated_public_destination(AnyHttpUrl(value), service_name="Agent")
        )


AgentModel = Annotated[
    DeploymentAgentModel | CustomAgentModel, Field(discriminator="kind")
]


#: What a model may call a tool: lower-case words, short enough for every provider.
AGENT_TOOL_NAME_PATTERN = re.compile(r"^[a-z][a-z0-9_]{0,47}$")


class AgentContextLink(GraphValue):
    """One thing connected to an Agent as context, read by reference (ADR 0021).

    The three kinds name what is read, never a copy of it: the output port of a node
    of this Graph, a card on this canvas, or an item of the Library. A card and a
    Library item are loose references on purpose. Removing either must not be
    refused because an Agent still points at it, so a missing one is skipped, and
    said so, when a turn reads its context. A node is different: removing it removes
    the link, as it removes the edges.
    """

    id: GraphIdentifier
    kind: Literal["node_output", "card", "library_item"]
    node_id: GraphIdentifier | None = None
    port: Annotated[str, StringConstraints(min_length=1, max_length=128)] | None = None
    card_id: GraphIdentifier | None = None
    library_item_id: UUID | None = None

    @model_validator(mode="after")
    def validate_kind(self) -> Self:
        named = {
            "node_id": self.node_id,
            "port": self.port,
            "card_id": self.card_id,
            "library_item_id": self.library_item_id,
        }
        wanted = {
            "node_output": {"node_id", "port"},
            "card": {"card_id"},
            "library_item": {"library_item_id"},
        }[self.kind]
        missing = sorted(name for name in wanted if named[name] is None)
        if missing:
            raise ValueError(
                f"Agent context link {self.id} of kind {self.kind} needs "
                f"{', '.join(missing)}"
            )
        extra = sorted(
            name for name, value in named.items() if name not in wanted and value
        )
        if extra:
            raise ValueError(
                f"Agent context link {self.id} of kind {self.kind} must not carry "
                f"{', '.join(extra)}"
            )
        return self


class AgentToolLink(GraphValue):
    """A node of this Graph an Agent may call as a tool (ADR 0021).

    ``filled_ports`` are the node's open inputs the model gives a value; every other
    input keeps what the Graph feeds it, so inputs wired from upstream stay fixed.
    ``returned_ports`` are the outputs handed back to the model; none named means all
    of them. ``name`` is what the model sees and is unique among an Agent's tools.
    """

    id: GraphIdentifier
    node_id: GraphIdentifier
    name: str = Field(pattern=AGENT_TOOL_NAME_PATTERN.pattern)
    description: str = Field(default="", max_length=2_000)
    filled_ports: tuple[
        Annotated[str, StringConstraints(min_length=1, max_length=128)], ...
    ] = ()
    returned_ports: tuple[
        Annotated[str, StringConstraints(min_length=1, max_length=128)], ...
    ] = ()

    @model_validator(mode="after")
    def validate_ports(self) -> Self:
        for label, ports in (
            ("filled", self.filled_ports),
            ("returned", self.returned_ports),
        ):
            if len(ports) != len(set(ports)):
                raise ValueError(
                    f"Agent tool {self.id} names a {label} port more than once"
                )
        return self


class GraphAgent(GraphValue):
    id: GraphIdentifier
    name: GraphIdentifier
    instructions: str = Field(default="", max_length=100_000)
    model: AgentModel = Field(default_factory=DeploymentAgentModel)
    context: tuple[AgentContextLink, ...] = ()
    tools: tuple[AgentToolLink, ...] = ()

    @model_validator(mode="after")
    def validate_links(self) -> Self:
        link_ids = [link.id for link in (*self.context, *self.tools)]
        if len(link_ids) != len(set(link_ids)):
            raise ValueError(f"Agent {self.id} link ids must be unique")
        names = [tool.name for tool in self.tools]
        if len(names) != len(set(names)):
            raise ValueError(f"Agent {self.id} tool names must be unique")
        return self

    def without_nodes(self, removed: Collection[str]) -> "GraphAgent":
        """The Agent with every link to a removed node dropped, as edges are."""
        return self.model_copy(
            update={
                "context": tuple(
                    link for link in self.context if link.node_id not in removed
                ),
                "tools": tuple(
                    tool for tool in self.tools if tool.node_id not in removed
                ),
            }
        )

    position: GraphPoint = Field(default_factory=lambda: GraphPoint(x=0, y=0))
    width: float = Field(default=360, ge=260, le=GRAPH_LAYOUT_DIMENSION_MAX)
    height: float = Field(default=480, ge=96, le=GRAPH_LAYOUT_DIMENSION_MAX)


class GraphDocument(GraphValue):
    schema_version: Literal[7] = SAVED_GRAPH_SCHEMA_VERSION
    agents: tuple[GraphAgent, ...] = ()
    nodes: tuple[GraphNode, ...] = ()
    edges: tuple[GraphEdge, ...] = ()
    origins: tuple[GraphOrigin, ...] = ()
    presentation: GraphPresentationDocument = Field(default_factory=empty_presentation)

    @field_validator("presentation")
    @classmethod
    def prune_missing_members(
        cls, presentation: GraphPresentationDocument, info: ValidationInfo
    ) -> GraphPresentationDocument:
        # A presentation edit may cross a node, note, card or agent removal.
        # Do not let a stale reference reattach to a later card with the same id.
        missing = {
            member
            for annotation in presentation.annotations
            for member in annotation.member_ids or ()
        }
        if not missing:
            return presentation
        nodes = cast(tuple[GraphNode, ...], info.data.get("nodes", ()))
        agents = cast(tuple[GraphAgent, ...], info.data.get("agents", ()))
        missing.difference_update(node.id for node in nodes)
        missing.difference_update(agent.id for agent in agents)
        missing.difference_update(viewer.id for viewer in presentation.viewers)
        missing.difference_update(a.id for a in presentation.annotations)
        if not missing:
            return presentation
        return presentation.model_copy(
            update={
                "annotations": _prune_graph_members(presentation.annotations, missing)
            }
        )

    @model_validator(mode="after")
    def validate_structure(self) -> Self:
        agent_ids = [agent.id for agent in self.agents]
        if len(agent_ids) != len(set(agent_ids)):
            raise ValueError("Graph Agent ids must be unique")
        node_ids = [node.id for node in self.nodes]
        if len(node_ids) != len(set(node_ids)):
            raise ValueError("Saved graph node ids must be unique")

        edge_ids = [edge.id for edge in self.edges]
        if len(edge_ids) != len(set(edge_ids)):
            raise ValueError("Saved graph edge ids must be unique")

        origin_ids = [origin.id for origin in self.origins]
        if len(origin_ids) != len(set(origin_ids)):
            raise ValueError("Saved graph origin ids must be unique")

        known_nodes = set(node_ids)
        for agent in self.agents:
            for tool in agent.tools:
                if tool.node_id not in known_nodes:
                    raise ValueError(
                        f"Agent {agent.id} tool {tool.id} references missing node "
                        f"{tool.node_id}"
                    )
            for link in agent.context:
                if link.node_id is not None and link.node_id not in known_nodes:
                    raise ValueError(
                        f"Agent {agent.id} context link {link.id} references "
                        f"missing node {link.node_id}"
                    )
        plugs_by_node: dict[str, dict[str, GraphInputPlug]] = {}
        for node in self.nodes:
            plug_ids = [plug.id for plug in node.input_plugs]
            if len(plug_ids) != len(set(plug_ids)):
                raise ValueError(
                    f"Saved graph input plug ids must be unique within node {node.id}"
                )
            plugs_by_node[node.id] = {plug.id: plug for plug in node.input_plugs}

        connected_plugs: set[tuple[str, str]] = set()
        enabled_slots: dict[tuple[str, str], str] = {}
        for edge in self.edges:
            if edge.enabled:
                enabled_slots.setdefault(
                    graph_input_slot(
                        to_node=edge.to_node,
                        to_port=edge.to_port,
                        to_plug=edge.to_plug,
                    ),
                    edge.id,
                )
            if edge.from_node not in known_nodes:
                raise ValueError(
                    f"Saved graph edge {edge.id} references missing source node "
                    f"{edge.from_node}"
                )
            if edge.to_node not in known_nodes:
                raise ValueError(
                    f"Saved graph edge {edge.id} references missing target node "
                    f"{edge.to_node}"
                )
            if edge.to_plug is None:
                continue
            target_plug = plugs_by_node[edge.to_node].get(edge.to_plug)
            if target_plug is None:
                raise ValueError(
                    f"Saved graph edge {edge.id} references missing input plug "
                    f"{edge.to_plug} on target node {edge.to_node}"
                )
            if target_plug.port != edge.to_port:
                raise ValueError(
                    f"Saved graph edge {edge.id} targets port {edge.to_port}, but "
                    f"input plug {edge.to_plug} belongs to port {target_plug.port}"
                )
            plug_key = (edge.to_node, edge.to_plug)
            if plug_key in connected_plugs:
                raise ValueError(
                    f"Saved graph input plug {edge.to_plug} on node "
                    f"{edge.to_node} accepts at most one edge"
                )
            connected_plugs.add(plug_key)

        for origin in self.origins:
            if origin.to_node not in known_nodes:
                raise ValueError(
                    f"Saved graph origin {origin.id} references missing target node "
                    f"{origin.to_node}"
                )
            if origin.to_plug is not None:
                target_plug = plugs_by_node[origin.to_node].get(origin.to_plug)
                if target_plug is None:
                    raise ValueError(
                        f"Saved graph origin {origin.id} references missing input "
                        f"plug {origin.to_plug} on target node {origin.to_node}"
                    )
                if target_plug.port != origin.to_port:
                    raise ValueError(
                        f"Saved graph origin {origin.id} targets port "
                        f"{origin.to_port}, but input plug {origin.to_plug} belongs "
                        f"to port {target_plug.port}"
                    )
            slot = graph_input_slot(
                to_node=origin.to_node,
                to_port=origin.to_port,
                to_plug=origin.to_plug,
            )
            if slot in enabled_slots:
                raise ValueError(
                    f"Saved graph input {origin.to_plug or origin.to_port} on node "
                    f"{origin.to_node} is already satisfied by edge "
                    f"{enabled_slots[slot]}"
                )
            enabled_slots[slot] = origin.id

        for link in self.presentation.links:
            if link.source_node_id not in known_nodes:
                raise ValueError(
                    f"Presentation link {link.id} references missing source node "
                    f"{link.source_node_id}"
                )
        for view in self.presentation.views:
            if (
                view.coordinator_node_id is not None
                and view.coordinator_node_id not in known_nodes
            ):
                raise ValueError(
                    f"Presentation view {view.id} references missing coordinator "
                    f"node {view.coordinator_node_id}"
                )
            for pane in view.panes:
                node_id = _pane_source_node_id(pane.source)
                if node_id is not None and node_id not in known_nodes:
                    raise ValueError(
                        f"Presentation view {view.id} pane {pane.id} references "
                        f"missing node {node_id}"
                    )
        return self

    def with_topology(
        self,
        *,
        nodes: tuple[GraphNode, ...] | None = None,
        edges: tuple[GraphEdge, ...] | None = None,
        origins: tuple[GraphOrigin, ...] | None = None,
        presentation: GraphPresentationDocument | None = None,
        agents: tuple[GraphAgent, ...] | None = None,
    ) -> "GraphDocument":
        return GraphDocument(
            agents=self.agents if agents is None else agents,
            nodes=self.nodes if nodes is None else nodes,
            edges=self.edges if edges is None else edges,
            origins=self.origins if origins is None else origins,
            presentation=(self.presentation if presentation is None else presentation),
        )
