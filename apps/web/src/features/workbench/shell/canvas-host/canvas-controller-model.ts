import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import { ARTIFACT_CARD_OUTPUT_HANDLE } from "../../artifacts/artifact-connections";
import type { ContextualDiscoverySession } from "../../cell-canvas/ContextualNodeDiscovery";
import {
  portAnchorCenter,
  type CellCardModel,
  type CellPort,
  type WorldPoint,
} from "../../cell-canvas/cell-model";

/**
 * Where the open discovery list hangs from: the port its wire left, drawn on
 * the source card. A swap has no wire, so it hangs from nothing and the list
 * sits on the node's own title. Null when the card or port is gone.
 */
export function discoveryAnchor(
  cards: readonly CellCardModel[],
  discovery: ContextualDiscoverySession,
  punched: boolean,
): { point: WorldPoint; port: CellPort } | null {
  const card = cards.find(({ id }) => id === discovery.sourceNodeId);
  if (!card) return null;
  const endpoint = discovery.sourceEndpoint;
  const portId =
    endpoint.kind === "node"
      ? null
      : endpoint.kind === "artifact-card"
        ? ARTIFACT_CARD_OUTPUT_HANDLE
        : endpoint.plugId
          ? `${endpoint.portName}::${endpoint.plugId}`
          : endpoint.portName;
  const portDirection =
    endpoint.kind === "port" ? endpoint.direction : "output";
  const port = card.ports.find(
    ({ id, direction }) => id === portId && direction === portDirection,
  );
  if (!port) return null;
  return { point: portAnchorCenter(card, port, punched), port };
}

/**
 * The plug id a card hands back for one of `portName`'s plugs. The canvas
 * names a plug `port::plug`; the document names it by the plug alone.
 */
export function plugIdOnPort(portName: string, cellPlugId: string): string {
  return cellPlugId.startsWith(`${portName}::`)
    ? cellPlugId.slice(portName.length + 2)
    : cellPlugId;
}

/** Whether `next` replaced any card, feed or annotation of `current`. */
export function artifactViewerLayerChanged(
  current: ArtifactViewerCanvasState,
  next: ArtifactViewerCanvasState,
): boolean {
  return (
    next.nodes.some((node, index) => node !== current.nodes[index]) ||
    next.edges.some((edge, index) => edge !== current.edges[index]) ||
    next.annotations.some(
      (annotation, index) => annotation !== current.annotations[index],
    )
  );
}

/** The sentence a clean-up's toast leads with. */
export function cleanupLead(
  scope: "all" | "selected",
  plan: { affectedCardCount: number; experimentCount: number },
): string {
  if (scope === "selected") {
    return `Tidied ${plan.affectedCardCount} selected cards`;
  }
  return plan.experimentCount > 0
    ? `Cleaned up ${plan.affectedCardCount} cards across ${plan.experimentCount} experiment${plan.experimentCount === 1 ? "" : "s"}`
    : `Cleaned up ${plan.affectedCardCount} card${plan.affectedCardCount === 1 ? "" : "s"}`;
}

/** The toast after undoing one clean-up, with `remaining` still to undo. */
export function cleanupUndoLead(remaining: number): string {
  return remaining === 1
    ? "Undid last cleanup · 1 step to initial layout"
    : `Undid last cleanup · ${remaining} steps to initial layout`;
}
