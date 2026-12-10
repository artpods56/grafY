"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  LocateFixed,
  Map as MapIcon,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { phoneTouch } from "@/components/ui/touch-target";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type {
  DecisionStatus,
  SharedEditConflict,
} from "../../artifacts/presentation/shared-record-edit-reducer";
import { ReviewLine } from "../review/ReviewLine";

// --- Filters -----------------------------------------------------------------

export type DecisionQueueFilter =
  "pending" | "verified" | "rejected" | "new_data" | "all";

export interface DecisionQueueCounts {
  readonly pending: number;
  readonly verified: number;
  readonly rejected: number;
  readonly newData: number;
  readonly all: number;
}

interface FilterEntry {
  readonly value: DecisionQueueFilter;
  readonly label: string;
  readonly count: number;
}

/** The filters in the order the header draws them. New data only while there is some. */
export function decisionQueueFilters(
  counts: DecisionQueueCounts,
  current: DecisionQueueFilter,
): readonly FilterEntry[] {
  const entries: FilterEntry[] = [
    { value: "pending", label: "Pending", count: counts.pending },
    { value: "verified", label: "Verified", count: counts.verified },
    { value: "rejected", label: "Rejected", count: counts.rejected },
  ];
  // A filter the person stands on stays listed after its last item is resolved.
  if (counts.newData > 0 || current === "new_data") {
    entries.push({
      value: "new_data",
      label: "New data",
      count: counts.newData,
    });
  }
  entries.push({ value: "all", label: "All", count: counts.all });
  return entries;
}

// --- Styles ------------------------------------------------------------------

const s = stylex.create({
  header: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
    height: "44px",
    paddingInline: tokens.space3,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
  },
  compactTop: {
    height: "52px",
    paddingInline: tokens.space1,
    gap: tokens.space1,
  },
  divider: {
    width: "1px",
    alignSelf: "stretch",
    marginBlock: "10px",
    backgroundColor: tokens.colorDivider,
    flexShrink: 0,
  },
  title: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
    color: tokens.colorText,
  },
  pager: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    flexShrink: 0,
  },
  pagerLabel: {
    minWidth: "9ch",
    textAlign: "center",
    fontSize: tokens.fontSizeSm,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    color: tokens.colorMuted,
  },
  chips: {
    display: { default: "none", [breakpoints.roomy]: "flex" },
    alignItems: "center",
    gap: "2px",
    minWidth: 0,
  },
  chipCount: {
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorSubtle,
  },
  select: {
    display: { default: "block", [breakpoints.roomy]: "none" },
  },
  selectAlways: {
    display: "block",
  },
  spacer: { flexGrow: 1 },
  dirty: {
    flexShrink: 0,
    fontSize: tokens.fontSizeSm,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    color: tokens.colorWarning,
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    flexShrink: 0,
  },
});

// --- Header ------------------------------------------------------------------

export interface DecisionQueueHeaderProps {
  /** The step under review, e.g. `Review decisions`. */
  readonly title: string;
  /** The phone frame: back is icon-only, filters collapse to a select. */
  readonly compact?: boolean;
  readonly onBack: () => void;

  /** Zero-based position of the active item in the filtered queue; -1 for none. */
  readonly index: number;
  /** How many items the current filter holds. */
  readonly total: number;
  readonly onPrev: () => void;
  readonly onNext: () => void;

  readonly filter: DecisionQueueFilter;
  readonly counts: DecisionQueueCounts;
  readonly onFilterChange: (filter: DecisionQueueFilter) => void;

  readonly canEdit: boolean;
  readonly dirtyCount: number;
  readonly saving: boolean;
  readonly hasActiveItem: boolean;
  readonly onSave: () => void;
  readonly onApproveAndNext: () => void;
  readonly onShowOnCanvas?: () => void;
  /**
   * A step of the open Graph run on the record in hand, e.g. a place-name
   * lookup. Drawn apart from the two commits, because it changes nothing.
   */
  readonly liveToolControl?: React.ReactNode;
  /**
   * Opens the Graph's companion map in a Stage pane beside the queue. Passed
   * only while such a map exists and no map pane is open.
   */
  readonly onOpenMapBeside?: () => void;
  /** Defaults to `Open map beside`. */
  readonly openMapLabel?: string;
}

function Pager({
  index,
  total,
  onPrev,
  onNext,
}: Pick<DecisionQueueHeaderProps, "index" | "total" | "onPrev" | "onNext">) {
  const position = total === 0 || index < 0 ? 0 : index + 1;
  return (
    <span {...stylex.props(s.pager)}>
      <IconButton
        label="Previous item"
        size="sm"
        xstyle={phoneTouch.rail}
        disabled={total === 0 || index <= 0}
        aria-keyshortcuts="K"
        onClick={onPrev}
      >
        <ChevronLeft size={16} />
      </IconButton>
      <span data-decision-pager="" {...stylex.props(s.pagerLabel)}>
        {position} of {total}
      </span>
      <IconButton
        label="Next item"
        size="sm"
        xstyle={phoneTouch.rail}
        disabled={total === 0 || index >= total - 1}
        aria-keyshortcuts="J"
        onClick={onNext}
      >
        <ChevronRight size={16} />
      </IconButton>
    </span>
  );
}

function FilterControl({
  filter,
  counts,
  compact,
  onFilterChange,
}: {
  filter: DecisionQueueFilter;
  counts: DecisionQueueCounts;
  compact: boolean;
  onFilterChange: (filter: DecisionQueueFilter) => void;
}) {
  const filters = decisionQueueFilters(counts, filter);
  return (
    <>
      {compact ? null : (
        <span role="group" aria-label="Filter items" {...stylex.props(s.chips)}>
          {filters.map((entry) => (
            <Button
              key={entry.value}
              variant="ghost"
              size="xs"
              pressed={filter === entry.value}
              data-decision-filter={entry.value}
              onClick={() => onFilterChange(entry.value)}
            >
              {entry.label}
              <span {...stylex.props(s.chipCount)}>{entry.count}</span>
            </Button>
          ))}
        </span>
      )}
      <Select
        size="sm"
        aria-label="Filter items"
        value={filter}
        options={filters.map((entry) => ({
          value: entry.value,
          label: `${entry.label} ${entry.count}`,
        }))}
        xstyle={compact ? s.selectAlways : s.select}
        onValueChange={(next) => onFilterChange(next as DecisionQueueFilter)}
      />
    </>
  );
}

/**
 * The decision queue's bar over the Stage: back to the canvas, the step, where
 * the person is in the queue, which items it shows, and the two commits. Save
 * (⌘S) writes every unsaved decision; Approve and next (X) settles the one in
 * hand and moves on.
 */
export function DecisionQueueHeader({
  title,
  compact = false,
  onBack,
  index,
  total,
  onPrev,
  onNext,
  filter,
  counts,
  onFilterChange,
  canEdit,
  dirtyCount,
  saving,
  hasActiveItem,
  onSave,
  onApproveAndNext,
  onShowOnCanvas,
  liveToolControl,
  onOpenMapBeside,
  openMapLabel = "Open map beside",
}: DecisionQueueHeaderProps) {
  const saveDisabled = !canEdit || dirtyCount === 0 || saving;
  const approveDisabled = !canEdit || !hasActiveItem || saving;
  return (
    <div
      data-decision-queue-header=""
      {...stylex.props(s.header, compact && s.compactTop)}
    >
      {compact ? (
        <IconButton
          label="Back to canvas"
          size="md"
          xstyle={phoneTouch.rail}
          onClick={onBack}
        >
          <ArrowLeft size={20} />
        </IconButton>
      ) : (
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft size={14} aria-hidden="true" />
          Canvas
        </Button>
      )}
      {compact ? null : (
        <>
          <span aria-hidden="true" {...stylex.props(s.divider)} />
          <span {...stylex.props(s.title)}>{title}</span>
        </>
      )}
      <Pager index={index} total={total} onPrev={onPrev} onNext={onNext} />
      {compact ? null : (
        <span aria-hidden="true" {...stylex.props(s.divider)} />
      )}
      <FilterControl
        filter={filter}
        counts={counts}
        compact={compact}
        onFilterChange={onFilterChange}
      />
      <span {...stylex.props(s.spacer)} />
      {dirtyCount > 0 && !compact ? (
        <span data-decision-dirty="" role="status" {...stylex.props(s.dirty)}>
          {dirtyCount} unsaved
        </span>
      ) : null}
      <span {...stylex.props(s.actions)}>
        {onOpenMapBeside ? (
          compact ? (
            <IconButton
              label={openMapLabel}
              size="sm"
              xstyle={phoneTouch.rail}
              data-decision-open-map=""
              onClick={onOpenMapBeside}
            >
              <MapIcon size={15} aria-hidden="true" />
            </IconButton>
          ) : (
            <Button
              variant="ghost"
              size="xs"
              data-decision-open-map=""
              onClick={onOpenMapBeside}
            >
              <MapIcon size={13} aria-hidden="true" />
              {openMapLabel}
            </Button>
          )
        ) : null}
        {liveToolControl}
        <Tooltip label="Save decisions" shortcut="⌘S">
          <Button
            variant="secondary"
            size="xs"
            xstyle={phoneTouch.rail}
            disabled={saveDisabled}
            aria-keyshortcuts="Meta+S Control+S"
            data-decision-save=""
            onClick={onSave}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </Tooltip>
        <Tooltip label="Approve and go to the next item" shortcut="X">
          <Button
            variant="primary"
            size="xs"
            xstyle={phoneTouch.rail}
            disabled={approveDisabled}
            aria-keyshortcuts="X"
            data-decision-approve-next=""
            onClick={onApproveAndNext}
          >
            <Check size={13} aria-hidden="true" />
            {compact ? "Approve" : "Approve and next"}
          </Button>
        </Tooltip>
        {onShowOnCanvas ? (
          <IconButton
            label="Show on canvas"
            size="sm"
            tooltip="kit"
            xstyle={phoneTouch.rail}
            onClick={onShowOnCanvas}
          >
            <LocateFixed size={15} aria-hidden="true" />
          </IconButton>
        ) : null}
      </span>
    </div>
  );
}

// --- Banners -----------------------------------------------------------------

/** What a teammate's decision did to a record, as the middle of a sentence. */
function theirDecision(status: DecisionStatus, key: string): string {
  switch (status) {
    case "approved":
      return `approved ${key}`;
    case "picked":
      return `picked a candidate for ${key}`;
    case "manual_pin":
      return `pinned ${key} by hand`;
    case "edited":
      return `edited ${key}`;
    case "rejected":
      return `rejected ${key}`;
  }
}

export interface DecisionQueueBannersProps {
  readonly canEdit: boolean;
  readonly saving?: boolean;

  /** Why the last save failed, in a person's words. */
  readonly saveError: string | null;
  readonly onRetrySave: () => void;

  /** A teammate committed the record being edited here. */
  readonly conflict: SharedEditConflict | null;
  readonly onResolveConflict: (choice: "keep_mine" | "use_theirs") => void;

  /** Decisions whose key left the latest input table. */
  readonly orphanKeys: readonly string[];
  readonly onPruneOrphans: () => void;

  /** The source row of the item in hand changed after its decision was saved. */
  readonly activeItemHasNewData: boolean;
  readonly onKeepDecisionForNewData: () => void;
  readonly onRevertDecision: () => void;
}

/**
 * The lines under the header, most urgent first: a failed save, a teammate's
 * decision on the record in hand, new source data for it, decisions whose
 * record is gone. Nothing to say draws nothing.
 */
export function DecisionQueueBanners({
  canEdit,
  saving = false,
  saveError,
  onRetrySave,
  conflict,
  onResolveConflict,
  orphanKeys,
  onPruneOrphans,
  activeItemHasNewData,
  onKeepDecisionForNewData,
  onRevertDecision,
}: DecisionQueueBannersProps) {
  const lines: React.ReactNode[] = [];
  if (saveError) {
    lines.push(
      <ReviewLine
        key="save"
        kind="decisionSaveError"
        tone="danger"
        role="alert"
        text={`Decisions were not saved. ${saveError}`}
        actions={[
          {
            label: saving ? "Retrying…" : "Retry",
            onClick: onRetrySave,
            primary: true,
            disabled: saving || !canEdit,
          },
        ]}
      />,
    );
  }
  if (conflict) {
    const who = conflict.theirs.decidedBy ?? "A teammate";
    lines.push(
      <ReviewLine
        key="conflict"
        kind="decisionConflict"
        tone="warning"
        role="alert"
        text={`${who} ${theirDecision(conflict.theirs.status, conflict.key)} while you were editing it.`}
        actions={[
          {
            label: "Keep mine",
            onClick: () => onResolveConflict("keep_mine"),
            primary: true,
          },
          {
            label: "Use theirs",
            onClick: () => onResolveConflict("use_theirs"),
          },
        ]}
      />,
    );
  }
  if (activeItemHasNewData) {
    lines.push(
      <ReviewLine
        key="newData"
        kind="decisionNewData"
        tone="warning"
        text="The source row changed after this decision was made."
        actions={[
          {
            label: "Keep decision",
            onClick: onKeepDecisionForNewData,
            primary: true,
            disabled: !canEdit,
          },
          {
            label: "Review again",
            onClick: onRevertDecision,
            disabled: !canEdit,
          },
        ]}
      />,
    );
  }
  if (orphanKeys.length > 0) {
    const count = orphanKeys.length;
    lines.push(
      <ReviewLine
        key="orphans"
        kind="decisionOrphans"
        tone="info"
        text={
          count === 1
            ? `1 decision names a record that is no longer in the input (${orphanKeys[0]}).`
            : `${count} decisions name records that are no longer in the input.`
        }
        actions={[
          {
            label: "Remove orphans",
            onClick: onPruneOrphans,
            disabled: !canEdit,
          },
        ]}
      />,
    );
  }
  if (lines.length === 0) return null;
  return <>{lines}</>;
}
