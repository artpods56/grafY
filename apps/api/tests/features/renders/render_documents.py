"""Graph documents, views and identities shared by render tests."""

from uuid import UUID

from grafy_core.artifacts import ArtifactRef
from grafy_core.domain.graph_documents import (
    GraphAnnotationLayout,
    GraphDocument,
    GraphEdge,
    GraphInputPlug,
    GraphNode,
    GraphNodeLayout,
    GraphPoint,
    GraphPresentationAnnotation,
    GraphPresentationDocument,
    GraphPresentationLink,
    GraphPresentationView,
    GraphPresentationViewer,
    GraphPresentationViewerLayout,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSourceCard,
    GraphPresentationViewPaneSourceFlow,
    GraphPresentationViewPaneSourceLiveTool,
    GraphPresentationViewPaneSourceOutput,
    GraphPresentationViewSplitBranch,
    GraphPresentationViewSplitLeaf,
)
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceMembership,
    WorkspaceRole,
)

WORKSPACE_ID = UUID("00000000-0000-0000-0000-0000000000a1")
OTHER_WORKSPACE_ID = UUID("00000000-0000-0000-0000-0000000000a2")
PROJECT_ID = UUID("00000000-0000-0000-0000-0000000000b1")
USER_ID = UUID(int=7)
TOKEN_ID = UUID("00000000-0000-0000-0000-0000000000c1")
OTHER_TOKEN_ID = UUID("00000000-0000-0000-0000-0000000000c2")
GRAPH_ID = "main"
TABLE_ID = UUID("00000000-0000-4000-8000-0000000000d1")
GEO_ID = UUID("00000000-0000-4000-8000-0000000000d2")
IMAGE_ID = UUID("00000000-0000-4000-8000-0000000000d3")
TEXT_ID = UUID("00000000-0000-4000-8000-0000000000d4")

CARD_LAYOUT = GraphPresentationViewerLayout(
    width=300.0, body_height=200.0, appendix_height=120.0
)
TABLE_REF = ArtifactRef(
    artifact_id=TABLE_ID, artifact_type="table.data", schema_version=1
)


def _main_view() -> GraphPresentationView:
    """table-pane and tool-pane stacked left, map-pane right (row 0.5 / col 0.5)."""
    panes = (
        GraphPresentationViewPane(
            id="table-pane",
            source=GraphPresentationViewPaneSourceCard(
                kind="card", card_id="artifact-viewer-card1"
            ),
        ),
        GraphPresentationViewPane(
            id="tool-pane",
            source=GraphPresentationViewPaneSourceLiveTool(
                kind="live-tool", node_id="a", target_map_pane_ids=("map-pane",)
            ),
        ),
        GraphPresentationViewPane(
            id="map-pane",
            source=GraphPresentationViewPaneSourceCard(
                kind="card", card_id="artifact-viewer-card2"
            ),
        ),
    )
    root = GraphPresentationViewSplitBranch(
        kind="split",
        id="s1",
        axis="row",
        ratio=0.5,
        first=GraphPresentationViewSplitBranch(
            kind="split",
            id="s2",
            axis="col",
            ratio=0.5,
            first=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="table-pane"),
            second=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="tool-pane"),
        ),
        second=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="map-pane"),
    )
    return GraphPresentationView(id="view-main", title="Places", root=root, panes=panes)


def image_view() -> GraphPresentationView:
    pane = GraphPresentationViewPane(
        id="img-pane",
        source=GraphPresentationViewPaneSourceCard(
            kind="card", card_id="artifact-viewer-card3"
        ),
    )
    return GraphPresentationView(
        id="view-img",
        title="Scan",
        root=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="img-pane"),
        panes=(pane,),
    )


def _output_view() -> GraphPresentationView:
    pane = GraphPresentationViewPane(
        id="out-pane",
        source=GraphPresentationViewPaneSourceOutput(
            kind="output", node_id="a", port="out"
        ),
    )
    return GraphPresentationView(
        id="view-out",
        title="Output",
        root=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="out-pane"),
        panes=(pane,),
    )


def _flow_view() -> GraphPresentationView:
    pane = GraphPresentationViewPane(
        id="flow-pane", source=GraphPresentationViewPaneSourceFlow(kind="flow")
    )
    return GraphPresentationView(
        id="view-flow",
        title="Flow",
        root=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="flow-pane"),
        panes=(pane,),
    )


def make_document() -> GraphDocument:
    return GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                layout=GraphNodeLayout(
                    width=320.0, body_height=120.0, appendix_height=160.0
                ),
                input_plugs=(GraphInputPlug(id="a-plug-in", port="in"),),
            ),
            GraphNode(
                kind="builtin",
                id="b",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=500.0, y=100.0),
                layout=GraphNodeLayout(
                    width=320.0, body_height=120.0, appendix_height=160.0
                ),
                input_plugs=(GraphInputPlug(id="b-plug-in", port="in"),),
            ),
        ),
        edges=(
            GraphEdge(
                id="e1",
                from_node="a",
                from_port="out",
                to_node="b",
                to_port="in",
            ),
        ),
        presentation=GraphPresentationDocument(
            viewers=(
                GraphPresentationViewer(
                    id="artifact-viewer-card1",
                    position=GraphPoint(x=900.0, y=0.0),
                    layout=CARD_LAYOUT,
                    title="Card",
                    artifact_ref=TABLE_REF,
                ),
                GraphPresentationViewer(
                    id="artifact-viewer-card2",
                    position=GraphPoint(x=900.0, y=500.0),
                    layout=CARD_LAYOUT,
                    title="Card",
                    artifact_ref=ArtifactRef(
                        artifact_id=GEO_ID,
                        artifact_type="geo.feature_collection",
                        schema_version=1,
                    ),
                ),
                GraphPresentationViewer(
                    id="artifact-viewer-card3",
                    position=GraphPoint(x=1400.0, y=0.0),
                    layout=CARD_LAYOUT,
                    title="Card",
                    artifact_ref=ArtifactRef(
                        artifact_id=IMAGE_ID, artifact_type="file.png", schema_version=1
                    ),
                ),
                GraphPresentationViewer(
                    id="artifact-viewer-plain",
                    position=GraphPoint(x=1400.0, y=500.0),
                    layout=CARD_LAYOUT,
                    title="Card",
                    artifact_ref=None,
                ),
            ),
            links=(
                GraphPresentationLink(
                    id="artifact-viewer-edge-1",
                    source_node_id="a",
                    source_port_name="out",
                    target_viewer_id="artifact-viewer-plain",
                ),
            ),
            annotations=(
                GraphPresentationAnnotation(
                    id="annotation-zone",
                    kind="section",
                    position=GraphPoint(x=-100.0, y=-100.0),
                    layout=GraphAnnotationLayout(width=1800.0, height=1000.0),
                    title="Zone",
                ),
                GraphPresentationAnnotation(
                    id="annotation-note",
                    kind="text",
                    position=GraphPoint(x=600.0, y=800.0),
                    layout=GraphAnnotationLayout(width=200.0, height=80.0),
                    text="a note",
                ),
            ),
            views=(_main_view(), image_view(), _output_view(), _flow_view()),
        ),
    )


OWNER_ACCESS = WorkspaceAccess(
    actor=ActorContext(user_id=USER_ID, credential_reference="test-session"),
    workspace_id=WORKSPACE_ID,
    membership=WorkspaceMembership(
        workspace_id=WORKSPACE_ID, user_id=USER_ID, role=WorkspaceRole.OWNER
    ),
)
