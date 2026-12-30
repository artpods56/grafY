"""Input models for Named view layouts, revisions, and live calls."""

from typing import Annotated, Any, Literal, Self

from grafy_core.contracts.value_filters import MAX_VALUE_FILTERS, ArtifactValueFilter
from grafy_core.domain.graph_documents import (
    GRAPH_PRESENTATION_VIEW_MAX_PANES,
    GraphIdentifier,
    GraphPresentationViewColumnId,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSource,
    GraphPresentationViewSyncMode,
)
from pydantic import Field, model_validator

from grafy_api.adapters.mcp.context import ToolModel
from grafy_api.adapters.mcp.tools.authoring import ArtifactSpec

type Axis = Literal["row", "col"]


class Split(ToolModel):
    """Two layouts side by side (`row`) or one above the other (`col`)."""

    axis: Axis = Field(description="'row': first | second; 'col': first above second")
    first: "Layout"
    second: "Layout"
    ratio: float = Field(
        default=0.5, ge=0.2, le=0.8, description="Share of the space `first` takes"
    )
    id: GraphIdentifier | None = Field(
        default=None, description="Keep a split's id when revising; omit to generate"
    )


type Layout = str | Split
"""A pane id places that pane; a Split places two layouts."""

Split.model_rebuild()


class CoordinatorSpec(ToolModel):
    """The step whose selection the view's panes follow."""

    kind: Literal["sequence-review", "decision-queue"]
    node_id: GraphIdentifier
    port: GraphIdentifier | None = Field(
        default=None, description="sequence-review only: the sequence output port"
    )


class ViewSpec(ToolModel):
    """A whole view. Panes are placed by `layout`; omit it for equal columns."""

    title: str = Field(min_length=1, max_length=120)
    panes: list[GraphPresentationViewPane] = Field(
        min_length=1, max_length=GRAPH_PRESENTATION_VIEW_MAX_PANES
    )
    layout: Layout | None = None
    coordinator: CoordinatorSpec | None = None
    id: str | None = Field(
        default=None,
        description="'view-...'. Omit to create a new view; name an existing one "
        "to replace it (then expected_version is required)",
    )


class LiveToolPatch(ToolModel):
    """Fields of a live-tool binding to change. Send null to clear one; leave out
    what stays. `paused` cannot be null."""

    graph_id: GraphIdentifier | None = None
    node_id: GraphIdentifier | None = None
    target_map_pane_ids: list[GraphIdentifier] | None = Field(
        default=None, description="Map panes that get overlays; [] means results only"
    )
    paused: bool = False
    query_name_column: GraphPresentationViewColumnId | None = None
    query_lon_column: GraphPresentationViewColumnId | None = None
    query_lat_column: GraphPresentationViewColumnId | None = None
    query_ignore_coordinates: bool | None = Field(
        default=None,
        description="Look up by name alone, without the query coordinates. Null "
        "goes back to false",
    )
    output_port: GraphIdentifier | None = None
    output_id_column: GraphPresentationViewColumnId | None = None
    output_label_column: GraphPresentationViewColumnId | None = None
    output_lon_column: GraphPresentationViewColumnId | None = None
    output_lat_column: GraphPresentationViewColumnId | None = None


class AddPane(ToolModel):
    """Split `beside` in two and put the new pane next to it."""

    op: Literal["add_pane"]
    pane: GraphPresentationViewPane
    beside: GraphIdentifier = Field(description="Id of the pane to split")
    axis: Axis = "row"
    place: Literal["after", "before"] = "after"
    ratio: float = Field(default=0.5, ge=0.2, le=0.8)


class UpdatePane(ToolModel):
    """Change one pane. Only the fields you send change; null clears `mode`,
    `sync_mode`, `visible_columns` or `filters`."""

    op: Literal["update_pane"]
    pane_id: GraphIdentifier
    source: GraphPresentationViewPaneSource | None = Field(
        default=None, description="Replace what the pane shows"
    )
    mode: str | None = None
    sync_mode: GraphPresentationViewSyncMode | None = None
    visible_columns: list[GraphPresentationViewColumnId] | None = None
    filters: list[ArtifactValueFilter] | None = Field(
        default=None, max_length=MAX_VALUE_FILTERS
    )
    tool: LiveToolPatch | None = Field(
        default=None, description="Patch a live-tool pane's binding"
    )

    @model_validator(mode="after")
    def validate_source_not_null(self) -> Self:
        if "source" in self.model_fields_set and self.source is None:
            raise ValueError("A pane's source cannot be cleared; remove the pane")
        return self


class RemovePane(ToolModel):
    """Drop a pane; its split collapses. A view's last pane goes with delete_view."""

    op: Literal["remove_pane"]
    pane_id: GraphIdentifier


class SetLayout(ToolModel):
    """Re-place every existing pane."""

    op: Literal["set_layout"]
    layout: Layout


class SetSplit(ToolModel):
    """Resize or turn one split."""

    op: Literal["set_split"]
    split_id: GraphIdentifier
    axis: Axis | None = None
    ratio: float | None = Field(default=None, ge=0.2, le=0.8)


class SetCoordinator(ToolModel):
    """Name the coordinating step, or send null for none."""

    op: Literal["set_coordinator"]
    coordinator: CoordinatorSpec | None


class SetTitle(ToolModel):
    op: Literal["set_title"]
    title: str = Field(min_length=1, max_length=120)


type Revision = Annotated[
    AddPane
    | UpdatePane
    | RemovePane
    | SetLayout
    | SetSplit
    | SetCoordinator
    | SetTitle,
    Field(discriminator="op"),
]


class InlineValue(ToolModel):
    """One typed JSON value, for example a place name to look up."""

    artifact_type: str = Field(description="Bare type id, for example 'scalar.text'")
    schema_version: int = Field(default=1, ge=1)
    payload: dict[str, Any]


class CallArgument(ToolModel):
    """One input of the bound tool. Send exactly one of artifact, sequence, inline."""

    port: GraphIdentifier = Field(
        description="A node's input port, or a Graph's open input"
    )
    plug: GraphIdentifier | None = None
    artifact: ArtifactSpec | None = None
    sequence: list[ArtifactSpec] | None = Field(default=None, min_length=1)
    inline: InlineValue | None = None

    @model_validator(mode="after")
    def validate_one_source(self) -> Self:
        given = [self.artifact, self.sequence, self.inline]
        if sum(value is not None for value in given) != 1:
            raise ValueError("Send exactly one of artifact, sequence or inline")
        return self
