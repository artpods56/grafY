"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, X } from "lucide-react";
import useSWR from "swr";

import {
  artifactContentUrl,
  artifactDownloadUrl,
  getArtifactTableCell,
  getArtifactTablePage,
  getArtifactTableSchema,
  queryArtifactTablePage,
  type ArtifactSummary,
  type TablePage,
  type TableQueryInput,
} from "@/lib/api";
import { useWorkspaceContext } from "@/features/workspaces/WorkspaceLayout";
import { Button, IconButton } from "@/components/ui/button";
import { TextArea } from "@/components/ui/field";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";

import type { PaneChromeSlots } from "../presentation/chrome-types";
import { usePaneChrome } from "../presentation/pane-chrome-context";
import { triggerArtifactDownload } from "../artifact-download";

import { SafeMarkdown } from "../safe-markdown";
import {
  interactionScalarFromIntegerEncoding,
  interactionScalarFromTableCell,
  type ArtifactViewerInteractionContext,
} from "../artifact-interactions";

import {
  CELL_VIEW_LABEL,
  cellViews,
  prettyCellJson,
  type CellView,
} from "./table/cell-views";
import { TableColumnPicker } from "./table/column-picker";
import { HtmlView } from "./table/html-view";
import { DEFAULT_VISIBLE_COLUMN_COUNT } from "./table/constants";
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

const DEFAULT_TABLE_PAGE_SIZE = 50;

/**
 * The formats the table download route serves for `table.data@1`: the type's
 * declared CSV export plus JSON for the stored document. CSV comes first
 * because a table is normally wanted in a spreadsheet.
 */
const TABLE_DOWNLOAD_FORMATS = ["csv", "json"] as const;

const TABLE_CELL_PREVIEW_CHARACTERS = 256;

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
    return JSON.stringify(value);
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

function rawCellInputText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

function parseReviewCellDraft(
  draft: string,
  valueType: string,
  previousValue: unknown,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  const trimmed = draft.trim();
  if (
    valueType === "integer" ||
    valueType === "number" ||
    valueType === "decimal"
  ) {
    if (trimmed === "") return { ok: true, value: null };
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return { ok: false };
    if (valueType === "integer" && !Number.isInteger(parsed)) {
      return { ok: false };
    }
    return { ok: true, value: parsed };
  }
  if (valueType === "boolean") {
    if (trimmed === "") return { ok: true, value: null };
    const lower = trimmed.toLowerCase();
    if (lower === "true") return { ok: true, value: true };
    if (lower === "false") return { ok: true, value: false };
    return { ok: false };
  }
  if (draft === "" && previousValue === null) {
    return { ok: true, value: null };
  }
  return { ok: true, value: draft };
}

const REVIEW_STATUS_LABEL: Record<TableReviewRowStatus, string> = {
  pending: "Pending",
  verified: "Verified",
  rejected: "Rejected",
  auto: "Auto",
};

interface TableArtifactRendererProps {
  artifact: Pick<ArtifactSummary, "artifact_id" | "content_url">;
  mode: string;
  availableHeight?: number;
  interaction?: ArtifactViewerInteractionContext;
  presentation?: "inspector" | "canvas";
  onRequestEdit?: (target: TableEditTarget) => void;
  review?: TableReviewOverlay;
}

function TableArtifactRendererState({
  artifact,
  mode,
  availableHeight,
  interaction,
  presentation = "inspector",
  onRequestEdit,
  review,
}: TableArtifactRendererProps) {
  const canvas = presentation === "canvas";
  const { workspace } = useWorkspaceContext();
  const [requestedPage, setRequestedPage] = React.useState({
    filterSignature: "",
    offset: 0,
  });
  const [pageSize, setPageSize] = React.useState(DEFAULT_TABLE_PAGE_SIZE);
  const [visibleColumnIds, setVisibleColumnIds] = React.useState<
    readonly string[] | null
  >(null);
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
  const [editingCell, setEditingCell] = React.useState<{
    readonly rowIndex: number;
    readonly columnId: string;
    readonly draft: string;
    readonly valueType: string;
    readonly previousValue: unknown;
  } | null>(null);
  const cancelEditRef = React.useRef(false);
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
    ["table-artifact-schema", workspace.id, artifact.artifact_id] as const,
    ([, workspaceId, artifactId]) =>
      getArtifactTableSchema(workspaceId, artifactId),
  );
  const selectedColumnIds = React.useMemo(() => {
    if (!tableSchema) return [];
    const availableColumnIds = new Set(
      tableSchema.columns.map((column) => column.id),
    );
    const retainedColumnIds = visibleColumnIds?.filter((columnId) =>
      availableColumnIds.has(columnId),
    );
    if (retainedColumnIds?.length) return retainedColumnIds;
    return tableSchema.columns
      .slice(0, DEFAULT_VISIBLE_COLUMN_COUNT)
      .map((column) => column.id);
  }, [tableSchema, visibleColumnIds]);
  const selectedColumnSignature = selectedColumnIds.join("\u0000");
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
  const resolvedLineage = lineage?.status === "resolved" ? lineage : null;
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
  ]);
  const offset =
    requestedPage.filterSignature === filterSignature
      ? requestedPage.offset
      : 0;
  const interactionQuery: TableQueryInput | null =
    !emptyFilteredResult &&
    (filterGroups.length || highlightGroups.length || effectiveFilterRowIndices)
      ? {
          filter_groups: filterGroups,
          highlight_groups: highlightGroups,
          ...(effectiveFilterRowIndices
            ? {
                filter_row_indices: [...effectiveFilterRowIndices],
                ...(lineageFilterRows
                  ? { highlight_row_indices: [...lineageFilterRows] }
                  : {}),
              }
            : {}),
          offset,
          limit: pageSize,
          ...(selectedColumnIds.length
            ? { column_ids: [...selectedColumnIds] }
            : {}),
          max_cell_characters: TABLE_CELL_PREVIEW_CHARACTERS,
        }
      : null;
  const interactionQuerySignature = JSON.stringify({
    filter_groups: filterGroups,
    highlight_groups: highlightGroups,
    ...(effectiveFilterSignature !== null
      ? { filter_row_indices: effectiveFilterSignature }
      : {}),
  });
  const pageKey = [
    interactionQuery ? "table-artifact-query" : "table-artifact-page",
    workspace.id,
    artifact.artifact_id,
    offset,
    pageSize,
    selectedColumnSignature,
    interactionQuerySignature,
  ] as const;
  const {
    data: fetchedPage,
    error: pageError,
    isValidating: pageLoading,
    mutate: retryPage,
  } = useSWR(
    tableSchema && !emptyFilteredResult ? pageKey : null,
    ([, workspaceId, artifactId, pageOffset]) =>
      interactionQuery
        ? queryArtifactTablePage(workspaceId, artifactId, interactionQuery)
        : getArtifactTablePage(
            workspaceId,
            artifactId,
            pageOffset,
            pageSize,
            selectedColumnIds,
            TABLE_CELL_PREVIEW_CHARACTERS,
          ),
    { keepPreviousData: true },
  );
  const page: TablePage | undefined = React.useMemo(() => {
    if (emptyFilteredResult && tableSchema) {
      const shownColumns = tableSchema.columns.filter((column) =>
        selectedColumnIds.includes(column.id),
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
    return fetchedPage;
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

  // Following another pane or active review item: jump to its page once while
  // rendering and scroll it into view once it lands on the page.
  const reviewActiveRowIndex = review?.activeRowIndex ?? null;
  const reviewFocusSignature =
    reviewActiveRowIndex === null
      ? ""
      : `review\u0000${reviewActiveRowIndex}\u0000${filterSignature}`;
  const focusTargetIndex =
    reviewActiveRowIndex !== null ? reviewActiveRowIndex : followFirstIndex;
  const focusSignature =
    reviewActiveRowIndex !== null ? reviewFocusSignature : followSignature;
  const manualFilterActive = filterGroups.length > 0;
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
              visibleColumnIds={selectedColumnIds}
              onVisibleColumnIdsChange={(columnIds) => {
                setSelectedCell(null);
                setVisibleColumnIds(columnIds);
              }}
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
    fullCell,
    fullCellError,
    fullCellLoading,
    mode,
    offset,
    page,
    pageSize,
    requestedCellView,
    review?.extraHeaderTools,
    review?.menuItems,
    review?.subHeader,
    review?.subHeaderFoldWidth,
    selectedCell,
    selectedColumnIds,
    tableSchema,
    workspace.id,
  ]);
  const inPane = usePaneChrome(paneSlots);

  if (!page) {
    const loadFailed = Boolean(tableSchemaError || pageError);
    return (
      <div
        {...stylex.props(
          s.tablePreview,
          canvas || inPane ? s.tableCanvasLoading : null,
        )}
      >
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
    if (!onRequestEdit || event.detail === 0) {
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
      {review?.banners ? (
        <div {...stylex.props(s.tableReviewBanners)}>{review.banners}</div>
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
                visibleColumnIds={selectedColumnIds}
                onVisibleColumnIdsChange={(columnIds) => {
                  setSelectedCell(null);
                  setVisibleColumnIds(columnIds);
                }}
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
              <thead>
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
                      <span {...stylex.props(s.tableHeaderTitle)}>Status</span>
                    </th>
                  ) : null}
                  {page.columns.map((column) => (
                    <th
                      key={column.id}
                      scope="col"
                      onDoubleClick={editOnDoubleClick({
                        kind: "header",
                        columnId: column.id,
                      })}
                      title={`${column.title || column.id} (${column.value_type})`}
                      {...stylex.props(
                        s.tableHeader,
                        scrolled.top ? s.tableHeaderScrolled : null,
                      )}
                    >
                      <span {...stylex.props(s.tableHeaderTitle)}>
                        {column.title || column.id}
                      </span>
                      {/* Types matter while building; a View reads them in
                          the header's tooltip and the column menu. */}
                      {inPane ? null : (
                        <span {...stylex.props(s.tableHeaderType)}>
                          {column.value_type}
                        </span>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {page.rows.map((row, pageRowIndex) => {
                  const rowIndex =
                    page.row_indices?.[pageRowIndex] ??
                    page.offset + pageRowIndex;
                  const reviewRow = review?.rowBySourceIndex.get(rowIndex);
                  const selected =
                    selectedSourceIndices.has(rowIndex) ||
                    review?.activeRowIndex === rowIndex;
                  const inHand = selected || linkedSourceIndices.has(rowIndex);
                  const highlighted = highlightedSourceIndices.has(rowIndex);
                  const rowInteractive = Boolean(interaction || review);
                  const beginCellEdit = (
                    column: TablePage["columns"][number],
                    currentValue: unknown,
                  ) => {
                    if (
                      !review?.canEdit ||
                      !review.editableColumnIds.has(column.id)
                    ) {
                      return;
                    }
                    cancelEditRef.current = false;
                    review.onSelectRow(rowIndex);
                    setEditingCell({
                      rowIndex,
                      columnId: column.id,
                      draft: rawCellInputText(currentValue),
                      valueType: column.value_type,
                      previousValue: currentValue,
                    });
                  };
                  const commitCellEdit = (
                    activeEdit: NonNullable<typeof editingCell>,
                    moveDelta: -1 | 0 | 1 = 0,
                  ) => {
                    if (!review) {
                      setEditingCell(null);
                      return;
                    }
                    const parsed = parseReviewCellDraft(
                      activeEdit.draft,
                      activeEdit.valueType,
                      activeEdit.previousValue,
                    );
                    if (
                      parsed.ok &&
                      !Object.is(parsed.value, activeEdit.previousValue)
                    ) {
                      review.onEditCell(
                        activeEdit.rowIndex,
                        activeEdit.columnId,
                        parsed.value,
                      );
                    }
                    if (moveDelta === 0) {
                      setEditingCell(null);
                      return;
                    }
                    const editableVisible = page.columns.filter((col) =>
                      review.editableColumnIds.has(col.id),
                    );
                    const currentPos = editableVisible.findIndex(
                      (col) => col.id === activeEdit.columnId,
                    );
                    const nextColumn = editableVisible[currentPos + moveDelta];
                    if (!nextColumn) {
                      setEditingCell(null);
                      return;
                    }
                    const nextRawCell = row[nextColumn.id] ?? {
                      display: null,
                      truncated: false,
                    };
                    const nextValue = reviewRow?.editedColumnIds.has(
                      nextColumn.id,
                    )
                      ? reviewRow.effectiveValues[nextColumn.id]
                      : nextRawCell.display;
                    cancelEditRef.current = false;
                    setEditingCell({
                      rowIndex: activeEdit.rowIndex,
                      columnId: nextColumn.id,
                      draft: rawCellInputText(nextValue),
                      valueType: nextColumn.value_type,
                      previousValue: nextValue,
                    });
                  };
                  return (
                    <tr
                      key={rowIndex}
                      data-row-index={rowIndex}
                      data-review-key={reviewRow?.key}
                      tabIndex={rowInteractive ? 0 : undefined}
                      aria-selected={rowInteractive ? selected : undefined}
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
                          (event.key === "Enter" || event.key === " ")
                        ) {
                          event.preventDefault();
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
                                      : reviewRow.status === "auto"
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
                          editingCell?.rowIndex === rowIndex &&
                          editingCell.columnId === column.id;
                        const reviewEditable = Boolean(
                          review?.canEdit &&
                          review.editableColumnIds.has(column.id),
                        );
                        const numeric =
                          column.value_type === "integer" ||
                          column.value_type === "number" ||
                          column.value_type === "decimal";
                        const code =
                          column.value_type !== "text" &&
                          column.value_type !== "boolean";
                        return (
                          <td
                            key={column.id}
                            data-review-edited={isOverridden ? "" : undefined}
                            onDoubleClick={(event) => {
                              if (reviewEditable) {
                                event.stopPropagation();
                                beginCellEdit(column, effectiveDisplay);
                                return;
                              }
                              editOnDoubleClick({
                                kind: "cell",
                                rowIndex,
                                columnId: column.id,
                              })?.(event);
                            }}
                            title={
                              isOverridden
                                ? `Edited · Original: ${tableCellText(cell.display)}`
                                : cell.truncated
                                  ? "Preview truncated; click to inspect"
                                  : reviewEditable
                                    ? "Double-click to edit"
                                    : undefined
                            }
                            {...stylex.props(
                              s.tableCell,
                              code ? s.tableCellCode : null,
                              numeric ? s.tableCellNumeric : null,
                              effectiveDisplay === null
                                ? s.tableCellNull
                                : null,
                              reviewEditable ? s.tableCellEditable : null,
                              isOverridden ? s.tableCellEdited : null,
                              isEditing ? s.tableCellEditing : null,
                            )}
                          >
                            {isEditing && editingCell ? (
                              <input
                                type="text"
                                autoFocus
                                aria-label={`Edit ${column.title || column.id} on row ${rowIndex + 1}`}
                                value={editingCell.draft}
                                className="nodrag"
                                {...stylex.props(s.tableCellInput)}
                                onClick={(event) => event.stopPropagation()}
                                onChange={(event) =>
                                  setEditingCell((current) =>
                                    current
                                      ? {
                                          ...current,
                                          draft: event.target.value,
                                        }
                                      : null,
                                  )
                                }
                                onKeyDown={(event) => {
                                  event.stopPropagation();
                                  if (event.key === "Escape") {
                                    event.preventDefault();
                                    cancelEditRef.current = true;
                                    setEditingCell(null);
                                  } else if (event.key === "Enter") {
                                    event.preventDefault();
                                    commitCellEdit(editingCell, 0);
                                  } else if (event.key === "Tab") {
                                    event.preventDefault();
                                    commitCellEdit(
                                      editingCell,
                                      event.shiftKey ? -1 : 1,
                                    );
                                  }
                                }}
                                onBlur={() => {
                                  if (cancelEditRef.current) {
                                    cancelEditRef.current = false;
                                    return;
                                  }
                                  commitCellEdit(editingCell, 0);
                                }}
                              />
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
                                      columnTitle: column.title || column.id,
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
                          {emptyFilteredResult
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
