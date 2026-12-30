/**
 * Saved Named Views: a Stage layout as the Graph's presentation stores it
 * (`GraphPresentationDocument.views`) and back. The wire shape is snake_case
 * and keeps only what a teammate can open again: no chooser or one-off
 * artifact pane, no maximized pane, no sequence-review page. This module
 * imports no React, DOM, or fetch.
 */

import type { PaneSyncMode } from "../../artifacts/artifact-interactions";
import { MAX_VISIBLE_COLUMN_COUNT } from "../../artifacts/artifact-renderers/table/constants";
import type { ProjectView } from "@/lib/api";

import {
  bindViewResults,
  MAX_SAVED_VIEWS,
  type ResultCardForOutput,
} from "../../artifacts/saved-views";
import { createUuid } from "../../authoring/uuid";
import { clampRatio, listLeafPaneIds } from "./stage-layout-reducer";
import { samePaneSource, type PaneSourceOption } from "./pane-source-options";
import type {
  PaneSource,
  SplitNode,
  StageCoordinator,
  StagePane,
  StageView,
} from "./stage-types";

export type SavedPresentationView = ProjectView;
export { MAX_SAVED_VIEWS };
export const SAVED_VIEW_TITLE_MAX_LENGTH = 120;
/** Every saved view id starts with this, which is how `?view=` tells one apart. */
export const SAVED_VIEW_ID_PREFIX = "view-";
/** A longer pane mode is refused by the room; such a pane saves no mode. */
const SAVED_VIEW_MODE_MAX_LENGTH = 64;
const FALLBACK_TITLE = "View";

export type SavedSyncMode = "follow" | "filter" | "off";

type SavedPane = SavedPresentationView["panes"][number];
type SavedPaneSource = SavedPane["source"];
type SavedSplitNode = SavedPresentationView["root"];

export function isSavedViewId(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith(SAVED_VIEW_ID_PREFIX);
}

/** A pin holds one moment's items, so a saved view reopens it following. */
export function persistableSyncMode(
  mode: PaneSyncMode | undefined,
): SavedSyncMode | null {
  if (mode === "follow" || mode === "filter" || mode === "off") return mode;
  if (mode === "pinned") return "follow";
  return null;
}

export interface StageViewToPresentationOptions {
  /** Keep this id (an update of an existing view). Must start with `view-`. */
  readonly id?: string;
  readonly syncModes?: Readonly<Record<string, PaneSyncMode>>;
  readonly cardForOutput?: ResultCardForOutput;
  readonly createId?: () => string;
}

/**
 * The view as the presentation stores it, or null when nothing in it can be
 * saved: a blank title, or only chooser and one-off artifact panes.
 */
export function stageViewToPresentation(
  view: StageView,
  title: string,
  options?: StageViewToPresentationOptions,
): SavedPresentationView | null {
  const trimmed = title.trim().slice(0, SAVED_VIEW_TITLE_MAX_LENGTH).trim();
  if (!trimmed) return null;
  const root = persistableTree(view.root, view.panes);
  if (root === null) return null;
  const panes: SavedPane[] = [];
  const kept = new Set(listLeafPaneIds(root));
  for (const paneId of kept) {
    const pane = view.panes[paneId];
    const source = pane ? savedSource(pane.source, kept) : null;
    if (!pane || !source) return null;
    panes.push({
      id: pane.id,
      source,
      mode: savedMode(pane),
      sync_mode: persistableSyncMode(options?.syncModes?.[pane.id]),
      visible_columns: savedVisibleColumns(pane),
      ...(pane.filters?.length ? { filters: pane.filters } : {}),
    });
  }
  return bindViewResults(
    {
      id: savedViewId(view, options),
      title: trimmed,
      root: savedTree(root),
      panes,
      ...savedCoordinator(view.coordinator),
    },
    options?.cardForOutput,
  );
}

/** The Stage view a saved view opens, and the sync mode each pane had. */
export function presentationToStageView(saved: SavedPresentationView): {
  readonly view: StageView;
  readonly syncModes: Readonly<Record<string, SavedSyncMode>>;
} {
  const panes: Record<string, StagePane> = {};
  const syncModes: Record<string, SavedSyncMode> = {};
  for (const pane of saved.panes) {
    // Candidate rows are a second display mode of the same review step.
    // Stage also needs the role in the source for ad hoc URLs and pane moves.
    const source = stageSource(pane.source);
    const candidates =
      source.kind === "decision-queue" && pane.mode === "candidates";
    panes[pane.id] = {
      id: pane.id,
      source: candidates ? { ...source, role: "candidates" } : source,
      ...(pane.mode && !candidates ? { mode: pane.mode } : {}),
      ...(pane.filters?.length ? { filters: pane.filters } : {}),
      ...(pane.visible_columns?.length
        ? { visibleColumns: pane.visible_columns }
        : {}),
    };
    if (pane.sync_mode) syncModes[pane.id] = pane.sync_mode;
  }
  const root = stageTree(saved.root);
  return {
    view: {
      id: saved.id,
      title: saved.title,
      root,
      panes,
      activePaneId: listLeafPaneIds(root)[0] ?? saved.panes[0]?.id ?? "",
      maximizedPaneId: null,
      coordinator: stageCoordinator(saved),
    },
    syncModes,
  };
}

export function canSaveStageView(view: StageView | null): boolean {
  return (
    view !== null && stageViewToPresentation(view, FALLBACK_TITLE) !== null
  );
}

/**
 * Whether the open Stage differs from the saved view it came from in anything
 * the view stores: layout, sources, modes, sync modes, pane columns, filters or
 * coordinator. Ratios compare to three places, so a drag that lands where it
 * started is no change.
 */
export function savedViewHasUnsavedChanges(
  saved: SavedPresentationView,
  current: StageView,
  currentSyncModes?: Readonly<Record<string, PaneSyncMode>>,
  cardForOutput?: ResultCardForOutput,
): boolean {
  const serialized = stageViewToPresentation(current, saved.title, {
    id: saved.id,
    syncModes: currentSyncModes,
    cardForOutput,
  });
  if (serialized === null) return true;
  return (
    canonicalView(serialized) !==
    canonicalView(bindViewResults(saved, cardForOutput))
  );
}

/**
 * A name for the view from what its panes show (`Match places + Compose map`),
 * numbered past any title the Graph's views already use.
 */
export function defaultSavedViewTitle(
  view: StageView,
  options: readonly PaneSourceOption[],
  existingTitles: readonly string[],
): string {
  return uniqueSavedViewTitle(baseTitle(view, options), existingTitles);
}

/** `title`, or `title 2`, `title 3`… past the titles already taken. */
export function uniqueSavedViewTitle(
  title: string,
  existingTitles: readonly string[],
): string {
  const base =
    title.trim().slice(0, SAVED_VIEW_TITLE_MAX_LENGTH) || FALLBACK_TITLE;
  const taken = new Set(
    existingTitles.map((existing) => existing.trim().toLowerCase()),
  );
  if (!taken.has(base.toLowerCase())) return base;
  for (let suffix = 2; ; suffix += 1) {
    const tail = ` ${suffix}`;
    const candidate = `${base.slice(0, SAVED_VIEW_TITLE_MAX_LENGTH - tail.length)}${tail}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

function baseTitle(
  view: StageView,
  options: readonly PaneSourceOption[],
): string {
  const stamped = view.title?.trim();
  if (stamped) return stamped;
  if (view.coordinator?.kind === "decision-queue") return "Review decisions";
  if (view.coordinator?.kind === "sequence-review") return "Review";
  const labels: string[] = [];
  for (const paneId of listLeafPaneIds(view.root)) {
    const shown = view.panes[paneId]?.source;
    if (!shown || savedSource(shown) === null) continue;
    // An older run of an output is still that output by name.
    const source: PaneSource =
      shown.kind === "output"
        ? { kind: "output", nodeId: shown.nodeId, port: shown.port }
        : shown;
    const label = options
      .find((option) => samePaneSource(option.source, source))
      ?.label.trim();
    if (label && !labels.includes(label)) labels.push(label);
  }
  const [first, second] = labels;
  if (first === undefined) return FALLBACK_TITLE;
  if (second === undefined) return first;
  const extra = labels.length - 2;
  return extra > 0 ? `${first} + ${second} +${extra}` : `${first} + ${second}`;
}

function savedViewId(
  view: StageView,
  options: StageViewToPresentationOptions | undefined,
): string {
  if (options?.id !== undefined && isSavedViewId(options.id)) return options.id;
  if (isSavedViewId(view.id)) return view.id;
  return `${SAVED_VIEW_ID_PREFIX}${(options?.createId ?? createUuid)()}`;
}

function savedMode(pane: StagePane): string | null {
  if (pane.source.kind === "decision-queue" && pane.source.role)
    return pane.source.role;
  const mode = pane.mode?.trim();
  if (!mode || mode.length > SAVED_VIEW_MODE_MAX_LENGTH) return null;
  return mode;
}

/**
 * The pane's columns as the room stores them: trimmed, blanks dropped,
 * repeats keeping their first position, capped at
 * {@link MAX_VISIBLE_COLUMN_COUNT}, and null when nothing survives — an
 * unset or emptied layout saves as the default, not as an empty list.
 */
function savedVisibleColumns(pane: StagePane): readonly string[] | null {
  const columns = pane.visibleColumns;
  if (!columns?.length) return null;
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const raw of columns) {
    const column = raw.trim();
    if (!column || seen.has(column)) continue;
    seen.add(column);
    kept.push(column);
    if (kept.length >= MAX_VISIBLE_COLUMN_COUNT) break;
  }
  return kept.length > 0 ? kept : null;
}

/**
 * The tree without panes a view cannot store; a split that loses one side
 * collapses into the side it keeps, and every ratio lands inside the bounds.
 */
function persistableTree(
  node: SplitNode,
  panes: Readonly<Record<string, StagePane>>,
): SplitNode | null {
  if (node.kind === "leaf") {
    const source = panes[node.paneId]?.source;
    return source && savedSource(source) ? node : null;
  }
  const first = persistableTree(node.first, panes);
  const second = persistableTree(node.second, panes);
  if (first === null) return second;
  if (second === null) return first;
  return { ...node, first, second, ratio: clampRatio(node.ratio) };
}

function savedTree(node: SplitNode): SavedSplitNode {
  if (node.kind === "leaf") return { kind: "leaf", pane_id: node.paneId };
  return {
    kind: "split",
    id: node.id,
    axis: node.axis,
    ratio: node.ratio,
    first: savedTree(node.first),
    second: savedTree(node.second),
  };
}

function stageTree(node: SavedSplitNode): SplitNode {
  if (node.kind === "leaf") return { kind: "leaf", paneId: node.pane_id };
  return {
    kind: "split",
    id: node.id,
    axis: node.axis,
    ratio: clampRatio(node.ratio),
    first: stageTree(node.first),
    second: stageTree(node.second),
  };
}

function savedSource(
  source: PaneSource,
  kept?: ReadonlySet<string>,
): SavedPaneSource | null {
  switch (source.kind) {
    case "output":
      return { kind: "output", node_id: source.nodeId, port: source.port };
    case "card":
      return { kind: "card", card_id: source.cardId };
    case "node":
      return { kind: "node", node_id: source.nodeId };
    case "decision-queue":
      return { kind: "decision-queue", node_id: source.nodeId };
    case "live-tool":
      return {
        kind: "live-tool",
        graph_id: source.graphId,
        node_id: source.nodeId,
        target_map_pane_ids:
          kept && source.targetMapPaneIds
            ? source.targetMapPaneIds.filter((id) => kept.has(id))
            : source.targetMapPaneIds,
        paused: source.paused,
        query_name_column: source.queryNameColumn,
        query_lon_column: source.queryLonColumn,
        query_lat_column: source.queryLatColumn,
        query_ignore_coordinates: source.queryIgnoreCoordinates,
        output_port: source.outputPort,
        output_id_column: source.outputIdColumn,
        output_label_column: source.outputLabelColumn,
        output_lon_column: source.outputLonColumn,
        output_lat_column: source.outputLatColumn,
      };
    case "review-slot":
      return { kind: "review-slot", role: source.role };
    case "flow":
      return { kind: "flow" };
    case "artifact":
    case "chooser":
      return null;
    default: {
      const exhaustive: never = source;
      return exhaustive;
    }
  }
}

function stageSource(source: SavedPaneSource): PaneSource {
  switch (source.kind) {
    case "output":
      return { kind: "output", nodeId: source.node_id, port: source.port };
    case "card":
      return { kind: "card", cardId: source.card_id };
    case "node":
      return { kind: "node", nodeId: source.node_id };
    case "decision-queue":
      return { kind: "decision-queue", nodeId: source.node_id };
    case "live-tool":
      return {
        kind: "live-tool",
        graphId: source.graph_id,
        nodeId: source.node_id,
        targetMapPaneIds: source.target_map_pane_ids,
        paused: source.paused,
        queryNameColumn: source.query_name_column,
        queryLonColumn: source.query_lon_column,
        queryLatColumn: source.query_lat_column,
        queryIgnoreCoordinates: source.query_ignore_coordinates,
        outputPort: source.output_port,
        outputIdColumn: source.output_id_column,
        outputLabelColumn: source.output_label_column,
        outputLonColumn: source.output_lon_column,
        outputLatColumn: source.output_lat_column,
      };
    case "review-slot":
      return { kind: "review-slot", role: source.role };
    case "flow":
      return { kind: "flow" };
    default: {
      const exhaustive: never = source;
      return exhaustive;
    }
  }
}

function savedCoordinator(
  coordinator: StageCoordinator | null,
): Pick<
  SavedPresentationView,
  "coordinator_kind" | "coordinator_node_id" | "coordinator_port"
> {
  if (coordinator === null) {
    return {
      coordinator_kind: "none",
      coordinator_node_id: null,
      coordinator_port: null,
    };
  }
  if (coordinator.kind === "decision-queue") {
    return {
      coordinator_kind: "decision-queue",
      coordinator_node_id: coordinator.nodeId,
      coordinator_port: null,
    };
  }
  return {
    coordinator_kind: "sequence-review",
    coordinator_node_id: coordinator.nodeId,
    coordinator_port: coordinator.port,
  };
}

function stageCoordinator(
  saved: SavedPresentationView,
): StageCoordinator | null {
  const nodeId = saved.coordinator_node_id;
  if (!nodeId) return null;
  if (saved.coordinator_kind === "decision-queue") {
    return { kind: "decision-queue", nodeId };
  }
  if (saved.coordinator_kind === "sequence-review" && saved.coordinator_port) {
    return {
      kind: "sequence-review",
      nodeId,
      port: saved.coordinator_port,
      itemIndex: 0,
      compare: null,
      history: null,
    };
  }
  return null;
}

/**
 * One string per stored meaning: fixed key order, absent and null alike,
 * panes in leaf order, ratios to three places.
 */
function canonicalView(view: SavedPresentationView): string {
  const byId = new Map(view.panes.map((pane) => [pane.id, pane]));
  const panes = savedLeafIds(view.root).map((paneId) => {
    const pane = byId.get(paneId);
    return pane
      ? [
          pane.id,
          canonicalSource(pane.source),
          pane.mode ?? null,
          pane.sync_mode ?? null,
          pane.visible_columns ?? null,
          pane.filters?.map(({ column, op, value }) => [
            column,
            op,
            value ?? null,
          ]) ?? [],
        ]
      : [paneId, null];
  });
  return JSON.stringify([
    view.id,
    view.title,
    view.coordinator_kind,
    view.coordinator_node_id ?? null,
    view.coordinator_port ?? null,
    canonicalTree(view.root),
    panes,
    view.panes.length,
  ]);
}

function canonicalSource(source: SavedPaneSource): unknown[] {
  switch (source.kind) {
    case "output":
      return [source.kind, source.node_id, source.port];
    case "card":
      return [source.kind, source.card_id];
    case "node":
    case "decision-queue":
      return [source.kind, source.node_id];
    case "live-tool":
      return [
        source.kind,
        source.graph_id,
        source.node_id,
        source.target_map_pane_ids,
        source.paused ?? false,
        source.query_name_column,
        source.query_lon_column,
        source.query_lat_column,
        source.query_ignore_coordinates ?? false,
        source.output_port,
        source.output_id_column,
        source.output_label_column,
        source.output_lon_column,
        source.output_lat_column,
      ];
    case "review-slot":
      return [source.kind, source.role];
    case "flow":
      return [source.kind];
    default: {
      const exhaustive: never = source;
      return exhaustive;
    }
  }
}

function canonicalTree(node: SavedSplitNode): unknown {
  if (node.kind === "leaf") return node.pane_id;
  return [
    node.id,
    node.axis,
    Math.round(node.ratio * 1000) / 1000,
    canonicalTree(node.first),
    canonicalTree(node.second),
  ];
}

function savedLeafIds(node: SavedSplitNode): string[] {
  if (node.kind === "leaf") return [node.pane_id];
  return [...savedLeafIds(node.first), ...savedLeafIds(node.second)];
}
