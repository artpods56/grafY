"use client";

import { t } from "@/lib/i18n";
import { isComposingKeyEvent } from "@/lib/keyboard";
import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ChevronDown,
  ChevronRight,
  LocateFixed,
  Map as MapIcon,
  Rows3,
  SquareSplitVertical,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import type { ArtifactRef, Credential, NodeSpec } from "@/lib/api";
import { getArtifactTableCell } from "@/lib/api/artifacts";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { SubmitReviewDecisionsResponse } from "@/lib/api";
import {
  DEPLOYMENT_DEFAULT_ACCOUNT,
  resolveGeoNamesCredentials,
  type GeoNamesCredentialDefault,
  type SgkpMatchMode,
  type SgkpScope,
} from "../../authoring/place-lookup-graph";
import {
  TableFiltersContext,
  usePaneFilters,
  type SetPaneFilters,
} from "../../artifacts/artifact-renderers/table/pane-filters";
import {
  IDLE_REVIEW_CELL,
  reduceReviewCellEdit,
} from "../../artifacts/artifact-renderers/table/review-cell-edit";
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
import { coordinateNumber } from "../../artifacts/presentation/coordinate-cells";
import {
  detectTablePlaceColumns,
  findPlaceCandidateRow,
  placeCandidateRowsToPins,
  type PlaceCandidateRow,
} from "../../artifacts/presentation/place-candidates-model";
import type { PinnedToolRecord } from "../../artifacts/presentation/pinned-live-tool-reducer";
import type { InspectionContext } from "../../artifacts/presentation/shared-record-edit-reducer";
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
import { usePlaceLookupAnswer } from "../../artifacts/presentation/usePlaceLookupAnswer";
import {
  isPlaceLookupOutputType,
  isPlaceLookupOutputTypeKey,
  liveToolTitle,
  matchingProjectToolsForSelection,
  toolKey,
  type MatchedGraphTool,
  type PaneSelection,
  type PaneToolResultPreview,
} from "../../artifacts/presentation/selection-tools";
import type { PaneLiveToolGraph } from "../../artifacts/presentation/types";
import { useLiveNodeTool } from "../../artifacts/presentation/useLiveNodeTool";
import { isShortcutTarget } from "../commands/keymap";
import {
  cellText,
  lookupCell,
  resolveColumnId,
  shownCells,
} from "./decision-queue-model";
import type {
  DecisionQueueCandidate,
  DecisionQueueItem,
} from "./decision-queue-model";
import type {
  LiveToolMapOption,
  LiveToolPaneModel,
  LiveToolQuery,
} from "./LiveToolCandidatesPane";
import { lookupMapOptions } from "./lookup-map-options";
import { samePaneSource, type PaneSourceOption } from "./PaneSourcePicker";
import {
  NEW_GEONAMES_TOOL,
  NEW_SGKP_TOOL,
  PlaceLookupSetupForm,
  PlaceLookupSetupPopover,
  RECORD_LABEL_COLUMN,
  type PlaceLookupSetupDefaults,
  type PlaceLookupSetupValue,
  type PlaceLookupToolOption,
} from "./PlaceLookupSetupPopover";
import type { SplitPaneRenderMeta } from "./SplitTreeRenderer";
import { StageHost } from "./StageHost";
import type { PendingReviewInput } from "./useDecisionQueueInputs";
import { StagePaneHost, WaitingForOutput } from "./StagePaneHost";
import { StageModeContext, useStageMode } from "./stage-mode";
import { StageObservation } from "../presence/view-session-context";
import { UseTableChrome } from "./UseTableChrome";
import {
  DECISION_QUEUE_MAP_SPLIT_RATIO,
  DECISION_ITEMS_SPLIT_RATIO,
  MAX_STAGE_PANES,
  isDecisionTable,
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
  type UseDecisionQueueSessionResult,
  type FoundCandidate,
} from "./useDecisionQueueSession";
import {
  choosableRelatedIndices,
  defaultRelatedColumns,
  isStaleRelatedPick,
  RELATED_CANDIDATES_TITLE,
  RELATED_CANDIDATES_TOOL,
  relatedCandidateRows,
  relatedCandidatesPhase,
  relatedPickCandidateId,
} from "./related-candidates-model";
import { LiveToolCandidatesPane } from "./LiveToolCandidatesPane";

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
  bannerWarning: { color: tokens.colorWarning },
  // The items table over the related candidates, which fold to their bar.
  // A column: the items take what the candidates leave, and the candidates
  // take only their rows, up to 45% of the pane, then scroll.
  reviewWithRelated: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    minWidth: 0,
  },
  reviewTable: {
    flex: "1 1 0%",
    minHeight: 120,
    minWidth: 0,
    overflow: "hidden",
  },
  relatedSection: {
    flex: "0 1 auto",
    display: "grid",
    gridTemplateRows: "minmax(0, 1fr)",
    minHeight: 0,
    minWidth: 0,
    maxHeight: "45%",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorBorder,
  },
  relatedToggleTitle: { fontWeight: 600 },
});

/** Why `onUnsavedCountChange` fired: a live edit/save, or unmount cleanup. */
export type UnsavedCountChangeReason = "live" | "cleanup";

export interface DecisionQueueBridgeProps {
  readonly stageView: StageView;
  /** The phone frame: controls collapse to compact touch targets. */
  readonly compact: boolean;
  readonly workspaceId: string;
  readonly projectId?: string | null;
  readonly graphId?: string | null;
  /** The `table.apply_decisions` step under review. */
  readonly nodeId: string;
  /** Its title, for the pane header and accessible name. */
  readonly nodeTitle: string;
  readonly nodeConfig: Readonly<Record<string, unknown>>;
  readonly pendingInput?: PendingReviewInput | null;
  /** The table the queue reads: the step's `items` input. Null until it has one. */
  readonly itemsArtifactRef: ArtifactRef | null;
  /** The step's `candidates` input: related rows matched to items by key. */
  readonly candidatesArtifactRef?: ArtifactRef | null;
  /** The origin holding the step's authored decisions, if it has one. */
  readonly decisionsOrigin: DecisionOriginInput | null;
  readonly canEdit: boolean;
  /** Restrict this queue to shared View actions. */
  readonly useMode?: boolean;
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
  readonly onSaved?: (response: SubmitReviewDecisionsResponse) => void;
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
   * anything takes the review off the Stage. `reason` distinguishes live edits
   * from unmount cleanup so cleanup never dismisses an open leave prompt.
   */
  readonly onUnsavedCountChange?: (
    count: number,
    reason?: UnsavedCountChangeReason,
  ) => void;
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
  readonly onSetPaneFilters?: SetPaneFilters;
  /** Saves ordered visible columns on a pane for Named Views. */
  readonly onSetPaneColumns?: (
    paneId: string,
    visibleColumns: readonly string[] | null,
  ) => void;
  /** The pane a Data flow tile points at. */
  readonly highlightedPaneId?: string | null;
  /** A pane dragged by its header dropped on another pane or a Stage edge. */
  readonly onMovePane?: (sourcePaneId: string, target: StageDropTarget) => void;
  /** Workspace credentials, for the GeoNames account a new lookup Graph uses. */
  readonly workspaceCredentials?: readonly Pick<
    Credential,
    "id" | "label" | "provider_kind" | "usable"
  >[];
  /** Keys the deployment supplies itself, by operator and slot. */
  readonly deploymentDefaults?: readonly GeoNamesCredentialDefault[];
  /** True when this person may add a Graph to the Project. */
  readonly canEditProject?: boolean;
  /** Every map pane open in the Stage, titled as its header is. */
  readonly openMapPaneOptions?: readonly LiveToolMapOption[];
  /** The installed `gis.geonames.lookup@1`, when the catalog has it. */
  readonly geonamesSpec?: NodeSpec | null;
  /** The installed `gis.sgkp.lookup@1`, when the catalog has it. */
  readonly sgkpSpec?: NodeSpec | null;
  /**
   * Adds a GeoNames or SGKP lookup Graph beside the one under review (and
   * binds a GeoNames API key), without opening it. Resolves once the Graph is
   * committed.
   */
  readonly onProvisionPlaceLookupGraph?: (
    options: PlaceLookupProvisionOptions,
  ) => Promise<{ readonly graphId: string; readonly nodeId: string }>;
  /** Leaves Review and opens a Graph of the Project on the canvas. */
  readonly onOpenGraphInCanvas?: (graphId: string) => void;
  /** Opens Workspace Settings where accounts and keys are added. */
  readonly onOpenCredentialSettings?: () => void;
  /**
   * Reopens a decision's recorded inspection context (its saved View and
   * panes) locally in the Stage, without following anyone or mutating the
   * Project.
   */
  readonly onReopenInspection?: (context: InspectionContext) => void;
  /** Optional banners drawn above the split panes. */
  readonly banners?: React.ReactNode;
}

/** A new GeoNames lookup Graph, with the API key it binds. */
export interface GeoNamesLookupProvisionOptions {
  readonly provider?: "geonames";
  /** Graph name; the next free `GeoNames lookup` name when absent. */
  readonly name?: string;
  readonly radiusKm: number;
  /** The Workspace credential to bind, or `null` for the deployment's own. */
  readonly credentialId: string | null;
}

/** A new SGKP lookup Graph. The dictionary is public, so there is no key. */
export interface SgkpLookupProvisionOptions {
  readonly provider: "sgkp";
  /** Graph name; the next free `SGKP lookup` name when absent. */
  readonly name?: string;
  readonly scope?: SgkpScope;
  readonly matchMode?: SgkpMatchMode;
  /** `null` searches at any distance from the point. */
  readonly radiusKm: number | null;
}

export type PlaceLookupProvisionOptions =
  GeoNamesLookupProvisionOptions | SgkpLookupProvisionOptions;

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
      lead: t("review.queue.noTable"),
      body: t("review.queue.connectTable"),
    };
  }
  if (!hasConfig) {
    return {
      lead: t("review.queue.keyRequired"),
      body: t("review.queue.pickKey"),
    };
  }
  return null;
}

const LIVE_PIN_PREFIX = "live:";
const NO_LIVE_ROWS: readonly PlaceCandidateRow[] = [];

function isPlaceCandidates(ref: ArtifactRef | null): boolean {
  if (!ref) return false;
  return isPlaceLookupOutputType({
    id: ref.artifact_type,
    schema_version: ref.schema_version,
  });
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

/** Matched tools whose answer is a table of places a pane can follow. */
export function followableLookupTools(
  tools: readonly MatchedGraphTool[],
): MatchedGraphTool[] {
  return tools.filter((tool) =>
    isPlaceLookupOutputTypeKey(tool.binding.primaryOutputTypeKey),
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
 * What a pinned lookup's strip says it searches: the record's text, the
 * column it comes from, and what it is searched near.
 */
export function lookupQueryFor(
  record: PinnedToolRecord | null,
  source: LiveToolSource,
  columns: readonly { readonly id: string; readonly title: string }[],
  labelColumn: string | null,
  usesPoint: boolean,
): LiveToolQuery | null {
  if (!record) return null;
  const titleOf = (id: string) =>
    columns.find((column) => column.id === id)?.title || id;
  const nameColumn = source.queryNameColumn ?? labelColumn;
  const near =
    usesPoint && record.selection.kind === "geo-query"
      ? record.selection.near
      : null;
  let nearLabel: string | null = null;
  if (near && source.queryLonColumn != null && source.queryLatColumn != null)
    nearLabel = `${titleOf(source.queryLonColumn)}, ${titleOf(source.queryLatColumn)}`;
  else if (near) nearLabel = t("review.queue.originalCoordinates");
  return {
    text: record.label,
    column: nameColumn ? titleOf(nameColumn) : t("review.queue.recordName"),
    near: nearLabel,
  };
}

function lookupInputColumns(value: PlaceLookupSetupValue) {
  return {
    queryNameColumn:
      value.nameColumn === RECORD_LABEL_COLUMN ? null : value.nameColumn,
    queryLonColumn: value.near === "columns" ? value.lonColumn : null,
    queryLatColumn: value.near === "columns" ? value.latColumn : null,
    queryIgnoreCoordinates: value.near === "none",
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
        Partial<Pick<DecisionQueueItem, "baseRow" | "decision">>)
    | null,
  source?: LiveToolSource,
): PinnedToolRecord | null {
  if (!item) return null;
  const label =
    source?.queryNameColumn != null
      ? cellText(
          lookupCell(item.baseRow, item.decision, source.queryNameColumn),
        )
      : item.queryLabel === undefined
        ? item.title
        : item.queryLabel;
  const name = label?.trim();
  if (!name) return null;
  let pin = item.originalPin;
  if (source?.queryIgnoreCoordinates) {
    pin = null;
  } else if (source?.queryLonColumn != null && source.queryLatColumn != null) {
    const lon = coordinateNumber(
      lookupCell(item.baseRow, item.decision, source.queryLonColumn),
    );
    const lat = coordinateNumber(
      lookupCell(item.baseRow, item.decision, source.queryLatColumn),
    );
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
  autoFollowApproved,
  publish,
}: {
  paneId: string;
  source: LiveToolSource;
  item: DecisionQueueItem | null;
  workspaceId: string;
  graph: PaneLiveToolGraph | null;
  artifactId: string | null;
  autoFollowApproved: boolean;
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
    autoFollowApproved,
    sourceArtifactId: artifactId,
    queryColumns: [
      source.queryNameColumn,
      source.queryLonColumn,
      source.queryLatColumn,
    ],
    outputColumnOverrides: {
      idColumn: source.outputIdColumn,
      labelColumn: source.outputLabelColumn,
      lonColumn: source.outputLonColumn,
      latColumn: source.outputLatColumn,
    },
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
  let previewLookupPinId: string | undefined;
  const owners = new Map<
    string,
    { model: LiveToolPaneModel; row: PlaceCandidateRow }
  >();
  const labels = new Set<string>();
  for (const [id, model] of models) {
    if (!model.rows.length) continue;
    labels.add(model.sourceLabel || model.toolTitle);
    for (const pin of lookupPinsFor(
      model.rows,
      model.chosenCandidateId,
      model.hoveredCandidateId,
    )) {
      // Rows without a point have no pin, so the two lists do not line up.
      const row = findPlaceCandidateRow(model.rows, pin.id);
      if (!row) continue;
      const key = JSON.stringify([id, pin.id]);
      if (model.previewId === pin.id) previewLookupPinId = key;
      owners.set(key, { model, row });
      pins.push({ ...pin, id: key });
    }
  }
  if (!pins.length) return base;
  return {
    ...base,
    lookupPins: pins,
    previewLookupPinId,
    lookupSourceLabel: [...labels].join(", "),
    onPickLookupPin: [...models.values()].some((model) => model.canChoose)
      ? (id) => {
          const owner = owners.get(id);
          if (!owner?.model.canChoose) return;
          // A pin is the same row as the table's: what it cannot choose there,
          // it cannot choose here.
          if (owner.model.isChoosable?.(owner.row) === false) return;
          owner.model.onChoose(owner.row);
        }
      : undefined,
    onHoverLookupPin: (id) => {
      const owner = id == null ? undefined : owners.get(id);
      for (const model of models.values())
        model.onHover(owner?.model === model ? owner.row.id : null);
    },
  };
}

/**
 * A candidate the queue can place on the map. A row the source gave no point for
 * is still a row a person can read and choose from the table, but it moves no
 * pin, so it hands over no coordinate.
 */
function foundCandidate(row: PlaceCandidateRow): FoundCandidate | null {
  if (row.lon === null || row.lat === null) return null;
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
  if (item.hasNewData) return "pending";
  if (item.decision?.status === "rejected") return "rejected";
  if (
    item.decision?.status === "proposed" ||
    item.decision?.status === "handback"
  ) {
    return item.decision.status;
  }
  if (item.decision) return "verified";
  if (item.autoResolved) return "auto";
  return "pending";
}

export function buildReviewRowOverlay(
  item: DecisionQueueItem,
): TableReviewRowOverlay {
  const effectiveValues = shownCells(item, item.reflected);
  const editedColumnIds = new Set<string>();
  const decision = item.decision;
  if (!item.hasNewData) {
    for (const [columnId, value] of Object.entries(item.reflected ?? {})) {
      if (!Object.is(value, item.baseRow[columnId]))
        editedColumnIds.add(columnId);
    }
  }
  if (decision && !item.hasNewData) {
    for (const columnId of Object.keys(decision.fieldOverrides))
      editedColumnIds.add(columnId);
    const { lon, lat } = item.coordinateColumns ?? {};
    if (lon && decision.lon !== null && decision.lon !== item.originalPin?.lon)
      editedColumnIds.add(lon.id);
    if (lat && decision.lat !== null && decision.lat !== item.originalPin?.lat)
      editedColumnIds.add(lat.id);
  }
  return {
    key: item.key,
    status: reviewRowStatus(item),
    isDirty: item.isDirty,
    hasNewData: item.hasNewData,
    note: decision?.note ?? null,
    effectiveValues,
    fieldOverrides: item.hasNewData ? undefined : decision?.fieldOverrides,
    editedColumnIds,
  };
}

function emptyFilterMessage(
  session: UseDecisionQueueSessionResult,
  columnFiltered: boolean,
): string {
  const { counts, filter, searchQuery } = session;
  if (session.loading) return t("review.loading");
  if (session.items.length === 0) return t("review.queue.noRows");
  if (columnFiltered) return t("review.queue.noFilteredRows");
  if (searchQuery.trim().length > 0) {
    return t("review.queue.noMatches", { query: searchQuery.trim() });
  }
  switch (filter) {
    case "pending":
      return isReviewComplete(counts, filter, searchQuery)
        ? t("review.queue.allReviewed")
        : t("review.queue.noPending");
    case "proposed":
      return t("review.queue.noProposals");
    case "handback":
      return t("review.queue.noHandbacks");
    case "verified":
      return t("review.queue.noVerified");
    case "rejected":
      return t("review.queue.noRejected");
    case "new_data":
      return t("review.queue.noChanges");
    default:
      return t("review.queue.noRows");
  }
}

/**
 * Which live-tool panes a person told to follow records in this session.
 * `pendingKeys` names tool targets whose pane the Stage has yet to open.
 */
export interface FollowConsent {
  readonly paneIds: ReadonlySet<string>;
  readonly pendingKeys: ReadonlySet<string>;
  /** The panes this consent was last reconciled with. */
  readonly panes: StageView["panes"];
}

/** Consent moved onto newly opened panes, and dropped for closed ones. */
export function resolveFollowConsent(
  consent: FollowConsent,
  panes: StageView["panes"],
): FollowConsent {
  const paneIds = new Set(
    [...consent.paneIds].filter((id) => panes[id]?.source.kind === "live-tool"),
  );
  const pendingKeys = new Set(consent.pendingKeys);
  for (const pane of Object.values(panes)) {
    if (pane.source.kind !== "live-tool") continue;
    const key = liveToolSourceKey(pane.source);
    if (!pendingKeys.delete(key)) continue;
    paneIds.add(pane.id);
  }
  return { paneIds, pendingKeys, panes };
}

export function withPaneConsent(
  consent: FollowConsent,
  paneId: string,
  approved: boolean,
): FollowConsent {
  if (consent.paneIds.has(paneId) === approved) return consent;
  const paneIds = new Set(consent.paneIds);
  if (approved) paneIds.add(paneId);
  else paneIds.delete(paneId);
  return { ...consent, paneIds };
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
            ? t("review.queue.manualSearch", { tool: only.title })
            : t("review.queue.searchEvery", { tool: only.title })
        }
        data-live-tool-follow={only.nodeId ?? only.toolKey}
        onClick={() => onFollow(only)}
      >
        <Rows3 size={13} aria-hidden="true" />
        {t("review.queue.follow")}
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
        {t("review.queue.follow")}
        <ChevronDown size={12} aria-hidden="true" />
      </MenuTrigger>
      <MenuContent align="end" aria-label={t("review.queue.follow")}>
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

const noChange = () => undefined;

/** Grant a shared View only its queue, navigation and selection callbacks. */
export function DecisionQueueBridge(props: DecisionQueueBridgeProps) {
  const mode = useStageMode();
  if (mode === "edit" && !props.useMode) return <DecisionQueue {...props} />;
  return (
    <StageModeContext value="use">
      <DecisionQueue
        useMode
        stageView={props.stageView}
        compact={props.compact}
        workspaceId={props.workspaceId}
        projectId={props.projectId}
        graphId={props.graphId}
        nodeId={props.nodeId}
        nodeTitle={props.nodeTitle}
        nodeConfig={props.nodeConfig}
        pendingInput={props.pendingInput}
        itemsArtifactRef={props.itemsArtifactRef}
        candidatesArtifactRef={props.candidatesArtifactRef}
        decisionsOrigin={props.decisionsOrigin}
        canEdit={Boolean(
          props.useMode && props.canEdit && props.projectId && props.graphId,
        )}
        options={props.options}
        hasOpenMapPane={props.hasOpenMapPane}
        mapPaneIds={props.mapPaneIds}
        onPublishLineageSelection={props.onPublishLineageSelection}
        incomingLineageRowIndex={props.incomingLineageRowIndex}
        incomingLineageKey={props.incomingLineageKey}
        onUnsavedCountChange={props.onUnsavedCountChange}
        onActivatePane={props.onActivatePane}
        onBack={noChange}
        onToggleMaximize={noChange}
        onResizeSplit={noChange}
        onSplitPane={noChange}
        onClosePane={noChange}
        onSetSource={noChange}
        onSetPaneColumns={noChange}
      />
    </StageModeContext>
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
function DecisionQueue({
  stageView,
  compact,
  workspaceId,
  projectId = null,
  graphId = null,
  nodeId,
  nodeTitle,
  nodeConfig,
  itemsArtifactRef,
  candidatesArtifactRef = null,
  pendingInput = null,
  decisionsOrigin,
  canEdit,
  useMode = false,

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
  onSetPaneFilters,
  onSetPaneColumns,
  highlightedPaneId = null,
  onMovePane,
  workspaceCredentials,
  deploymentDefaults,
  canEditProject = false,
  openMapPaneOptions,
  geonamesSpec = null,
  sgkpSpec = null,
  onProvisionPlaceLookupGraph,
  onOpenGraphInCanvas,
  onOpenCredentialSettings,
  onReopenInspection,
  banners,
}: DecisionQueueBridgeProps) {
  const queuePane = Object.values(stageView.panes).find(
    (pane) => isDecisionTable(pane.source) && pane.source.nodeId === nodeId,
  );
  const queuePaneId = queuePane?.id ?? stageView.activePaneId;
  const paneFilters = usePaneFilters(queuePane, useMode, onSetPaneFilters);
  const observation = React.useContext(StageObservation);
  const observed = observation?.snapshot.panes.find(
    (pane) => pane.pane_id === queuePaneId,
  )?.filters;
  const filters = React.useMemo(
    () =>
      observed?.length
        ? [...paneFilters.active, ...observed]
        : paneFilters.active,
    [paneFilters.active, observed],
  );
  const session = useDecisionQueueSession({
    filters,
    workspaceId,
    projectId,
    graphId,
    nodeId,
    nodeConfig,
    itemsArtifactRef,
    candidatesArtifactRef,
    inputPending: !!pendingInput,
    decisionsOrigin,
    canEdit,
    useMode,

    onSaved,
  });
  const {
    activeItem,
    approve,
    reject,
    autoAdvance,
    setAutoAdvance,
    selectKey,
    selectNext,
    selectPrev,
    setToolMode,
    editOverlay,
  } = session;
  const appliedDecision = activeItem?.hasNewData ? null : activeItem?.decision;

  const activeItemKey = activeItem?.key ?? null;

  const rowBySourceIndex = React.useMemo(() => {
    const rows = new Map<
      number,
      TableReviewRowOverlay & { candidate?: DecisionQueueCandidate }
    >();
    const duplicateReason = t("review.queue.duplicateCandidate");
    for (const item of session.items) {
      const overlay = buildReviewRowOverlay(item);
      for (const [position, index] of item.sourceRowIndices.entries()) {
        const candidate = item.candidates[position];
        const readOnlyColumns = candidate?.ambiguous
          ? new Map(
              Object.keys(candidate.fields).map((id) => [id, duplicateReason]),
            )
          : undefined;
        if (!candidate || index === item.sourceRowIndex) {
          rows.set(
            index,
            readOnlyColumns ? { ...overlay, readOnlyColumns } : overlay,
          );
          continue;
        }
        const editedColumnIds = new Set(overlay.editedColumnIds);
        for (const id of editedColumnIds) {
          if (Object.hasOwn(candidate.fields, id)) editedColumnIds.delete(id);
        }
        rows.set(index, {
          ...overlay,
          candidate,
          readOnlyColumns,
          effectiveValues: { ...overlay.effectiveValues, ...candidate.fields },
          editedColumnIds,
        });
      }
    }
    return rows;
  }, [session.items]);

  // The queue dispatches against its current session synchronously. Apply the
  // validated field before saveAll snapshots the decisions, even in one key event.
  const [cellEdit, dispatchCell] = useEffectReducer(
    reduceReviewCellEdit,
    IDLE_REVIEW_CELL,
    (effect, send) => {
      if (effect.type === "load") {
        const { target } = effect;
        // The reducer matches the request's unique target by identity, even
        // when selecting its row and starting the load share an event.
        void getArtifactTableCell(
          workspaceId,
          target.artifactId,
          target.rowIndex,
          target.columnId,
        ).then(
          (cell) => send({ type: "loaded", target, cell }),
          () => send({ type: "failed", target }),
        );
      } else if (effect.type === "edit") {
        const { key, rowIndex, columnId } = effect.target;
        const row = rowBySourceIndex.get(rowIndex);
        if (!row || row.readOnlyColumns?.has(columnId) || row.key !== key)
          return;
        selectKey(key);
        const { candidate } = row;
        const candidateId =
          candidate && Object.hasOwn(candidate.fields, columnId)
            ? candidate.id
            : undefined;
        session.editField(columnId, effect.value, candidateId);
      } else {
        void session.saveAll();
      }
    },
    { flush: "sync" },
  );
  React.useLayoutEffect(() => {
    if (cellEdit.kind === "loading" && cellEdit.target.key !== activeItemKey) {
      dispatchCell({ type: "cancel" });
    }
  }, [activeItemKey, cellEdit, dispatchCell]);
  React.useLayoutEffect(() => {
    dispatchCell({ type: "cancel" });
  }, [
    dispatchCell,
    workspaceId,
    projectId,
    graphId,
    nodeId,
    itemsArtifactRef?.artifact_id,
    canEdit,
  ]);
  const saveAll = React.useCallback(
    () => dispatchCell({ type: "save" }),
    [dispatchCell],
  );
  const editing = cellEdit.kind === "editing";
  const dirtyCount =
    session.dirtyCount +
    (editing &&
    cellEdit.text !== cellEdit.original &&
    !session.items.some(
      (item) => item.key === cellEdit.target.key && item.isDirty,
    )
      ? 1
      : 0);

  const onUnsavedCountChangeRef = React.useRef(onUnsavedCountChange);
  React.useLayoutEffect(() => {
    onUnsavedCountChangeRef.current = onUnsavedCountChange;
  });

  React.useEffect(() => {
    onUnsavedCountChangeRef.current?.(dirtyCount, "live");
  }, [dirtyCount]);

  React.useEffect(
    () => () => {
      onUnsavedCountChangeRef.current?.(0, "cleanup");
    },
    [],
  );

  const hasActiveItem = activeItem !== null;
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKeyEvent(event)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!isShortcutTarget(event.target)) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (key === "j") selectNext();
      else if (key === "k") selectPrev();
      else if (event.repeat) return;
      else if (
        (key === "x" || (useMode && key === "a")) &&
        canEdit &&
        hasActiveItem
      )
        approve();
      else if (key === "r" && canEdit && hasActiveItem) reject();
      else if (key === "v" && canEdit) setToolMode("select");
      else if (key === "m" && canEdit) setToolMode("move-pin");
      else if (key === "p" && canEdit) setToolMode("drop-pin");
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    approve,
    canEdit,
    hasActiveItem,
    reject,
    selectNext,
    selectPrev,
    setToolMode,
    useMode,
  ]);

  const openSources = Object.values(stageView.panes).map((pane) => pane.source);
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
    const matched = rowBySourceIndex.get(incomingLineageRowIndex);
    if (!matched) return;
    appliedIncomingKeyRef.current = incomingLineageKey;
    if (matched.key !== activeItem?.key) {
      selectKey(matched.key);
    }
  }, [
    activeItem?.key,
    incomingLineageKey,
    incomingLineageRowIndex,
    rowBySourceIndex,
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
    host: liveGraph ?? null,
    selection: lookupSelection,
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
  const lookupAnswer = usePlaceLookupAnswer(
    workspaceId,
    lookupResult && isPlaceCandidates(lookupResult.primaryRef)
      ? lookupResult
      : null,
  );
  const liveRows = lookupAnswer?.rows ?? NO_LIVE_ROWS;
  const livePins = React.useMemo(() => {
    const pins: (FoundCandidate & { readonly id: string })[] = [];
    for (const row of liveRows) {
      const candidate = foundCandidate(row);
      if (candidate)
        pins.push({ ...candidate, id: `${LIVE_PIN_PREFIX}${row.id}` });
    }
    return pins;
  }, [liveRows]);

  const { pickFoundCandidate } = session;
  const chooseRow = React.useCallback(
    (row: PlaceCandidateRow) => {
      const candidate = foundCandidate(row);
      if (candidate) pickFoundCandidate(candidate);
    },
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
    !useMode && source.kind === "live-tool" ? [{ id, source }] : [],
  );
  const companionId = Object.values(stageView.panes).find((pane) =>
    samePaneSource(pane.source, companionMapSource),
  )?.id;
  const primaryMapId = companionId ?? mapPaneIds?.[0];
  const availableMaps = React.useMemo<readonly LiveToolMapOption[]>(
    () =>
      openMapPaneOptions
        ? lookupMapOptions(stageView.root, openMapPaneOptions)
        : (mapPaneIds ?? []).map((id, index) => ({
            id,
            title: t("review.queue.map", { index: index + 1 }),
          })),
    [mapPaneIds, openMapPaneOptions, stageView.root],
  );

  // --- Session-local consent to follow records (ADR 0032) --------------------
  // A pane in `paneIds` was told to follow in this session: Enable with Follow
  // record, or Follow / Resume. It is never saved with a View, so opening a
  // shared View never starts outside calls by itself.
  const stagePanes = stageView.panes;
  const [followConsent, setFollowConsent] = React.useState<FollowConsent>(
    () => ({ paneIds: new Set(), pendingKeys: new Set(), panes: stagePanes }),
  );
  // The Stage opens a split pane on a later render; its consent waits for it.
  if (followConsent.panes !== stagePanes) {
    setFollowConsent(resolveFollowConsent(followConsent, stagePanes));
  }
  const approvedAutoFollowPaneIds = followConsent.paneIds;
  const setPaneApproval = (paneId: string, approved: boolean) =>
    setFollowConsent((previous) => withPaneConsent(previous, paneId, approved));
  const expectFollowingPane = (key: string) =>
    setFollowConsent((previous) => ({
      ...previous,
      pendingKeys: new Set([...previous.pendingKeys, key]),
    }));

  // --- Look up places setup ---------------------------------------------------
  const [setup, setSetup] = React.useState<{
    readonly open: boolean;
    readonly paneId: string | null;
    readonly revision: number;
  }>({ open: false, paneId: null, revision: 0 });
  const [setupBusy, setSetupBusy] = React.useState(false);
  const [setupError, setSetupError] = React.useState<string | null>(null);
  const openSetup = (paneId: string | null) => {
    setSetupError(null);
    setSetup((previous) => ({
      open: true,
      paneId,
      revision: previous.revision + 1,
    }));
  };
  const closeSetup = () =>
    setSetup((previous) => ({ ...previous, open: false }));
  // Every Project tool that answers with place candidates, whatever record is
  // in hand: a probe with a point admits tools that need one.
  const setupTools = React.useMemo<readonly PlaceLookupToolOption[]>(() => {
    if (!liveGraph?.registry) return [];
    return followableLookupTools(
      matchingProjectToolsForSelection(
        { kind: "geo-query", name: "place", near: { lon: 0, lat: 0 } },
        liveGraph,
        liveGraph.registry,
      ),
    ).map((tool) => ({
      key:
        tool.toolKey ??
        toolKey({ graphId: tool.graphId, nodeId: tool.nodeId }) ??
        "",
      title: tool.title,
      graphId: tool.graphId ?? null,
      nodeId: tool.nodeId,
    }));
  }, [liveGraph]);
  const canCreateGeoNames =
    !!geonamesSpec && canEditProject && !!onProvisionPlaceLookupGraph;
  const canCreateSgkp =
    !!sgkpSpec && canEditProject && !!onProvisionPlaceLookupGraph;
  const setupAvailable =
    !!liveGraph &&
    (canCreateGeoNames || canCreateSgkp || setupTools.length > 0);
  const toolKeyForSource = (source: LiveToolSource) =>
    toolKey({ graphId: source.graphId, nodeId: source.nodeId }) ?? "";

  const [preview, setPreview] = React.useState<{
    key: string;
    pane: string;
    id: string | null;
  } | null>(null);
  const recordKey = activeItem?.key;
  if (preview && preview.key !== recordKey) setPreview(null);
  function previewControls(pane: string) {
    return {
      previewId:
        preview?.key === recordKey && preview?.pane === pane
          ? preview.id
          : null,
      onPreview: (id: string | null) =>
        setPreview(recordKey ? { key: recordKey, pane, id } : null),
    };
  }
  const models = new Map<string, LiveToolPaneModel>();
  for (const { id, source } of pinned) {
    const result = results.get(id);
    if (!result) continue;
    const title = liveGraph
      ? liveToolTitle(liveGraph, source)
      : t("review.queue.liveTool");
    let idleMessage = t("review.queue.selectSearch", { tool: title });
    if (!liveGraph) idleMessage = t("review.queue.openGraph");
    else if (activeItem && !result.state.record)
      idleMessage = t("review.queue.noName", {
        record: activeItem.key,
        tool: title,
      });
    else if (result.credentialStatus === "missing")
      idleMessage = t("review.queue.keyNeeded", { tool: title });
    else if (result.manual && result.state.record)
      idleMessage = source.paused
        ? t("review.queue.searchPaused")
        : t("review.queue.searchOnRequest", { tool: title });
    models.set(id, {
      ...previewControls(id),
      targetKey: liveToolSourceKey(source),
      toolNodeId: source.nodeId ?? null,
      toolTitle: title,
      phase: result.state.phase,
      statusLine: result.statusLine,
      sourceLabel: result.sourceLabel,
      columns: result.columns,
      detectedColumns: result.detectedColumns,
      credentialStatus: result.credentialStatus,
      rows: result.rows,
      chosenCandidateId:
        result.rows.find(
          (row) =>
            appliedDecision?.status === "manual_pin" &&
            row.lon === appliedDecision.lon &&
            row.lat === appliedDecision.lat,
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
      following: !result.manual,
      onToggleFollow: onUpdateLiveToolSource
        ? () => {
            if (!result.manual) {
              setPaneApproval(id, false);
              onUpdateLiveToolSource(id, { paused: true });
              return;
            }
            setPaneApproval(id, true);
            onUpdateLiveToolSource(id, { paused: false });
          }
        : undefined,
      availableMaps,
      targetMapPaneIds:
        source.targetMapPaneIds ?? (primaryMapId ? [primaryMapId] : []),
      onSetTargetMaps: onUpdateLiveToolSource
        ? (paneIds) =>
            onUpdateLiveToolSource(id, { targetMapPaneIds: [...paneIds] })
        : undefined,
      onRepairCredential:
        result.credentialStatus === "missing"
          ? onOpenCredentialSettings
          : undefined,
      onOpenToolInCanvas:
        source.graphId && onOpenGraphInCanvas
          ? () => {
              if (source.graphId) onOpenGraphInCanvas(source.graphId);
            }
          : undefined,
      query: lookupQueryFor(
        result.state.record,
        source,
        session.columns,
        session.config?.labelColumn ?? null,
        result.usesPoint,
      ),
      visibleColumns: stageView.panes[id]?.visibleColumns ?? null,
      onVisibleColumnsChange: onSetPaneColumns
        ? (columns) => onSetPaneColumns(id, columns)
        : undefined,
      // The form itself is added below, once the setup it edits is known.
      settings: setupAvailable
        ? {
            open: setup.open && setup.paneId === id,
            onOpenChange: (open) => {
              if (open) openSetup(id);
              else if (!setupBusy) closeSetup();
            },
            body: null,
          }
        : null,
    });
  }
  // --- Related candidates of the record in hand -------------------------------
  // The step's own `candidates` table, read once: following a record costs no
  // request. A choice keeps the raw candidate ID and its related source.
  const related = session.related;
  const { pickRelatedCandidate } = session;
  const relatedPane = Object.values(stageView.panes).find(
    ({ source }) =>
      source.kind === "decision-queue" &&
      source.role === "candidates" &&
      source.nodeId === nodeId,
  );
  const [relatedOpen, setRelatedOpen] = React.useState(!relatedPane);
  const canSplitCandidates = openSources.length < MAX_STAGE_PANES;
  const detachCandidates = React.useCallback(() => {
    setRelatedOpen(false);
    onSplitPane(
      queuePaneId,
      "col",
      { kind: "decision-queue", nodeId, role: "candidates" },
      DECISION_ITEMS_SPLIT_RATIO,
    );
  }, [nodeId, onSplitPane, queuePaneId]);
  // A hover belongs to the record it was made on.
  const [relatedHoverOn, setRelatedHoverOn] = React.useState<{
    readonly key: string | null;
    readonly id: string | null;
  }>({ key: null, id: null });
  const relatedHover =
    relatedHoverOn.key === (activeItem?.key ?? null) ? relatedHoverOn.id : null;
  const activeKey = activeItem?.key ?? null;
  const setRelatedHover = React.useCallback(
    (id: string | null) => setRelatedHoverOn({ key: activeKey, id }),
    [activeKey],
  );
  const [relatedColumns, setRelatedColumns] = React.useState<
    readonly string[] | null
  >(null);
  const [relatedMaps, setRelatedMaps] = React.useState<
    readonly string[] | null
  >(null);
  const relatedIndex = related?.index ?? null;
  const relatedCandidates = React.useMemo(
    () =>
      relatedIndex
        ? relatedCandidateRows(relatedIndex, activeItem?.key ?? null)
        : null,
    [activeItem?.key, relatedIndex],
  );
  const relatedChoosable = React.useMemo(
    () =>
      relatedIndex
        ? choosableRelatedIndices(relatedIndex, activeItem?.key ?? null)
        : null,
    [activeItem?.key, relatedIndex],
  );
  const relatedDefaultColumns = React.useMemo(
    () => (relatedIndex ? defaultRelatedColumns(relatedIndex) : null),
    [relatedIndex],
  );
  let relatedModel: LiveToolPaneModel | null = null;
  if (related) {
    const rows = relatedCandidates?.rows ?? NO_LIVE_ROWS;
    const { phase, statusLine } = relatedCandidatesPhase({
      loading: related.loading,
      error: related.error,
      item: activeItem,
      candidates: relatedCandidates ?? {
        source: "",
        query: null,
        near: null,
        rows,
      },
    });
    const chosenId = relatedPickCandidateId(appliedDecision);
    relatedModel = {
      ...previewControls(RELATED_CANDIDATES_TOOL),
      toolNodeId: null,
      targetKey: RELATED_CANDIDATES_TOOL,
      toolTitle: RELATED_CANDIDATES_TITLE,
      sourceLabel: "Match",
      phase,
      statusLine,
      rows,
      columns: relatedCandidates?.columns,
      detectedColumns: relatedCandidates?.detectedColumns,
      visibleColumns:
        relatedPane?.visibleColumns ?? relatedColumns ?? relatedDefaultColumns,
      onVisibleColumnsChange: useMode
        ? undefined
        : (columns) => {
            setRelatedColumns(columns);
            if (relatedPane) onSetPaneColumns?.(relatedPane.id, columns);
          },
      chosenCandidateId:
        chosenId !== null && rows.some((row) => row.id === chosenId)
          ? chosenId
          : null,
      hoveredCandidateId: relatedHover,
      canChoose: canEdit && activeItem !== null,
      chooseWithoutPoint: true,
      isChoosable: (row) => relatedChoosable?.has(row.index) ?? false,
      unchoosableReason: t("review.queue.noCandidateId"),
      idleMessage: t("review.queue.selectCandidates"),
      onChoose: pickRelatedCandidate,
      onHover: setRelatedHover,
      onRetry: related.retry,
      availableMaps,
      targetMapPaneIds: relatedMaps ?? (primaryMapId ? [primaryMapId] : []),
      onSetTargetMaps: useMode ? undefined : setRelatedMaps,
    };
  }
  const relatedStale =
    relatedIndex && activeItem
      ? isStaleRelatedPick(relatedIndex, activeItem.key, activeItem.decision)
      : !related && relatedPickCandidateId(activeItem?.decision) !== null;
  const [onceMaps, setOnceMaps] = React.useState<readonly string[] | null>(
    null,
  );
  function mapEditOverlayForPane(
    paneId: string,
  ): GeoMapEditOverlay | undefined {
    if (!editOverlay || (useMode && !canEdit)) return undefined;
    const primary = paneId === primaryMapId;
    const showOnce = onceMaps?.includes(paneId) ?? primary;
    const base = showOnce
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
    if (relatedModel && (relatedMaps?.includes(paneId) ?? primary))
      targeted.set(RELATED_CANDIDATES_TOOL, relatedModel);
    if (
      !targeted.size &&
      !(showOnce && livePins.length) &&
      (!primary || pinned.length)
    )
      return { ...base, stationary: true };
    return {
      ...withPinnedLookups(base, targeted),
      reviewPaneId: queuePaneId,
      preferNearbyCandidates: targeted.has(RELATED_CANDIDATES_TOOL),
      showAllCandidates: preview?.id === null && targeted.has(preview.pane),
    };
  }
  // With Look up places on offer the header has one way into a place
  // lookup: its setup opens a pane, or searches the record once. The one-off
  // runner keeps the tools that answer with something else.
  function searchOnce(value: PlaceLookupSetupValue) {
    if (!activeItem || !liveGraph?.canStartRun || !liveGraph.registry)
      return null;
    const record = pinnedToolRecordFor(activeItem, {
      kind: "live-tool",
      ...lookupInputColumns(value),
    });
    if (!record) return null;
    const tool = matchingProjectToolsForSelection(
      record.selection,
      liveGraph,
      liveGraph.registry,
    ).find((entry) => entry.toolKey === value.toolKey);
    if (!tool) return null;
    return {
      recordLabel: record.label,
      onSearch: () => {
        setOnceMaps(availableMaps.length ? value.targetMapPaneIds : null);
        closeSetup();
        void runLookup(tool);
      },
    };
  }
  const runnerTools = setupAvailable
    ? lookupTools.filter(
        (tool) =>
          !isPlaceLookupOutputTypeKey(tool.binding.primaryOutputTypeKey),
      )
    : lookupTools;
  const followTools = followableLookupTools(lookupTools).filter(
    (tool) =>
      !pinned.some(({ source }) =>
        sameLiveToolTarget(source, sourceForTool(tool)),
      ),
  );
  const reviewSplitRatio =
    session.items.length > 0 && session.items.length <= 6
      ? 0.38
      : session.items.length <= 10
        ? 0.45
        : undefined;
  const followInPane = (tool: MatchedGraphTool) =>
    onSplitPane(queuePaneId, "col", sourceForTool(tool), reviewSplitRatio);

  const geonamesAccounts = React.useMemo(
    () =>
      resolveGeoNamesCredentials(
        workspaceCredentials ?? [],
        deploymentDefaults ?? [],
        geonamesSpec,
      ),
    [deploymentDefaults, geonamesSpec, workspaceCredentials],
  );
  const setupPane = setup.paneId ? stageView.panes[setup.paneId] : undefined;
  const setupPaneSource =
    setupPane?.source.kind === "live-tool" ? setupPane.source : null;
  // The open pane's answer table, so its columns can be read as other roles.
  // `Auto` names what detection alone would pick, overrides aside.
  const setupOutputColumns = setupPaneSource
    ? results.get(setup.paneId ?? "")?.columns
    : undefined;
  const setupDefaults: PlaceLookupSetupDefaults = {
    canCreateGeoNames,
    canCreateSgkp,
    tools: setupTools,
    accounts: geonamesAccounts,
    labelColumn: session.config?.labelColumn ?? null,
    lonColumn: session.config?.lonColumn ?? null,
    latColumn: session.config?.latColumn ?? null,
    maps: availableMaps,
    primaryMapId: primaryMapId ?? null,
    current: setupPaneSource
      ? {
          toolKey: toolKeyForSource(setupPaneSource),
          paused:
            results.get(setup.paneId ?? "")?.manual ??
            setupPaneSource.paused ??
            false,
          nameColumn: setupPaneSource.queryNameColumn ?? null,
          lonColumn: setupPaneSource.queryLonColumn ?? null,
          latColumn: setupPaneSource.queryLatColumn ?? null,
          ignoreCoordinates: setupPaneSource.queryIgnoreCoordinates ?? false,
          targetMapPaneIds: setupPaneSource.targetMapPaneIds ?? null,
          outputIdColumn: setupPaneSource.outputIdColumn ?? null,
          outputLabelColumn: setupPaneSource.outputLabelColumn ?? null,
          outputLonColumn: setupPaneSource.outputLonColumn ?? null,
          outputLatColumn: setupPaneSource.outputLatColumn ?? null,
        }
      : null,
    outputColumns: setupOutputColumns?.map((column) => ({
      id: column.id,
      title: column.title,
    })),
    detectedOutputColumns: setupOutputColumns?.length
      ? detectTablePlaceColumns(setupOutputColumns)
      : undefined,
  };
  const setupColumns = session.columns.map((column) => ({
    id: column.id,
    title: column.title,
  }));

  /**
   * Opens or adjusts the lookup pane the setup describes. A new GeoNames or
   * SGKP lookup first gets its own sibling Graph; the Graph under review is
   * left as it was.
   */
  const enablePlaceLookup = async (value: PlaceLookupSetupValue) => {
    setSetupBusy(true);
    setSetupError(null);
    try {
      let target: { graphId: string | null; nodeId: string | null };
      if (value.toolKey === NEW_GEONAMES_TOOL) {
        if (!onProvisionPlaceLookupGraph)
          throw new Error(t("review.queue.cannotAdd"));
        const created = await onProvisionPlaceLookupGraph({
          radiusKm: value.radiusKm,
          credentialId:
            value.account === DEPLOYMENT_DEFAULT_ACCOUNT ? null : value.account,
        });
        target = { graphId: created.graphId, nodeId: null };
      } else if (value.toolKey === NEW_SGKP_TOOL) {
        if (!onProvisionPlaceLookupGraph)
          throw new Error(t("review.queue.cannotAdd"));
        const created = await onProvisionPlaceLookupGraph({
          provider: "sgkp",
          scope: value.sgkpScope,
          matchMode: value.sgkpMatchMode,
          radiusKm: value.sgkpRadiusKm,
        });
        target = { graphId: created.graphId, nodeId: null };
      } else {
        const tool = setupTools.find((entry) => entry.key === value.toolKey);
        if (!tool) throw new Error(t("review.queue.removedLookup"));
        target = { graphId: tool.graphId, nodeId: tool.nodeId };
      }
      const follow = value.mode === "follow";
      const patch: LiveToolPatch = {
        graphId: target.graphId,
        nodeId: target.nodeId,
        ...lookupInputColumns(value),
        targetMapPaneIds: availableMaps.length
          ? [...value.targetMapPaneIds]
          : null,
        paused: !follow,
        outputIdColumn: value.outputIdColumn,
        outputLabelColumn: value.outputLabelColumn,
        outputLonColumn: value.outputLonColumn,
        outputLatColumn: value.outputLatColumn,
      };
      const source: LiveToolSource = { kind: "live-tool", ...patch };
      const existing =
        setupPaneSource && setup.paneId
          ? { id: setup.paneId }
          : pinned.find((entry) => sameLiveToolTarget(entry.source, source));
      if (existing && onUpdateLiveToolSource) {
        setPaneApproval(existing.id, follow);
        onUpdateLiveToolSource(existing.id, patch);
      } else {
        if (follow) expectFollowingPane(liveToolSourceKey(source));
        onSplitPane(queuePaneId, "col", source, reviewSplitRatio);
      }
      closeSetup();
    } catch (failure: unknown) {
      setSetupError(
        failure instanceof Error
          ? failure.message
          : t("review.queue.setupFailed"),
      );
    } finally {
      setSetupBusy(false);
    }
  };
  const setupFormProps = {
    defaults: setupDefaults,
    columns: setupColumns,
    busy: setupBusy,
    error: setupError,
    submitLabel: setupPaneSource
      ? t("review.queue.apply")
      : t("review.queue.openPane"),
    onEnable: (value: PlaceLookupSetupValue) => {
      void enablePlaceLookup(value);
    },
    onOpenInCanvas: onOpenGraphInCanvas,
    onOpenCredentialSettings,
  };
  // An open lookup is adjusted in its own pane's inspector, beside the
  // candidates it changes; only a new lookup starts from the header.
  const setupPaneModel = setup.paneId ? models.get(setup.paneId) : undefined;
  const setupInPane = setup.paneId !== null && !!setupPaneModel?.settings;
  if (setup.open && setup.paneId && setupPaneModel?.settings) {
    models.set(setup.paneId, {
      ...setupPaneModel,
      settings: {
        ...setupPaneModel.settings,
        body: (
          <PlaceLookupSetupForm
            key={`${setup.paneId}:${setup.revision}`}
            variant="inspector"
            {...setupFormProps}
            onCancel={closeSetup}
          />
        ),
      },
    });
  }

  const lookupPreview = React.useMemo<PaneToolResultPreview | null>(() => {
    const primaryRef = lookupResult?.primaryRef;
    if (!lookupResult || !primaryRef) return null;
    const openBeside = {
      id: "open-beside",
      label: t("review.queue.beside"),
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
        summary: t("review.queue.finished", { tool: lookupResult.tool.title }),
        actions: [{ ...openBeside, primary: true }],
        onDismiss: dismissLookup,
      };
    }
    // Only a place with coordinates can move the record's pin.
    const first = liveRows.find((row) => row.pinIndex !== null);
    return {
      summary: t("review.queue.found", { count: liveRows.length }),
      actions: [
        ...(canEdit && first
          ? [
              {
                id: "use-first",
                label: t("review.queue.first"),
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
    if (
      !filters.length &&
      session.filter === "all" &&
      session.searchQuery.trim() === ""
    ) {
      return null;
    }
    const rows = session.visibleItems.map((item) => item.sourceRowIndex);
    // Tab can move to another cell after the first edit resolves a pending row.
    if (cellEdit.kind !== "idle" && !rows.includes(cellEdit.target.rowIndex)) {
      rows.push(cellEdit.target.rowIndex);
      rows.sort((a, b) => a - b);
    }
    return rows;
  }, [
    cellEdit,
    filters.length,
    session.filter,
    session.searchQuery,
    session.visibleItems,
  ]);

  const onSelectRow = React.useCallback(
    (sourceRowIndex: number) => {
      const row = rowBySourceIndex.get(sourceRowIndex);
      if (row) selectKey(row.key);
    },
    [rowBySourceIndex, selectKey],
  );

  const extraHeaderTools = useMode ? null : (
    <>
      {openMapBeside ? (
        compact ? (
          <IconButton
            label={t("review.queue.mapBeside")}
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
            {t("review.queue.mapBeside")}
          </Button>
        )
      ) : null}
      <LiveToolRunnerMenu
        tools={runnerTools}
        canStartRun={liveGraph?.canStartRun ?? false}
        runningTool={runningLookup}
        label={
          activeItem
            ? t("review.queue.lookupRecord", { record: activeItem.title })
            : t("review.queue.lookup")
        }
        onRunTool={(tool) => {
          void runLookup(tool);
        }}
        onCancel={cancelLookup}
      />
      {setupAvailable ? (
        <PlaceLookupSetupPopover
          open={setup.open && !setupInPane}
          onOpenChange={(open) => (open ? openSetup(null) : closeSetup())}
          formKey={`${setup.paneId ?? "new"}:${setup.revision}`}
          compact={compact}
          {...setupFormProps}
          searchOnce={searchOnce}
        />
      ) : (
        <FollowInPaneControl tools={followTools} onFollow={followInPane} />
      )}
      {onShowOnCanvas ? (
        <IconButton
          label={t("review.queue.showCanvas")}
          size="xs"
          tooltip="kit"
          onClick={onShowOnCanvas}
        >
          <LocateFixed size={14} aria-hidden="true" />
        </IconButton>
      ) : null}
    </>
  );

  const duplicateCandidates = activeItem?.candidates.some(
    (candidate) => candidate.ambiguous,
  );
  const paneBanners =
    duplicateCandidates ||
    session.saveError ||
    session.conflict ||
    session.orphanKeys.length > 0 ||
    session.activeItem?.hasNewData ||
    relatedStale ||
    lookupPreview !== null ||
    lookupError !== null ? (
      <div {...stylex.props(s.banners)}>
        {duplicateCandidates ? (
          <p role="status" {...stylex.props(s.bannerText, s.bannerWarning)}>
            {t("review.queue.duplicateCandidate")}
          </p>
        ) : null}
        {relatedStale ? (
          <p
            data-related-stale=""
            role="status"
            {...stylex.props(s.bannerText, s.bannerWarning)}
          >
            {useMode
              ? t("review.queue.choiceGone")
              : t("review.queue.choiceGoneNamed", {
                  candidate: relatedPickCandidateId(activeItem?.decision) ?? "",
                })}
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
          activeItemHasNewData={
            !!session.activeItem?.hasNewData &&
            !session.activeItem.missingCandidate
          }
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

  const embeddedCandidates = relatedModel !== null && !relatedPane;
  const reviewMenuItems = React.useMemo(() => {
    if (useMode) return undefined;
    const items: PaneMenuItem[] = [];
    if (embeddedCandidates) {
      items.push({
        id: "review-detach-candidates",
        label: t("review.queue.detachCandidates"),
        disabled: !canSplitCandidates,
        description: canSplitCandidates
          ? undefined
          : t("stage.splitLimit", { max: MAX_STAGE_PANES }),
        onSelect: detachCandidates,
      });
    }
    if (canEdit) {
      items.push({
        id: "review-auto-advance",
        label: t("review.queue.autoAdvance"),
        description: t("review.queue.autoAdvanceHint"),
        checked: autoAdvance,
        onSelect: () => setAutoAdvance(!autoAdvance),
      });
    }
    return items.length ? items : undefined;
  }, [
    autoAdvance,
    canEdit,
    canSplitCandidates,
    detachCandidates,
    embeddedCandidates,
    setAutoAdvance,
    useMode,
  ]);

  const reviewBar = (
    <TableReviewBar
      columnFiltered={filters.length > 0}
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
      saveBlocked={!!session.conflict}
      canAutoUpdateDownstream={canAutoUpdateDownstream}
      onSave={() => void saveAll()}
      autoAdvance={autoAdvance}
      onApprove={approve}
      onReject={reject}
      onHandBack={session.handBack}
      onSetNote={session.setNote}
      onPickCandidate={(candidate: DecisionQueueCandidate) =>
        session.pickCandidate(candidate.id)
      }
      onRevert={session.revertDecision}
      onDiscardDraft={session.discardDraft}
      onReopenInspection={onReopenInspection}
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

  const coordinateColumnIds = new Set<string>();
  for (const ref of [session.config?.lonColumn, session.config?.latColumn]) {
    const id = ref && resolveColumnId(session.columns, ref);
    if (id) coordinateColumnIds.add(id);
  }
  const tableReviewOverlay: TableReviewOverlay = {
    canEdit,
    editableColumnIds,
    coordinateColumnIds,
    activeRowIndex: activeItem?.sourceRowIndex ?? null,
    visibleRowIndices,
    rowBySourceIndex,
    subHeader: session.loading ? null : reviewBar,
    subHeaderFoldWidth:
      reviewBarFoldWidth({
        compact,
        canEdit,
        openMapBeside: openMapBeside !== undefined,
        reviewComplete: isReviewComplete(
          session.counts,
          session.filter,
          session.searchQuery,
          filters.length > 0,
        ),
        candidates: session.config?.mode === "candidate_groups",
        liveTool: runnerTools.length > 0 || runningLookup !== null,
      }) ?? undefined,
    extraHeaderTools,
    menuItems: reviewMenuItems,
    banners: paneBanners,
    emptyMessage: emptyFilterMessage(session, filters.length > 0),
    onShowAll:
      session.counts.all > 0 &&
      !filters.length &&
      (session.filter !== "all" || session.searchQuery.trim().length > 0)
        ? () => {
            session.setFilter("all");
            session.setSearchQuery("");
          }
        : undefined,
    onSelectRow,
    cellEdit,
    dispatchCell,
    columnContext: reviewColumnContext,
  };

  const missingNoTable = missingQueueInput(itemsArtifactRef, true);

  // A saved layout without a separate candidates pane keeps the table inline.
  // Leave the review table mounted when moving candidates out or back.
  const withRelatedCandidates = (table: React.ReactNode) => {
    if (!relatedModel) return table;
    const toggle = (
      <>
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={relatedOpen}
          data-related-candidates-toggle=""
          onClick={() => setRelatedOpen((open) => !open)}
        >
          {relatedOpen ? (
            <ChevronDown size={13} aria-hidden="true" />
          ) : (
            <ChevronRight size={13} aria-hidden="true" />
          )}
          <span {...stylex.props(s.relatedToggleTitle)}>
            {RELATED_CANDIDATES_TITLE}
          </span>
        </Button>
        {!useMode ? (
          <IconButton
            label={t("review.queue.detachCandidates")}
            size="xs"
            tooltip="kit"
            disabled={!canSplitCandidates}
            onClick={detachCandidates}
          >
            <SquareSplitVertical size={13} aria-hidden="true" />
          </IconButton>
        ) : null}
      </>
    );
    return (
      <div {...stylex.props(s.reviewWithRelated)}>
        <div {...stylex.props(s.reviewTable)}>{table}</div>
        {!relatedPane ? (
          <section
            aria-label={RELATED_CANDIDATES_TITLE}
            data-related-candidates=""
            {...stylex.props(s.relatedSection)}
          >
            <LiveToolCandidatesPane
              model={relatedModel}
              embedded={{ leading: toggle, collapsed: !relatedOpen }}
            />
          </section>
        ) : null}
      </div>
    );
  };

  const loadError =
    session.error ??
    (pendingInput?.state === "error" ? t("review.queue.loadFailed") : null);
  const inputNotice = loadError ? (
    <div data-decision-load-error="" role="alert" {...stylex.props(s.notice)}>
      {useMode ? t("review.queue.loadFailed") : loadError}
    </div>
  ) : pendingInput?.state === "waiting" ? (
    <WaitingForOutput nodeId={pendingInput.nodeId} />
  ) : session.waitingFor || pendingInput ? (
    <div role="status" {...stylex.props(s.notice)}>
      {session.waitingFor ? t("review.waitingForData") : t("review.loading")}
    </div>
  ) : null;

  const renderRelatedSlot = (
    pane: StagePane,
    meta: SplitPaneRenderMeta,
    windowControls: PaneWindowControlActions,
  ) => (
    <PaneShell
      ariaLabel={RELATED_CANDIDATES_TITLE}
      paneId={pane.id}
      markers={{ "related-candidates": "" }}
      maximized={meta.isMaximized}
      active={meta.isActive && meta.paneCount > 1}
      onHeaderDragStart={meta.onHeaderDragStart}
      headerLeading={
        <span {...stylex.props(s.title)}>
          {RELATED_CANDIDATES_TITLE}
          {activeItem ? ` · ${activeItem.title}` : null}
        </span>
      }
      {...windowControls}
    >
      {inputNotice ? (
        inputNotice
      ) : relatedModel && pane.id === relatedPane?.id ? (
        <LiveToolCandidatesPane model={relatedModel} />
      ) : (
        <div {...stylex.props(s.notice)}>
          {t("review.queue.candidatesUnavailable")}
        </div>
      )}
    </PaneShell>
  );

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
      {inputNotice ? (
        inputNotice
      ) : useMode && (!session.config || !itemsArtifactRef) ? (
        <div data-decision-unconfigured="" {...stylex.props(s.notice)}>
          <h2 {...stylex.props(s.noticeTitle)}>{t("review.queue.notReady")}</h2>
          <p {...stylex.props(s.noticeBody)}>
            {t("review.queue.prepareRecords")}
          </p>
        </div>
      ) : missingNoTable ? (
        <div data-decision-unconfigured="" {...stylex.props(s.notice)}>
          <h2 {...stylex.props(s.noticeTitle)}>{missingNoTable.lead}</h2>
          <p {...stylex.props(s.noticeBody)}>{missingNoTable.body}</p>
          {onOpenNodeSettings ? (
            <Button variant="secondary" size="sm" onClick={onOpenNodeSettings}>
              {t("review.queue.settings")}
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
        withRelatedCandidates(
          <TableFiltersContext value={paneFilters}>
            <UseTableChrome>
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
            </UseTableChrome>
          </TableFiltersContext>,
        )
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
          autoFollowApproved={approvedAutoFollowPaneIds.has(id)}
          publish={publish}
        />
      ))}
      <StageHost
        view={stageView}
        compact={compact}
        label={t("review.queue.reviewDecisions")}
        onSaveShortcut={
          canEdit && (editing || dirtyCount > 0) ? saveAll : undefined
        }
        banners={banners}
        highlightedPaneId={highlightedPaneId}
        onMovePane={onMovePane}
        onCloseStage={onBack}
        onToggleMaximize={onToggleMaximize}
        onActivatePane={onActivatePane}
        onResizeSplit={onResizeSplit}
        paneLabel={(pane, paneIndex) => {
          if (pane.source.kind === "decision-queue")
            return pane.source.role === "candidates"
              ? RELATED_CANDIDATES_TITLE
              : nodeTitle;
          if (pane.source.kind === "chooser") return t("review.queue.inPane");
          return (
            options.find((option) => samePaneSource(option.source, pane.source))
              ?.label ?? t("review.queue.pane", { index: paneIndex + 1 })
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
            renderDecisionQueueSlot={
              pane.source.kind === "decision-queue" &&
              pane.source.role === "candidates"
                ? renderRelatedSlot
                : renderDecisionQueueSlot
            }
          />
        )}
      />
    </>
  );
}
