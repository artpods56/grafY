"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, X } from "lucide-react";
import useSWR from "swr";

import { stringifyLosslessJson } from "@/lib/lossless-json";
import { type ArtifactSummary, type TablePage } from "@/lib/api";
import { t } from "@/lib/i18n";
import { isComposingKeyEvent } from "@/lib/keyboard";
import {
  artifactContentUrl,
  artifactDownloadUrl,
  getArtifactTableCell,
  getArtifactTablePage,
  getArtifactTableSchema,
  queryArtifactTablePage,
  type TableQueryInput,
} from "@/lib/api/artifacts";
import { useWorkspaceContext } from "@/features/workspaces/WorkspaceLayout";
import { Button, IconButton } from "@/components/ui/button";
import { TextArea, TextInput } from "@/components/ui/field";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";

import { TableFiltersContext } from "./table/pane-filters";
import { TableFilterBar } from "./table/TableFilterBar";
import { useViewSessionPane } from "../presentation/view-session-context";
import type { PaneChromeSlots } from "../presentation/chrome-types";
import { usePaneChrome } from "../presentation/pane-chrome-context";
import { triggerArtifactDownload } from "../artifact-download";

import { PreviewSkeleton } from "../preview-skeleton";
import { SafeMarkdown } from "../safe-markdown";
import {
  interactionScalarFromIntegerEncoding,
  interactionScalarFromTableCell,
  type ArtifactCardInteractionContext,
} from "../artifact-interactions";

import {
  CELL_VIEW_LABEL,
  cellViews,
  prettyCellJson,
  type CellView,
} from "./table/cell-views";
import {
  defaultReviewVisibleColumns,
  moveColumnByStep,
  moveVisibleColumn,
  orderedTableColumns,
  resetColumns,
  showAllColumns,
  toggleColumnVisibility,
  type ColumnOrder,
  type ColumnPlacement,
} from "./table/column-order";
import {
  findReviewMatchColumnId,
  resolveColumnDropSide,
  resolveColumnDropTargetId,
  resolveTableColumnPlacement,
  TABLE_COLUMN_DRAG_MIME,
  type ColumnDropSide,
} from "./table/column-placement";
import { TableColumnPicker } from "./table/column-picker";
import {
  DEFAULT_TABLE_PAGE_SIZE,
  TABLE_CELL_PREVIEW_CHARACTERS,
  tablePageKey,
  tableQuerySignature,
  tableSchemaKey,
} from "./table/first-page";
import { HtmlView } from "./table/html-view";
import { TablePageNavigation } from "./table/page-navigation";
import type { TableEditTarget } from "./inline-table-edit-session";
import type {
  TableReviewOverlay,
  TableReviewRowStatus,
} from "./table/review-types";
import { s } from "./table/styles";

export type { TableEditTarget } from "./inline-table-edit-session";
export type {
  TableReviewOverlay,
  TableReviewRowOverlay,
  TableReviewRowStatus,
} from "./table/review-types";

/**
 * The formats the table download route serves for `table.data@1`: the type's
 * declared CSV export plus JSON for the stored document. CSV comes first
 * because a table is normally wanted in a spreadsheet.
 */
const TABLE_DOWNLOAD_FORMATS = ["csv", "json"] as const;

/** A table artifact never changes, so what is already read is not read again. */
const TABLE_CACHE = { revalidateIfStale: false } as const;

const TABLE_SELECTION_ACTIVITY_DELAY_MS = 200;
const TABLE_EDIT_DOUBLE_CLICK_DELAY_MS = 400;

/**
 * The full value is read in a box the reader resizes: the kit's `<TextArea>`
 * draws it, and these only keep the room it takes in each surface.
 */
const cellValueStyles = stylex.create({
  inspector: {
    minHeight: "100px",
    resize: "vertical",
  },
  canvas: {
    height: "100%",
    minHeight: "0px",
    resize: "none",
  },
  rendered: {
    minHeight: "100px",
    maxHeight: "420px",
    overflow: "auto",
    padding: "8px",
  },
  renderedCanvas: {
    height: "100%",
    minHeight: "0px",
    maxHeight: "none",
  },
  /**
   * The kit's text Button already borrows the cell's type; this only keeps the
   * preview clipped to the cell, which is what made it read as truncated.
   */
  truncatedCellButton: {
    opacity: "var(--cell-micro-text-opacity, 1)",
    width: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    textAlign: "inherit",
  },
});

function tableCellText(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return stringifyLosslessJson(value);
  } catch {
    return "[unavailable value]";
  }
}

/**
 * The complete table, downloadable as any format its export route serves.
 * One trigger keeps the toolbar narrow; the format is chosen in the menu.
 */
function TableDownloadMenu({
  workspaceId,
  artifactId,
  canvas = false,
}: {
  workspaceId: string;
  artifactId: string;
  /** The canvas card's controls carry `nodrag` so a press never drags the card. */
  canvas?: boolean;
}) {
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="xs"
            title="Download the complete table"
            className={canvas ? "nodrag" : undefined}
          />
        }
      >
        Download
        <ChevronDown size={12} aria-hidden="true" />
      </MenuTrigger>
      <MenuContent align="end">
        {TABLE_DOWNLOAD_FORMATS.map((format) => (
          <MenuItem
            key={format}
            onClick={() =>
              triggerArtifactDownload(
                artifactDownloadUrl(workspaceId, artifactId, format),
              )
            }
          >
            Download {format.toUpperCase()}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

interface TableCellSelection {
  rowIndex: number;
  columnId: string;
  columnTitle: string;
}

/** Which sticky edges have rows or columns scrolled beneath them. */
const UNSCROLLED = { top: false, left: false };

function ReviewCellInput({
  label,
  edit,
  errorId,
  dispatch,
  commit,
}: {
  label: string;
  edit: Extract<TableReviewOverlay["cellEdit"], { kind: "editing" }>;
  errorId: string;
  dispatch: TableReviewOverlay["dispatchCell"];
  commit: (delta: -1 | 0 | 1) => void;
}) {
  const Control = /[\r\n]/.test(edit.original) ? TextArea : TextInput;
  return (
    <Control
      size="dense"
      autoFocus
      data-review-cell-input=""
      aria-label={label}
      aria-invalid={edit.error ? true : undefined}
      aria-describedby={edit.error ? errorId : undefined}
      value={edit.text}
      className="nodrag"
      xstyle={s.tableCellInput}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) =>
        dispatch({ type: "draft", text: event.target.value })
      }
      onKeyDown={(event) => {
        event.stopPropagation();
        if (isComposingKeyEvent(event.nativeEvent)) return;
        if (event.key === "Escape") {
          event.preventDefault();
          dispatch({ type: "cancel" });
        } else if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          commit(event.key === "Enter" ? 0 : event.shiftKey ? -1 : 1);
        }
      }}
      onBlur={() => commit(0)}
    />
  );
}

const REVIEW_STATUS_LABEL: Record<TableReviewRowStatus, string> = {
  pending: "Pending",
  proposed: "Proposed",
  handback: "Handed back",
  verified: "Verified",
  rejected: "Rejected",
  auto: "Auto",
};

interface TableArtifactRendererProps {
  artifact: Pick<ArtifactSummary, "artifact_id" | "content_url">;
  mode: string;
  availableHeight?: number;
  interaction?: ArtifactCardInteractionContext;
  presentation?: "inspector" | "canvas";
  onRequestEdit?: (target: TableEditTarget) => void;
  review?: TableReviewOverlay;
  /** Ordered visible columns controlled by the host (e.g. a Stage pane / Saved View). */
  visibleColumns?: readonly string[] | null;
  /** Called whenever visible columns or column order changes (`null` on Reset). */
  onVisibleColumnsChange?: (columns: readonly string[] | null) => void;
}

const IDLE_HEADER_DRAG: {
  readonly draggingId: string | null;
  readonly dropTarget: {
    readonly id: string;
    readonly side: ColumnDropSide;
  } | null;
} = { draggingId: null, dropTarget: null };

function TableArtifactRendererState({
  artifact,
  mode,
  availableHeight,
  interaction,
  presentation = "inspector",
  onRequestEdit,
  review,
  visibleColumns,
  onVisibleColumnsChange,
}: TableArtifactRendererProps) {
  const canvas = presentation === "canvas";
  const { workspace } = useWorkspaceContext();
  const [requestedPage, setRequestedPage] = React.useState({
    filterSignature: "",
    offset: 0,
  });
  const [pageSize, setPageSize] = React.useState(DEFAULT_TABLE_PAGE_SIZE);
  const [localVisibleColumnIds, setLocalVisibleColumnIds] = React.useState<
    readonly string[] | null
  >(null);
  const [localColumnOrder, setLocalColumnOrder] =
    React.useState<ColumnOrder | null>(null);
  const [headerDrag, setHeaderDrag] = React.useState(IDLE_HEADER_DRAG);
  const draggingHeaderIdRef = React.useRef<string | null>(null);
  const [selectedCell, setSelectedCell] =
    React.useState<TableCellSelection | null>(null);
  const [requestedCellView, setRequestedCellView] =
    React.useState<CellView>("text");
  const [selectingRowIndex, setSelectingRowIndex] = React.useState<
    number | null
  >(null);
  const selectionRequestRef = React.useRef<AbortController | null>(null);
  const selectionActivityTimerRef = React.useRef<number | null>(null);
  const previewClickTimer = React.useRef<number | null>(null);
  const activityChangeRef = React.useRef(interaction?.onActivityChange);
  const cellDetailId = React.useId();
  const cellTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  const [scrolled, setScrolled] = React.useState(UNSCROLLED);
  const errorId = React.useId();
  const editingCell =
    review?.cellEdit.kind === "editing" ? review.cellEdit : null;
  // On the canvas the value opens over the rows, so focusing it must not
  // scroll the card's clipped ancestors; in a panel it scrolls into view.
  const focusCellValue = React.useCallback(
    (element: HTMLTextAreaElement | null) =>
      element?.focus({ preventScroll: canvas }),
    [canvas],
  );
  const {
    data: tableSchema,
    error: tableSchemaError,
    mutate: retryTableSchema,
  } = useSWR(
    tableSchemaKey(workspace.id, artifact.artifact_id),
    ([, workspaceId, artifactId]) =>
      getArtifactTableSchema(workspaceId, artifactId),
    TABLE_CACHE,
  );
  const isReview = review !== undefined;
  const reviewColumnContext = review?.columnContext;
  const controlledColumns = onVisibleColumnsChange !== undefined;
  const activeSavedVisible = controlledColumns
    ? (visibleColumns ?? null)
    : localVisibleColumnIds;
  const defaultPlacement = React.useMemo<ColumnPlacement>(() => {
    if (!tableSchema) return { order: [], visibleIds: [] };
    if (isReview) {
      return defaultReviewVisibleColumns(
        tableSchema.columns,
        reviewColumnContext,
      );
    }
    return resetColumns(tableSchema.columns);
  }, [isReview, reviewColumnContext, tableSchema]);
  const columnPlacement = React.useMemo<ColumnPlacement>(() => {
    if (!tableSchema) return { order: [], visibleIds: [] };
    return resolveTableColumnPlacement(
      tableSchema.columns,
      defaultPlacement,
      localColumnOrder,
      activeSavedVisible,
    );
  }, [activeSavedVisible, defaultPlacement, localColumnOrder, tableSchema]);
  const columnOrder = columnPlacement.order;
  const selectedColumnIds = columnPlacement.visibleIds;

  const commitVisibleColumns = React.useCallback(
    (next: readonly string[] | null) => {
      setSelectedCell(null);
      if (onVisibleColumnsChange) {
        onVisibleColumnsChange(next);
      } else {
        setLocalVisibleColumnIds(next);
      }
    },
    [onVisibleColumnsChange],
  );
  const handleToggleColumn = React.useCallback(
    (columnId: string) => {
      if (!tableSchema) return;
      const next = toggleColumnVisibility(
        tableSchema.columns,
        columnOrder,
        selectedColumnIds,
        columnId,
      );
      setLocalColumnOrder(next.order);
      commitVisibleColumns(next.visibleIds);
    },
    [columnOrder, commitVisibleColumns, selectedColumnIds, tableSchema],
  );
  const handleMoveColumn = React.useCallback(
    (fromId: string, toId: string) => {
      if (!tableSchema) return;
      const next = moveVisibleColumn(
        columnOrder,
        selectedColumnIds,
        fromId,
        toId,
      );
      setLocalColumnOrder(next.order);
      const visibleChanged =
        next.visibleIds.length !== selectedColumnIds.length ||
        next.visibleIds.some((id, index) => id !== selectedColumnIds[index]);
      if (visibleChanged) {
        commitVisibleColumns(next.visibleIds);
      }
    },
    [columnOrder, commitVisibleColumns, selectedColumnIds, tableSchema],
  );
  const handleMoveColumnByStep = React.useCallback(
    (columnId: string, delta: -1 | 1) => {
      if (!tableSchema) return;
      const nextOrder = moveColumnByStep(columnOrder, columnId, delta);
      if (nextOrder === columnOrder) return;
      const visibleSet = new Set(selectedColumnIds);
      const nextVisible = nextOrder.filter((id) => visibleSet.has(id));
      setLocalColumnOrder(nextOrder);
      const visibleChanged =
        nextVisible.length !== selectedColumnIds.length ||
        nextVisible.some((id, index) => id !== selectedColumnIds[index]);
      if (visibleChanged) {
        commitVisibleColumns(nextVisible);
      }
    },
    [columnOrder, commitVisibleColumns, selectedColumnIds, tableSchema],
  );
  const handleShowAllColumns = React.useCallback(() => {
    if (!tableSchema) return;
    const next = showAllColumns(tableSchema.columns, columnOrder);
    setLocalColumnOrder(next.order);
    commitVisibleColumns(next.visibleIds);
  }, [columnOrder, commitVisibleColumns, tableSchema]);
  const handleResetColumns = React.useCallback(() => {
    setLocalColumnOrder(null);
    commitVisibleColumns(null);
  }, [commitVisibleColumns]);

  const reviewMatchColumnId = React.useMemo(
    () =>
      isReview && tableSchema
        ? findReviewMatchColumnId(
            tableSchema.columns,
            reviewColumnContext?.autoStatusColumn,
          )
        : null,
    [isReview, reviewColumnContext?.autoStatusColumn, tableSchema],
  );
  const columnDisplayTitle = React.useCallback(
    (column: { readonly id: string; readonly title?: string | null }) =>
      reviewMatchColumnId && column.id === reviewMatchColumnId
        ? "Match"
        : column.title || column.id,
    [reviewMatchColumnId],
  );
  const session = useViewSessionPane();
  const sessionSelection = session?.selection;
  // The session pane arrives from context with a fresh object identity on
  // every shell render; memoize what this table reads so the page query and
  // the follow signatures stay stable between revisions.
  const sessionRows = React.useMemo(() => {
    const selection = sessionSelection;
    if (!selection) return [];
    if (
      selection.artifact_id &&
      selection.artifact_id !== artifact.artifact_id
    ) {
      return [];
    }
    return selection.items.flatMap((item) =>
      item.kind === "row" && item.index != null ? [item.index] : [],
    );
  }, [artifact.artifact_id, sessionSelection]);
  const sessionTarget = sessionRows[0] ?? null;
  const sessionFilters = React.useMemo(
    () => session?.filters ?? [],
    [session?.filters],
  );
  // Review has already evaluated both sets against edited cells. Applying
  // either to the stored values again would drop newly matching rows.
  const paneFilters = React.useContext(TableFiltersContext);
  const active = paneFilters?.active;
  const conditions: Pick<TableQueryInput, "value_filters" | "session_filters"> =
    {};
  if (!review) {
    if (active?.length) {
      conditions.value_filters = active;
      if (sessionFilters.length) conditions.session_filters = sessionFilters;
    } else if (sessionFilters.length) {
      conditions.value_filters = sessionFilters;
    }
  }
  const selectionKey =
    sessionTarget === null
      ? ""
      : JSON.stringify([session?.session_id, sessionRows]);
  const [releasedSelection, releaseSelection] = React.useState("");
  const filterGroups =
    interaction?.incoming.flatMap((binding) =>
      binding.effects.includes("filter") && binding.rows.length
        ? [{ rows: binding.rows.map((values) => ({ values })) }]
        : [],
    ) ?? [];
  const highlightGroups =
    interaction?.incoming.flatMap((binding) =>
      binding.effects.includes("highlight") && binding.rows.length
        ? [{ rows: binding.rows.map((values) => ({ values })) }]
        : [],
    ) ?? [];
  // Another Stage pane's selection, resolved by record lineage onto this
  // table's rows. Filter asks the server for those rows only; Follow and
  // Pinned mark them on the page already shown, so no extra query is made.
  const lineage = interaction?.lineageIncoming ?? null;
  const resolvedLineage =
    lineage?.status === "resolved" || lineage?.status === "no_match"
      ? lineage
      : null;
  const lineageFilterRows =
    resolvedLineage?.syncMode === "filter" ? resolvedLineage.rowIndices : null;
  const reviewFilterRows = review?.visibleRowIndices ?? null;
  const effectiveFilterRowIndices = React.useMemo(() => {
    if (lineageFilterRows && reviewFilterRows) {
      const allowed = new Set(lineageFilterRows);
      return reviewFilterRows.filter((index) => allowed.has(index));
    }
    return reviewFilterRows ?? lineageFilterRows;
  }, [lineageFilterRows, reviewFilterRows]);
  const emptyFilteredResult =
    effectiveFilterRowIndices !== null &&
    effectiveFilterRowIndices.length === 0;
  const lineageMarkedRows =
    resolvedLineage && resolvedLineage.syncMode !== "filter"
      ? resolvedLineage.rowIndices
      : null;
  const followFirstIndex =
    resolvedLineage?.syncMode === "follow"
      ? (resolvedLineage.rowIndices[0] ?? null)
      : null;
  const followSignature =
    followFirstIndex === null || !resolvedLineage
      ? ""
      : `${resolvedLineage.sourcePaneId}\u0000${resolvedLineage.rowIndices.join(",")}`;
  const effectiveFilterSignature = effectiveFilterRowIndices
    ? effectiveFilterRowIndices.join(",")
    : null;
  const filterSignature = JSON.stringify([
    filterGroups,
    effectiveFilterSignature,
    conditions,
    selectionKey,
  ]);
  const manualPage = requestedPage.filterSignature === filterSignature;
  const locateRow = sessionTarget !== null && !manualPage;
  const hasPredicates =
    Boolean(conditions.value_filters) || filterGroups.length > 0;
  const requestOffset = manualPage ? requestedPage.offset : 0;
  // The queue knows every matching index. Send only this page so large
  // queues stay inside the query route's index limit.
  const queuePage =
    review && effectiveFilterRowIndices && !hasPredicates
      ? effectiveFilterRowIndices.slice(requestOffset, requestOffset + pageSize)
      : null;
  const interactionQuery: TableQueryInput | null =
    !emptyFilteredResult &&
    (hasPredicates || highlightGroups.length || effectiveFilterRowIndices)
      ? {
          ...conditions,
          ...(locateRow && hasPredicates
            ? { focus_row_index: sessionTarget }
            : {}),
          filter_groups: filterGroups,
          highlight_groups: highlightGroups,
          ...(effectiveFilterRowIndices
            ? {
                filter_row_indices: queuePage ?? [...effectiveFilterRowIndices],
                ...(lineageFilterRows
                  ? { highlight_row_indices: [...lineageFilterRows] }
                  : {}),
              }
            : {}),
          offset: queuePage ? 0 : requestOffset,
          limit: pageSize,
          ...(selectedColumnIds.length
            ? { column_ids: [...selectedColumnIds] }
            : {}),
          max_cell_characters: TABLE_CELL_PREVIEW_CHARACTERS,
        }
      : null;
  const interactionQuerySignature = tableQuerySignature({
    ...conditions,
    ...(interactionQuery?.focus_row_index !== undefined
      ? { focus_row_index: interactionQuery.focus_row_index }
      : {}),
    filter_groups: filterGroups,
    highlight_groups: highlightGroups,
    ...(effectiveFilterSignature !== null
      ? { filter_row_indices: effectiveFilterSignature }
      : {}),
  });
  const pageKey = tablePageKey({
    workspaceId: workspace.id,
    artifactId: artifact.artifact_id,
    offset: requestOffset,
    pageSize,
    columnIds: selectedColumnIds,
    queried: interactionQuery !== null,
    signature: interactionQuerySignature,
  });
  const {
    data: fetchedPage,
    error: pageError,
    isValidating: pageLoading,
    mutate: retryPage,
  } = useSWR(
    tableSchema && !emptyFilteredResult ? pageKey : null,
    async ([, workspaceId, artifactId, pageOffset]) => {
      if (interactionQuery) {
        const result = await queryArtifactTablePage(
          workspaceId,
          artifactId,
          interactionQuery,
        );
        if (queuePage && effectiveFilterRowIndices) {
          return {
            ...result,
            offset: pageOffset,
            total_rows: effectiveFilterRowIndices.length,
          };
        }
        return result;
      }
      return getArtifactTablePage(
        workspaceId,
        artifactId,
        pageOffset,
        pageSize,
        selectedColumnIds,
        TABLE_CELL_PREVIEW_CHARACTERS,
      );
    },
    { ...TABLE_CACHE, keepPreviousData: !session && !active?.length },
  );
  const offset =
    interactionQuery?.focus_row_index != null
      ? (fetchedPage?.offset ?? 0)
      : requestOffset;
  const page: TablePage | undefined = React.useMemo(() => {
    if (emptyFilteredResult && tableSchema) {
      const shownColumns = orderedTableColumns(
        tableSchema.columns,
        selectedColumnIds,
      );
      return {
        columns: shownColumns,
        rows: [],
        row_indices: [],
        highlighted_row_indices: [],
        offset: 0,
        limit: pageSize,
        column_offset: 0,
        column_limit: shownColumns.length,
        total_rows: 0,
        total_columns: tableSchema.columns.length,
      };
    }
    if (!fetchedPage) return undefined;
    if (!selectedColumnIds.length) return fetchedPage;
    // Project already-fetched columns into the current selected order right away
    // so dragging a column reorders the table with zero flicker while SWR
    // revalidates with `keepPreviousData`.
    const projected = orderedTableColumns(
      fetchedPage.columns,
      selectedColumnIds,
    );
    if (projected.length === 0) return fetchedPage;
    const sameOrder =
      projected.length === fetchedPage.columns.length &&
      projected.every(
        (column, index) => column.id === fetchedPage.columns[index]?.id,
      );
    return sameOrder ? fetchedPage : { ...fetchedPage, columns: projected };
  }, [
    emptyFilteredResult,
    fetchedPage,
    pageSize,
    selectedColumnIds,
    tableSchema,
  ]);
  const cellKey = selectedCell
    ? ([
        "table-artifact-cell",
        workspace.id,
        artifact.artifact_id,
        selectedCell.rowIndex,
        selectedCell.columnId,
      ] as const)
    : null;
  const {
    data: fullCell,
    error: fullCellError,
    isLoading: fullCellLoading,
  } = useSWR(cellKey, ([, workspaceId, artifactId, rowIndex, columnId]) =>
    getArtifactTableCell(workspaceId, artifactId, rowIndex, columnId),
  );

  React.useEffect(() => {
    if (!interaction || !tableSchema) return;
    interaction.onFieldsChange(
      tableSchema.columns.map((column) => ({
        id: column.id,
        title: column.title || column.id,
        valueType: column.value_type,
      })),
    );
  }, [interaction, tableSchema]);

  React.useEffect(() => {
    activityChangeRef.current = interaction?.onActivityChange;
  }, [interaction?.onActivityChange]);

  // A new page or filter starts at its first row, not where the last one was
  // left.
  const shownOffset = page?.offset;
  React.useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (viewport) viewport.scrollTop = 0;
  }, [shownOffset, pageSize, filterSignature]);

  const [focusedColumn, setFocusedColumn] = React.useState<string | null>(null);
  const reviewColumns =
    page?.columns.filter((column) =>
      review?.editableColumnIds.has(column.id),
    ) ?? [];
  const editOrigin = React.useRef<HTMLTableCellElement | null>(null);
  React.useLayoutEffect(() => {
    if (editingCell || !editOrigin.current) return;
    // Restore keyboard focus after the input unmounts, unless the user
    // already moved to another control.
    if (document.activeElement === document.body) editOrigin.current.focus();
    editOrigin.current = null;
  }, [editingCell]);

  // Following another pane or active review item: jump to its page once while
  // rendering and scroll it into view once it lands on the page.
  const reviewActiveRowIndex = review?.activeRowIndex ?? null;
  const reviewFocusSignature =
    reviewActiveRowIndex === null
      ? ""
      : `review\u0000${reviewActiveRowIndex}\u0000${filterSignature}`;
  const focusTargetIndex =
    sessionTarget ?? reviewActiveRowIndex ?? followFirstIndex;
  const focusSignature =
    sessionTarget !== null
      ? filterSignature
      : reviewActiveRowIndex !== null
        ? reviewFocusSignature
        : followSignature;
  const manualFilterActive = hasPredicates;
  const [focusedFollowSignature, setFocusedFollowSignature] =
    React.useState("");
  if (focusedFollowSignature !== focusSignature) {
    setFocusedFollowSignature(focusSignature);
    if (focusTargetIndex !== null && !manualFilterActive) {
      const targetPosition = effectiveFilterRowIndices
        ? effectiveFilterRowIndices.indexOf(focusTargetIndex)
        : focusTargetIndex;
      if (
        targetPosition >= 0 &&
        (targetPosition < offset || targetPosition >= offset + pageSize)
      ) {
        setSelectedCell(null);
        setRequestedPage({
          filterSignature,
          offset: Math.floor(targetPosition / pageSize) * pageSize,
        });
      }
    }
  }
  const scrolledFollowRef = React.useRef("");
  React.useEffect(() => {
    if (!focusSignature || focusTargetIndex === null) {
      scrolledFollowRef.current = "";
      return;
    }
    if (scrolledFollowRef.current === focusSignature || !page) return;
    const onPage = page.rows.some(
      (_, pageRowIndex) =>
        (page.row_indices?.[pageRowIndex] ?? page.offset + pageRowIndex) ===
        focusTargetIndex,
    );
    if (!onPage) return;
    scrolledFollowRef.current = focusSignature;
    const row = viewportRef.current?.querySelector(
      `tr[data-row-index="${focusTargetIndex}"]`,
    );
    if (row && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "nearest" });
    }
  }, [focusSignature, focusTargetIndex, page]);

  React.useEffect(
    () => () => {
      const request = selectionRequestRef.current;
      selectionRequestRef.current = null;
      request?.abort();
      if (previewClickTimer.current !== null) {
        window.clearTimeout(previewClickTimer.current);
      }
      if (selectionActivityTimerRef.current !== null) {
        window.clearTimeout(selectionActivityTimerRef.current);
        selectionActivityTimerRef.current = null;
      }
      activityChangeRef.current?.(null);
    },
    [],
  );

  const closeCellDetail = React.useCallback(() => {
    const trigger = cellTriggerRef.current;
    setSelectedCell(null);
    window.requestAnimationFrame(() =>
      trigger?.focus({ preventScroll: canvas }),
    );
  }, [canvas]);
  const changeOffset = React.useCallback(
    (nextOffset: number) => {
      setSelectedCell(null);
      setRequestedPage({ filterSignature, offset: nextOffset });
    },
    [filterSignature],
  );
  const changePageSize = React.useCallback(
    (nextPageSize: number) => {
      setSelectedCell(null);
      setRequestedPage({ filterSignature, offset: 0 });
      setPageSize(nextPageSize);
    },
    [filterSignature],
  );
  const paneSlots = React.useMemo((): PaneChromeSlots | null => {
    if (!page) return null;
    const pageEnd = page.offset + page.rows.length;
    const waiting = offset !== page.offset;
    const views = fullCell ? cellViews(fullCell.value) : [];
    const view = views.includes(requestedCellView) ? requestedCellView : "text";
    const cellText = fullCell ? tableCellText(fullCell.value) : "";
    const downloadUrl = artifactContentUrl(workspace.id, artifact.content_url);
    // A table that fits one page gets no footer: its rows are all in view, and
    // the review bar or the empty state already says how many there are. A
    // page size the person changed keeps the bar, so they can change it back.
    const paginated =
      page.total_rows > pageSize ||
      offset > 0 ||
      pageSize !== DEFAULT_TABLE_PAGE_SIZE;
    return {
      subHeader: review?.subHeader,
      subHeaderFoldWidth: review?.subHeaderFoldWidth,
      menuItems: review?.menuItems,
      headerTools: (
        <>
          {review?.extraHeaderTools}
          {tableSchema?.columns.length ? (
            <TableColumnPicker
              columns={tableSchema.columns}
              columnOrder={columnOrder}
              visibleColumnIds={selectedColumnIds}
              displayTitleFor={
                reviewMatchColumnId ? columnDisplayTitle : undefined
              }
              onToggleColumn={handleToggleColumn}
              onMoveColumn={handleMoveColumn}
              onMoveColumnByStep={handleMoveColumnByStep}
              onShowAll={handleShowAllColumns}
              onReset={handleResetColumns}
            />
          ) : null}
          {downloadUrl ? (
            <TableDownloadMenu
              workspaceId={workspace.id}
              artifactId={artifact.artifact_id}
            />
          ) : null}
        </>
      ),
      inspector:
        mode !== "raw" && selectedCell
          ? {
              title: `Row ${selectedCell.rowIndex + 1} · ${selectedCell.columnTitle}`,
              onClose: closeCellDetail,
              headerAction:
                views.length > 1 ? (
                  <SegmentedControl
                    aria-label="Read this cell as"
                    size="sm"
                    value={view}
                    options={views.map((option) => ({
                      value: option,
                      label: CELL_VIEW_LABEL[option],
                    }))}
                    onValueChange={setRequestedCellView}
                  />
                ) : undefined,
              body: (
                <>
                  {fullCell ? (
                    <span>
                      {cellText.length.toLocaleString()}{" "}
                      {cellText.length === 1 ? "character" : "characters"}
                    </span>
                  ) : null}
                  {fullCellLoading ? (
                    <Notice tone="neutral">Loading full cell…</Notice>
                  ) : fullCellError ? (
                    <Notice tone="danger">
                      Could not load the full cell value.
                    </Notice>
                  ) : fullCell && view === "markdown" ? (
                    <div aria-label="Full cell value, rendered" tabIndex={0}>
                      <SafeMarkdown>{cellText}</SafeMarkdown>
                    </div>
                  ) : fullCell && view === "html" ? (
                    <div aria-label="Full cell value, rendered" tabIndex={0}>
                      <HtmlView html={cellText} height="100%" />
                    </div>
                  ) : fullCell ? (
                    <TextArea
                      readOnly
                      mono
                      aria-label="Full cell value"
                      value={
                        view === "json"
                          ? (prettyCellJson(fullCell.value) ?? cellText)
                          : cellText
                      }
                      xstyle={cellValueStyles.inspector}
                    />
                  ) : null}
                </>
              ),
            }
          : null,
      viewportBar: paginated
        ? {
            pagination: {
              label:
                page.total_rows === 0
                  ? "No rows"
                  : `${page.offset + 1}–${pageEnd} of ${page.total_rows}`,
              canPrev: offset !== 0,
              canNext: !waiting && pageEnd < page.total_rows,
              onPrev: () => changeOffset(Math.max(0, offset - pageSize)),
              onNext: () => changeOffset(pageEnd),
              extra: (
                <Select
                  aria-label="Rows per page"
                  size="dense"
                  block={false}
                  value={String(pageSize)}
                  options={[
                    { value: "25", label: "25 / page" },
                    { value: "50", label: "50 / page" },
                    { value: "100", label: "100 / page" },
                  ]}
                  onValueChange={(next) => changePageSize(Number(next))}
                />
              ),
            },
          }
        : null,
    };
  }, [
    artifact.artifact_id,
    artifact.content_url,
    changeOffset,
    changePageSize,
    closeCellDetail,
    columnDisplayTitle,
    columnOrder,
    fullCell,
    fullCellError,
    fullCellLoading,
    handleMoveColumn,
    handleMoveColumnByStep,
    handleResetColumns,
    handleShowAllColumns,
    handleToggleColumn,
    mode,
    offset,
    page,
    pageSize,
    requestedCellView,
    review?.extraHeaderTools,
    review?.menuItems,
    review?.subHeader,
    review?.subHeaderFoldWidth,
    reviewMatchColumnId,
    selectedCell,
    selectedColumnIds,
    tableSchema,
    workspace.id,
  ]);
  const inPane = usePaneChrome(paneSlots);

  const filterBar =
    tableSchema && !canvas ? (
      <TableFilterBar
        columns={tableSchema.columns}
        observed={sessionFilters}
        linked={lineageFilterRows !== null}
      />
    ) : null;
  if (!page) {
    const loadFailed = Boolean(tableSchemaError || pageError);
    if (canvas && !loadFailed) {
      return (
        <PreviewSkeleton kind="table" loading status="Loading table page…" />
      );
    }
    return (
      <div
        {...stylex.props(
          s.tablePreview,
          canvas || inPane ? s.tableCanvasLoading : null,
        )}
      >
        {filterBar}
        <Notice
          tone={loadFailed ? "danger" : "neutral"}
          action={
            loadFailed ? (
              <Button
                size="xs"
                variant="secondary"
                className="nodrag"
                onClick={() =>
                  void (tableSchemaError ? retryTableSchema() : retryPage())
                }
              >
                Retry
              </Button>
            ) : null
          }
        >
          {tableSchemaError
            ? "Could not load the table columns."
            : pageError
              ? "Could not load this table page."
              : "Loading table page…"}
        </Notice>
      </div>
    );
  }

  const viewportHeight = availableHeight
    ? Math.max(120, availableHeight - 92)
    : undefined;
  const contentUrl = artifactContentUrl(workspace.id, artifact.content_url);
  const fullCellText = fullCell ? tableCellText(fullCell.value) : "";
  const availableCellViews = fullCell ? cellViews(fullCell.value) : [];
  const cellView = availableCellViews.includes(requestedCellView)
    ? requestedCellView
    : "text";
  const selectedSourceIndices = new Set(
    interaction?.selection.items.flatMap((item) =>
      item.sourceIndex === undefined ? [] : [item.sourceIndex],
    ) ?? [],
  );
  // A row another pane's selection resolves to is the same record as the one
  // selected there, so it takes the selected look, not the plain highlight.
  const linkedSourceIndices = new Set(lineageMarkedRows ?? []);
  const highlightedSourceIndices = new Set(page.highlighted_row_indices ?? []);
  const cancelPreviewClick = () => {
    if (previewClickTimer.current === null) return;
    window.clearTimeout(previewClickTimer.current);
    previewClickTimer.current = null;
  };
  const previewClick = (event: React.MouseEvent, run: () => void) => {
    if ((!onRequestEdit && !review?.canEdit) || event.detail === 0) {
      run();
      return;
    }
    if (event.detail > 1) {
      cancelPreviewClick();
      return;
    }
    // Opening the full value on the first click would cover the cell and
    // take away the target of the second click.
    cancelPreviewClick();
    previewClickTimer.current = window.setTimeout(() => {
      previewClickTimer.current = null;
      run();
    }, TABLE_EDIT_DOUBLE_CLICK_DELAY_MS);
  };
  const editOnDoubleClick = (target: TableEditTarget) =>
    onRequestEdit
      ? (event: React.MouseEvent) => {
          event.stopPropagation();
          cancelPreviewClick();
          onRequestEdit(target);
        }
      : undefined;
  const selectRow = async (
    rowIndex: number,
    visibleRow: TablePage["rows"][number],
  ) => {
    if (!interaction) return;
    if (selectedSourceIndices.has(rowIndex)) {
      const previousRequest = selectionRequestRef.current;
      selectionRequestRef.current = null;
      previousRequest?.abort();
      if (selectionActivityTimerRef.current !== null) {
        window.clearTimeout(selectionActivityTimerRef.current);
        selectionActivityTimerRef.current = null;
      }
      setSelectingRowIndex(null);
      interaction.onActivityChange(null);
      interaction.onSelectionChange({
        kind: "key-selection",
        items: [],
      });
      interaction.onLineageSelectionChange?.(null);
      return;
    }
    // Record lineage addresses the row by its index alone, so the other Stage
    // panes hear about it before any cell is read.
    interaction.onLineageSelectionChange?.({
      artifactId: artifact.artifact_id,
      items: [{ kind: "row", index: rowIndex }],
    });
    if (
      interaction.onLineageSelectionChange &&
      interaction.outgoingFields.length === 0
    ) {
      // No manual link reads values from this table: keep the row selected
      // without reading every column of it.
      selectionRequestRef.current?.abort();
      selectionRequestRef.current = null;
      interaction.onActivityChange(null);
      interaction.onSelectionChange({
        kind: "key-selection",
        items: [{ values: {}, sourceIndex: rowIndex }],
      });
      return;
    }
    const requestedFields = interaction.outgoingFields.length
      ? interaction.outgoingFields
      : page.columns.map((column) => column.id);
    if (!requestedFields.length) {
      interaction.onActivityChange({
        state: "warning",
        title: "Row cannot be linked",
        message: "This table has no fields available for selection.",
      });
      return;
    }
    selectionRequestRef.current?.abort();
    if (selectionActivityTimerRef.current !== null) {
      window.clearTimeout(selectionActivityTimerRef.current);
      selectionActivityTimerRef.current = null;
    }
    interaction.onActivityChange(null);
    const request = new AbortController();
    selectionRequestRef.current = request;
    setSelectingRowIndex(rowIndex);
    selectionActivityTimerRef.current = window.setTimeout(() => {
      if (selectionRequestRef.current !== request) return;
      selectionActivityTimerRef.current = null;
      interaction.onActivityChange({
        state: "working",
        title: "Reading selected row",
        message: `Loading mapped values from row ${rowIndex + 1}.`,
      });
    }, TABLE_SELECTION_ACTIVITY_DELAY_MS);
    let selectionFailed = false;
    try {
      const cells = await Promise.all(
        requestedFields.map((fieldName) =>
          getArtifactTableCell(
            workspace.id,
            artifact.artifact_id,
            rowIndex,
            fieldName,
            request.signal,
          ),
        ),
      );
      if (selectionRequestRef.current !== request) return;
      const values = Object.fromEntries(
        cells.flatMap((cell) => {
          const value = interactionScalarFromTableCell(cell);
          return value === undefined ? [] : [[cell.column_id, value]];
        }),
      );
      for (const column of page.columns) {
        const cell = visibleRow[column.id];
        if (
          !(column.id in values) &&
          cell &&
          !cell.truncated &&
          (cell.display === null ||
            typeof cell.display === "string" ||
            typeof cell.display === "number" ||
            typeof cell.display === "boolean")
        ) {
          values[column.id] =
            column.value_type === "integer"
              ? interactionScalarFromIntegerEncoding(cell.display)
              : cell.display;
        }
      }
      interaction.onSelectionChange({
        kind: "key-selection",
        items: [{ values, sourceIndex: rowIndex }],
      });
    } catch (error) {
      if (request.signal.aborted || selectionRequestRef.current !== request) {
        return;
      }
      selectionFailed = true;
      const message =
        error instanceof Error
          ? error.message
          : "Could not read the selected row.";
      interaction.onActivityChange({
        state: "error",
        title: "Could not read selected row",
        message,
        retry: () => void selectRow(rowIndex, visibleRow),
      });
    } finally {
      if (selectionRequestRef.current === request) {
        if (selectionActivityTimerRef.current !== null) {
          window.clearTimeout(selectionActivityTimerRef.current);
          selectionActivityTimerRef.current = null;
        }
        selectionRequestRef.current = null;
        setSelectingRowIndex(null);
        if (!selectionFailed) interaction.onActivityChange(null);
      }
    }
  };
  const cellDetail =
    mode !== "raw" && selectedCell ? (
      <div
        id={cellDetailId}
        role="region"
        aria-label="Full table cell value"
        {...stylex.props(
          s.tableCellDetail,
          canvas ? s.tableCanvasCellDetail : null,
        )}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          closeCellDetail();
        }}
      >
        <div {...stylex.props(s.tableCellDetailHeader)}>
          <span {...stylex.props(s.tableCellDetailTitle)}>
            <span>Row {selectedCell.rowIndex + 1}</span>
            <span aria-hidden="true" {...stylex.props(s.tableSummaryDivider)}>
              ·
            </span>
            <span {...stylex.props(s.tableCellDetailName)}>
              {selectedCell.columnTitle}
            </span>
            {fullCell ? (
              <span {...stylex.props(s.tableCellDetailLength)}>
                {fullCellText.length.toLocaleString()}{" "}
                {fullCellText.length === 1 ? "character" : "characters"}
              </span>
            ) : null}
          </span>
          {availableCellViews.length > 1 ? (
            <SegmentedControl
              aria-label="Read this cell as"
              size="sm"
              className="nodrag nowheel"
              value={cellView}
              options={availableCellViews.map((view) => ({
                value: view,
                label: CELL_VIEW_LABEL[view],
              }))}
              onValueChange={setRequestedCellView}
            />
          ) : null}
          <IconButton
            label="Close full cell value"
            title="Close (Esc)"
            variant="soft"
            className="nodrag"
            onClick={closeCellDetail}
          >
            <X size={13} />
          </IconButton>
        </div>
        {fullCellLoading ? (
          <Notice tone="neutral">Loading full cell…</Notice>
        ) : fullCellError ? (
          <Notice tone="danger">Could not load the full cell value.</Notice>
        ) : fullCell && cellView === "markdown" ? (
          <div
            aria-label="Full cell value, rendered"
            tabIndex={0}
            className="nodrag nowheel"
            {...stylex.props(
              cellValueStyles.rendered,
              canvas ? cellValueStyles.renderedCanvas : null,
            )}
          >
            <SafeMarkdown>{fullCellText}</SafeMarkdown>
          </div>
        ) : fullCell && cellView === "html" ? (
          <div
            aria-label="Full cell value, rendered"
            tabIndex={0}
            className="nodrag nowheel"
            {...stylex.props(
              cellValueStyles.rendered,
              canvas ? cellValueStyles.renderedCanvas : null,
            )}
          >
            <HtmlView html={fullCellText} height={canvas ? "100%" : 320} />
          </div>
        ) : fullCell ? (
          <TextArea
            ref={focusCellValue}
            readOnly
            mono
            aria-label="Full cell value"
            value={
              cellView === "json"
                ? (prettyCellJson(fullCell.value) ?? fullCellText)
                : fullCellText
            }
            className="nodrag nowheel"
            xstyle={canvas ? cellValueStyles.canvas : cellValueStyles.inspector}
          />
        ) : null}
      </div>
    ) : null;
  // The cell detail covers the rows on the canvas, so they leave the tab order.
  const rowsCovered = canvas && cellDetail !== null;
  return (
    <div
      data-review-table={review ? "true" : undefined}
      aria-busy={pageLoading || selectingRowIndex !== null}
      {...stylex.props(s.tablePreview, canvas || inPane ? s.tableCanvas : null)}
    >
      {filterBar}
      {review?.banners ? (
        <div {...stylex.props(s.tableReviewBanners)}>{review.banners}</div>
      ) : null}
      {editingCell?.error ? (
        <Notice
          id={errorId}
          tone="danger"
          variant="banner"
          action={
            <Button
              size="xs"
              variant="secondary"
              onClick={() => review?.dispatchCell({ type: "cancel" })}
            >
              Discard edit
            </Button>
          }
        >
          {editingCell.error}
        </Notice>
      ) : null}
      {review?.cellEdit.kind === "failed" ? (
        <Notice
          tone="danger"
          variant="banner"
          onDismiss={() => review.dispatchCell({ type: "cancel" })}
        >
          Could not load the full cell. Double-click to retry.
        </Notice>
      ) : null}
      {pageError ? (
        <Notice
          tone="danger"
          action={
            <Button
              size="xs"
              variant="secondary"
              className="nodrag"
              onClick={() => void retryPage()}
            >
              Retry
            </Button>
          }
        >
          Could not load the requested table page. The previous page is still
          available.
        </Notice>
      ) : null}
      {inPane ? null : (
        <div
          {...stylex.props(
            s.tableSummary,
            canvas ? s.tableCanvasToolbar : null,
          )}
        >
          <span {...stylex.props(s.tableSummaryMeta)}>
            <span {...stylex.props(s.tableSummaryStrong)}>
              {page.total_rows}
            </span>
            <span>{page.total_rows === 1 ? "row" : "rows"}</span>
            <span aria-hidden="true" {...stylex.props(s.tableSummaryDivider)}>
              ·
            </span>
            <span>
              {page.total_columns}{" "}
              {page.total_columns === 1 ? "column" : "columns"}
            </span>
          </span>
          <span {...stylex.props(s.tableToolbarActions)}>
            {contentUrl ? (
              <TableDownloadMenu
                workspaceId={workspace.id}
                artifactId={artifact.artifact_id}
                canvas={canvas}
              />
            ) : null}
            {tableSchema?.columns.length ? (
              <TableColumnPicker
                columns={tableSchema.columns}
                columnOrder={columnOrder}
                visibleColumnIds={selectedColumnIds}
                displayTitleFor={
                  reviewMatchColumnId ? columnDisplayTitle : undefined
                }
                onToggleColumn={handleToggleColumn}
                onMoveColumn={handleMoveColumn}
                onMoveColumnByStep={handleMoveColumnByStep}
                onShowAll={handleShowAllColumns}
                onReset={handleResetColumns}
              />
            ) : null}
          </span>
        </div>
      )}
      <div
        {...stylex.props(
          s.tableStage,
          canvas || inPane ? s.tableCanvasStage : null,
        )}
      >
        {mode === "raw" ? (
          <pre {...stylex.props(s.jsonCode)}>
            {JSON.stringify(page, null, 2)}
          </pre>
        ) : (
          <div
            ref={viewportRef}
            role="region"
            aria-label="Table preview"
            data-table-at-origin={
              (canvas &&
                !review &&
                !focusSignature &&
                !scrolled.top &&
                !scrolled.left) ||
              undefined
            }
            tabIndex={0}
            inert={rowsCovered}
            className="nodrag nowheel"
            {...stylex.props(
              s.tableViewport,
              canvas || inPane ? s.tableCanvasViewport : null,
            )}
            style={{
              maxHeight: canvas || inPane ? undefined : viewportHeight,
            }}
            onScroll={(event) => {
              const { scrollTop, scrollLeft } = event.currentTarget;
              const top = scrollTop > 0;
              const left = scrollLeft > 0;
              setScrolled((current) =>
                current.top === top && current.left === left
                  ? current
                  : { top, left },
              );
            }}
          >
            <table {...stylex.props(s.dataTable)}>
              <thead
                onDragLeave={(event) => {
                  if (
                    !event.currentTarget.contains(event.relatedTarget as Node)
                  ) {
                    setHeaderDrag((current) =>
                      current.dropTarget === null
                        ? current
                        : { ...current, dropTarget: null },
                    );
                  }
                }}
              >
                <tr>
                  <th
                    scope="col"
                    {...stylex.props(
                      s.tableIndexHeader,
                      scrolled.top && scrolled.left
                        ? s.tableIndexHeaderScrolled
                        : scrolled.top
                          ? s.tableHeaderScrolled
                          : scrolled.left
                            ? s.tableIndexCellScrolled
                            : null,
                    )}
                  >
                    #
                  </th>
                  {review ? (
                    <th
                      scope="col"
                      title="Your review decision for each row"
                      {...stylex.props(
                        s.tableStatusHeader,
                        scrolled.top && scrolled.left
                          ? s.tableIndexHeaderScrolled
                          : scrolled.top
                            ? s.tableHeaderScrolled
                            : scrolled.left
                              ? s.tableIndexCellScrolled
                              : null,
                      )}
                    >
                      <span {...stylex.props(s.tableHeaderTitle)}>
                        Your decision
                      </span>
                    </th>
                  ) : null}
                  {page.columns.map((column, colIndex) => {
                    const pageColumnIds = page.columns.map((col) => col.id);
                    const canDragHeaders = page.columns.length > 1;
                    const rawTitle = column.title || column.id;
                    const displayTitle = columnDisplayTitle(column);
                    const headerTooltip =
                      displayTitle !== rawTitle
                        ? `${displayTitle} — source column: ${rawTitle} (${column.value_type})`
                        : `${displayTitle} (${column.value_type})`;
                    const isDragging = headerDrag.draggingId === column.id;
                    const dropSide =
                      headerDrag.dropTarget?.id === column.id
                        ? headerDrag.dropTarget.side
                        : undefined;
                    const clearHeaderDrag = () => {
                      draggingHeaderIdRef.current = null;
                      setHeaderDrag((current) =>
                        current.draggingId === null &&
                        current.dropTarget === null
                          ? current
                          : IDLE_HEADER_DRAG,
                      );
                    };
                    return (
                      <th
                        key={column.id}
                        scope="col"
                        className="nodrag"
                        draggable={canDragHeaders}
                        data-column-id={column.id}
                        data-column-dragging={isDragging ? "true" : undefined}
                        data-column-drop={dropSide}
                        onDragStart={(event) => {
                          if (!canDragHeaders) return;
                          event.stopPropagation();
                          draggingHeaderIdRef.current = column.id;
                          if (event.dataTransfer) {
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData(
                              TABLE_COLUMN_DRAG_MIME,
                              column.id,
                            );
                            event.dataTransfer.setData("text/plain", column.id);
                          }
                          setHeaderDrag({
                            draggingId: column.id,
                            dropTarget: null,
                          });
                        }}
                        onDragOver={(event) => {
                          const fromId = draggingHeaderIdRef.current;
                          if (!canDragHeaders || !fromId) return;
                          event.preventDefault();
                          event.stopPropagation();
                          if (event.dataTransfer) {
                            event.dataTransfer.dropEffect = "move";
                          }
                          const rect =
                            event.currentTarget.getBoundingClientRect();
                          const side = resolveColumnDropSide(
                            pageColumnIds.indexOf(fromId),
                            colIndex,
                            event.clientX,
                            rect.left,
                            rect.width,
                          );
                          const targetId = resolveColumnDropTargetId(
                            pageColumnIds,
                            fromId,
                            column.id,
                            side,
                          );
                          setHeaderDrag((current) => {
                            if (!targetId) {
                              return current.dropTarget === null
                                ? current
                                : { ...current, dropTarget: null };
                            }
                            if (
                              current.dropTarget?.id === column.id &&
                              current.dropTarget.side === side
                            ) {
                              return current;
                            }
                            return {
                              ...current,
                              dropTarget: { id: column.id, side },
                            };
                          });
                        }}
                        onDrop={(event) => {
                          if (!canDragHeaders) return;
                          event.preventDefault();
                          event.stopPropagation();
                          const fromId =
                            draggingHeaderIdRef.current ||
                            event.dataTransfer?.getData(
                              TABLE_COLUMN_DRAG_MIME,
                            ) ||
                            "";
                          if (fromId) {
                            const rect =
                              event.currentTarget.getBoundingClientRect();
                            const side =
                              headerDrag.dropTarget?.id === column.id
                                ? headerDrag.dropTarget.side
                                : resolveColumnDropSide(
                                    pageColumnIds.indexOf(fromId),
                                    colIndex,
                                    event.clientX,
                                    rect.left,
                                    rect.width,
                                  );
                            const targetId = resolveColumnDropTargetId(
                              pageColumnIds,
                              fromId,
                              column.id,
                              side,
                            );
                            if (targetId) {
                              handleMoveColumn(fromId, targetId);
                            }
                          }
                          clearHeaderDrag();
                        }}
                        onDragEnd={clearHeaderDrag}
                        onDoubleClick={editOnDoubleClick({
                          kind: "header",
                          columnId: column.id,
                        })}
                        title={headerTooltip}
                        {...stylex.props(
                          s.tableHeader,
                          canDragHeaders ? s.tableHeaderDraggable : null,
                          isDragging ? s.tableHeaderDragging : null,
                          dropSide === "before"
                            ? scrolled.top
                              ? s.tableHeaderDropBeforeScrolled
                              : s.tableHeaderDropBefore
                            : dropSide === "after"
                              ? scrolled.top
                                ? s.tableHeaderDropAfterScrolled
                                : s.tableHeaderDropAfter
                              : scrolled.top
                                ? s.tableHeaderScrolled
                                : null,
                        )}
                      >
                        <span {...stylex.props(s.tableHeaderTitle)}>
                          {displayTitle}
                        </span>
                        {/* Types matter while building; a View reads them in
                            the header's tooltip and the column menu. */}
                        {inPane ? null : (
                          <span {...stylex.props(s.tableHeaderType)}>
                            {column.value_type}
                          </span>
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {page.rows.map((row, pageRowIndex) => {
                  const rowIndex =
                    page.row_indices?.[pageRowIndex] ??
                    page.offset + pageRowIndex;
                  const reviewRow = review?.rowBySourceIndex.get(rowIndex);
                  const sessionSelected =
                    selectionKey !== "" && releasedSelection !== selectionKey;
                  const selected = sessionSelected
                    ? sessionRows.includes(rowIndex)
                    : selectedSourceIndices.has(rowIndex) ||
                      review?.activeRowIndex === rowIndex;
                  const inHand = selected || linkedSourceIndices.has(rowIndex);
                  const highlighted = highlightedSourceIndices.has(rowIndex);
                  const rowInteractive = Boolean(interaction || review);
                  const readOnlyColumns = reviewRow?.readOnlyColumns;
                  const editableColumns = readOnlyColumns
                    ? reviewColumns.filter(
                        (column) => !readOnlyColumns.has(column.id),
                      )
                    : reviewColumns;
                  const tabColumn =
                    editableColumns.find(
                      (column) => column.id === focusedColumn,
                    ) ?? editableColumns[0];
                  const sourceFor = (column: TablePage["columns"][number]) => {
                    if (
                      !reviewRow ||
                      readOnlyColumns?.has(column.id) ||
                      !review?.canEdit ||
                      !review.editableColumnIds.has(column.id)
                    )
                      return;
                    const coordinate = review.coordinateColumnIds.has(
                      column.id,
                    );
                    const overrides = reviewRow.fieldOverrides;
                    const hasOverride =
                      overrides && Object.hasOwn(overrides, column.id);
                    return {
                      artifactId: artifact.artifact_id,
                      key: reviewRow.key,
                      rowIndex,
                      columnId: column.id,
                      valueType: column.value_type,
                      value: Object.hasOwn(reviewRow.effectiveValues, column.id)
                        ? reviewRow.effectiveValues[column.id]
                        : undefined,
                      currentValue:
                        coordinate && hasOverride
                          ? overrides[column.id]
                          : undefined,
                      createOverride: coordinate && !hasOverride,
                    };
                  };
                  const commitCellEdit = (delta: -1 | 0 | 1) => {
                    if (!editingCell || !review) return;
                    const index = editableColumns.findIndex(
                      (col) => col.id === editingCell.target.columnId,
                    );
                    const next = delta && editableColumns[index + delta];
                    review.dispatchCell({
                      type: "commit",
                      next: next ? sourceFor(next) : undefined,
                    });
                  };
                  return (
                    <tr
                      key={rowIndex}
                      data-row-index={rowIndex}
                      data-session-selected={
                        sessionSelected && selected ? true : undefined
                      }
                      data-review-key={reviewRow?.key}
                      tabIndex={rowInteractive ? 0 : undefined}
                      aria-selected={
                        rowInteractive || sessionSelected ? selected : undefined
                      }
                      {...stylex.props(
                        s.tableRow,
                        inHand
                          ? s.tableRowSelected
                          : highlighted
                            ? s.tableRowHighlighted
                            : null,
                        rowInteractive ? s.tableRowInteractive : null,
                      )}
                      onClick={(event) => {
                        if (
                          event.target instanceof Element &&
                          event.target.closest(
                            "button, a, input, textarea, select",
                          )
                        )
                          return;
                        const selection = window.getSelection();
                        if (
                          selection &&
                          !selection.isCollapsed &&
                          (event.currentTarget.contains(selection.anchorNode) ||
                            event.currentTarget.contains(selection.focusNode))
                        )
                          return;
                        // A click is the person taking selection over: the
                        // session's row gives up its mark even when no local
                        // selection exists to replace it.
                        if (sessionSelected) releaseSelection(selectionKey);
                        if (review) {
                          review.onSelectRow(rowIndex);
                        }
                        if (interaction) {
                          previewClick(
                            event,
                            () => void selectRow(rowIndex, row),
                          );
                        }
                      }}
                      onKeyDown={(event) => {
                        if (
                          rowInteractive &&
                          event.target === event.currentTarget &&
                          (event.key === "Enter" || event.key === " ")
                        ) {
                          event.preventDefault();
                          if (sessionSelected) releaseSelection(selectionKey);
                          if (review) review.onSelectRow(rowIndex);
                          if (interaction) void selectRow(rowIndex, row);
                        }
                      }}
                    >
                      <th
                        scope="row"
                        {...stylex.props(
                          s.tableIndexCell,
                          inHand && scrolled.left
                            ? s.tableIndexCellSelectedScrolled
                            : inHand
                              ? s.tableIndexCellSelected
                              : scrolled.left
                                ? s.tableIndexCellScrolled
                                : null,
                        )}
                      >
                        {rowIndex + 1}
                      </th>
                      {review ? (
                        <td
                          data-review-status={reviewRow?.status ?? "pending"}
                          data-review-dirty={
                            reviewRow?.isDirty ? "" : undefined
                          }
                          title={
                            reviewRow?.note
                              ? `Note: ${reviewRow.note}`
                              : undefined
                          }
                          {...stylex.props(
                            s.tableStatusCell,
                            scrolled.left ? s.tableIndexCellScrolled : null,
                          )}
                        >
                          {reviewRow ? (
                            <span {...stylex.props(s.tableStatusGroup)}>
                              <span
                                {...stylex.props(
                                  s.tableStatusPill,
                                  reviewRow.status === "verified"
                                    ? s.tableStatusVerified
                                    : reviewRow.status === "rejected"
                                      ? s.tableStatusRejected
                                      : reviewRow.status === "handback"
                                        ? s.tableStatusHandback
                                        : reviewRow.status === "auto" ||
                                            reviewRow.status === "proposed"
                                          ? s.tableStatusAuto
                                          : s.tableStatusPending,
                                )}
                              >
                                {REVIEW_STATUS_LABEL[reviewRow.status]}
                              </span>
                              {reviewRow.isDirty ? (
                                <span
                                  aria-label="Unsaved edit"
                                  title="Unsaved edit"
                                  {...stylex.props(s.tableStatusDirtyDot)}
                                />
                              ) : null}
                              {reviewRow.hasNewData ? (
                                <span
                                  title="Source row changed after decision"
                                  {...stylex.props(s.tableStatusNewData)}
                                >
                                  New
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                        </td>
                      ) : null}
                      {page.columns.map((column) => {
                        // A page row may omit a column it was asked for; an
                        // absent cell reads as an empty one so the columns
                        // stay aligned instead of dropping a table cell.
                        const cell = row[column.id] ?? {
                          display: null,
                          truncated: false,
                        };
                        const isOverridden =
                          reviewRow?.editedColumnIds.has(column.id) ?? false;
                        const effectiveDisplay = isOverridden
                          ? reviewRow?.effectiveValues[column.id]
                          : cell.display;
                        const text = tableCellText(effectiveDisplay);
                        const isEditing =
                          editingCell?.target.rowIndex === rowIndex &&
                          editingCell.target.columnId === column.id;
                        const source = sourceFor(column);
                        const beginEdit = () => {
                          if (!source || !review || editingCell) return;
                          cancelPreviewClick();
                          review.onSelectRow(rowIndex);
                          review.dispatchCell({ type: "begin", source });
                        };
                        const onCellKeyDown = (
                          event: React.KeyboardEvent<HTMLTableCellElement>,
                        ) => {
                          const { currentTarget, target, key } = event;
                          if (
                            target !== currentTarget ||
                            isComposingKeyEvent(event.nativeEvent)
                          )
                            return;
                          if (key === "Enter" || key === "F2") {
                            event.preventDefault();
                            if (!event.repeat) beginEdit();
                            return;
                          }
                          if (key !== "ArrowLeft" && key !== "ArrowRight")
                            return;
                          event.preventDefault();
                          const cells = currentTarget
                            .closest("tr")
                            ?.querySelectorAll<HTMLTableCellElement>(
                              "td[aria-keyshortcuts]",
                            );
                          const delta = key === "ArrowLeft" ? -1 : 1;
                          cells?.[
                            editableColumns.indexOf(column) + delta
                          ]?.focus();
                        };
                        const numeric =
                          column.value_type === "integer" ||
                          column.value_type === "number" ||
                          column.value_type === "decimal";
                        const code =
                          column.value_type !== "text" &&
                          column.value_type !== "boolean";
                        const isMatchStatus =
                          reviewMatchColumnId !== null &&
                          column.id === reviewMatchColumnId;
                        const displayTitle = columnDisplayTitle(column);
                        const cellTitle = isOverridden
                          ? `Edited · Original: ${tableCellText(cell.display)}`
                          : cell.truncated
                            ? "Preview truncated; click to inspect"
                            : undefined;

                        return (
                          <td
                            key={column.id}
                            data-column-id={column.id}
                            data-review-match-status={
                              isMatchStatus ? "true" : undefined
                            }
                            data-review-edited={isOverridden ? "" : undefined}
                            tabIndex={
                              source
                                ? reviewActiveRowIndex === rowIndex &&
                                  column === tabColumn &&
                                  !isEditing
                                  ? 0
                                  : -1
                                : undefined
                            }
                            aria-keyshortcuts={source ? "Enter F2" : undefined}
                            onFocus={
                              source
                                ? (event) => {
                                    if (isEditing)
                                      editOrigin.current = event.currentTarget;
                                    if (
                                      isEditing ||
                                      event.target === event.currentTarget
                                    )
                                      setFocusedColumn(column.id);
                                  }
                                : undefined
                            }
                            onKeyDown={source ? onCellKeyDown : undefined}
                            onDoubleClick={(event) => {
                              if (source) {
                                event.stopPropagation();
                                beginEdit();
                                return;
                              }
                              editOnDoubleClick({
                                kind: "cell",
                                rowIndex,
                                columnId: column.id,
                              })?.(event);
                            }}
                            title={
                              readOnlyColumns?.get(column.id) ??
                              (source
                                ? [cellTitle, t("review.queue.editCellHint")]
                                    .filter(Boolean)
                                    .join(" ")
                                : cellTitle)
                            }
                            {...stylex.props(
                              s.tableCell,
                              code ? s.tableCellCode : null,
                              numeric ? s.tableCellNumeric : null,
                              isMatchStatus ? s.tableCellMatchStatus : null,
                              effectiveDisplay === null
                                ? s.tableCellNull
                                : null,
                              source ? s.tableCellEditable : null,
                              isOverridden ? s.tableCellEdited : null,
                              isEditing ? s.tableCellEditing : null,
                            )}
                          >
                            {isEditing && editingCell && review ? (
                              <ReviewCellInput
                                label={`Edit ${displayTitle} on row ${rowIndex + 1}`}
                                edit={editingCell}
                                errorId={errorId}
                                dispatch={review.dispatchCell}
                                commit={commitCellEdit}
                              />
                            ) : review?.cellEdit.kind === "loading" &&
                              review.cellEdit.target.rowIndex === rowIndex &&
                              review.cellEdit.target.columnId === column.id ? (
                              <span role="status">Loading cell…</span>
                            ) : !isOverridden && cell.truncated ? (
                              /* A cell's preview is text the reader expands:
                                 kit's text Button borrows the cell's baseline. */
                              <Button
                                type="button"
                                size="text"
                                variant="plain"
                                aria-expanded={
                                  selectedCell?.rowIndex === rowIndex &&
                                  selectedCell.columnId === column.id
                                }
                                aria-controls={cellDetailId}
                                xstyle={cellValueStyles.truncatedCellButton}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  const trigger = event.currentTarget;
                                  previewClick(event, () => {
                                    cellTriggerRef.current = trigger;
                                    setRequestedCellView("text");
                                    setSelectedCell({
                                      rowIndex,
                                      columnId: column.id,
                                      columnTitle: displayTitle,
                                    });
                                  });
                                }}
                              >
                                {text}
                              </Button>
                            ) : (
                              text
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
                {!page.rows.length ? (
                  <tr>
                    <td
                      colSpan={Math.max(
                        1,
                        page.columns.length + (review ? 2 : 1),
                      )}
                      {...stylex.props(s.tableEmpty)}
                    >
                      <div {...stylex.props(s.tableEmptyMessage)}>
                        <div>
                          {emptyFilteredResult ||
                          hasPredicates ||
                          lineageFilterRows !== null
                            ? (review?.emptyMessage ?? "No matching rows")
                            : page.columns.length
                              ? "This table has no rows"
                              : "This table has no columns or rows"}
                        </div>
                        {emptyFilteredResult && review?.onShowAll ? (
                          <div {...stylex.props(s.tableEmptyAction)}>
                            <Button
                              size="xs"
                              variant="secondary"
                              onClick={review.onShowAll}
                            >
                              Show all rows
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        )}
        {inPane || !canvas ? null : cellDetail}
      </div>
      {inPane ? null : (
        <TablePageNavigation
          canvas={canvas}
          page={page}
          requestedOffset={offset}
          pageSize={pageSize}
          onOffsetChange={changeOffset}
          onPageSizeChange={changePageSize}
        />
      )}
      {inPane || canvas ? null : cellDetail}
    </div>
  );
}

export function TableArtifactRenderer(props: TableArtifactRendererProps) {
  return (
    <TableArtifactRendererState key={props.artifact.artifact_id} {...props} />
  );
}
