/**
 * Brushing and linking across Stage panes (ADR 0031): one pane publishes an
 * exact item selection, the backend resolves it through record lineage onto
 * the other panes' artifacts, and each pane's sync mode decides what it does
 * with the answer. This module imports no React, DOM, or fetch.
 */

import type { ResolvedLineageTarget } from "@/lib/api";

import type {
  ArtifactLineageFeatureMatch,
  ArtifactLineageIncoming,
  ArtifactLineagePageMatch,
  ArtifactLineageSelection,
  PaneSyncMode,
} from "../artifact-interactions";

export interface StageLineageState {
  readonly activeSourcePaneId: string | null;
  readonly activeSelection: ArtifactLineageSelection | null;
  readonly syncModes: Readonly<Record<string, PaneSyncMode>>;
  readonly pinnedIncoming: Readonly<
    Record<string, ArtifactLineageIncoming | null>
  >;
  readonly resolvedByArtifactId: Readonly<
    Record<string, ArtifactLineageIncoming>
  >;
  readonly requestSeq: number;
}

export type StageLineageAction =
  | {
      readonly type: "publish_selection";
      readonly paneId: string;
      readonly selection: ArtifactLineageSelection | null;
    }
  | {
      readonly type: "resolution_received";
      readonly requestSeq: number;
      readonly resolvedByArtifactId: Readonly<
        Record<string, ArtifactLineageIncoming>
      >;
    }
  | {
      readonly type: "set_sync_mode";
      readonly paneId: string;
      readonly mode: PaneSyncMode;
      readonly snapshotIncoming: ArtifactLineageIncoming | null;
    }
  | { readonly type: "prune_panes"; readonly openPaneIds: readonly string[] }
  | {
      /**
       * A saved view opened: its panes take the modes it was saved with, and
       * a pin held on any earlier pane is let go.
       */
      readonly type: "apply_sync_modes";
      readonly modes: Readonly<Record<string, PaneSyncMode>>;
    }
  | {
      /**
       * The pane now draws another artifact: a chooser was answered, its
       * source was switched, or its step ran again.
       */
      readonly type: "pane_artifact_changed";
      readonly paneId: string;
    };

export const DEFAULT_PANE_SYNC_MODE: PaneSyncMode = "follow";

const NOTHING_RESOLVED: Readonly<Record<string, ArtifactLineageIncoming>> =
  Object.freeze({});

export const INITIAL_STAGE_LINEAGE_STATE: StageLineageState = {
  activeSourcePaneId: null,
  activeSelection: null,
  syncModes: {},
  pinnedIncoming: {},
  resolvedByArtifactId: NOTHING_RESOLVED,
  requestSeq: 0,
};

function sameSelection(
  left: ArtifactLineageSelection,
  right: ArtifactLineageSelection,
): boolean {
  if (left.artifactId !== right.artifactId) return false;
  if (left.items.length !== right.items.length) return false;
  return left.items.every((item, position) => {
    const other = right.items[position];
    return (
      other !== undefined &&
      item.kind === other.kind &&
      item.index === other.index &&
      item.id === other.id
    );
  });
}

function withoutKeys<T>(
  record: Readonly<Record<string, T>>,
  keep: (key: string) => boolean,
): Readonly<Record<string, T>> {
  const kept: Record<string, T> = {};
  let dropped = false;
  for (const [key, value] of Object.entries(record)) {
    if (keep(key)) kept[key] = value;
    else dropped = true;
  }
  return dropped ? kept : record;
}

export function reduceStageLineage(
  state: StageLineageState,
  action: StageLineageAction,
): StageLineageState {
  switch (action.type) {
    case "publish_selection": {
      const { paneId, selection } = action;
      if (selection === null || selection.items.length === 0) {
        // Only the publisher clears: clicking empty map in a following pane
        // must not drop the row another pane selected.
        if (state.activeSelection === null) return state;
        if (state.activeSourcePaneId !== paneId) return state;
        return {
          ...state,
          activeSourcePaneId: null,
          activeSelection: null,
          resolvedByArtifactId: NOTHING_RESOLVED,
          requestSeq: state.requestSeq + 1,
        };
      }
      // A viewer may publish the same selection again on a re-render; an
      // unchanged selection must not start another resolve.
      if (
        state.activeSourcePaneId === paneId &&
        state.activeSelection !== null &&
        sameSelection(state.activeSelection, selection)
      ) {
        return state;
      }
      // The previous answer stays until the new one lands, so a filtered pane
      // does not flash back to every row between two clicks.
      return {
        ...state,
        activeSourcePaneId: paneId,
        activeSelection: selection,
        requestSeq: state.requestSeq + 1,
      };
    }
    case "resolution_received": {
      if (action.requestSeq !== state.requestSeq) return state;
      return { ...state, resolvedByArtifactId: action.resolvedByArtifactId };
    }
    case "set_sync_mode": {
      const { paneId, mode } = action;
      const current = state.syncModes[paneId] ?? DEFAULT_PANE_SYNC_MODE;
      if (current === mode) return state;
      const syncModes = { ...state.syncModes, [paneId]: mode };
      if (mode === "pinned") {
        const snapshot = action.snapshotIncoming
          ? { ...action.snapshotIncoming, syncMode: "pinned" as const }
          : null;
        return {
          ...state,
          syncModes,
          pinnedIncoming: { ...state.pinnedIncoming, [paneId]: snapshot },
        };
      }
      return {
        ...state,
        syncModes,
        pinnedIncoming: withoutKeys(
          state.pinnedIncoming,
          (key) => key !== paneId,
        ),
      };
    }
    case "prune_panes": {
      const open = new Set(action.openPaneIds);
      const syncModes = withoutKeys(state.syncModes, (key) => open.has(key));
      const pinnedIncoming = withoutKeys(state.pinnedIncoming, (key) =>
        open.has(key),
      );
      const sourceClosed =
        state.activeSourcePaneId !== null &&
        !open.has(state.activeSourcePaneId);
      if (
        syncModes === state.syncModes &&
        pinnedIncoming === state.pinnedIncoming &&
        !sourceClosed
      ) {
        return state;
      }
      if (!sourceClosed) return { ...state, syncModes, pinnedIncoming };
      return {
        ...state,
        syncModes,
        pinnedIncoming,
        activeSourcePaneId: null,
        activeSelection: null,
        resolvedByArtifactId: NOTHING_RESOLVED,
        requestSeq: state.requestSeq + 1,
      };
    }
    case "apply_sync_modes":
      return { ...state, syncModes: { ...action.modes }, pinnedIncoming: {} };
    case "pane_artifact_changed": {
      const { paneId } = action;
      // A pin is a snapshot of items in the old artifact; drawn on the new one
      // it would point at unrelated rows, so the pane goes back to following.
      const wasPinned = state.syncModes[paneId] === "pinned";
      const wasSource = state.activeSourcePaneId === paneId;
      if (!wasPinned && !wasSource) return state;
      const next: StageLineageState = wasPinned
        ? {
            ...state,
            syncModes: withoutKeys(state.syncModes, (key) => key !== paneId),
            pinnedIncoming: withoutKeys(
              state.pinnedIncoming,
              (key) => key !== paneId,
            ),
          }
        : state;
      if (!wasSource) return next;
      // The selection named items of the artifact the pane no longer shows.
      return {
        ...next,
        activeSourcePaneId: null,
        activeSelection: null,
        resolvedByArtifactId: NOTHING_RESOLVED,
        requestSeq: state.requestSeq + 1,
      };
    }
    default: {
      const unhandled: never = action;
      return unhandled;
    }
  }
}

function sortedUnique(values: readonly number[]): number[] {
  return [...new Set(values)].sort((left, right) => left - right);
}

/** One resolved target as the incoming lineage a pane draws. */
export function convertResolvedTarget(
  sourcePaneId: string,
  target: ResolvedLineageTarget,
  selectionRevision?: number,
): ArtifactLineageIncoming {
  const rows: number[] = [];
  const regions: number[] = [];
  const featureMatches: ArtifactLineageFeatureMatch[] = [];
  const pageMatches: ArtifactLineagePageMatch[] = [];
  for (const match of target.matches ?? []) {
    if (match.kind === "page" || match.kind === "item") {
      pageMatches.push({
        artifactId: match.artifact_id,
        kind: match.kind,
        ...(match.index != null ? { index: match.index } : {}),
        ...(match.id != null ? { id: match.id } : {}),
      });
      continue;
    }
    if (typeof match.index !== "number") continue;
    if (match.kind === "row") rows.push(match.index);
    else if (match.kind === "region") regions.push(match.index);
    else if (match.kind === "feature") {
      featureMatches.push({
        artifactId: match.artifact_id,
        layerId: match.layer_id ?? null,
        featureIndex: match.index,
        roles: match.roles ?? [],
      });
    }
  }
  return {
    syncMode: DEFAULT_PANE_SYNC_MODE,
    sourcePaneId,
    selectionRevision,
    pageMatches,
    status:
      target.status === "resolved" && !target.matches?.length
        ? "no_match"
        : target.status,
    relationship: target.relationship,
    rowIndices: sortedUnique(rows),
    featureMatches,
    regionIndices: sortedUnique(regions),
    ...(typeof target.hops === "number" ? { hops: target.hops } : {}),
  };
}

export function syncModeForPane(
  state: StageLineageState,
  paneId: string,
): PaneSyncMode {
  return state.syncModes[paneId] ?? DEFAULT_PANE_SYNC_MODE;
}

/**
 * The live answer for `artifactId`, whatever the pane's mode: what a pane holds
 * when it is pinned now.
 */
export function resolvedLineageForPane(
  state: StageLineageState,
  paneId: string,
  artifactId: string | null,
  sequenceArtifactIds?: readonly string[],
): ArtifactLineageIncoming | null {
  if (!artifactId || paneId === state.activeSourcePaneId) return null;
  return resolvedPaneArtifacts(state.resolvedByArtifactId, {
    artifactId,
    sequenceArtifactIds,
  });
}

/** The live matches for a pane, also used by the Data flow tile. */
export function resolvedPaneArtifacts(
  resolvedByArtifactId: StageLineageState["resolvedByArtifactId"],
  {
    artifactId,
    sequenceArtifactIds,
  }: Pick<StageLineagePane, "artifactId" | "sequenceArtifactIds">,
): ArtifactLineageIncoming | null {
  if (!artifactId) return null;
  const resolved = resolvedByArtifactId[artifactId];
  if (sequenceArtifactIds?.length) {
    // Match indices are local to each artifact. Never combine row or feature
    // indices across members of a sequence displayed by a scalar renderer.
    const members = new Set(sequenceArtifactIds);
    const pageMatches: ArtifactLineagePageMatch[] = [];
    let firstMatch: ArtifactLineageIncoming | undefined;
    let empty: ArtifactLineageIncoming | undefined;
    let complete = true;
    for (const id of members) {
      const answer = resolvedByArtifactId[id];
      if (!answer) {
        complete = false;
        continue;
      }
      if (answer.status === "no_match") empty ??= answer;
      if (answer.status !== "resolved") continue;
      for (const match of answer.pageMatches ?? []) {
        if (!members.has(match.artifactId)) continue;
        firstMatch ??= answer;
        pageMatches.push(match);
      }
    }
    if (firstMatch) return { ...firstMatch, pageMatches };
    // Never treat a partial batch failure as proof that no sequence member matched.
    if (!complete) return null;
    if (empty && resolved?.status !== "resolved") return empty;
  }
  if (!resolved || resolved.status === "unrelated") return null;
  return resolved;
}

/** What `paneId`, drawing `artifactId`, receives from the publishing pane. */
export function incomingLineageForPane(
  state: StageLineageState,
  paneId: string,
  artifactId: string | null,
  sequenceArtifactIds?: readonly string[],
): ArtifactLineageIncoming | null {
  // A pane never receives its own selection back.
  if (!artifactId || paneId === state.activeSourcePaneId) return null;
  const mode = syncModeForPane(state, paneId);
  if (mode === "off") return null;
  if (mode === "pinned") return state.pinnedIncoming[paneId] ?? null;
  const resolved = resolvedLineageForPane(
    state,
    paneId,
    artifactId,
    sequenceArtifactIds,
  );
  return resolved ? { ...resolved, syncMode: mode } : null;
}

export interface StageLineagePane {
  readonly paneId: string;
  readonly artifactId: string | null;
  readonly sequenceArtifactIds?: readonly string[];
}

/** The artifacts a resolve must answer for: each listening pane but the publisher. */
export function lineageTargetArtifactIds(
  state: StageLineageState,
  panes: readonly StageLineagePane[],
): string[] {
  const ids = new Set<string>();
  for (const pane of panes) {
    if (pane.artifactId === null) continue;
    if (pane.paneId === state.activeSourcePaneId) continue;
    const mode = syncModeForPane(state, pane.paneId);
    if (mode !== "follow" && mode !== "filter") continue;
    ids.add(pane.artifactId);
    for (const id of pane.sequenceArtifactIds ?? []) ids.add(id);
  }
  return [...ids].sort();
}
