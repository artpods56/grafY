import { useMemo, useState } from "react";
import type { ArtifactRef, NodeRegistry } from "@/lib/api/contract";
import {
  isSelectArea,
  type ScanSource,
} from "../authoring/tiff-window-commands";
import type { TiffWindowActions } from "../authoring/tiff-window-context";
import { readTiffWindow } from "../artifacts/tiff-window";
import type { ArtifactViewerCanvasState } from "../artifacts/artifact-viewer";
import type { WorkflowNode } from "../authoring/types";
import type { AuthoredGraphDocument } from "../authoring/graph-document";
import type { CanvasPlacement } from "./canvas-host/useCanvasPlacement";
import type { LeaveIntent } from "./review/decision-leave-reducer";
import { singleInputRef } from "./single-input-ref";

type Intent = {
  graph: string | null;
  source: ScanSource;
  step?: string;
  page: number;
};
export function useTiffWindowActions({
  graph,
  enabled,
  registry,
  viewers,
  nodes,
  document,
  place,
  leave,
  open,
}: {
  graph: string | null;
  enabled: boolean;
  registry: Pick<NodeRegistry, "nodes"> | null | undefined;
  viewers: ArtifactViewerCanvasState;
  nodes: readonly WorkflowNode[];
  document: AuthoredGraphDocument;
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
  return useMemo<TiffWindowActions | null>(() => {
    const spec = registry?.nodes.find(isSelectArea);
    if (!enabled || !spec) return null;
    const byId = new Map(nodes.map((node) => [node.id, node]));
    function start(source: ScanSource, page: number, step?: string) {
      setIntent({ graph, source, page, step });
      leave({
        kind: "openSources",
        sources: [
          source.kind === "artifact" && source.cardId
            ? { kind: "card", cardId: source.cardId }
            : source,
        ],
      });
    }
    const edit = new Map<string, () => void>();
    const inputs = new Map<string, ArtifactRef>();
    for (const node of nodes) {
      if (
        !isSelectArea(node.data.spec) ||
        node.data.compatibility.status !== "supported"
      )
        continue;
      const ref = singleInputRef("tiff", node.id, byId, document);
      if (!ref) continue;
      const edge = document.edges.find(
        (e) =>
          e.enabled !== false && e.to_node === node.id && e.to_port === "tiff",
      );
      const source: ScanSource = edge
        ? { kind: "output", nodeId: edge.from_node, port: edge.from_port }
        : { kind: "artifact", ref };
      inputs.set(node.id, ref);
      edit.set(node.id, () =>
        start(source, Number(node.data.config.page ?? 0), node.id),
      );
    }
    for (const edge of viewers.edges) {
      const action = edit.get(edge.source);
      if (action && edge.data?.sourcePortName === "window")
        edit.set(edge.target, action);
    }
    const select = (
      ref: ArtifactRef,
      cardId?: string,
      producer?: { nodeId: string; port: string },
      page = 0,
    ) => {
      const feed = cardId
        ? viewers.edges.find((e) => e.target === cardId)
        : null;
      const port = feed?.data?.sourcePortName;
      if (feed && !port) return;
      const output = feed && port ? { nodeId: feed.source, port } : producer;
      start(
        output
          ? { kind: "output", ...output }
          : { kind: "artifact", ref, cardId },
        page,
      );
    };
    const input = intent?.step ? inputs.get(intent.step) : undefined;
    if (!intent || (intent.step && !input))
      return { edit, select, editor: null };
    const step = intent.step ? byId.get(intent.step) : null;
    const seed =
      step?.data.config.scope === "Selected area"
        ? readTiffWindow(step.data.config)
        : null;
    return {
      edit,
      select,
      editor: {
        source: intent.source,
        input,
        page: intent.page,
        seed,
        cancel: () => setIntent(null),
        apply: (window, whole) => {
          place(spec, intent.source, window, whole, step?.id);
          setIntent(null);
          leave({ kind: "closeStage" });
        },
      },
    };
  }, [
    graph,
    enabled,
    registry,
    viewers,
    nodes,
    document,
    place,
    leave,
    intent,
  ]);
}
