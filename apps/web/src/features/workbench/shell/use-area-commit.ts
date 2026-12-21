import * as React from "react";
import type { CollaborativeHead } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { useCanvasCallback } from "../authoring/useCanvasCallback";
import { createUuid } from "../authoring/uuid";
import { hasBoundAreaField } from "../authoring/tiff-window-commands";
import type { AuthoredGraphDocument } from "../authoring/graph-document";
import type { WorkflowNode } from "../authoring/types";
import type { useWorkbenchRunReducer } from "../execution/useWorkbenchRunReducer";
import { singleInputRef } from "./single-input-ref";
import {
  areaCommitReducer,
  type AreaCommitEnvironment,
  type PlacedArea,
} from "./area-commit-reducer";

type Run = ReturnType<typeof useWorkbenchRunReducer>;
export function useAreaCommit({
  projectId,
  graphId,
  head,
  hasPendingCommands,
  canStartRun,
  canRunSavedGraph,
  ownRunsOnOpenGraph,
  nodeInstanceStates,
  runWorkflow,
  showToast,
  nodes,
  document,
}: Pick<Run, "ownRunsOnOpenGraph" | "nodeInstanceStates" | "runWorkflow"> & {
  projectId: string | null;
  graphId: string | null;
  head: CollaborativeHead | null;
  hasPendingCommands: boolean;
  canStartRun: boolean;
  canRunSavedGraph: boolean;
  nodes: readonly WorkflowNode[];
  document: AuthoredGraphDocument;
  showToast: (toast: { type: string; title: string }) => void;
}) {
  const launchInFlight = React.useRef(false);
  const [launching, setLaunching] = React.useState(false);
  const environment = useCanvasCallback(
    (nodeId: string): AreaCommitEnvironment => {
      const graph = head?.document.graphs.find((g) => g.id === graphId);
      const config = graph?.document.nodes.find((n) => n.id === nodeId)?.config;
      const byId = new Map(nodes.map((node) => [node.id, node]));
      const nodeState = nodeInstanceStates[nodeId]?.state;
      const runBusy =
        launchInFlight.current ||
        nodeState === "running" ||
        nodeState === "queued" ||
        byId.get(nodeId)?.data.execution.status === "cancelling" ||
        ownRunsOnOpenGraph.some(
          (run) =>
            run.progressSnapshot.includes(nodeId) ||
            run.targets.some(
              (target) => !target.call_path.length && target.node_id === nodeId,
            ),
        );
      return {
        projectId,
        graphId,
        headRoomEpoch: head?.room_epoch ?? null,
        headSequence: head?.collaboration_sequence ?? null,
        headConfig: config ?? null,
        hasPendingCommands,
        canStartRun,
        canRunSavedGraph,
        runBusy,
        nodeState,
        inputCurrent:
          !hasBoundAreaField(nodeId, document) &&
          !!singleInputRef("tiff", nodeId, byId, document, nodeInstanceStates),
      };
    },
  );
  // Check and launch in the same dispatch so a newer save cannot interleave.
  const [state, dispatch] = useEffectReducer(
    areaCommitReducer,
    { kind: "idle" },
    (effect) => {
      if (effect.kind === "error") {
        showToast({
          type: "error",
          title: t("area.rejected", { reason: effect.message }),
        });
        return;
      }
      if (effect.kind === "notice") {
        showToast({ type: "info", title: t("area.savedWithoutRun") });
        return;
      }
      const { nodeId } = effect.target;
      const live = environment(nodeId);
      if (
        live.runBusy ||
        live.hasPendingCommands ||
        !live.canRunSavedGraph ||
        !live.canStartRun ||
        !live.inputCurrent
      )
        return;
      launchInFlight.current = true;
      setLaunching(true);
      void Promise.resolve(
        runWorkflow("selected", [nodeId], { quiet: true }),
      ).finally(() => {
        launchInFlight.current = false;
        setLaunching(false);
      });
    },
    { flush: "sync" },
  );
  const track = useCanvasCallback(
    ({ nodeId, config, commit }: PlacedArea, run: boolean) => {
      const id = createUuid();
      dispatch({
        kind: "start",
        id,
        target: { projectId, graphId, nodeId, config, run },
      });
      void commit.then(
        (result) =>
          dispatch({ kind: "settled", id, result, env: environment(nodeId) }),
        (error) =>
          dispatch({
            kind: "rejected",
            id,
            message: error instanceof Error ? error.message : String(error),
          }),
      );
    },
  );
  React.useEffect(() => {
    if (state.kind !== "idle")
      dispatch({
        kind: "check",
        id: state.id,
        env: environment(state.target.nodeId),
      });
  }, [
    dispatch,
    state,
    environment,
    projectId,
    graphId,
    head,
    hasPendingCommands,
    canStartRun,
    canRunSavedGraph,
    launching,
    ownRunsOnOpenGraph,
    nodeInstanceStates,
    nodes,
    document,
  ]);
  return {
    track,
    updatingNodeId: state.kind === "idle" ? null : state.target.nodeId,
  };
}
