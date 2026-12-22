import { t } from "@/lib/i18n";
import type { PlacedArea } from "./area-commit-reducer";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ArtifactRef, NodeRegistry } from "@/lib/api/contract";
import {
  hasBoundAreaField,
  isSelectArea,
  type ScanSource,
} from "../authoring/tiff-window-commands";
import type {
  AreaEditor,
  AreaEdit,
  TiffWindowActions,
} from "../authoring/tiff-window-context";
import { readTiffWindow } from "../artifacts/tiff-window";
import type { ArtifactViewerCanvasState } from "../artifacts/artifact-viewer";
import { useCanvasCallback } from "../authoring/useCanvasCallback";
import type { WorkflowNode } from "../authoring/types";
import type { AuthoredGraphDocument } from "../authoring/graph-document";
import type { CanvasPlacement } from "./canvas-host/useCanvasPlacement";
import type { LeaveIntent } from "./review/decision-leave-reducer";
import {
  type ProducerStates,
  singleInputRef,
  singleOutputRef,
} from "./single-input-ref";

type Intent = {
  graph: string | null;
  source: ScanSource;
  step?: string;
  fromCanvas: boolean;
  resetPage: boolean;
  page: number;
};
export function useTiffWindowActions({
  graph,
  enabled,
  registry,
  viewers,
  nodes,
  nodeInstanceStates,
  document,
  place,
  track,
  leave,
  open,
}: {
  graph: string | null;
  enabled: boolean;
  registry: Pick<NodeRegistry, "nodes"> | null | undefined;
  viewers: ArtifactViewerCanvasState;
  nodes: readonly WorkflowNode[];
  nodeInstanceStates: ProducerStates;
  document: AuthoredGraphDocument;
  track: (placed: PlacedArea, current: boolean) => void;
  place: CanvasPlacement["placeTiffWindow"];
  leave: (intent: LeaveIntent) => void;
  open: boolean;
}) {
  const [intent, setIntent] = useState<Intent | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (!open) setIntent(null);
  }
  if (intent && (intent.graph !== graph || !enabled)) setIntent(null);
  const placeWindow = useCanvasCallback(place);
  const currentEditor = useRef<AreaEditor | null>(null);
  const actions = useMemo<TiffWindowActions | null>(() => {
    const spec = registry?.nodes.find(isSelectArea);
    if (!enabled || !spec) return null;
    const byId = new Map(nodes.map((node) => [node.id, node]));
    function start(
      source: ScanSource,
      page: number,
      step?: string,
      resetPage = false,
    ) {
      setIntent({ graph, source, page, step, fromCanvas: !open, resetPage });
      leave({
        kind: "openSources",
        sources: [
          source.kind === "artifact" && source.cardId
            ? { kind: "card", cardId: source.cardId }
            : source,
        ],
      });
    }
    const edit = new Map<string, AreaEdit>();
    const inputs = new Map<string, ArtifactRef>();
    for (const node of nodes) {
      if (
        !isSelectArea(node.data.spec) ||
        node.data.compatibility.status !== "supported" ||
        hasBoundAreaField(node.id, document)
      )
        continue;
      const ref = singleInputRef(
        "tiff",
        node.id,
        byId,
        document,
        nodeInstanceStates,
      );
      if (!ref) continue;
      const edge = document.edges.find(
        (e) =>
          e.enabled !== false && e.to_node === node.id && e.to_port === "tiff",
      );
      const source: ScanSource = edge
        ? { kind: "output", nodeId: edge.from_node, port: edge.from_port }
        : { kind: "artifact", ref };
      inputs.set(node.id, ref);
      edit.set(node.id, {
        label: t(
          node.data.config.scope === "Selected area"
            ? "area.edit"
            : "area.drawArea",
        ),
        open: (page) =>
          start(
            source,
            page ?? Number(node.data.config.page ?? 0),
            node.id,
            page !== undefined,
          ),
      });
    }
    for (const edge of viewers.edges) {
      const action = edit.get(edge.source);
      if (action && edge.data?.sourcePortName === "window")
        edit.set(edge.target, action);
    }
    function resolveSource(
      ref: ArtifactRef,
      cardId?: string,
      producer?: { nodeId: string; port: string },
    ): ScanSource | undefined {
      const feed = cardId
        ? viewers.edges.find((e) => e.target === cardId)
        : null;
      const port = feed?.data?.sourcePortName;
      if (feed && !port) return;
      const output = feed && port ? { nodeId: feed.source, port } : producer;
      return output
        ? { kind: "output", ...output }
        : { kind: "artifact", ref, cardId };
    }
    const select: NonNullable<TiffWindowActions["select"]> = (
      ref,
      cardId,
      producer,
      page = 0,
    ) => {
      const source = resolveSource(ref, cardId, producer);
      if (source) start(source, page);
    };
    const keep: NonNullable<TiffWindowActions["keep"]> = (
      { ref, cardId, producer },
      window,
      whole,
    ) => {
      const source = resolveSource(ref, cardId, producer);
      if (!source) return;
      const placed = placeWindow(spec, source, window, whole);
      if (!placed) return;
      const current =
        source.kind === "artifact" ||
        singleOutputRef(
          byId.get(source.nodeId),
          source.port,
          nodeInstanceStates,
        )?.artifact_id === ref.artifact_id;
      setIntent(null);
      leave({ kind: "showStep", nodeId: placed.nodeId });
      track(placed, current);
    };
    if (!intent) return { edit, select, keep, editor: null };
    const input = intent.step
      ? inputs.get(intent.step)
      : intent.source.kind === "output"
        ? singleOutputRef(
            byId.get(intent.source.nodeId),
            intent.source.port,
            nodeInstanceStates,
          )
        : intent.source.ref;
    // Unmount the draft even when the previous successful Run is retained.
    if (!input) return { edit, select, keep, editor: null };
    const step = intent.step ? byId.get(intent.step) : null;
    const seed =
      !intent.resetPage && step?.data.config.scope === "Selected area"
        ? readTiffWindow(step.data.config)
        : null;
    const editor: AreaEditor = {
      source: intent.source,
      input,
      page: intent.page,
      seed,
      cancel: () => {
        setIntent(null);
        if (intent.fromCanvas)
          leave(
            step
              ? { kind: "showStep", nodeId: step.id }
              : { kind: "closeStage" },
          );
      },
      apply: (window, whole) => {
        if (currentEditor.current !== editor) return;
        const placed = placeWindow(
          spec,
          intent.source,
          window,
          whole,
          step?.id,
        );
        if (!placed) return;
        setIntent(null);
        leave({ kind: "showStep", nodeId: placed.nodeId });
        track(placed, true);
      },
    };
    return { edit, select, keep, editor };
  }, [
    graph,
    enabled,
    registry,
    viewers,
    nodes,
    nodeInstanceStates,
    document,
    placeWindow,
    track,
    open,
    leave,
    intent,
  ]);
  useLayoutEffect(() => {
    currentEditor.current = actions?.editor ?? null;
    return () => {
      currentEditor.current = null;
    };
  }, [actions]);
  return actions;
}
