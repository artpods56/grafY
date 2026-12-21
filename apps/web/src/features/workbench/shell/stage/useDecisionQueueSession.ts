"use client";

/**
 * Live editing for one `table.apply_decisions` step.
 *
 * The queue endpoint pairs decisions with evidence for the displayed artifacts.
 * Edit and Use share one delta submission. Drafts stay local until Save.
 */

import * as React from "react";
import useSWR from "swr";

import {
  type SubmitReviewDecisionsResponse,
  type ArtifactRef,
} from "@/lib/api";
import { listReviewDecisions, submitReviewDecisions } from "@/lib/api/reviews";
import { fetchArtifactJsonPayload } from "@/lib/api/artifacts";

import { ApiError } from "@/lib/api/client";
import { t } from "@/lib/i18n";
import { parseLosslessJson } from "@/lib/lossless-json";
import type {
  GeoMapEditOverlay,
  GeoMapToolMode,
} from "../../artifacts/geo-map/edit-overlay";
import {
  DECISION_COLUMNS,
  decisionsFromResponse,
  dirtyDecisionKeys,
  INITIAL_SHARED_EDIT_STATE,
  reduceSharedEdit,
  type RecordDecision,
  type SharedEditAction,
  type SharedEditConflict,
  type SharedEditEffect,
  type SharedEditState,
} from "../../artifacts/presentation/shared-record-edit-reducer";
import {
  buildDecidedPinsForOverlay,
  buildDecisionQueueRows,
  type QueueEvidence,
  buildMapEditOverlayForItem,
  cellNumber,
  filterItems,
  lookupCell,
  parseDecisionQueueConfig,
  parseTablePayload,
  resolveColumnId,
  type DecisionQueueColumnView,
  type DecisionQueueConfig,
  type DecisionQueueCounts,
  type DecisionQueueDecidedPin,
  type DecisionQueueFilter,
  type DecisionQueueItem,
  type DecisionQueueRows,
  type TablePayload,
} from "./decision-queue-model";
import type { PlaceCandidateRow } from "../../artifacts/presentation/place-candidates-model";
import {
  choosableRelatedIndices,
  indexRelatedCandidates,
  parseRelatedCandidatesConfig,
  pickedRelatedRow,
  reflectedColumnIds,
  staleOverrideColumns,
  type RelatedCandidatesIndex,
} from "./related-candidates-model";
import { reviewSubmission, reviewSubmissionError } from "./review-submission";

export type { DecisionQueueFilter, DecisionQueueCounts, DecisionQueueItem };

/** Stand-ins so the pure overlay builder is not handed ref-backed handlers. */
const INERT_OVERLAY_CALLBACKS = {
  onToolModeChange: () => {},
  onMoveOrDropPin: () => {},
  onPickCandidate: () => {},
};

/**
 * A candidate found outside the record's rows, as `Choose` hands it over: the
 * point is kept as a manual pin. Live lookups have no durable candidate row.
 */
export interface FoundCandidate {
  readonly id: string;
  readonly label: string;
  readonly source: string;
  readonly lon: number;
  readonly lat: number;
  readonly distanceKm: number | null;
}

export interface DecisionOriginInput {
  readonly id: string;
  readonly artifactRef: ArtifactRef | null;
}

export interface UseDecisionQueueSessionInput {
  readonly workspaceId: string;
  readonly projectId?: string | null;
  readonly graphId?: string | null;
  readonly nodeId: string;
  readonly nodeConfig: Readonly<Record<string, unknown>>;
  readonly itemsArtifactRef: ArtifactRef | null;
  /** The step's related-candidates table, when its `candidates` port has one. */
  readonly candidatesArtifactRef?: ArtifactRef | null;
  readonly decisionsOrigin: DecisionOriginInput | null;
  readonly canEdit: boolean;
  /** In Use, hide project author controls and technical error details. */
  readonly useMode?: boolean;
  readonly onSaved?: (receipt: SubmitReviewDecisionsResponse) => void;
}

/** The related-candidates table as the queue reads it. */
export interface RelatedCandidatesState {
  readonly loading: boolean;
  readonly error: string | null;
  /** Null while loading, on error, or when the step has no key to match on. */
  readonly index: RelatedCandidatesIndex | null;
  /** Item columns a picked candidate stands in for. */
  readonly reflectedColumnIds: readonly string[];
  /** Reads the table again after a failed load. */
  readonly retry: () => void;
}

export interface UseDecisionQueueSessionResult {
  readonly loading: boolean;
  readonly error: string | null;
  /** Null when the step's `candidates` port is empty. */
  readonly related: RelatedCandidatesState | null;
  readonly config: DecisionQueueConfig | null;
  readonly columns: readonly DecisionQueueColumnView[];
  readonly items: readonly DecisionQueueItem[];
  readonly visibleItems: readonly DecisionQueueItem[];
  readonly activeItem: DecisionQueueItem | null;
  readonly activeIndex: number;
  readonly counts: DecisionQueueCounts;
  readonly orphanKeys: readonly string[];
  readonly dirtyCount: number;
  readonly saving: boolean;
  readonly saveError: string | null;
  readonly conflict: SharedEditConflict | null;
  readonly filter: DecisionQueueFilter;
  readonly setFilter: (filter: DecisionQueueFilter) => void;
  readonly searchQuery: string;
  readonly setSearchQuery: (query: string) => void;
  readonly toolMode: GeoMapToolMode;
  readonly setToolMode: (mode: GeoMapToolMode) => void;
  readonly editOverlay: GeoMapEditOverlay | null;
  /**
   * Every decided record but the one in hand, so the companion map shows the
   * work already done. Tapping one takes the queue back to that record.
   */
  readonly decidedPins: readonly DecisionQueueDecidedPin[];
  readonly selectKey: (key: string | null) => void;
  readonly selectNext: () => void;
  readonly selectPrev: () => void;
  readonly pickCandidate: (candidateId: string) => void;
  /**
   * Picks a candidate the record's own rows do not carry — a place a pinned
   * live tool found — into the record in hand's draft, with its point.
   */
  readonly pickFoundCandidate: (candidate: FoundCandidate) => void;
  /**
   * Picks a row of the related-candidates table by raw id, with its
   * point or none, and drops the field edits it stands in for.
   */
  readonly pickRelatedCandidate: (row: PlaceCandidateRow) => void;
  readonly moveOrDropPin: (lon: number, lat: number) => void;
  readonly editField: (columnId: string, value: unknown) => void;
  readonly setNote: (note: string | null) => void;
  /**
   * Whether Approve and Reject move on to the next visible row once they have
   * decided the one in hand. On by default; the pane's `⋯` menu turns it off.
   */
  readonly autoAdvance: boolean;
  readonly setAutoAdvance: (autoAdvance: boolean) => void;
  /** Approves the row in hand, then moves on while `autoAdvance` holds. */
  readonly approve: () => void;
  /** Rejects the row in hand, then moves on while `autoAdvance` holds. */
  readonly reject: () => void;
  /**
   * Hands the row in hand back to the agent with `note` as guidance, so the
   * record's status becomes `handback`. Stays on the row.
   */
  readonly handBack: (note: string) => void;
  readonly revertDecision: () => void;
  readonly discardDraft: () => void;
  readonly pruneOrphans: () => void;
  readonly keepDecisionForNewData: () => void;
  readonly saveAll: () => Promise<void>;
  readonly resolveConflict: (choice: "keep_mine" | "use_theirs") => void;
}

const ARTIFACT_KEY = "decision-queue-artifact";

type ArtifactKey = readonly [typeof ARTIFACT_KEY, string, string];

const EMPTY_DECISIONS: Readonly<Record<string, RecordDecision>> = {};
const NO_TABLE: TablePayload = { columns: [], rows: [] };

const EMPTY_ROWS: DecisionQueueRows = {
  items: [],
  orphanKeys: [],
  counts: {
    pending: 0,
    proposed: 0,
    handback: 0,
    verified: 0,
    rejected: 0,
    newData: 0,
    all: 0,
  },
};

interface QueueUi {
  readonly filterChosen: boolean;
  readonly scope: string;
  readonly filter: DecisionQueueFilter;
  readonly searchQuery: string;
  readonly toolMode: GeoMapToolMode;
}

interface QueueSession {
  readonly scope: string;
  readonly seenRemoteId: string | null | undefined;

  /** Earlier bases still visible in the room while it catches up with POST. */
  readonly awaitingEcho?: readonly (string | null)[];
  readonly edit: SharedEditState;
}

interface RemoteSnapshot {
  readonly evidence: QueueEvidence | undefined;
  readonly ready: boolean;
  readonly id: string | null;
  readonly decisions: Readonly<Record<string, RecordDecision>>;
}

interface SessionHost {
  readonly scope: string;
  readonly canEdit: boolean;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly useMode: boolean;
  readonly nodeId: string;
  readonly onSaved?: (receipt: SubmitReviewDecisionsResponse) => void;
  readonly refresh: () => void;
}

function loadDecisionArtifact([, workspaceId, artifactId]: ArtifactKey) {
  // Reflected cells belong to the candidate artifact. Keep their exact tokens
  // here so editing them never requires a fallback read from the items table.
  return fetchArtifactJsonPayload(
    workspaceId,
    artifactId,
    undefined,
    parseLosslessJson,
  );
}

function initialUi(scope: string): QueueUi {
  return {
    scope,
    filterChosen: false,
    filter: "pending",
    searchQuery: "",
    toolMode: "select",
  };
}

function initialSession(scope: string): QueueSession {
  return {
    scope,
    seenRemoteId: undefined,

    edit: INITIAL_SHARED_EDIT_STATE,
  };
}

function applyRemote(
  session: QueueSession,
  scope: string,
  remote: RemoteSnapshot,
): QueueSession {
  const scoped = session.scope === scope ? session : initialSession(scope);
  if (!remote.ready || scoped.edit.saving) return scoped;
  if (scoped.seenRemoteId === remote.id) {
    return scoped.awaitingEcho
      ? { ...scoped, awaitingEcho: undefined }
      : scoped;
  }
  if (scoped.awaitingEcho?.includes(remote.id)) return scoped;
  const edit = reduceSharedEdit(
    scoped.edit,
    {
      type: "hydrate_remote",
      artifactId: remote.id,
      decisions: remote.decisions,
    },
    () => {},
  );
  return {
    scope,
    seenRemoteId: remote.id,
    edit,
  };
}

function errorText(error: unknown): string | null {
  if (!error) return null;
  if (error instanceof Error && error.message) return error.message;
  return t("review.queue.tableFailed");
}

/**
 * The record the queue is on. A key still on screen is kept, so a click on a
 * row survives the next render, and a filter, a search, or a decision that
 * moves a record out of the current list hands the queue to the first record a
 * person can still see. An empty list is on no record at all.
 */
export function autoSelectQueueKey(
  visibleItems: readonly DecisionQueueItem[],
  activeKey: string | null,
): string | null {
  if (activeKey !== null) {
    const kept = visibleItems.find((item) => item.key === activeKey);
    if (kept) return activeKey;
  }
  return visibleItems[0]?.key ?? null;
}

/**
 * The session with its selection moved to `key`, or the same session when it
 * already sits there, so the sync below settles instead of looping.
 */
function withActiveKey(
  session: QueueSession,
  key: string | null,
): QueueSession {
  const edit = reduceSharedEdit(
    session.edit,
    { type: "select_key", key },
    () => {},
  );
  return edit === session.edit ? session : { ...session, edit };
}

function queueRows(
  table: TablePayload | null,
  config: DecisionQueueConfig | null,
  edit: SharedEditState,
  evidence: QueueEvidence | undefined,
  related: RelatedCandidatesIndex | null,
) {
  if (!evidence || !table || !config) return EMPTY_ROWS;
  const model = buildDecisionQueueRows(table, config, edit, evidence);
  if (!related) return model;
  return {
    ...model,
    items: projectRelatedPins(model.items, related, table, config),
  };
}

// Apply Decisions writes the floating-point pair after typed field overrides.
// Only two number columns can take that pair without changing the stored type.
function coordinateColumns(
  table: TablePayload,
  config: DecisionQueueConfig | null,
) {
  const lon = resolveColumnIdOrNull(table, config?.lonColumn);
  const lat = resolveColumnIdOrNull(table, config?.latColumn);
  const x = table.columns.find((column) => column.id === lon);
  const y = table.columns.find((column) => column.id === lat);
  const acceptsPoint =
    lon !== lat && x?.value_type === "number" && y?.value_type === "number";
  return { lon, lat, acceptsPoint };
}

function columnViews(
  table: TablePayload | null,
  config: DecisionQueueConfig | null,
  ignored: ReadonlySet<string>,
  item: DecisionQueueItem | null,
): DecisionQueueColumnView[] {
  if (!table) return [];
  const keyId = resolveColumnIdOrNull(table, config?.keyColumn);
  return table.columns.map((column) => ({
    id: column.id,
    title: column.title,
    value_type: column.value_type,
    valueType: column.value_type,
    editable:
      column.id !== keyId &&
      keyId !== null &&
      !item?.readOnlyCoordinateIds?.includes(column.id) &&
      !DECISION_COLUMNS.has(column.id) &&
      !ignored.has(column.id),
  }));
}

/**
 * The queue, the map overlay, and the decisions endpoint.
 * Remote decisions hydrate when their artifact id changes. A draft on another
 * key is kept. A draft on the same key becomes `conflict`.
 */
export function useDecisionQueueSession(
  input: UseDecisionQueueSessionInput,
): UseDecisionQueueSessionResult {
  const {
    workspaceId,
    projectId = null,
    graphId = null,
    nodeId,
    nodeConfig,
    itemsArtifactRef,
    candidatesArtifactRef = null,
    decisionsOrigin,
    canEdit,
    useMode = false,
    onSaved,
  } = input;
  const scope = `${workspaceId}\n${projectId ?? ""}\n${graphId ?? ""}\n${nodeId}`;
  const config = React.useMemo(
    () => parseDecisionQueueConfig(nodeConfig),
    [nodeConfig],
  );
  const remoteId = decisionsOrigin?.artifactRef?.artifact_id ?? null;
  const itemsKey: ArtifactKey | null = itemsArtifactRef
    ? [ARTIFACT_KEY, workspaceId, itemsArtifactRef.artifact_id]
    : null;
  const itemsId = itemsArtifactRef?.artifact_id ?? null;
  const candidatesId = candidatesArtifactRef?.artifact_id ?? null;

  const decisionsKey =
    projectId && graphId && itemsId && config
      ? ([
          "review-decisions",
          workspaceId,
          projectId,
          graphId,
          nodeId,
          nodeConfig,
          itemsId,
          candidatesId,
          remoteId,
        ] as const)
      : null;
  const itemsSwr = useSWR(itemsKey, loadDecisionArtifact, {
    revalidateOnFocus: false,
  });
  const decisionsSwr = useSWR(
    decisionsKey,
    async ([, workspace, project, graph, node, , items, candidates]) => {
      const queue = await listReviewDecisions(workspace, project, graph, node);
      if (
        queue.items_artifact_id !== items ||
        queue.candidates_artifact_id !== candidates
      ) {
        throw new Error(t("review.queue.inputsChanged"));
      }
      return queue;
    },
    { revalidateOnFocus: false },
  );
  const candidatesKey: ArtifactKey | null = candidatesArtifactRef
    ? [ARTIFACT_KEY, workspaceId, candidatesArtifactRef.artifact_id]
    : null;
  const candidatesSwr = useSWR(candidatesKey, loadDecisionArtifact, {
    revalidateOnFocus: false,
  });
  const itemsTable = React.useMemo(
    () => (itemsSwr.data ? parseTablePayload(itemsSwr.data) : null),
    [itemsSwr.data],
  );
  const relatedConfig = React.useMemo(
    () =>
      parseRelatedCandidatesConfig(
        nodeConfig,
        itemsTable && resolveColumnIdOrNull(itemsTable, config?.keyColumn),
      ),
    [nodeConfig, itemsTable, config],
  );
  const queue = decisionsSwr.data;
  const relatedIndex = React.useMemo(() => {
    if (!candidatesSwr.data || !relatedConfig || !queue) return null;
    const table = parseTablePayload(candidatesSwr.data);
    return table
      ? indexRelatedCandidates(
          table,
          relatedConfig,
          queue.related_candidate_keys,
        )
      : null;
  }, [candidatesSwr.data, relatedConfig, queue]);
  const ignored = React.useMemo(() => {
    const ids = new Set<string>();
    const add = (refs: unknown, table: TablePayload | null) => {
      if (!table || !Array.isArray(refs)) return;
      for (const ref of refs) {
        if (typeof ref !== "string") continue;
        const id = resolveColumnId(table.columns, ref);
        if (id) ids.add(id);
      }
    };
    add(nodeConfig.ignored_item_columns, itemsTable);
    add(nodeConfig.ignored_candidate_columns, relatedIndex?.table ?? null);
    return ids;
  }, [nodeConfig, itemsTable, relatedIndex]);
  const remote = React.useMemo<RemoteSnapshot>(
    () => ({
      ready: !!queue && !decisionsSwr.error,
      id: queue?.decisions_artifact_id ?? null,
      decisions: queue
        ? decisionsFromResponse(queue.decisions)
        : EMPTY_DECISIONS,
      evidence: queue && {
        ...queue,
        needsReview: new Map(
          queue.decisions.map((record) => [
            record.record_key,
            record.needs_review,
          ]),
        ),
      },
    }),
    [queue, decisionsSwr.error],
  );

  const [session, setSession] = React.useState<QueueSession>(() =>
    initialSession(scope),
  );
  const [ui, setUi] = React.useState<QueueUi>(() => initialUi(scope));
  const projected = applyRemote(session, scope, remote);
  if (projected !== session) setSession(projected);
  const scopedUi = ui.scope === scope ? ui : initialUi(scope);

  // Choosing a record cannot change what the queue holds, so the rows are read
  // from the session as it stands and the selection is settled from them.
  const edit = projected.edit;
  // A related pick can only be checked once its own source has loaded.
  // Keep the action callbacks and the displayed rows on the same snapshot.
  const loading =
    itemsSwr.isLoading || decisionsSwr.isLoading || candidatesSwr.isLoading;
  const loadedTable = loading ? null : itemsArtifactRef ? itemsTable : NO_TABLE;
  const model =
    itemsArtifactRef && !itemsSwr.data
      ? EMPTY_ROWS
      : queueRows(loadedTable, config, edit, remote.evidence, relatedIndex);
  const { items } = model;
  // A fully proposed batch still needs human review. Keep an explicit filter.
  const shownUi =
    !scopedUi.filterChosen &&
    scopedUi.filter === "pending" &&
    model.counts.pending === 0 &&
    (model.counts.proposed > 0 || model.counts.handback > 0)
      ? { ...scopedUi, filter: "all" as const }
      : scopedUi;
  if (shownUi !== ui) setUi(shownUi);
  const visibleItems = filterItems(items, shownUi.filter, shownUi.searchQuery);
  // The queue is never left without a record while it has one to show, so a
  // decision that moves a row out of the filter hands it to the next row. The
  // render-phase sync is the one the remote hydration already uses.
  const shown = withActiveKey(
    projected,
    autoSelectQueueKey(visibleItems, edit.activeKey),
  );
  if (shown !== projected) setSession(shown);
  const activeItem =
    items.find((item) => item.key === shown.edit.activeKey) ?? null;
  const activeIndex = activeItem
    ? visibleItems.findIndex((item) => item.key === activeItem.key)
    : -1;
  const decidedPins = buildDecidedPinsForOverlay(
    items,
    activeItem?.key ?? null,
  );

  const sessionRef = React.useRef(shown);
  const uiRef = React.useRef(shownUi);
  const tableRef = React.useRef<TablePayload | null>(loadedTable);
  const configRef = React.useRef(config);
  const remoteRef = React.useRef(remote);
  const hostRef = React.useRef<SessionHost>({
    scope,
    canEdit,
    workspaceId,
    projectId,
    graphId,
    useMode,
    nodeId,
    onSaved,
    refresh: () => void decisionsSwr.mutate(),
  });
  const dispatchRef = React.useRef<(action: SharedEditAction) => Promise<void>>(
    async () => {},
  );

  React.useLayoutEffect(() => {
    sessionRef.current = shown;
    uiRef.current = shownUi;
    tableRef.current = loadedTable;
    configRef.current = config;
    remoteRef.current = remote;
    hostRef.current = {
      scope,
      canEdit,
      workspaceId,
      projectId,
      graphId,
      useMode,
      nodeId,
      onSaved,
      refresh: () => void decisionsSwr.mutate(),
    };
  });

  const relatedRef = React.useRef(relatedIndex);
  React.useLayoutEffect(() => {
    relatedRef.current = relatedIndex;
  });

  const rowsFor = React.useCallback((state: SharedEditState) => {
    return queueRows(
      tableRef.current,
      configRef.current,
      state,
      remoteRef.current.evidence,
      relatedRef.current,
    );
  }, []);

  const sessionTokenRef = React.useRef(1);
  const mountedRef = React.useRef(true);
  React.useLayoutEffect(() => {
    sessionTokenRef.current += 1;
  }, [scope]);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionTokenRef.current += 1;
    };
  }, []);

  const dispatch = React.useCallback(
    (action: SharedEditAction): Promise<void> => {
      const host = hostRef.current;
      const finishing =
        action.type === "commit_succeeded" || action.type === "commit_failed";
      if (!host.canEdit && action.type !== "select_key" && !finishing) {
        return Promise.resolve();
      }
      const current = applyRemote(
        sessionRef.current,
        host.scope,
        remoteRef.current,
      );
      if (action.type === "prune_orphans" && host.useMode)
        return Promise.resolve();
      if (action.type === "commit_requested" && !remoteRef.current.ready) {
        return Promise.resolve();
      }
      const effects: SharedEditEffect[] = [];
      const editNext = reduceSharedEdit(current.edit, action, (effect) => {
        effects.push(effect);
      });
      const next: QueueSession =
        action.type === "commit_succeeded"
          ? {
              ...current,
              seenRemoteId: action.artifactId,
              awaitingEcho: [
                ...(current.awaitingEcho ?? []),
                current.edit.baseArtifactId,
              ],
              edit: editNext,
            }
          : { ...current, edit: editNext };
      sessionRef.current = next;
      setSession(next);
      if (effects.length === 0) return Promise.resolve();
      const saveToken = sessionTokenRef.current;
      return persistEffects(
        effects,
        host,
        () =>
          mountedRef.current &&
          sessionTokenRef.current === saveToken &&
          hostRef.current.scope === host.scope,
        (followUp) => dispatchRef.current(followUp),
      );
    },
    [],
  );

  React.useLayoutEffect(() => {
    dispatchRef.current = dispatch;
  });

  const itemFor = React.useCallback(
    (key: string | null): DecisionQueueItem | null => {
      if (!key) return null;
      const rows = rowsFor(sessionRef.current.edit);
      return rows.items.find((item) => item.key === key) ?? null;
    },
    [rowsFor],
  );

  const activeFromRef = React.useCallback(() => {
    return itemFor(sessionRef.current.edit.activeKey);
  }, [itemFor]);

  const visibleFromRef = React.useCallback(() => {
    const currentUi = uiRef.current;
    const rows = rowsFor(sessionRef.current.edit);
    return filterItems(rows.items, currentUi.filter, currentUi.searchQuery);
  }, [rowsFor]);

  const selectKey = React.useCallback(
    (key: string | null) => {
      void dispatch({ type: "select_key", key });
    },
    [dispatch],
  );

  const moveSelection = React.useCallback(
    (offset: -1 | 1) => {
      const visible = visibleFromRef();
      if (visible.length === 0) return;
      const current = sessionRef.current.edit.activeKey;
      const index = visible.findIndex((item) => item.key === current);
      const nextIndex =
        index < 0 ? (offset > 0 ? 0 : visible.length - 1) : index + offset;
      const next = visible[nextIndex];
      if (!next) return;
      void dispatch({ type: "select_key", key: next.key });
    },
    [dispatch, visibleFromRef],
  );

  const selectNext = React.useCallback(() => moveSelection(1), [moveSelection]);
  const selectPrev = React.useCallback(
    () => moveSelection(-1),
    [moveSelection],
  );

  const draftInput = React.useCallback(
    (item: DecisionQueueItem, replaceChoice = false) => {
      const hashes = remoteRef.current.evidence!.evidence_hashes[item.key]!;
      return {
        key: item.key,
        basedOnHash:
          item.hasNewData || replaceChoice ? hashes.item : item.currentHash,
        fromSource: item.hasNewData,
      };
    },
    [],
  );

  const pickCandidate = React.useCallback(
    (candidateId: string) => {
      const item = activeFromRef();
      if (!item) return;
      const candidate = item.candidates.find(
        (entry) => entry.id === candidateId,
      );
      if (!candidate || candidate.ambiguous) return;
      const table = tableRef.current;
      const config = configRef.current;
      if (!table) return;
      const { lon, lat, acceptsPoint } = coordinateColumns(table, config);
      const clearOverrides = [lon, lat].filter((id) => id !== null);
      void dispatch({
        type: "pick_candidate",
        clearOverrides,
        candidateId,
        candidateSource: "group",
        lon: acceptsPoint ? candidate.lon : null,
        lat: acceptsPoint ? candidate.lat : null,
        ...draftInput(item, true),
      });
    },
    [activeFromRef, dispatch, draftInput],
  );

  const pickFoundCandidate = React.useCallback(
    (candidate: FoundCandidate) => {
      if (hostRef.current.useMode) return;
      const item = activeFromRef();
      if (!item) return;
      void dispatch({
        type: "set_pin",
        lon: candidate.lon,
        lat: candidate.lat,
        ...draftInput(item, true),
        replaceCandidate: true,
      });
    },
    [activeFromRef, dispatch, draftInput],
  );

  const pickRelatedCandidate = React.useCallback(
    (row: PlaceCandidateRow) => {
      const item = activeFromRef();
      if (!item) return;
      const index = relatedRef.current;
      // Only a row with its own unique id can be kept as a pick.
      if (!index || !choosableRelatedIndices(index, item.key).has(row.index))
        return;
      const table = tableRef.current;
      const itemConfig = configRef.current;
      if (!table) return;
      const keyColumn = resolveColumnIdOrNull(table, itemConfig?.keyColumn);
      const { lon, lat, acceptsPoint } = coordinateColumns(table, itemConfig);
      const hasPoint = acceptsPoint && row.lon !== null && row.lat !== null;
      const clearOverrides = staleOverrideColumns(
        index,
        item.key,
        reflectedColumnIds(table.columns, index, keyColumn),
        [lon, lat],
      );
      const hashes =
        remoteRef.current.evidence!.evidence_hashes[item.key]!.related;
      const hash = Object.hasOwn(hashes, row.id) ? hashes[row.id] : undefined;
      if (!hash) return;
      void dispatch({
        type: "pick_candidate",
        candidateId: row.id,
        candidateSource: "related",
        lon: hasPoint ? row.lon : null,
        lat: hasPoint ? row.lat : null,
        ...draftInput(item),
        basedOnHash: hash,
        clearOverrides,
      });
    },
    [activeFromRef, dispatch, draftInput],
  );

  const moveOrDropPin = React.useCallback(
    (lon: number, lat: number) => {
      const item = activeFromRef();
      if (!item) return;
      void dispatch({
        type: "set_pin",
        lon,
        lat,
        ...draftInput(item),
      });
    },
    [activeFromRef, dispatch, draftInput],
  );

  const editField = React.useCallback(
    (columnId: string, value: unknown) => {
      const item = activeFromRef();
      const table = tableRef.current;
      const config = configRef.current;
      if (!item || !table) return;
      if (
        !columnViews(table, config, ignored, item).some(
          (column) => column.id === columnId && column.editable,
        )
      )
        return;
      // Update only an existing point. A plain cell correction belongs in
      // field_overrides and must never borrow a coordinate from another row.
      const { lon, lat, acceptsPoint } = coordinateColumns(table, config);
      let point;
      if (columnId === lon || columnId === lat) {
        const decision = item.hasNewData ? null : item.decision;
        const number = cellNumber(value);
        point =
          acceptsPoint &&
          number !== null &&
          decision?.lon != null &&
          decision.lat != null
            ? {
                lon: columnId === lon ? number : decision.lon,
                lat: columnId === lat ? number : decision.lat,
              }
            : { lon: null, lat: null };
      }
      void dispatch({
        type: "edit_field",
        point,
        columnId,
        value,
        ...draftInput(item),
      });
    },
    [activeFromRef, dispatch, draftInput, ignored],
  );

  const setNote = React.useCallback(
    (note: string | null) => {
      const item = activeFromRef();
      if (!item) return;
      void dispatch({
        type: "set_note",
        key: item.key,
        note,
        basedOnHash: item.currentHash,
      });
    },
    [activeFromRef, dispatch],
  );

  const [autoAdvance, setAutoAdvance] = React.useState(true);

  // The row after the one in hand is found before the decision lands: once
  // decided, the row may leave the Pending filter and take its place with it.
  const decide = React.useCallback(
    (type: "approve_current" | "reject") => {
      const item = activeFromRef();
      if (!item || item.missingCandidate) return;
      const visible = visibleFromRef();
      const index = visible.findIndex((entry) => entry.key === item.key);
      const following =
        autoAdvance && index >= 0 ? visible[index + 1] : undefined;
      void dispatch({ type, ...draftInput(item) });
      if (following) void dispatch({ type: "select_key", key: following.key });
    },
    [activeFromRef, autoAdvance, dispatch, draftInput, visibleFromRef],
  );
  const approve = React.useCallback(() => decide("approve_current"), [decide]);
  const reject = React.useCallback(() => decide("reject"), [decide]);

  const handBack = React.useCallback(
    (note: string) => {
      const item = activeFromRef();
      if (!item) return;
      void dispatch({
        type: "hand_back",
        note,
        ...draftInput(item),
      });
    },
    [activeFromRef, dispatch, draftInput],
  );

  const revertDecision = React.useCallback(() => {
    const key = sessionRef.current.edit.activeKey;
    if (!key) return;
    void dispatch({ type: "revert_decision", key });
  }, [dispatch]);

  const discardDraft = React.useCallback(() => {
    const key = sessionRef.current.edit.activeKey;
    if (!key) return;
    void dispatch({ type: "discard_draft", key });
  }, [dispatch]);

  const pruneOrphans = React.useCallback(() => {
    const rows = rowsFor(sessionRef.current.edit);
    void dispatch({
      type: "prune_orphans",
      liveKeys: rows.items.map((item) => item.key),
    });
  }, [dispatch, rowsFor]);

  const keepDecisionForNewData = React.useCallback(() => {
    const item = activeFromRef();
    if (!item || item.missingCandidate) return;
    void dispatch({
      type: "accept_new_data_keep_decision",
      key: item.key,
      basedOnHash: item.currentHash,
    });
  }, [activeFromRef, dispatch]);

  const saveAll = React.useCallback(() => {
    return dispatch({ type: "commit_requested" });
  }, [dispatch]);

  const resolveConflict = React.useCallback(
    (choice: "keep_mine" | "use_theirs") => {
      void dispatch({ type: "resolve_conflict", choice });
    },
    [dispatch],
  );

  const setFilter = React.useCallback((filter: DecisionQueueFilter) => {
    const next = { ...uiRef.current, filter, filterChosen: true };
    uiRef.current = next;
    setUi(next);
  }, []);

  const setSearchQuery = React.useCallback((searchQuery: string) => {
    const next = { ...uiRef.current, searchQuery };
    uiRef.current = next;
    setUi(next);
  }, []);

  const setToolMode = React.useCallback((toolMode: GeoMapToolMode) => {
    const next = { ...uiRef.current, toolMode };
    uiRef.current = next;
    setUi(next);
  }, []);

  const editOverlay = React.useMemo(() => {
    if (!activeItem) return null;
    const built = buildMapEditOverlayForItem(
      activeItem,
      shownUi.toolMode,
      // No radius ring while reviewing: a ring belongs to a spatial search
      // that is actually filtering by distance.
      null,
      INERT_OVERLAY_CALLBACKS,
    );
    return {
      ...built,
      onToolModeChange: setToolMode,
      onMoveOrDropPin: moveOrDropPin,
      onPickCandidate: pickCandidate,
      decidedPins,
      onSelectDecidedPin: selectKey,
    };
  }, [
    activeItem,
    shownUi.toolMode,
    setToolMode,
    moveOrDropPin,
    pickCandidate,
    decidedPins,
    selectKey,
  ]);

  const failure = errorText(itemsSwr.error) ?? errorText(decisionsSwr.error);
  const relatedReflected = React.useMemo(() => {
    if (!relatedIndex || !itemsTable) return [];
    const keyColumn = resolveColumnIdOrNull(itemsTable, config?.keyColumn);
    return reflectedColumnIds(itemsTable.columns, relatedIndex, keyColumn);
  }, [config?.keyColumn, itemsTable, relatedIndex]);
  const retryCandidates = candidatesSwr.mutate;
  const related = React.useMemo<RelatedCandidatesState | null>(() => {
    if (!candidatesArtifactRef) return null;
    let relatedError = candidatesSwr.error
      ? (errorText(candidatesSwr.error) ?? null)
      : null;
    if (!relatedError && candidatesSwr.data !== undefined) {
      if (!relatedConfig) relatedError = t("review.queue.candidateKey");
      else if (!relatedIndex) relatedError = t("review.queue.candidateTable");
      else if (!relatedIndex.columns.keyColumn)
        relatedError = t("review.queue.candidateColumn", {
          column: relatedConfig.keyColumn,
        });
    }
    return {
      loading: candidatesSwr.isLoading,
      error:
        useMode && relatedError
          ? t("review.queue.candidatesUnavailable")
          : relatedError,
      index: relatedError ? null : relatedIndex,
      reflectedColumnIds: relatedReflected,
      retry: () => void retryCandidates(),
    };
  }, [
    candidatesArtifactRef,
    candidatesSwr.data,
    candidatesSwr.error,
    candidatesSwr.isLoading,
    relatedConfig,
    relatedIndex,
    relatedReflected,
    retryCandidates,
    useMode,
  ]);

  const dirtyCount = dirtyDecisionKeys(edit).length;
  return {
    loading,
    error: failure,
    related,
    config,
    columns: columnViews(loadedTable, config, ignored, activeItem),
    items,
    visibleItems,
    activeItem,
    activeIndex,
    counts: model.counts,
    orphanKeys: useMode ? [] : model.orphanKeys,
    dirtyCount,
    saving: edit.saving,
    saveError: dirtyCount ? edit.saveError : null,
    conflict: edit.conflict,
    filter: shownUi.filter,
    setFilter,
    searchQuery: shownUi.searchQuery,
    setSearchQuery,
    toolMode: shownUi.toolMode,
    setToolMode,
    editOverlay,
    decidedPins,
    selectKey,
    selectNext,
    selectPrev,
    pickCandidate,
    pickFoundCandidate,
    pickRelatedCandidate,
    moveOrDropPin,
    editField,
    setNote,
    autoAdvance,
    setAutoAdvance,
    approve,
    reject,
    handBack,
    revertDecision,
    discardDraft,
    pruneOrphans,
    keepDecisionForNewData,
    saveAll,
    resolveConflict,
  };
}

function projectRelatedPins(
  items: readonly DecisionQueueItem[],
  index: RelatedCandidatesIndex,
  table: TablePayload,
  config: DecisionQueueConfig,
): readonly DecisionQueueItem[] {
  const { lon, lat, acceptsPoint } = coordinateColumns(table, config);
  const readOnlyCoordinateIds = [lon, lat].filter((id) => id !== null);
  if (!readOnlyCoordinateIds.length) return items;
  return items.map((item) => {
    const decision = item.decision;
    if (item.hasNewData || decision?.pickedCandidateSource !== "related")
      return item;
    if (acceptsPoint && decision.lon !== null && decision.lat !== null)
      return item;
    const row = pickedRelatedRow(index, item.key, decision);
    if (!row) return item;
    // The candidate supplies the base values, but overrides use item column ids.
    const coordinates =
      lon && lat
        ? {
            [lon]: row[index.columns.lonColumn ?? lon],
            [lat]: row[index.columns.latColumn ?? lat],
          }
        : undefined;
    const longitude = lon
      ? cellNumber(lookupCell(coordinates, decision, lon))
      : null;
    const latitude = lat
      ? cellNumber(lookupCell(coordinates, decision, lat))
      : null;
    const pin =
      longitude !== null && latitude !== null
        ? { lon: longitude, lat: latitude }
        : null;
    return {
      ...item,
      readOnlyCoordinateIds,
      effectivePin: pin,
      effectiveLon: pin?.lon ?? null,
      effectiveLat: pin?.lat ?? null,
    };
  });
}

function resolveColumnIdOrNull(
  table: TablePayload,
  ref: string | null | undefined,
): string | null {
  return ref ? resolveColumnId(table.columns, ref) : null;
}

async function persistEffects(
  effects: readonly SharedEditEffect[],
  host: SessionHost,
  isSessionCurrent: () => boolean,
  followUp: (action: SharedEditAction) => Promise<void>,
): Promise<void> {
  for (const effect of effects) {
    if (!host.projectId || !host.graphId) {
      await followUp({
        type: "commit_failed",
        message: t("review.queue.openSaved"),
      });
      return;
    }
    let response: SubmitReviewDecisionsResponse;
    try {
      response = await submitReviewDecisions(
        host.workspaceId,
        host.projectId,
        host.graphId,
        host.nodeId,
        reviewSubmission(effect),
      );
    } catch (error) {
      if (!isSessionCurrent()) return;
      await followUp({
        type: "commit_failed",
        message: reviewSubmissionError(error),
      });
      if (error instanceof ApiError && error.status === 409) host.refresh();
      return;
    }
    if (!isSessionCurrent()) return;
    await followUp({
      type: "commit_succeeded",
      artifactId: response.decisions_artifact_id,
      saved: decisionsFromResponse(response.decisions),
    });
    if (!host.useMode) host.onSaved?.(response);
  }
}
