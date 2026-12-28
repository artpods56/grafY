import { RELATED_CANDIDATES_TITLE } from "./related-candidates-model";
import { liveToolTitle } from "../../artifacts/presentation/selection-tools";
import type { StagePane } from "./stage-types";
import type { StagePaneData } from "./stage-pane-context";

/** What a pane's header calls it: a card's title, `Step · Port`, and so on. */
export function stagePaneTitle(
  pane: StagePane,
  data: Pick<StagePaneData, "nodes" | "cards" | "cardEdges" | "canvas"> &
    Partial<Pick<StagePaneData, "registry">>,
  mode: "edit" | "use" = "edit",
): string {
  const source = pane.source;
  switch (source.kind) {
    case "card": {
      const card = data.cards.find((item) => item.id === source.cardId);
      const titled = card?.data.title?.trim();
      if (titled) return titled;
      const feed = data.cardEdges.find((edge) => edge.target === source.cardId);
      const portName = feed?.data?.sourcePortName;
      const node = feed
        ? data.nodes.find((item) => item.id === feed.source)
        : undefined;
      const port = node?.data.spec.outputs.find(
        (item) => item.name === portName,
      );
      if (port?.title?.trim()) return port.title;
      if (mode === "use") return "Data";
      if (node) return node.data.spec.title;
      return "Card";
    }
    case "output": {
      const node = data.nodes.find((item) => item.id === source.nodeId);
      const port = node?.data.spec.outputs.find(
        (item) => item.name === source.port,
      );
      const portTitle = port?.title?.trim() || source.port;
      if (mode === "use") return port?.title?.trim() || "Data";
      return node ? `${node.data.spec.title} · ${portTitle}` : portTitle;
    }
    case "artifact":
      return source.title?.trim() || (mode === "use" ? "Data" : "Artifact");
    case "node": {
      const node = data.nodes.find((item) => item.id === source.nodeId);
      return node?.data.spec.title ?? "Step";
    }
    case "decision-queue":
      return source.role === "candidates"
        ? RELATED_CANDIDATES_TITLE
        : "Decisions";
    case "live-tool":
      return liveToolTitle({ canvas: data.canvas, nodes: data.nodes }, source);
    case "review-slot":
      return source.role === "output" ? "Output" : "Source";
    case "flow":
      return FLOW_TITLE;
    case "chooser":
      return CHOOSER_TITLE;
    default: {
      const exhaustive: never = source;
      return exhaustive;
    }
  }
}

export const CHOOSER_TITLE = "Open in pane";
const FLOW_TITLE = "Data flow";
