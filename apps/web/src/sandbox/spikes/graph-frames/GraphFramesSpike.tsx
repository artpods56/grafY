"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { useSearchParams } from "next/navigation";

import { Button } from "@/components/ui/button";
import {
  applyGraphCommandNormalized,
  type AuthoredGraphDocument,
  type GraphCommand,
} from "@/features/workbench/authoring/graph-document";
import {
  graphDeleteRefusal,
  registryWithProjectGraphs,
} from "@/features/workbench/authoring/project-graphs";
import { createUuid } from "@/features/workbench/authoring/uuid";
import { CanvasLabProvider } from "@/features/workbench/cell-canvas/CanvasLabProvider";
import {
  CellCanvas,
  cellGraphBounds,
  type CellCanvasHandle,
} from "@/features/workbench/cell-canvas/CellCanvas";
import {
  canAssignToGraph,
  cellGraphFromAuthoredDocument,
  graphCommandsFromCellConnect,
  graphCommandsFromCellMovesForDocument,
  graphCommandsFromCellResizeForDocument,
} from "@/features/workbench/cell-canvas/cell-document-adapter";
import {
  buildCleanupUndoPlan,
  planCellGraphCleanup,
  type CellCleanupOptions,
  type CellCleanupPlan,
} from "@/features/workbench/cell-canvas/cell-graph-cleanup";
import type { NamedGraphPresentation } from "@/features/workbench/cell-canvas/named-graph-presentation";
import { projectNamedGraphs } from "@/features/workbench/cell-canvas/named-graph-projection";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { nodeFixtureRegistry } from "../../fixtures/graphs/canvas-nodes";
import { graphFramesDocument } from "../../fixtures/graphs/graph-frames";

const s = stylex.create({
  page: {
    position: "relative",
    height: "100svh",
    overflow: "hidden",
    backgroundColor: tokens.colorBg,
    color: tokens.colorText,
  },
  stage: { position: "absolute", inset: 0 },
  controls: {
    position: "absolute",
    zIndex: 10,
    left: "12px",
    bottom: "12px",
    display: "flex",
    gap: "6px",
  },
});

function toggled(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return next;
}

/**
 * Graph frames on a canvas that edits a document in memory: drag a frame, drop a
 * step into one, fold it, tidy it up. Nothing is saved.
 */
function GraphFramesLab() {
  const theme = useSearchParams().get("theme");
  const [document, setDocument] =
    React.useState<AuthoredGraphDocument>(graphFramesDocument);
  const [folded, setFolded] = React.useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(
    new Set(),
  );
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [lastTidy, setLastTidy] = React.useState<CellCleanupPlan | null>(null);
  const [canvas, setCanvas] = React.useState<CellCanvasHandle | null>(null);

  const apply = (commands: readonly GraphCommand[]) =>
    setDocument((current) =>
      commands.reduce(applyGraphCommandNormalized, current),
    );
  const registry = React.useMemo(
    () => registryWithProjectGraphs(nodeFixtureRegistry, document),
    [document],
  );
  const scene = React.useMemo(
    () => cellGraphFromAuthoredDocument(document, registry),
    [document, registry],
  );
  const { graph, summaries } = React.useMemo(
    () => projectNamedGraphs(scene.graph, scene.surfaceById, folded),
    [folded, scene],
  );
  const tidy = (options: CellCleanupOptions = {}) => {
    const plan = planCellGraphCleanup(document, registry, options);
    apply(plan.graphCommands);
    setLastTidy(plan);
  };

  const namedGraphs = new Map<string, NamedGraphPresentation>();
  for (const { id } of document.graphs) {
    const summary = summaries.get(id);
    if (!summary) continue;
    namedGraphs.set(id, {
      collapsed: folded.has(id),
      active: false,
      isolated: false,
      canRun: false,
      canCopyLink: false,
      summary,
      onRun: () => {},
      onToggleIsolate: () => {},
      onToggleCollapsed: () => setFolded((ids) => toggled(ids, id)),
      onCopyLink: () => {},
      onHide: () => {},
      onTidyUp: () => tidy({ scopeGraphIds: new Set([id]) }),
      onRename: (name) => apply([{ kind: "rename_graph", graph_id: id, name }]),
      onColorChange: (color) =>
        apply([{ kind: "update_graph_style", graph_id: id, color }]),
      onDissolve: () => apply([{ kind: "dissolve_graph", graph_id: id }]),
      onDelete: () => apply([{ kind: "remove_graph", graph_id: id }]),
      deleteRefusal: graphDeleteRefusal(document, id),
      onShowStep: (nodeId) => setSelected(new Set([nodeId])),
      portTypeLabel: (port) => port.artifactTypeId,
    });
  }

  const opened = React.useRef(false);
  React.useEffect(() => {
    if (!canvas || opened.current) return;
    opened.current = true;
    canvas.viewportHandle.fitBounds(cellGraphBounds(graph.cards), 0.06, 1);
  }, [canvas, graph.cards]);

  return (
    <div
      {...stylex.props(s.page)}
      style={{ colorScheme: theme === "dark" ? "dark" : "light" }}
    >
      <div {...stylex.props(s.stage)}>
        <CellCanvas
          graph={graph}
          surfaceById={scene.surfaceById}
          namedGraphs={namedGraphs}
          autoFitOnMount={false}
          selectedCardIds={selected}
          onSelectionChange={({ cardIds }) => setSelected(cardIds)}
          onMoveCards={(moves, membership) =>
            apply(
              graphCommandsFromCellMovesForDocument(
                document,
                moves,
                membership,
              ),
            )
          }
          canAssignToGraph={(change) => canAssignToGraph(document, change)}
          onConnect={({
            sourceCardId,
            sourcePortId,
            targetCardId,
            targetPortId,
          }) =>
            apply(
              graphCommandsFromCellConnect({
                edgeId: `edge-${createUuid()}`,
                sourceCardId,
                sourcePortName: sourcePortId,
                targetCardId,
                targetPortName: targetPortId,
              }),
            )
          }
          onResizeCard={(commit) =>
            apply(graphCommandsFromCellResizeForDocument(document, commit))
          }
          onAnnotationTextChange={(note_id, text) =>
            apply([{ kind: "update_note", note_id, update: { text } }])
          }
          inlineEditingCardId={editingId}
          onSetInlineEditingCardId={setEditingId}
          onHandleReady={setCanvas}
        />
      </div>
      <div {...stylex.props(s.controls)}>
        <Button size="sm" variant="secondary" onClick={() => tidy()}>
          Tidy up
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={!lastTidy?.changed}
          onClick={() => {
            if (!lastTidy) return;
            apply(
              buildCleanupUndoPlan(document, lastTidy.undoSnapshot)
                .graphCommands,
            );
            setLastTidy(null);
          }}
        >
          Undo tidy up
        </Button>
      </div>
    </div>
  );
}

export function GraphFramesSpike() {
  return (
    <CanvasLabProvider>
      <React.Suspense>
        <GraphFramesLab />
      </React.Suspense>
    </CanvasLabProvider>
  );
}
