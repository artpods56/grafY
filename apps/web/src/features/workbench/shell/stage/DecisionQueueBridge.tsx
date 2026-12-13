"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, LocateFixed, Map as MapIcon, Rows3 } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import type { ArtifactRef } from "@/lib/api";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { GraphCommand } from "../../authoring/graph-document";
import {
  TableArtifactRenderer,
  type TableReviewOverlay,
  type TableReviewRowOverlay,
  type TableReviewRowStatus,
} from "../../artifacts/artifact-renderers/table-renderer";
import type {
  GeoMapCandidatePin,
  GeoMapEditOverlay,
  GeoMapLookupPin,
} from "../../artifacts/geo-map/edit-overlay";
import { artifactTypeKey } from "../../artifacts/artifact-type-key";
import {
  findPlaceCandidateRow,
  parsePlaceCandidates,
  placeCandidateRowsToPins,
  type PlaceCandidateRow,
} from "../../artifacts/presentation/place-candidates-model";
import type { PinnedToolRecord } from "../../artifacts/presentation/pinned-live-tool-reducer";
import {
  usePinnedLiveTool,
  type UsePinnedLiveToolResult,
} from "../../artifacts/presentation/usePinnedLiveTool";
import { PaneShell } from "../../artifacts/presentation/PaneShell";
import type { PaneMenuItem } from "../../artifacts/presentation/chrome-types";
import type { PaneWindowControlActions } from "../../artifacts/presentation/pane-window-controls";
import {
  LiveToolResultBar,
  LiveToolRunnerMenu,
} from "../../artifacts/presentation/LiveToolRunnerMenu";
import { useLiveToolPayload } from "../../artifacts/presentation/pane-live-tools";
import {
  GEO_PLACE_CANDIDATES,
  liveToolTitle,
  type MatchedGraphTool,
  type PaneSelection,
  type PaneToolResultPreview,
} from "../../artifacts/presentation/selection-tools";
import type { PaneLiveToolGraph } from "../../artifacts/presentation/types";
import { useLiveNodeTool } from "../../artifacts/presentation/useLiveNodeTool";
import { isShortcutTarget } from "../commands/keymap";
import { cellText, cellNumber } from "./decision-queue-model";
import type {
  DecisionQueueCandidate,
  DecisionQueueConfig,
  DecisionQueueItem,
} from "./decision-queue-model";
import type { LiveToolPaneModel } from "./LiveToolCandidatesPane";
import { samePaneSource, type PaneSourceOption } from "./PaneSourcePicker";
import type { SplitPaneRenderMeta } from "./SplitTreeRenderer";
import { StageHost } from "./StageHost";
import { StagePaneHost } from "./StagePaneHost";
import {
  DECISION_QUEUE_MAP_SPLIT_RATIO,
  liveToolSourceKey,
  sameLiveToolTarget,
  type LiveToolPatch,
  type LiveToolSource,
  type PaneDropSide,
  type PaneSource,
  type SplitAxis,
  type StageDropTarget,
  type StagePane,
  type StageView,
} from "./stage-types";
import {
  DecisionQueueBanners,
  isReviewComplete,
  MissingKeyColumnPrompt,
  TableReviewBar,
} from "./TableReviewBar";
import { reviewBarFoldWidth } from "./review-bar-fold";
import {
  useDecisionQueueSession,
  type DecisionOriginInput,
  type FoundCandidate,
} from "./useDecisionQueueSession";

const s = stylex.create({
  title: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  banners: { display: "grid", minWidth: 0 },
  bannerText: {
    margin: 0,
    paddingBlock: tokens.space1,
    paddingInline: tokens.space3,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorDanger,
  },
  notice: {
    display: "grid",
    justifyItems: "center",
    alignContent: "center",
    gap: tokens.space3,
    height: "100%",
    padding: tokens.space6,
    boxSizing: "border-box",
    maxWidth: 480,
    marginInline: "auto",
    textAlign: "center",
  },
  noticeTitle: {
    margin: 0,
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
    color: tokens.colorText,
  },
  noticeBody: {
    margin: 0,
    fontSize: tokens.fontSizeSm,
    lineHeight: tokens.lineHeightBody,
    color: tokens.colorMuted,
  },
});

export interface DecisionQueueBridgeProps {
  readonly stageView: StageView;
  /** The phone frame: controls collapse to compact touch targets. */
  readonly compact: boolean;
  readonly workspaceId: string;
  /** The `table.apply_decisions` step under review. */
  readonly nodeId: string;
  /** Its title, for the pane header and accessible name. */
  readonly nodeTitle: string;
  readonly nodeConfig: Readonly<Record<string, unknown>>;
  /** The table the queue reads: the step's `items` input. Null until it has one. */
  readonly itemsArtifactRef: ArtifactRef | null;
  /** The origin holding the step's authored decisions, if it has one. */
  readonly decisionsOrigin: DecisionOriginInput | null;
  readonly canEdit: boolean;
  /** Who signs the decisions this person saves. */
  readonly actorName: string | null;
  readonly commitCommands: (commands: GraphCommand[]) => Promise<void>;
  readonly options: readonly PaneSourceOption[];
  readonly onBack: () => void;
  readonly onShowOnCanvas?: () => void;
  /** Opens this step's settings, where columns can be configured. */
  readonly onOpenNodeSettings?: () => void;
  /** Patches `key_column` directly from the inline identifier prompt. */
  readonly onPickKeyColumn?: (columnId: string) => void;
  /** True when saving will automatically refresh cheap downstream steps. */
  readonly canAutoUpdateDownstream?: boolean;
  /** Called right after a decisions artifact is committed to the Graph. */
  readonly onSaved?: (artifactRef: ArtifactRef) => void;
  /** Companion map source in this Graph, offered when no map pane is open. */
  readonly companionMapSource?: PaneSource | null;
  /** True when the Stage already displays a map pane beside the queue. */
  readonly hasOpenMapPane?: boolean;
  readonly mapPaneIds?: readonly string[];
  readonly onUpdateLiveToolSource?: (
    paneId: string,
    patch: LiveToolPatch,
  ) => void;
  /**
   * The open Graph, for a place-name lookup run on the record in hand. Absent
   * where no Graph is open, and the queue offers no lookup then.
   */
  readonly liveGraph?: PaneLiveToolGraph;
  /** Publishes the active review row into Stage Record Lineage so sibling panes follow. */
  readonly onPublishLineageSelection?: (
    paneId: string,
    selection: {
      readonly artifactId: string;
      readonly items: readonly {
        readonly kind: "row";
        readonly index: number;
      }[];
    } | null,
  ) => void;
  /** Incoming row index resolved from another pane (e.g. a map click) via Record Lineage. */
  readonly incomingLineageRowIndex?: number | null;
  /** Monotonic key identifying one incoming lineage selection, so it applies once. */
  readonly incomingLineageKey?: string | null;
  /**
   * How many decisions are made but not saved; zero once the review closes.
   * They live only in this review, so the frame counts them and asks before
   * anything takes the review off the Stage.
   */
  readonly onUnsavedCountChange?: (count: number) => void;
  readonly onToggleMaximize: (paneId: string) => void;
  readonly onActivatePane: (paneId: string) => void;
  readonly onResizeSplit: (splitId: string, ratio: number) => void;
  readonly onSplitPane: (
    paneId: string,
    axis: SplitAxis,
    source: PaneSource,
    ratio?: number,
  ) => void;
  /** Docks a pane along a whole Stage edge (used to place the companion map full-height on the left). */
  readonly onSplitRoot?: (
    side: PaneDropSide,
    source: PaneSource,
    ratio?: number,
  ) => void;
  readonly onClosePane: (paneId: string) => void;
  readonly onSetSource: (paneId: string, source: PaneSource) => void;
  /** Saves ordered visible columns on a pane for Named Views. */
  readonly onSetPaneColumns?: (
    paneId: string,
    visibleColumns: readonly string[] | null,
  ) => void;
  /** The pane a Data flow tile points at. */
  readonly highlightedPaneId?: string | null;
  /** A pane dragged by its header dropped on another pane or a Stage edge. */
  readonly onMovePane?: (sourcePaneId: string, target: StageDropTarget) => void;
}

/**
 * What the queue cannot run without, in a person's words. A step with no table
 * has nothing to read; one with no key column cannot hold a decision that
 * survives a re-run.
 */
export function missingQueueInput(
  itemsArtifactRef: ArtifactRef | null,
  hasConfig: boolean,
): { readonly lead: string; readonly body: string } | null {
  if (!itemsArtifactRef) {
    return {
      lead: "This step has no table to review yet.",
      body: "Run it, or wire a table into its Items input. The queue reads the step's latest result.",
    };
  }
  if (!hasConfig) {
    return {
      lead: "The step needs a key column before it can hold decisions.",
      body: "Pick the column that names each record, so a decision still lands on the same row after the table is re-run.",
    };
  }
  return null;
}

const LIVE_PIN_PREFIX = "live:";
const NO_LIVE_ROWS: readonly PlaceCandidateRow[] = [];

function isPlaceCandidates(ref: ArtifactRef | null): boolean {
  return (
    ref?.artifact_type === GEO_PLACE_CANDIDATES.id &&
    ref.schema_version === GEO_PLACE_CANDIDATES.schema_version
  );
}

/**
 * The queue's map overlay with a lookup's temporary pins added to it.
 */
export function withLiveLookupPins(
  overlay: GeoMapEditOverlay,
  pins: readonly GeoMapCandidatePin[],
  onPickLivePin: (pin: GeoMapCandidatePin) => void,
): GeoMapEditOverlay {
  if (pins.length === 0) return overlay;
  const pickTableCandidate = overlay.onPickCandidate;
  return {
    ...overlay,
    candidates: [...overlay.candidates, ...pins],
    onPickCandidate: (candidateId: string) => {
      const pin = pins.find((entry) => entry.id === candidateId);
      if (pin) {
        onPickLivePin(pin);
        return;
      }
      pickTableCandidate?.(candidateId);
    },
  };
}

const PLACE_CANDIDATES_KEY = artifactTypeKey(GEO_PLACE_CANDIDATES);

/** Matched tools whose answer is a place-candidates table a pane can follow. */
export function followableLookupTools(
  tools: readonly MatchedGraphTool[],
): MatchedGraphTool[] {
  return tools.filter(
    (tool) => tool.binding.primaryOutputTypeKey === PLACE_CANDIDATES_KEY,
  );
}

function sourceForTool(
  tool: MatchedGraphTool,
  openGraphId?: string | null,
): LiveToolSource {
  return {
    kind: "live-tool",
    nodeId: tool.nodeId,
    ...(tool.graphId && tool.graphId !== openGraphId
      ? { graphId: tool.graphId }
      : {}),
  };
}

/**
 * The record a pinned lookup searches for: the queue item's name and the pin
 * its source row carries. Not the pin as it stands now: choosing a candidate
 * moves that pin, and a new search then would reshuffle the very table the
 * person just chose from. The signature is the selection's identity, so a
 * re-render costs no second call.
 */
export function pinnedToolRecordFor(
  item:
    | (Pick<DecisionQueueItem, "key" | "title" | "originalPin" | "queryLabel"> &
        Partial<Pick<DecisionQueueItem, "baseRow">>)
    | null,
  source?: LiveToolSource,
): PinnedToolRecord | null {
  if (!item) return null;
  const label =
    source?.queryNameColumn != null
      ? cellText(item.baseRow?.[source.queryNameColumn])
      : item.queryLabel === undefined
        ? item.title
        : item.queryLabel;
  const name = label?.trim();
  if (!name) return null;
  let pin = item.originalPin;
  if (source?.queryLonColumn != null && source.queryLatColumn != null) {
    const lon = cellNumber(item.baseRow?.[source.queryLonColumn]);
    const lat = cellNumber(item.baseRow?.[source.queryLatColumn]);
    pin = lon != null && lat != null ? { lon, lat } : null;
  }
  const near =
    pin && Number.isFinite(pin.lon) && Number.isFinite(pin.lat)
      ? { lon: pin.lon, lat: pin.lat }
      : null;
  return {
    key: item.key,
    label: name,
    selection: { kind: "geo-query", name, near },
    signature: `${name}\u0000${near ? `${near.lon},${near.lat}` : ""}`,
  };
}

/**
 * The pinned tool's rows as map pins, numbered as in the table, with the
 * chosen and the hovered one marked.
 */
export function lookupPinsFor(
  rows: readonly PlaceCandidateRow[],
  chosenId: string | null,
  hoveredId: string | null,
): GeoMapLookupPin[] {
  return placeCandidateRowsToPins(rows).map((pin) => ({
    ...pin,
    selected: pin.id === chosenId,
    hovered: pin.id === hoveredId,
  }));
}

/** A stable keyed owner per pane keeps requests alive while the split tree moves. */
function PinnedLookup({
  paneId,
  source,
  item,
  workspaceId,
  graph,
  artifactId,
  publish,
}: {
  paneId: string;
  source: LiveToolSource;
  item: DecisionQueueItem | null;
  workspaceId: string;
  graph: PaneLiveToolGraph | null;
  artifactId: string | null;
  publish: (id: string, result: UsePinnedLiveToolResult | null) => void;
}) {
  const record = React.useMemo(
    () => pinnedToolRecordFor(item, source),
    [item, source],
  );
  const result = usePinnedLiveTool({
    workspaceId,
    graph,
    toolNodeId: source.nodeId ?? null,
    targetGraphId: source.graphId,
    outputPort: source.outputPort,
    record,
    paused: source.paused,
    sourceArtifactId: artifactId,
    queryColumns: [
      source.queryNameColumn,
      source.queryLonColumn,
      source.queryLatColumn,
    ],
  });
  React.useLayoutEffect(
    () => publish(paneId, result),
    [paneId, publish, result],
  );
  React.useLayoutEffect(() => () => publish(paneId, null), [paneId, publish]);
  return null;
}

/** Several gazetteers can put identically named candidates on the same map. */
function withPinnedLookups(
  base: GeoMapEditOverlay,
  models: ReadonlyMap<string, LiveToolPaneModel>,
): GeoMapEditOverlay {
  const pins: GeoMapLookupPin[] = [];
  const owners = new Map<
    string,
    { model: LiveToolPaneModel; row: PlaceCandidateRow }
  >();
  const labels = new Set<string>();
  for (const [id, model] of models) {
    if (!model.rows.length) continue;
    labels.add(model.sourceLabel || model.toolTitle);
    for (const [index, pin] of lookupPinsFor(
      model.rows,
      model.chosenCandidateId,
      model.hoveredCandidateId,
    ).entries()) {
      const row = model.rows[index];
      if (!row) continue;
      const key = JSON.stringify([id, pin.id]);
      owners.set(key, { model, row });
      pins.push({ ...pin, id: key });
    }
  }
  if (!pins.length) return base;
  return {
    ...base,
    lookupPins: pins,
    lookupSourceLabel: [...labels].join(", "),
    onPickLookupPin: [...models.values()].some((model) => model.canChoose)
      ? (id) => {
          const owner = owners.get(id);
          if (owner?.model.canChoose) owner.model.onChoose(owner.row);
        }
      : undefined,
    onHoverLookupPin: (id) => {
      const owner = id == null ? undefined : owners.get(id);
      for (const model of models.values())
        model.onHover(owner?.model === model ? owner.row.id : null);
    },
  };
}

function foundCandidate(row: PlaceCandidateRow): FoundCandidate {
  return {
    id: row.id,
    label: row.label,
    source: row.source,
    lon: row.lon,
    lat: row.lat,
    distanceKm: row.distanceKm,
  };
}

function reviewRowStatus(item: DecisionQueueItem): TableReviewRowStatus {
  if (item.decision?.status === "rejected") return "rejected";
  if (item.decision) return "verified";
  if (item.autoResolved) return "auto";
  return "pending";
}

function buildReviewRowOverlay(
  item: DecisionQueueItem,
  config: DecisionQueueConfig | null,
): TableReviewRowOverlay {
  const effectiveValues: Record<string, unknown> = { ...item.baseRow };
  const editedColumnIds = new Set<string>();
  const decision = item.decision;
  if (decision) {
    for (const [columnId, value] of Object.entries(decision.fieldOverrides)) {
      effectiveValues[columnId] = value;
      editedColumnIds.add(columnId);
    }
    if (config?.lonColumn && decision.lon !== null) {
      effectiveValues[config.lonColumn] = decision.lon;
      if (decision.lon !== item.originalPin?.lon) {
        editedColumnIds.add(config.lonColumn);
      }
    }
    if (config?.latColumn && decision.lat !== null) {
      effectiveValues[config.latColumn] = decision.lat;
      if (decision.lat !== item.originalPin?.lat) {
        editedColumnIds.add(config.latColumn);
      }
    }
  }
  return {
    key: item.key,
    status: reviewRowStatus(item),
    isDirty: item.isDirty,
    hasNewData: item.hasNewData,
    note: decision?.note ?? null,
    effectiveValues,
    editedColumnIds,
  };
}

function emptyFilterMessage(filter: string, searchQuery: string): string {
  if (searchQuery.trim().length > 0) {
    return `No rows match "${searchQuery.trim()}".`;
  }
  switch (filter) {
    case "pending":
      return "All rows have been reviewed.";
    case "verified":
      return "No verified rows yet.";
    case "rejected":
      return "No rejected rows.";
    case "new_data":
      return "No rows with new source data.";
    default:
      return "This table has no rows.";
  }
}

/**
 * Opens a place lookup as a pane that searches every record the review moves
 * to: one button for one lookup, a short menu for several.
 */
export function FollowInPaneControl({
  tools,
  onFollow,
}: {
  readonly tools: readonly MatchedGraphTool[];
  readonly onFollow: (tool: MatchedGraphTool) => void;
}) {
  const [only] = tools;
  if (!only) return null;
  if (tools.length === 1) {
    return (
      <Button
        variant="ghost"
        size="xs"
        title={
          only.automatic === false
            ? `Open ${only.title} for manual search`
            : `Search ${only.title} for every record, in a pane below`
        }
        data-live-tool-follow={only.nodeId ?? only.toolKey}
        onClick={() => onFollow(only)}
      >
        <Rows3 size={13} aria-hidden="true" />
        Follow in pane
      </Button>
    );
  }
  return (
    <Menu>
      <MenuTrigger
        data-live-tool-follow=""
        render={<Button variant="ghost" size="xs" />}
      >
        <Rows3 size={13} aria-hidden="true" />
        Follow in pane
        <ChevronDown size={12} aria-hidden="true" />
      </MenuTrigger>
      <MenuContent align="end" aria-label="Follow in pane">
        {tools.map((tool) => (
          <MenuItem
            key={tool.toolKey ?? tool.nodeId}
            hint={tool.engineLabel ?? undefined}
            data-live-tool-follow={tool.nodeId ?? tool.toolKey}
            onClick={() => onFollow(tool)}
          >
            {tool.title}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

/**
 * Coordinates one `table.apply_decisions` review session directly inside the
 * standard `TableArtifactRenderer` (no separate form pane or duplicate Stage
 * header bar), synchronized with any companion map and sibling Stage panes via
 * backend Record Lineage.
 *
 * Keys: J/K move across rows, X approves and moves on, V/M/P pick map pin
 * tools, and ⌘S saves every unsaved decision.
 */
export function DecisionQueueBridge({
  stageView,
  compact,
  workspaceId,
  nodeId,
  nodeTitle,
  nodeConfig,
  itemsArtifactRef,
  decisionsOrigin,
  canEdit,
  actorName,
  commitCommands,
  options,
  onBack,
  onShowOnCanvas,
  onOpenNodeSettings,
  onPickKeyColumn,
  canAutoUpdateDownstream = false,
  onSaved,
  companionMapSource,
  hasOpenMapPane = false,
  mapPaneIds,
  onUpdateLiveToolSource,
  liveGraph,
  onPublishLineageSelection,
  incomingLineageRowIndex = null,
  incomingLineageKey = null,
  onUnsavedCountChange,
  onToggleMaximize,
  onActivatePane,
  onResizeSplit,
  onSplitPane,
  onSplitRoot,
  onClosePane,
  onSetSource,
  onSetPaneColumns,
  highlightedPaneId = null,
  onMovePane,
}: DecisionQueueBridgeProps) {
  const session = useDecisionQueueSession({
    workspaceId,
    nodeId,
    nodeConfig,
    itemsArtifactRef,
    decisionsOrigin,
    canEdit,
    actorName,
    commitCommands,
    onSaved,
  });
  const {
    activeItem,
    approve,
    reject,
    autoAdvance,
    setAutoAdvance,
    dirtyCount,
    saveAll,
    selectKey,
    selectNext,
    selectPrev,
    setToolMode,
    editOverlay,
  } = session;

  const take = React.useCallback(
    (key: string) => {
      if (key !== activeItem?.key) selectKey(key);
    },
    [activeItem?.key, selectKey],
  );

  React.useEffect(() => {
    if (!onUnsavedCountChange) return;
    onUnsavedCountChange(dirtyCount);
    return () => onUnsavedCountChange(0);
  }, [dirtyCount, onUnsavedCountChange]);

  const hasActiveItem = activeItem !== null;
  React.useEffect(() => {
    const onSaveKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "s") return;
      if (!canEdit || dirtyCount === 0) return;
      event.preventDefault();
      event.stopPropagation();
      void saveAll();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!isShortcutTarget(event.target)) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (key === "j") selectNext();
      else if (key === "k") selectPrev();
      else if (key === "x" && canEdit && hasActiveItem) approve();
      else if (key === "r" && canEdit && hasActiveItem) reject();
      else if (key === "v") setToolMode("select");
      else if (key === "m") setToolMode("move-pin");
      else if (key === "p") setToolMode("drop-pin");
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onSaveKey, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onSaveKey, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    approve,
    canEdit,
    dirtyCount,
    hasActiveItem,
    reject,
    saveAll,
    selectNext,
    selectPrev,
    setToolMode,
  ]);

  const openSources = Object.values(stageView.panes).map((pane) => pane.source);
  const queuePaneId =
    Object.values(stageView.panes).find(
      (pane) => pane.source.kind === "decision-queue",
    )?.id ?? stageView.activePaneId;
  const openMapBeside =
    companionMapSource && !hasOpenMapPane
      ? () => {
          if (onSplitRoot) {
            onSplitRoot(
              "left",
              companionMapSource,
              DECISION_QUEUE_MAP_SPLIT_RATIO,
            );
            return;
          }
          onSplitPane(queuePaneId, "row", companionMapSource);
        }
      : undefined;

  // Map 0-based source row indices to queue items & overlays.
  const { itemByRowIndex, rowBySourceIndex } = React.useMemo(() => {
    const byRow = new Map<number, DecisionQueueItem>();
    const overlayByRow = new Map<number, TableReviewRowOverlay>();
    for (const item of session.items) {
      const overlay = buildReviewRowOverlay(item, session.config);
      for (const index of item.sourceRowIndices) {
        byRow.set(index, item);
        overlayByRow.set(index, overlay);
      }
      byRow.set(item.sourceRowIndex, item);
      overlayByRow.set(item.sourceRowIndex, overlay);
    }
    return { itemByRowIndex: byRow, rowBySourceIndex: overlayByRow };
  }, [session.config, session.items]);

  // Publish the active review row to Stage Record Lineage so sibling panes
  // (map, source register, OCR readings, transliteration) stay in sync.
  const activeSourceRowIndex = activeItem?.sourceRowIndex ?? null;
  const itemsArtifactId = itemsArtifactRef?.artifact_id ?? null;
  React.useEffect(() => {
    if (!onPublishLineageSelection || !itemsArtifactId) return;
    if (activeSourceRowIndex === null) return;
    onPublishLineageSelection(queuePaneId, {
      artifactId: itemsArtifactId,
      items: [{ kind: "row", index: activeSourceRowIndex }],
    });
  }, [
    activeSourceRowIndex,
    itemsArtifactId,
    onPublishLineageSelection,
    queuePaneId,
  ]);

  // When a sibling pane (e.g. a map click) resolves onto a row of this table
  // via Record Lineage, select that queue item once.
  const appliedIncomingKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!incomingLineageKey || incomingLineageRowIndex === null) return;
    if (appliedIncomingKeyRef.current === incomingLineageKey) return;
    const matched = itemByRowIndex.get(incomingLineageRowIndex);
    if (!matched) return;
    appliedIncomingKeyRef.current = incomingLineageKey;
    if (matched.key !== activeItem?.key) {
      selectKey(matched.key);
    }
  }, [
    activeItem?.key,
    incomingLineageKey,
    incomingLineageRowIndex,
    itemByRowIndex,
    selectKey,
  ]);

  // --- Place-name lookup run on the record in hand ---------------------------
  // The record's name and its pin as it stands now, moved or not. A lookup
  // node takes them on its `scalar.text` and `geo.point` inputs.
  const lookupSelection = React.useMemo<PaneSelection | null>(() => {
    if (!liveGraph || !activeItem) return null;
    const name = activeItem.queryLabel?.trim();
    if (!name) return null;
    const { effectiveLon: lon, effectiveLat: lat } = activeItem;
    return {
      kind: "geo-query",
      name,
      near: lon !== null && lat !== null ? { lon, lat } : null,
    };
  }, [activeItem, liveGraph]);

  const liveTool = useLiveNodeTool({
    workspaceId,
    projectId: liveGraph?.projectId ?? null,
    graphId: liveGraph?.graphId ?? null,
    projectGraphs: liveGraph?.projectGraphs,
    secretStatusesByGraph: liveGraph?.secretStatusesByGraph,
    selection: lookupSelection,
    nodes: liveGraph?.nodes ?? [],
    edges: liveGraph?.edges ?? [],
    registry: liveGraph?.registry ?? null,
    canStartRun: liveGraph?.canStartRun ?? false,
    scopeKey: JSON.stringify([
      itemsArtifactId,
      activeItem?.key,
      liveGraph?.secretStatusesRevision,
    ]),
  });
  const {
    tools: lookupTools,
    runningTool: runningLookup,
    error: lookupError,
    result: lookupResult,
    run: runLookup,
    cancel: cancelLookup,
    retry: retryLookup,
    dismiss: dismissLookup,
  } = liveTool;
  const lookupPayload = useLiveToolPayload(
    workspaceId,
    lookupResult && isPlaceCandidates(lookupResult.primaryRef)
      ? lookupResult
      : null,
  );
  const liveRows = React.useMemo(() => {
    const payload = lookupPayload?.payload;
    if (!lookupResult || !payload) return NO_LIVE_ROWS;
    return parsePlaceCandidates(payload).rows;
  }, [lookupPayload, lookupResult]);
  const livePins = React.useMemo(
    () =>
      liveRows.map((row) => ({
        ...foundCandidate(row),
        id: `${LIVE_PIN_PREFIX}${row.id}`,
      })),
    [liveRows],
  );

  const { pickFoundCandidate } = session;
  const chooseRow = React.useCallback(
    (row: PlaceCandidateRow) => pickFoundCandidate(foundCandidate(row)),
    [pickFoundCandidate],
  );
  const [results, setResults] = React.useState(
    () => new Map<string, UsePinnedLiveToolResult>(),
  );
  const publish = React.useCallback(
    (id: string, result: UsePinnedLiveToolResult | null) => {
      setResults((previous) => {
        const next = new Map(previous);
        if (result) next.set(id, result);
        else next.delete(id);
        return next;
      });
    },
    [],
  );
  const pinned = Object.values(stageView.panes).flatMap(({ id, source }) =>
    source.kind === "live-tool" ? [{ id, source }] : [],
  );
  const models = new Map<string, LiveToolPaneModel>();
  for (const { id, source } of pinned) {
    const result = results.get(id);
    if (!result) continue;
    const title = liveGraph ? liveToolTitle(liveGraph, source) : "Live tool";
    let idleMessage = `Select a record to search ${title}.`;
    if (!liveGraph) idleMessage = "Open a Graph to search.";
    else if (activeItem && !result.state.record)
      idleMessage = `${activeItem.key} has no name to search ${title} for.`;
    else if (result.credentialStatus === "missing")
      idleMessage = `${title} needs a credential.`;
    else if (result.manual && result.state.record)
      idleMessage = source.paused
        ? "Automatic search paused."
        : `Search ${title} on request.`;
    models.set(id, {
      targetKey: liveToolSourceKey(source),
      toolNodeId: source.nodeId ?? null,
      toolTitle: title,
      phase: result.state.phase,
      statusLine: result.statusLine,
      sourceLabel: result.sourceLabel,
      credentialStatus: result.credentialStatus,
      rows: result.rows,
      chosenCandidateId:
        result.rows.find(
          (row) =>
            row.id === activeItem?.decision?.pickedCandidate &&
            row.lon === activeItem.decision.lon &&
            row.lat === activeItem.decision.lat,
        )?.id ?? null,
      hoveredCandidateId: result.state.hoveredCandidateId,
      canChoose: canEdit,
      idleMessage,
      onChoose: chooseRow,
      onHover: result.hoverCandidate,
      onRetry: result.retry,
      onSearchNow:
        result.manual && result.state.record && liveGraph?.canStartRun
          ? result.searchNow
          : undefined,
      onUpdateSource: onUpdateLiveToolSource
        ? (patch) => onUpdateLiveToolSource(id, patch)
        : undefined,
    });
  }
  const companionId = Object.values(stageView.panes).find((pane) =>
    samePaneSource(pane.source, companionMapSource),
  )?.id;
  const primaryMapId = companionId ?? mapPaneIds?.[0];
  function mapEditOverlayForPane(
    paneId: string,
  ): GeoMapEditOverlay | undefined {
    if (!editOverlay) return undefined;
    const primary = paneId === primaryMapId;
    const base = primary
      ? withLiveLookupPins(editOverlay, livePins, (pin) => {
          const row = findPlaceCandidateRow(
            liveRows,
            pin.id.slice(LIVE_PIN_PREFIX.length),
          );
          if (row) chooseRow(row);
          dismissLookup();
        })
      : editOverlay;
    const targeted = new Map<string, LiveToolPaneModel>();
    for (const { id, source } of pinned) {
      const model = models.get(id);
      if (model && (source.targetMapPaneIds?.includes(paneId) ?? primary))
        targeted.set(id, model);
    }
    if (!targeted.size && (!primary || (pinned.length && !livePins.length)))
      return { ...base, stationary: true };
    return withPinnedLookups(base, targeted);
  }
  const followTools = followableLookupTools(lookupTools).filter(
    (tool) =>
      !pinned.some(({ source }) =>
        sameLiveToolTarget(source, sourceForTool(tool, liveGraph?.graphId)),
      ),
  );
  const reviewSplitRatio =
    session.items.length > 0 && session.items.length <= 6
      ? 0.38
      : session.items.length <= 10
        ? 0.45
        : undefined;
  const followInPane = (tool: MatchedGraphTool) =>
    onSplitPane(
      queuePaneId,
      "col",
      sourceForTool(tool, liveGraph?.graphId),
      reviewSplitRatio,
    );

  const lookupPreview = React.useMemo<PaneToolResultPreview | null>(() => {
    const primaryRef = lookupResult?.primaryRef;
    if (!lookupResult || !primaryRef) return null;
    const openBeside = {
      id: "open-beside",
      label: "Open beside",
      onSelect: () => {
        onSplitPane(stageView.activePaneId, "row", {
          kind: "artifact",
          ref: primaryRef,
          title: lookupResult.tool.title,
        });
        dismissLookup();
      },
    };
    if (liveRows.length === 0) {
      return {
        summary: `${lookupResult.tool.title} finished`,
        actions: [{ ...openBeside, primary: true }],
        onDismiss: dismissLookup,
      };
    }
    const first = liveRows[0];
    return {
      summary: `Found ${liveRows.length} lookup ${liveRows.length === 1 ? "candidate" : "candidates"}`,
      actions: [
        ...(canEdit && first
          ? [
              {
                id: "use-first",
                label: "Use first match",
                primary: true,
                onSelect: () => {
                  chooseRow(first);
                  dismissLookup();
                },
              },
            ]
          : []),
        openBeside,
      ],
      onDismiss: dismissLookup,
    };
  }, [
    canEdit,
    chooseRow,
    dismissLookup,
    liveRows,
    lookupResult,
    onSplitPane,
    stageView.activePaneId,
  ]);

  const editableColumnIds = React.useMemo(
    () =>
      new Set(
        session.columns
          .filter((column) => column.editable)
          .map((column) => column.id),
      ),
    [session.columns],
  );

  const visibleRowIndices = React.useMemo(() => {
    if (session.filter === "all" && session.searchQuery.trim() === "") {
      return null;
    }
    return session.visibleItems.map((item) => item.sourceRowIndex);
  }, [session.filter, session.searchQuery, session.visibleItems]);

  const onSelectRow = React.useCallback(
    (sourceRowIndex: number) => {
      const item = itemByRowIndex.get(sourceRowIndex);
      if (item) selectKey(item.key);
    },
    [itemByRowIndex, selectKey],
  );

  const onEditCell = React.useCallback(
    (sourceRowIndex: number, columnId: string, value: unknown) => {
      const item = itemByRowIndex.get(sourceRowIndex);
      if (!item) return;
      take(item.key);
      session.editField(columnId, value);
    },
    [itemByRowIndex, session, take],
  );

  const extraHeaderTools = (
    <>
      {openMapBeside ? (
        compact ? (
          <IconButton
            label="Open map beside"
            size="sm"
            xstyle={phoneTouch.rail}
            data-decision-open-map=""
            onClick={openMapBeside}
          >
            <MapIcon size={15} aria-hidden="true" />
          </IconButton>
        ) : (
          <Button
            variant="ghost"
            size="xs"
            data-decision-open-map=""
            onClick={openMapBeside}
          >
            <MapIcon size={13} aria-hidden="true" />
            Open map beside
          </Button>
        )
      ) : null}
      <LiveToolRunnerMenu
        tools={lookupTools}
        canStartRun={liveGraph?.canStartRun ?? false}
        runningTool={runningLookup}
        label={activeItem ? `Look up ${activeItem.title}` : "Look up"}
        onRunTool={(tool) => {
          void runLookup(tool);
        }}
        onCancel={cancelLookup}
      />
      <FollowInPaneControl tools={followTools} onFollow={followInPane} />
      {onShowOnCanvas ? (
        <IconButton
          label="Show on canvas"
          size="xs"
          tooltip="kit"
          onClick={onShowOnCanvas}
        >
          <LocateFixed size={14} aria-hidden="true" />
        </IconButton>
      ) : null}
    </>
  );

  const paneBanners =
    session.error ||
    session.saveError ||
    session.conflict ||
    session.orphanKeys.length > 0 ||
    session.activeItem?.hasNewData ||
    lookupPreview !== null ||
    lookupError !== null ? (
      <div {...stylex.props(s.banners)}>
        {session.error ? (
          <p
            data-decision-load-error=""
            role="alert"
            {...stylex.props(s.bannerText)}
          >
            {session.error}
          </p>
        ) : null}
        <DecisionQueueBanners
          canEdit={canEdit}
          saving={session.saving}
          saveError={session.saveError}
          onRetrySave={() => void saveAll()}
          conflict={session.conflict}
          onResolveConflict={session.resolveConflict}
          orphanKeys={session.orphanKeys}
          onPruneOrphans={session.pruneOrphans}
          activeItemHasNewData={session.activeItem?.hasNewData ?? false}
          onKeepDecisionForNewData={session.keepDecisionForNewData}
          onRevertDecision={session.revertDecision}
        />
        {lookupPreview === null && lookupError === null ? null : (
          <LiveToolResultBar
            preview={lookupPreview}
            error={lookupError}
            onRetry={retryLookup}
            onDismiss={dismissLookup}
          />
        )}
      </div>
    ) : null;

  // A setting kept in the `⋯` menu, so the header carries no extra control.
  const reviewMenuItems = React.useMemo<readonly PaneMenuItem[] | undefined>(
    () =>
      canEdit
        ? [
            {
              id: "review-auto-advance",
              label: "Advance to next row after decision",
              description:
                "Approve and Reject move on to the next row in the queue",
              checked: autoAdvance,
              onSelect: () => setAutoAdvance(!autoAdvance),
            },
          ]
        : undefined,
    [autoAdvance, canEdit, setAutoAdvance],
  );

  const reviewBar = (
    <TableReviewBar
      compact={compact}
      filter={session.filter}
      counts={session.counts}
      onFilterChange={session.setFilter}
      searchQuery={session.searchQuery}
      onSearchChange={session.setSearchQuery}
      index={session.activeIndex}
      total={session.visibleItems.length}
      onPrev={selectPrev}
      onNext={selectNext}
      activeItem={activeItem}
      canEdit={canEdit}
      dirtyCount={dirtyCount}
      saving={session.saving}
      canAutoUpdateDownstream={canAutoUpdateDownstream}
      onSave={() => void saveAll()}
      autoAdvance={autoAdvance}
      onApprove={approve}
      onReject={reject}
      onSetNote={session.setNote}
      onPickCandidate={(candidate: DecisionQueueCandidate) =>
        session.pickCandidate(candidate.id)
      }
      onRevert={session.revertDecision}
      onDiscardDraft={session.discardDraft}
    />
  );

  const reviewColumnContext = React.useMemo(
    () => ({
      keyColumn: session.config?.keyColumn ?? null,
      labelColumn: session.config?.labelColumn ?? null,
      lonColumn: session.config?.lonColumn ?? null,
      latColumn: session.config?.latColumn ?? null,
      candidateSourceColumn: session.config?.candidateSourceColumn ?? null,
      autoStatusColumn: session.config?.autoStatusColumn ?? null,
      hasLinkedMap: hasOpenMapPane,
    }),
    [hasOpenMapPane, session.config],
  );

  const tableReviewOverlay: TableReviewOverlay = {
    canEdit,
    editableColumnIds,
    activeRowIndex: activeItem?.sourceRowIndex ?? null,
    visibleRowIndices,
    rowBySourceIndex,
    subHeader: reviewBar,
    subHeaderFoldWidth:
      reviewBarFoldWidth({
        compact,
        canEdit,
        openMapBeside: openMapBeside !== undefined,
        reviewComplete: isReviewComplete(
          session.counts,
          session.filter,
          session.searchQuery,
        ),
        candidates: session.config?.mode === "candidate_groups",
        liveTool: lookupTools.length > 0 || runningLookup !== null,
      }) ?? undefined,
    extraHeaderTools,
    menuItems: reviewMenuItems,
    banners: paneBanners,
    emptyMessage: emptyFilterMessage(session.filter, session.searchQuery),
    onShowAll:
      session.filter !== "all" || session.searchQuery.trim().length > 0
        ? () => {
            session.setFilter("all");
            session.setSearchQuery("");
          }
        : undefined,
    onSelectRow,
    onEditCell,
    columnContext: reviewColumnContext,
  };

  const missingNoTable = missingQueueInput(itemsArtifactRef, true);

  const renderDecisionQueueSlot = (
    pane: StagePane,
    meta: SplitPaneRenderMeta,
    windowControls: PaneWindowControlActions,
  ) => (
    <PaneShell
      ariaLabel={nodeTitle}
      paneId={pane.id}
      markers={{
        "decision-queue-pane": "true",
        "decision-tool": session.toolMode,
      }}
      maximized={meta.isMaximized}
      active={meta.isActive && meta.paneCount > 1}
      onHeaderDragStart={meta.onHeaderDragStart}
      headerLeading={<span {...stylex.props(s.title)}>{nodeTitle}</span>}
      {...windowControls}
    >
      {missingNoTable ? (
        <div data-decision-unconfigured="" {...stylex.props(s.notice)}>
          <h2 {...stylex.props(s.noticeTitle)}>{missingNoTable.lead}</h2>
          <p {...stylex.props(s.noticeBody)}>{missingNoTable.body}</p>
          {onOpenNodeSettings ? (
            <Button variant="secondary" size="sm" onClick={onOpenNodeSettings}>
              Open step settings
            </Button>
          ) : null}
        </div>
      ) : !session.config && itemsArtifactRef ? (
        <MissingKeyColumnPrompt
          workspaceId={workspaceId}
          itemsArtifactRef={itemsArtifactRef}
          canEdit={canEdit}
          onPickKeyColumn={onPickKeyColumn}
          onOpenNodeSettings={onOpenNodeSettings}
        />
      ) : itemsArtifactRef ? (
        <TableArtifactRenderer
          artifact={{
            artifact_id: itemsArtifactRef.artifact_id,
            content_url: null,
          }}
          mode="table"
          presentation="inspector"
          review={tableReviewOverlay}
          visibleColumns={pane.visibleColumns ?? null}
          onVisibleColumnsChange={
            onSetPaneColumns
              ? (columns) => onSetPaneColumns(pane.id, columns)
              : undefined
          }
        />
      ) : null}
    </PaneShell>
  );

  return (
    <>
      {pinned.map(({ id, source }) => (
        <PinnedLookup
          key={id}
          paneId={id}
          source={source}
          item={activeItem}
          workspaceId={workspaceId}
          graph={liveGraph ?? null}
          artifactId={itemsArtifactId}
          publish={publish}
        />
      ))}
      <StageHost
        view={stageView}
        compact={compact}
        label="Review decisions"
        highlightedPaneId={highlightedPaneId}
        onMovePane={onMovePane}
        onCloseStage={onBack}
        onToggleMaximize={onToggleMaximize}
        onActivatePane={onActivatePane}
        onResizeSplit={onResizeSplit}
        paneLabel={(pane, paneIndex) => {
          if (pane.source.kind === "decision-queue") return nodeTitle;
          if (pane.source.kind === "chooser") return "Open in pane";
          return (
            options.find((option) => samePaneSource(option.source, pane.source))
              ?.label ?? `Pane ${paneIndex + 1}`
          );
        }}
        renderPane={(pane, meta) => (
          <StagePaneHost
            pane={pane}
            meta={meta}
            options={options}
            openSources={openSources}
            mapEditOverlay={mapEditOverlayForPane(pane.id)}
            liveToolPane={models.get(pane.id)}
            onSplit={onSplitPane}
            onClosePane={onClosePane}
            onToggleMaximize={onToggleMaximize}
            onSetSource={onSetSource}
            renderDecisionQueueSlot={renderDecisionQueueSlot}
          />
        )}
      />
    </>
  );
}
