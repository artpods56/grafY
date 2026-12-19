"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ChevronDown,
  ChevronRight,
  LocateFixed,
  Map as MapIcon,
  Rows3,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import type { ArtifactRef, Credential, NodeSpec } from "@/lib/api";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { GraphCommand } from "../../authoring/graph-document";
import type { AuthoringCommitResult } from "../../authoring/workbench-authoring-commands";
import {
  DEPLOYMENT_DEFAULT_ACCOUNT,
  resolveGeoNamesCredentials,
  type GeoNamesCredentialDefault,
  type SgkpMatchMode,
  type SgkpScope,
} from "../../authoring/place-lookup-graph";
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
import { cellText, cellNumber, lookupCell } from "./decision-queue-model";
import type {
  DecisionQueueCandidate,
  DecisionQueueConfig,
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
import { StagePaneHost } from "./StagePaneHost";
import { StageModeContext, useStageMode } from "./stage-mode";
import { UseTableChrome } from "./UseTableChrome";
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
  type RelatedCandidatesState,
} from "./useDecisionQueueSession";
import {
  choosableRelatedIndices,
  defaultRelatedColumns,
  isStaleRelatedPick,
  pickedRelatedRow,
  reflectedValues,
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
  /** The table the queue reads: the step's `items` input. Null until it has one. */
  readonly itemsArtifactRef: ArtifactRef | null;
  /** The step's `candidates` input: related rows matched to items by key. */
  readonly candidatesArtifactRef?: ArtifactRef | null;
  /** The origin holding the step's authored decisions, if it has one. */
  readonly decisionsOrigin: DecisionOriginInput | null;
  readonly canEdit: boolean;
  /** Use the review-only submission path. Independent of graph authoring. */
  readonly submitDecisions?: boolean;
  /** Who signs the decisions this person saves. */
  readonly actorName: string | null;
  readonly commitCommands: (
    commands: GraphCommand[],
  ) => Promise<AuthoringCommitResult | void>;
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
  readonly onSaved?: (
    artifactRef: ArtifactRef,
    commit?: AuthoringCommitResult,
  ) => void;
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
}

/** A new GeoNames lookup Graph, with the API key it binds. */
export interface GeoNamesLookupProvisionOptions {
  readonly provider?: "geonames";
  /** Graph name; the next free `GeoNames lookup` name when absent. */
  readonly name?: string;
  readonly radiusKm: number;
  /** The Workspace credential to bind, or `null` for the deployment's own. */
  readonly credentialId: string | null;
  /** False builds a name-only lookup. Default true. */
  readonly withNear?: boolean;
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
  /** False builds a name-only lookup. Default true. */
  readonly withNear?: boolean;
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
  else if (near) nearLabel = "original coordinates";
  return {
    text: record.label,
    column: nameColumn ? titleOf(nameColumn) : "Record name",
    near: nearLabel,
  };
}

function lookupInputColumns(value: PlaceLookupSetupValue) {
  return {
    queryNameColumn:
      value.nameColumn === RECORD_LABEL_COLUMN ? null : value.nameColumn,
    queryLonColumn: value.near === "columns" ? value.lonColumn : null,
    queryLatColumn: value.near === "columns" ? value.latColumn : null,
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
  if (source?.queryLonColumn != null && source.queryLatColumn != null) {
    const lon = cellNumber(
      lookupCell(item.baseRow, item.decision, source.queryLonColumn),
    );
    const lat = cellNumber(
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

/**
 * The cells a related pick puts over its item: the picked candidate's values
 * under the column ids both tables share. Null for any other decision, and
 * for a pick whose candidate is gone.
 */
export function relatedReflectionFor(
  item: Pick<DecisionQueueItem, "key" | "decision">,
  related: RelatedCandidatesState | null,
): Readonly<Record<string, unknown>> | null {
  const index = related?.index;
  if (!index || !related.reflectedColumnIds.length) return null;
  const row = pickedRelatedRow(index, item.key, item.decision?.pickedCandidate);
  return row ? reflectedValues(row, related.reflectedColumnIds) : null;
}

export function buildReviewRowOverlay(
  item: DecisionQueueItem,
  config: DecisionQueueConfig | null,
  reflected: Readonly<Record<string, unknown>> | null = null,
): TableReviewRowOverlay {
  const effectiveValues: Record<string, unknown> = { ...item.baseRow };
  const editedColumnIds = new Set<string>();
  const decision = item.decision;
  if (reflected && !item.hasNewData) {
    for (const [columnId, value] of Object.entries(reflected)) {
      effectiveValues[columnId] = value;
      if (!Object.is(value, item.baseRow[columnId]))
        editedColumnIds.add(columnId);
    }
  }
  if (decision && !item.hasNewData) {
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
    case "proposed":
      return "No agent proposals to review.";
    case "handback":
      return "Nothing handed back to the agent.";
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

const noChange = () => undefined;

/** Grant a shared View only its queue, navigation and selection callbacks. */
export function DecisionQueueBridge(props: DecisionQueueBridgeProps) {
  const mode = useStageMode();
  if (mode === "edit" && !props.submitDecisions)
    return <DecisionQueue {...props} />;
  return (
    <StageModeContext value="use">
      <DecisionQueue
        submitDecisions
        stageView={props.stageView}
        compact={props.compact}
        workspaceId={props.workspaceId}
        projectId={props.projectId}
        graphId={props.graphId}
        nodeId={props.nodeId}
        nodeTitle={props.nodeTitle}
        nodeConfig={props.nodeConfig}
        itemsArtifactRef={props.itemsArtifactRef}
        candidatesArtifactRef={props.candidatesArtifactRef}
        decisionsOrigin={props.decisionsOrigin}
        canEdit={Boolean(
          props.submitDecisions &&
          props.canEdit &&
          props.projectId &&
          props.graphId,
        )}
        actorName={null}
        commitCommands={async () => {
          throw new Error("Project editing is unavailable in this view.");
        }}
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
  decisionsOrigin,
  canEdit,
  submitDecisions = false,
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
}: DecisionQueueBridgeProps) {
  const session = useDecisionQueueSession({
    workspaceId,
    projectId,
    graphId,
    nodeId,
    nodeConfig,
    itemsArtifactRef,
    candidatesArtifactRef,
    decisionsOrigin,
    canEdit,
    submitDecisions,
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
  const appliedDecision = activeItem?.hasNewData ? null : activeItem?.decision;

  const take = React.useCallback(
    (key: string) => {
      if (key !== activeItem?.key) selectKey(key);
    },
    [activeItem?.key, selectKey],
  );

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
      else if (
        (key === "x" || (submitDecisions && key === "a")) &&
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
    submitDecisions,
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
      const overlay = buildReviewRowOverlay(
        item,
        session.config,
        relatedReflectionFor(item, session.related),
      );
      for (const index of item.sourceRowIndices) {
        byRow.set(index, item);
        overlayByRow.set(index, overlay);
      }
      byRow.set(item.sourceRowIndex, item);
      overlayByRow.set(item.sourceRowIndex, overlay);
    }
    return { itemByRowIndex: byRow, rowBySourceIndex: overlayByRow };
  }, [session.config, session.items, session.related]);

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
    !submitDecisions && source.kind === "live-tool" ? [{ id, source }] : [],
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
            title: `Map ${index + 1}`,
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
    if (!liveGraph?.registry || !liveGraph.graphId) return [];
    const openGraphId = liveGraph.graphId;
    return followableLookupTools(
      matchingProjectToolsForSelection(
        { kind: "geo-query", name: "place", near: { lon: 0, lat: 0 } },
        liveGraph,
        liveGraph.projectGraphs,
        liveGraph.registry,
      ),
    ).map((tool) => ({
      key: tool.toolKey ?? toolKey(tool.graphId ?? openGraphId, tool.nodeId),
      title: tool.title,
      graphId:
        tool.graphId && tool.graphId !== openGraphId ? tool.graphId : null,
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
    toolKey(source.graphId ?? liveGraph?.graphId ?? "", source.nodeId);

  const [preview, setPreview] = React.useState<{
    key: string;
    pane: string;
    id: string;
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
        setPreview(recordKey && id ? { key: recordKey, pane, id } : null),
    };
  }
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
      idleMessage = `${title} needs an API key.`;
    else if (result.manual && result.state.record)
      idleMessage = source.paused
        ? "Automatic search paused."
        : `Search ${title} on request.`;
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
            row.id === appliedDecision?.pickedCandidate &&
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
  // request, and a choice is the decision's `related:<id>`.
  const related = session.related;
  const { pickRelatedCandidate } = session;
  const [relatedOpen, setRelatedOpen] = React.useState(true);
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
    const chosenId = relatedPickCandidateId(appliedDecision?.pickedCandidate);
    relatedModel = {
      ...previewControls(RELATED_CANDIDATES_TOOL),
      toolNodeId: null,
      targetKey: RELATED_CANDIDATES_TOOL,
      toolTitle: RELATED_CANDIDATES_TITLE,
      sourceLabel: RELATED_CANDIDATES_TITLE,
      phase,
      statusLine,
      rows,
      columns: relatedCandidates?.columns,
      detectedColumns: relatedCandidates?.detectedColumns,
      visibleColumns: relatedColumns ?? relatedDefaultColumns,
      onVisibleColumnsChange: submitDecisions ? undefined : setRelatedColumns,
      chosenCandidateId:
        chosenId !== null && rows.some((row) => row.id === chosenId)
          ? chosenId
          : null,
      hoveredCandidateId: relatedHover,
      canChoose: canEdit && activeItem !== null,
      chooseWithoutPoint: true,
      isChoosable: (row) => relatedChoosable?.has(row.index) ?? false,
      unchoosableReason:
        "This candidate has no id of its own in the candidates table, so it cannot be kept as a choice",
      idleMessage: "Select a record to see its candidates.",
      onChoose: pickRelatedCandidate,
      onHover: setRelatedHover,
      onRetry: related.retry,
      availableMaps,
      targetMapPaneIds: relatedMaps ?? (primaryMapId ? [primaryMapId] : []),
      onSetTargetMaps: submitDecisions ? undefined : setRelatedMaps,
    };
  }
  const relatedStale =
    relatedIndex && activeItem
      ? isStaleRelatedPick(
          relatedIndex,
          activeItem.key,
          activeItem.decision?.pickedCandidate,
        )
      : !related &&
        relatedPickCandidateId(activeItem?.decision?.pickedCandidate) !== null;
  const [onceMaps, setOnceMaps] = React.useState<readonly string[] | null>(
    null,
  );
  function mapEditOverlayForPane(
    paneId: string,
  ): GeoMapEditOverlay | undefined {
    if (!editOverlay || (submitDecisions && !canEdit)) return undefined;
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
    return withPinnedLookups(base, targeted);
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
      liveGraph.projectGraphs,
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
          throw new Error("This Project cannot add a lookup Graph here.");
        const created = await onProvisionPlaceLookupGraph({
          radiusKm: value.radiusKm,
          credentialId:
            value.account === DEPLOYMENT_DEFAULT_ACCOUNT ? null : value.account,
          withNear: value.near !== "none",
        });
        target = { graphId: created.graphId, nodeId: null };
      } else if (value.toolKey === NEW_SGKP_TOOL) {
        if (!onProvisionPlaceLookupGraph)
          throw new Error("This Project cannot add a lookup Graph here.");
        const created = await onProvisionPlaceLookupGraph({
          provider: "sgkp",
          scope: value.sgkpScope,
          matchMode: value.sgkpMatchMode,
          radiusKm: value.sgkpRadiusKm,
          withNear: value.near !== "none",
        });
        target = { graphId: created.graphId, nodeId: null };
      } else {
        const tool = setupTools.find((entry) => entry.key === value.toolKey);
        if (!tool) throw new Error("That lookup is no longer in the Project.");
        target = { graphId: tool.graphId, nodeId: tool.nodeId };
      }
      const follow = value.mode === "follow";
      const patch: LiveToolPatch = {
        graphId:
          target.graphId && target.graphId !== liveGraph?.graphId
            ? target.graphId
            : null,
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
          : "The lookup could not be set up.",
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
    submitLabel: setupPaneSource ? "Apply" : "Open pane",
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
    // Only a place with coordinates can move the record's pin.
    const first = liveRows.find((row) => row.pinIndex !== null);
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

  const extraHeaderTools = submitDecisions ? null : (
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
        tools={runnerTools}
        canStartRun={liveGraph?.canStartRun ?? false}
        runningTool={runningLookup}
        label={activeItem ? `Look up ${activeItem.title}` : "Look up"}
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
    relatedStale ||
    lookupPreview !== null ||
    lookupError !== null ? (
      <div {...stylex.props(s.banners)}>
        {session.error ? (
          <p
            data-decision-load-error=""
            role="alert"
            {...stylex.props(s.bannerText)}
          >
            {submitDecisions
              ? "This review could not be loaded. Try opening the link again."
              : session.error}
          </p>
        ) : null}
        {relatedStale ? (
          <p
            data-related-stale=""
            role="status"
            {...stylex.props(s.bannerText, s.bannerWarning)}
          >
            {submitDecisions
              ? "The previous choice is no longer available. Review the current candidates."
              : `The chosen candidate ${relatedPickCandidateId(activeItem?.decision?.pickedCandidate) ?? ""} is no longer among this record's candidates. Choose another, or reset the decision.`}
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

  // A setting kept in the `⋯` menu, so the header carries no extra control.
  const reviewMenuItems = React.useMemo<readonly PaneMenuItem[] | undefined>(
    () =>
      canEdit && !submitDecisions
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
    [autoAdvance, canEdit, setAutoAdvance, submitDecisions],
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
      saveBlocked={submitDecisions && !!session.conflict}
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
        liveTool: runnerTools.length > 0 || runningLookup !== null,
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

  // The candidates sit under the items, folded to one bar on request.
  const withRelatedCandidates = (table: React.ReactNode) => {
    if (!relatedModel) return table;
    const toggle = (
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
    );
    return (
      <div {...stylex.props(s.reviewWithRelated)}>
        <div {...stylex.props(s.reviewTable)}>{table}</div>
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
      </div>
    );
  };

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
      {submitDecisions && (!session.config || !itemsArtifactRef) ? (
        <div data-decision-unconfigured="" {...stylex.props(s.notice)}>
          <h2 {...stylex.props(s.noticeTitle)}>
            This review is not ready yet.
          </h2>
          <p {...stylex.props(s.noticeBody)}>
            The project author needs to prepare the records before you can
            review them.
          </p>
        </div>
      ) : missingNoTable ? (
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
        withRelatedCandidates(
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
          </UseTableChrome>,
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
