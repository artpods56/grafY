"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover } from "@base-ui/react/popover";
import { ChevronDown, ChevronUp, Columns3, GripVertical } from "lucide-react";

import type { TableSchema } from "@/lib/api";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";

import { orderedColumnsForPicker, type ColumnOrder } from "./column-order";
import {
  resolveColumnDropSide,
  resolveColumnDropTargetId,
  TABLE_COLUMN_DRAG_MIME,
  type ColumnDropSide,
} from "./column-placement";
import {
  DEFAULT_VISIBLE_COLUMN_COUNT,
  MAX_VISIBLE_COLUMN_COUNT,
} from "./constants";
import { s } from "./styles";

export interface TableColumnPickerProps {
  readonly columns: TableSchema["columns"];
  /** Full display order (visible + hidden); defaults to schema order. */
  readonly columnOrder?: ColumnOrder | null;
  readonly visibleColumnIds: readonly string[];
  /** Optional display title override (e.g. `Match` for the review status column). */
  readonly displayTitleFor?: (column: TableSchema["columns"][number]) => string;
  /** Toggle one column while preserving its slot in `columnOrder`. */
  readonly onToggleColumn?: (columnId: string) => void;
  /** Drag `fromId` onto `toId`'s slot. */
  readonly onMoveColumn?: (fromId: string, toId: string) => void;
  /** Move one column up (`-1`) or down (`1`) by one slot. */
  readonly onMoveColumnByStep?: (columnId: string, delta: -1 | 1) => void;
  /** Show every column (in the current order, up to the cap). */
  readonly onShowAll?: () => void;
  /** Restore default column order and visibility. */
  readonly onReset?: () => void;
  /** Legacy fallback callback for callers that only manage a visible-id list. */
  readonly onVisibleColumnIdsChange?: (columnIds: readonly string[]) => void;
}

interface PickerDragState {
  readonly draggingId: string | null;
  readonly dropTarget: {
    readonly id: string;
    readonly side: ColumnDropSide;
  } | null;
}

const IDLE_DRAG: PickerDragState = { draggingId: null, dropTarget: null };

export function TableColumnPicker({
  columns,
  columnOrder,
  visibleColumnIds,
  displayTitleFor,
  onToggleColumn,
  onMoveColumn,
  onMoveColumnByStep,
  onShowAll,
  onReset,
  onVisibleColumnIdsChange,
}: TableColumnPickerProps) {
  const [dragState, setDragState] = React.useState<PickerDragState>(IDLE_DRAG);
  const draggingIdRef = React.useRef<string | null>(null);

  const orderedColumns = React.useMemo(
    () => orderedColumnsForPicker(columns, columnOrder),
    [columnOrder, columns],
  );
  const orderedIds = React.useMemo(
    () => orderedColumns.map((column) => column.id),
    [orderedColumns],
  );
  const visibleColumnIdSet = new Set(visibleColumnIds);
  const canDrag = Boolean(onMoveColumn && orderedColumns.length > 1);
  const canStep = Boolean(onMoveColumnByStep && orderedColumns.length > 1);

  // The trigger is an icon; it shows a count only when it has something to
  // say, that some columns are hidden. The menu always carries the count.
  const someHidden = visibleColumnIds.length < columns.length;
  const shown = `${visibleColumnIds.length} of ${columns.length} columns shown`;

  const clearDrag = () => {
    draggingIdRef.current = null;
    setDragState((current) =>
      current.draggingId === null && current.dropTarget === null
        ? current
        : IDLE_DRAG,
    );
  };

  const toggleColumn = (columnId: string, nextChecked: boolean) => {
    if (onToggleColumn) {
      onToggleColumn(columnId);
      return;
    }
    if (!onVisibleColumnIdsChange) return;
    if (nextChecked) {
      onVisibleColumnIdsChange([...visibleColumnIds, columnId]);
      return;
    }
    onVisibleColumnIdsChange(visibleColumnIds.filter((id) => id !== columnId));
  };

  const handleShowAll = () => {
    if (onShowAll) {
      onShowAll();
      return;
    }
    onVisibleColumnIdsChange?.(
      orderedColumns
        .slice(0, MAX_VISIBLE_COLUMN_COUNT)
        .map((column) => column.id),
    );
  };

  const handleReset = () => {
    if (onReset) {
      onReset();
      return;
    }
    onVisibleColumnIdsChange?.(
      columns.slice(0, DEFAULT_VISIBLE_COLUMN_COUNT).map((column) => column.id),
    );
  };

  return (
    <Popover.Root
      onOpenChange={(open) => {
        if (!open) clearDrag();
      }}
    >
      <Popover.Trigger
        type="button"
        aria-label="Choose visible table columns"
        title={
          someHidden
            ? `Choose visible columns: ${shown}`
            : "Choose visible columns"
        }
        render={<Button size="xs" variant="ghost" className="nodrag" />}
      >
        <Columns3 size={13} aria-hidden="true" />
        {someHidden ? (
          <span {...stylex.props(s.columnPickerCount)}>
            {visibleColumnIds.length}/{columns.length}
          </span>
        ) : null}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="end"
          sideOffset={6}
          {...stylex.props(s.columnPickerPositioner)}
        >
          <Popover.Popup
            className="nodrag nopan nowheel"
            data-column-picker-popup=""
            {...stylex.props(overlay.popup, s.columnPickerPopup)}
          >
            <div {...stylex.props(s.columnPickerHeader)}>
              <span {...stylex.props(s.columnPickerTitle)}>Columns</span>
              <span {...stylex.props(s.columnPickerHint)}>{shown}</span>
            </div>
            <div
              role="list"
              aria-label="Table columns"
              {...stylex.props(s.columnPickerList)}
              onDragLeave={(event) => {
                if (
                  !event.currentTarget.contains(event.relatedTarget as Node)
                ) {
                  setDragState((current) =>
                    current.dropTarget === null
                      ? current
                      : { ...current, dropTarget: null },
                  );
                }
              }}
            >
              {orderedColumns.map((column, index) => {
                const checked = visibleColumnIdSet.has(column.id);
                const disabled =
                  (checked && visibleColumnIds.length === 1) ||
                  (!checked &&
                    visibleColumnIds.length >= MAX_VISIBLE_COLUMN_COUNT);
                const rawTitle = column.title || column.id;
                const displayTitle = displayTitleFor
                  ? displayTitleFor(column)
                  : rawTitle;
                const rowTooltip =
                  displayTitle !== rawTitle
                    ? `${displayTitle} (source: ${rawTitle})`
                    : rawTitle;
                const isDragging = dragState.draggingId === column.id;
                const dropSide =
                  dragState.dropTarget?.id === column.id
                    ? dragState.dropTarget.side
                    : undefined;
                return (
                  <div
                    key={column.id}
                    role="listitem"
                    className="nodrag nopan nowheel"
                    data-column-picker-row={column.id}
                    data-column-drop={dropSide}
                    draggable={canDrag}
                    onDragStart={(event) => {
                      if (!canDrag) return;
                      event.stopPropagation();
                      draggingIdRef.current = column.id;
                      if (event.dataTransfer) {
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData(
                          TABLE_COLUMN_DRAG_MIME,
                          column.id,
                        );
                        event.dataTransfer.setData("text/plain", column.id);
                      }
                      setDragState({ draggingId: column.id, dropTarget: null });
                    }}
                    onDragOver={(event) => {
                      const fromId = draggingIdRef.current;
                      if (!canDrag || !fromId) return;
                      event.preventDefault();
                      event.stopPropagation();
                      if (event.dataTransfer) {
                        event.dataTransfer.dropEffect = "move";
                      }
                      const rect = event.currentTarget.getBoundingClientRect();
                      const side = resolveColumnDropSide(
                        orderedIds.indexOf(fromId),
                        index,
                        event.clientY,
                        rect.top,
                        rect.height,
                      );
                      const targetId = resolveColumnDropTargetId(
                        orderedIds,
                        fromId,
                        column.id,
                        side,
                      );
                      setDragState((current) => {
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
                      if (!canDrag || !onMoveColumn) return;
                      event.preventDefault();
                      event.stopPropagation();
                      const fromId =
                        draggingIdRef.current ||
                        event.dataTransfer?.getData(TABLE_COLUMN_DRAG_MIME) ||
                        "";
                      if (fromId) {
                        const rect =
                          event.currentTarget.getBoundingClientRect();
                        const side =
                          dragState.dropTarget?.id === column.id
                            ? dragState.dropTarget.side
                            : resolveColumnDropSide(
                                orderedIds.indexOf(fromId),
                                index,
                                event.clientY,
                                rect.top,
                                rect.height,
                              );
                        const targetId = resolveColumnDropTargetId(
                          orderedIds,
                          fromId,
                          column.id,
                          side,
                        );
                        if (targetId) {
                          onMoveColumn(fromId, targetId);
                        }
                      }
                      clearDrag();
                    }}
                    onDragEnd={clearDrag}
                    onKeyDown={(event) => {
                      if (!canStep || !onMoveColumnByStep || !event.altKey) {
                        return;
                      }
                      if (event.key === "ArrowUp" && index > 0) {
                        event.preventDefault();
                        event.stopPropagation();
                        onMoveColumnByStep(column.id, -1);
                      } else if (
                        event.key === "ArrowDown" &&
                        index < orderedColumns.length - 1
                      ) {
                        event.preventDefault();
                        event.stopPropagation();
                        onMoveColumnByStep(column.id, 1);
                      }
                    }}
                    {...stylex.props(
                      s.columnPickerRow,
                      canDrag
                        ? null
                        : canStep
                          ? s.columnPickerRowStepOnly
                          : s.columnPickerRowStatic,
                      isDragging ? s.columnPickerRowDragging : null,
                      dropSide === "before"
                        ? s.columnPickerRowDropBefore
                        : dropSide === "after"
                          ? s.columnPickerRowDropAfter
                          : null,
                    )}
                  >
                    {canDrag ? (
                      <span
                        aria-hidden="true"
                        title="Drag to reorder"
                        {...stylex.props(s.columnPickerGrip)}
                      >
                        <GripVertical size={12} />
                      </span>
                    ) : null}
                    <Checkbox
                      size="sm"
                      checked={checked}
                      disabled={disabled}
                      title={rowTooltip}
                      xstyle={s.columnPickerCheckbox}
                      label={
                        <span
                          {...stylex.props(
                            s.columnPickerLabel,
                            checked ? null : s.columnPickerLabelHidden,
                          )}
                        >
                          {displayTitle}
                        </span>
                      }
                      onCheckedChange={(nextChecked) =>
                        toggleColumn(column.id, nextChecked)
                      }
                    />
                    <span {...stylex.props(s.columnPickerOptionType)}>
                      {column.value_type}
                    </span>
                    {canStep && onMoveColumnByStep ? (
                      <span {...stylex.props(s.columnPickerMoveActions)}>
                        <button
                          type="button"
                          aria-label={`Move ${displayTitle} up`}
                          title={`Move ${displayTitle} up (Alt+Up)`}
                          disabled={index === 0}
                          draggable={false}
                          data-column-move-up={column.id}
                          {...stylex.props(s.columnPickerMoveButton)}
                          onClick={(event) => {
                            event.stopPropagation();
                            onMoveColumnByStep(column.id, -1);
                          }}
                        >
                          <ChevronUp size={11} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Move ${displayTitle} down`}
                          title={`Move ${displayTitle} down (Alt+Down)`}
                          disabled={index === orderedColumns.length - 1}
                          draggable={false}
                          data-column-move-down={column.id}
                          {...stylex.props(s.columnPickerMoveButton)}
                          onClick={(event) => {
                            event.stopPropagation();
                            onMoveColumnByStep(column.id, 1);
                          }}
                        >
                          <ChevronDown size={11} aria-hidden="true" />
                        </button>
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>
            <div {...stylex.props(s.columnPickerFooter)}>
              <Button size="xs" variant="ghost" onClick={handleShowAll}>
                Show all
              </Button>
              <Button
                size="xs"
                variant="ghost"
                title="Restore default column order and visibility"
                onClick={handleReset}
              >
                Reset
              </Button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
