import { instanceKeyText } from "../../collaboration/protocol";

/**
 * A mapped step's own count (§7.2, B4a), pure. The room keeps the newest
 * `unit: "items"` frame with an empty `invocation_path` of each instance apart
 * from its items' inner frames; card, bar, strip and Runs row read the count
 * only from it.
 */

export interface ItemsProgress {
  readonly done: number;
  readonly total: number;
}

/** The newest items frame the room keeps for an instance. */
export interface ItemsFrame {
  readonly fingerprint: string;
  readonly current: number | null;
  readonly total: number | null;
}

/** The room's progress map, as far as the count is concerned. */
export interface ItemsProgressLookup {
  get(key: string): { readonly items?: ItemsFrame | null } | undefined;
}

export interface ItemsProgressScope {
  readonly projectId: string;
  readonly graphId: string;
  readonly callPath: readonly string[];
}

/** The count in an items frame, when it belongs to the instance's fingerprint. */
export function itemsProgressOfFrame(
  frame: ItemsFrame | null | undefined,
  fingerprint: string | null | undefined,
): ItemsProgress | null {
  if (!frame || fingerprint == null || frame.fingerprint !== fingerprint) {
    return null;
  }
  if (frame.current === null || frame.total === null || frame.total <= 0) {
    return null;
  }
  return { done: Math.min(frame.current, frame.total), total: frame.total };
}

/** A step's item count on the open Graph, or null when it counts no items. */
export function itemsProgressFor(
  progress: ItemsProgressLookup | undefined,
  scope: ItemsProgressScope,
  nodeId: string,
  fingerprint: string | null | undefined,
): ItemsProgress | null {
  const history = progress?.get(
    instanceKeyText({
      project_id: scope.projectId,
      graph_id: scope.graphId,
      call_path: scope.callPath,
      node_id: nodeId,
      map_index: null,
    }),
  );
  return itemsProgressOfFrame(history?.items, fingerprint);
}
