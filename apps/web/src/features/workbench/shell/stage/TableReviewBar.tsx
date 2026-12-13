"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover } from "@base-ui/react/popover";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Layers,
  MessageSquare,
  MessageSquareText,
  Search,
  Undo2,
  X,
} from "lucide-react";
import useSWR from "swr";

import { Button, IconButton } from "@/components/ui/button";
import { TextArea, TextInput } from "@/components/ui/field";
import {
  Menu,
  MenuContent,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@/components/ui/menu";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { phoneTouch } from "@/components/ui/touch-target";
import { getArtifactTableSchema, type ArtifactRef } from "@/lib/api";
import { layers } from "@/lib/stylex/layers.stylex";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { usePaneSubHeaderPlacement } from "../../artifacts/presentation/pane-chrome-context";
import type {
  DecisionStatus,
  SharedEditConflict,
} from "../../artifacts/presentation/shared-record-edit-reducer";
import { ReviewLine } from "../review/ReviewLine";
import type {
  DecisionQueueCandidate,
  DecisionQueueCounts,
  DecisionQueueFilter,
  DecisionQueueItem,
} from "./decision-queue-model";

export type { DecisionQueueCounts, DecisionQueueFilter };

interface FilterEntry {
  readonly value: DecisionQueueFilter;
  readonly label: string;
  readonly count: number;
}

/** The filters in the order the review bar draws them. New data only while there is some. */
export function decisionQueueFilters(
  counts: DecisionQueueCounts,
  current: DecisionQueueFilter,
): readonly FilterEntry[] {
  const entries: FilterEntry[] = [
    { value: "pending", label: "Pending", count: counts.pending },
    { value: "verified", label: "Verified", count: counts.verified },
    { value: "rejected", label: "Rejected", count: counts.rejected },
  ];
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

/**
 * The pending queue is empty and nothing hides rows: every record has a
 * decision. Rows with new source data still wait for one.
 */
export function isReviewComplete(
  counts: DecisionQueueCounts,
  filter: DecisionQueueFilter,
  searchQuery: string,
): boolean {
  if (filter !== "pending" || searchQuery.trim() !== "") return false;
  return counts.all > 0 && counts.pending === 0 && counts.newData === 0;
}

export type ReviewProgressPart =
  "verified" | "rejected" | "new_data" | "pending";

export interface ReviewProgress {
  /** Rows with a decision that still holds: verified or rejected, without new data. */
  readonly decided: number;
  readonly total: number;
  /** The meter's parts in drawing order, each with its share of the rows. Empty parts are left out. */
  readonly parts: readonly { part: ReviewProgressPart; count: number }[];
}

/**
 * How much of the table has been decided, for the meter. A row with new data is
 * still verified or rejected in `counts`, so the meter draws it apart, out of
 * the verified rows first: it waits for a second look and is not decided.
 */
export function reviewProgress(counts: DecisionQueueCounts): ReviewProgress {
  const newFromVerified = Math.min(counts.newData, counts.verified);
  const newFromRejected = Math.min(
    counts.newData - newFromVerified,
    counts.rejected,
  );
  const verified = counts.verified - newFromVerified;
  const rejected = counts.rejected - newFromRejected;
  const newData = newFromVerified + newFromRejected;
  const parts: { part: ReviewProgressPart; count: number }[] = [];
  if (verified > 0) parts.push({ part: "verified", count: verified });
  if (rejected > 0) parts.push({ part: "rejected", count: rejected });
  if (newData > 0) parts.push({ part: "new_data", count: newData });
  if (counts.pending > 0)
    parts.push({ part: "pending", count: counts.pending });
  return { decided: verified + rejected, total: counts.all, parts };
}

const s = stylex.create({
  // Outside a pane the bar is a strip of its own: padding, surface and rule.
  bar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
    paddingBlock: "6px",
    paddingInline: tokens.space3,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
  },
  // In `PaneShell`'s strip, which draws the padding, surface and rule: the bar
  // fills it and adds none, so the strip is one flat row and not a card in it.
  barRow: {
    flex: "1 1 auto",
    width: "100%",
    paddingBlock: 0,
    paddingInline: 0,
    borderBottomWidth: 0,
    backgroundColor: "transparent",
  },
  // Folded into the pane header: the header's row, padding and rule are the
  // bar's, so it keeps to one line and draws none of its own.
  barFolded: {
    flexGrow: 1,
    flexWrap: "nowrap",
    gap: tokens.space1,
    height: "100%",
    paddingBlock: 0,
    paddingInline: 0,
    borderBottomWidth: 0,
    backgroundColor: "transparent",
  },
  group: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    minWidth: 0,
  },
  meterButton: {
    gap: "6px",
    paddingInline: "6px",
  },
  meterButtonFolded: {
    paddingInline: "4px",
  },
  meterTrackFolded: {
    width: "56px",
  },
  meterTrack: {
    display: "flex",
    gap: "1px",
    flexShrink: 0,
    width: "64px",
    height: "6px",
    overflow: "hidden",
    borderRadius: "999px",
    backgroundColor: tokens.colorSurfaceSunken,
    boxShadow: `inset 0 0 0 1px ${tokens.colorBorder}`,
  },
  meterPart: (count: number) => ({
    flexGrow: count,
    flexBasis: 0,
    minWidth: "2px",
  }),
  meterLabel: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space1,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorText,
  },
  meterFilterName: {
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  meterCount: {
    color: tokens.colorMuted,
  },
  meterComplete: {
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  meterChevron: {
    flexShrink: 0,
    marginInlineStart: "-2px",
    color: tokens.colorSubtle,
  },
  swatch: {
    display: "inline-block",
    flexShrink: 0,
    width: "8px",
    height: "8px",
    borderRadius: "2px",
  },
  verified: { backgroundColor: tokens.colorSuccess },
  rejected: { backgroundColor: tokens.colorDanger, opacity: 0.8 },
  new_data: { backgroundColor: tokens.colorWarning },
  pending: {
    backgroundColor: tokens.colorSurfaceSunken,
    boxShadow: `inset 0 0 0 1px ${tokens.colorBorderStrong}`,
  },
  // A filter other than Pending lights its own part and dims the rest.
  meterPartDimmed: { opacity: 0.3 },
  // Whole-table progress on the left of it, the walk through the queue on the right.
  divider: {
    flexShrink: 0,
    width: "1px",
    height: "14px",
    backgroundColor: tokens.colorBorder,
  },
  // A part of the meter's track: pending is the track itself showing through.
  pendingPart: { backgroundColor: "transparent" },
  allSwatch: { backgroundColor: "transparent" },
  breakdownRow: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorText,
  },
  breakdownHint: {
    marginTop: "2px",
    color: tokens.colorSubtle,
  },
  menuCount: {
    fontVariantNumeric: "tabular-nums",
  },
  searchWrap: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    width: "160px",
    minWidth: "110px",
  },
  searchPopup: {
    width: "220px",
    padding: tokens.space1,
    outline: "none",
  },
  searchPopupWrap: {
    width: "100%",
  },
  searchIcon: {
    position: "absolute",
    left: "8px",
    color: tokens.colorSubtle,
    pointerEvents: "none",
  },
  searchInput: {
    height: "22px",
    paddingLeft: "24px",
    paddingRight: "24px",
    fontSize: tokens.fontSizeXs,
  },
  searchClear: {
    position: "absolute",
    right: "1px",
  },
  pager: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    flexShrink: 0,
  },
  pagerLabel: {
    minWidth: "6ch",
    textAlign: "center",
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    color: tokens.colorMuted,
  },
  // The decision buttons keep the right edge, on a wrapped line as well.
  actions: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    flexShrink: 0,
    flexWrap: "wrap",
    marginLeft: "auto",
  },
  actionsFolded: {
    flexWrap: "nowrap",
  },
  // The row loop (Note, Reset, Reject, Approve) on its left, the session's
  // commit (Save) on its right.
  actionsDivider: {
    flexShrink: 0,
    width: "1px",
    height: "16px",
    marginInline: "4px",
    backgroundColor: tokens.colorBorderStrong,
  },
  // Reject stays a ghost beside the one filled button, tinted toward danger so
  // the two read as opposite answers; the tint deepens under the pointer.
  reject: {
    color: {
      default: `color-mix(in srgb, ${tokens.colorDanger} 72%, ${tokens.colorText})`,
      ":hover:not(:disabled)": tokens.colorDanger,
      ":disabled": tokens.colorTextDisabled,
    },
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorDangerHover,
    },
  },
  // The decision's key, as quiet text inside its button: no cap, no frame.
  // A touch screen has no keyboard to press it on.
  keyHint: {
    display: {
      default: "inline",
      "@media (pointer: coarse)": "none",
    },
    marginInlineStart: "2px",
    fontFamily: tokens.fontMono,
    fontSize: "10px",
    fontWeight: 400,
    lineHeight: 1,
    opacity: 0.55,
  },
  // Save carries what it would keep: an amber mark, the word, the count.
  save: {
    gap: "6px",
  },
  saveDot: {
    flexShrink: 0,
    width: "6px",
    height: "6px",
    borderRadius: "999px",
    backgroundColor: tokens.colorLinked,
  },
  saveCount: {
    fontVariantNumeric: "tabular-nums",
    fontWeight: 600,
  },
  visuallyHidden: {
    position: "absolute",
    width: "1px",
    height: "1px",
    padding: 0,
    margin: "-1px",
    overflow: "hidden",
    clip: "rect(0, 0, 0, 0)",
    whiteSpace: "nowrap",
    borderWidth: 0,
  },
  doneMark: {
    color: tokens.colorSuccess,
    flexShrink: 0,
  },
  noteDot: {
    width: "6px",
    height: "6px",
    borderRadius: "999px",
    backgroundColor: tokens.colorInfo,
    flexShrink: 0,
  },
  popoverPositioner: {
    zIndex: layers.popups,
  },
  popoverPopup: {
    width: "min(320px, calc(100vw - 24px))",
    padding: tokens.space3,
    display: "grid",
    gap: tokens.space2,
    outline: "none",
  },
  popoverTitle: {
    margin: 0,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  candidateList: {
    display: "grid",
    gap: "4px",
    maxHeight: "220px",
    overflowY: "auto",
  },
  candidateItem: {
    display: "grid",
    gap: "2px",
    padding: "6px 8px",
    borderRadius: tokens.radiusMd,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    backgroundColor: {
      default: tokens.colorSurface,
      ":hover": tokens.colorHover,
    },
    textAlign: "left",
    cursor: "pointer",
    color: tokens.colorText,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeXs,
  },
  candidateItemPicked: {
    borderColor: tokens.colorAccentBorder,
    backgroundColor: tokens.colorAccentSoft,
  },
  candidateLabel: {
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  candidateMeta: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: tokens.space2,
    color: tokens.colorMuted,
    fontSize: "10px",
    fontVariantNumeric: "tabular-nums",
  },
  keyPrompt: {
    display: "grid",
    justifyItems: "center",
    alignContent: "center",
    gap: tokens.space3,
    height: "100%",
    padding: tokens.space6,
    boxSizing: "border-box",
    maxWidth: "460px",
    marginInline: "auto",
    textAlign: "center",
  },
  keyPromptTitle: {
    margin: 0,
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  keyPromptBody: {
    margin: 0,
    fontSize: tokens.fontSizeSm,
    lineHeight: tokens.lineHeightBody,
    color: tokens.colorMuted,
  },
  keyPromptControls: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.space2,
    width: "100%",
  },
  keyPromptSelect: {
    minWidth: "200px",
    textAlign: "left",
  },
});

export interface TableReviewBarProps {
  readonly compact?: boolean;
  readonly filter: DecisionQueueFilter;
  readonly counts: DecisionQueueCounts;
  readonly onFilterChange: (filter: DecisionQueueFilter) => void;
  readonly searchQuery: string;
  readonly onSearchChange: (query: string) => void;
  readonly index: number;
  readonly total: number;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly activeItem: DecisionQueueItem | null;
  readonly canEdit: boolean;
  readonly dirtyCount: number;
  readonly saving: boolean;
  readonly canAutoUpdateDownstream?: boolean;
  readonly onSave: () => void;
  /** Approve and Reject move on to the next row; the tooltips say so. */
  readonly autoAdvance?: boolean;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly onSetNote: (note: string) => void;
  readonly onPickCandidate: (candidate: DecisionQueueCandidate) => void;
  readonly onRevert: () => void;
  readonly onDiscardDraft: () => void;
}

const PART_NOUN: Record<ReviewProgressPart, string> = {
  verified: "verified",
  rejected: "rejected",
  new_data: "new data",
  pending: "pending",
};

interface ReviewProgressMenuProps {
  readonly folded: boolean;
  readonly counts: DecisionQueueCounts;
  readonly filter: DecisionQueueFilter;
  readonly reviewComplete: boolean;
  readonly onFilterChange: (filter: DecisionQueueFilter) => void;
}

/**
 * The queue filter, drawn as how far the review has come: a segmented meter and
 * a count, the breakdown on hover, the filters in a menu on click. While a
 * filter other than Pending is chosen the count names it, so a filtered table
 * never passes for the whole queue.
 */
function ReviewProgressMenu({
  folded,
  counts,
  filter,
  reviewComplete,
  onFilterChange,
}: ReviewProgressMenuProps) {
  const [open, setOpen] = React.useState(false);
  const filters = decisionQueueFilters(counts, filter);
  const progress = reviewProgress(counts);
  const active = filters.find((entry) => entry.value === filter);
  const filtered = filter !== "pending";
  const dimmed = (part: ReviewProgressPart) =>
    filtered && filter !== "all" && part !== filter;

  const label = reviewComplete ? (
    <span data-decision-progress-label="" {...stylex.props(s.meterLabel)}>
      <Check size={12} aria-hidden="true" {...stylex.props(s.doneMark)} />
      <span {...stylex.props(s.meterComplete)}>Complete</span>
    </span>
  ) : filtered && active ? (
    <span data-decision-progress-label="" {...stylex.props(s.meterLabel)}>
      <span {...stylex.props(s.meterFilterName)}>{active.label}</span>
      <span {...stylex.props(s.meterCount)}>{active.count}</span>
    </span>
  ) : (
    <span data-decision-progress-label="" {...stylex.props(s.meterLabel)}>
      {`${progress.decided}/${progress.total}`}
    </span>
  );

  const summary = reviewComplete
    ? "Review complete"
    : filtered && active
      ? `Showing ${active.label.toLocaleLowerCase()} rows (${active.count})`
      : `${progress.decided} of ${progress.total} decided`;

  const breakdown = (
    <>
      {(["verified", "rejected", "pending", "new_data"] as const).map(
        (part) => {
          const count =
            part === "verified"
              ? counts.verified
              : part === "rejected"
                ? counts.rejected
                : part === "pending"
                  ? counts.pending
                  : counts.newData;
          if (part === "new_data" && count === 0) return null;
          return (
            <span key={part} {...stylex.props(s.breakdownRow)}>
              <span {...stylex.props(s.swatch, s[part])} />
              {`${count} ${PART_NOUN[part]}`}
            </span>
          );
        },
      )}
      <span {...stylex.props(s.breakdownHint)}>Click to filter rows</span>
    </>
  );

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <Tooltip
        label={reviewComplete ? "Review complete" : "Review progress"}
        detail={breakdown}
        side="bottom"
        disabled={open}
      >
        <MenuTrigger
          render={
            <Button
              variant={filtered ? "soft" : "ghost"}
              size="xs"
              aria-label={`Filter rows: ${summary}`}
              data-decision-filter-menu=""
              data-active-filter={filter}
              xstyle={[s.meterButton, folded && s.meterButtonFolded]}
            />
          }
        >
          <span
            data-decision-progress=""
            aria-hidden="true"
            {...stylex.props(s.meterTrack, folded && s.meterTrackFolded)}
          >
            {progress.parts.map(({ part, count }) => (
              <span
                key={part}
                data-part={part}
                {...stylex.props(
                  s.meterPart(count),
                  part === "pending" ? s.pendingPart : s[part],
                  dimmed(part) && s.meterPartDimmed,
                )}
              />
            ))}
          </span>
          {label}
          {folded ? null : (
            <ChevronDown
              size={11}
              aria-hidden="true"
              {...stylex.props(s.meterChevron)}
            />
          )}
        </MenuTrigger>
      </Tooltip>
      <MenuContent align="start" aria-label="Filter rows">
        <MenuRadioGroup
          value={filter}
          onValueChange={(value) =>
            onFilterChange(value as DecisionQueueFilter)
          }
        >
          {filters.map((entry) => (
            <MenuRadioItem
              key={entry.value}
              value={entry.value}
              data-decision-filter={entry.value}
              icon={
                <span
                  {...stylex.props(
                    s.swatch,
                    entry.value === "all" ? s.allSwatch : s[entry.value],
                  )}
                />
              }
              hint={<span {...stylex.props(s.menuCount)}>{entry.count}</span>}
            >
              {entry.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

interface ReviewSearchProps {
  readonly query: string;
  readonly folded: boolean;
  readonly onChange: (query: string) => void;
}

/**
 * The row filter: an icon until it is wanted, so the bar does not keep a wide
 * empty field. On a row of its own it opens in place and stays open while it
 * holds text. Up in the header, where every px is spoken for, it opens in a
 * popover, and the icon stays tinted while a filter holds.
 */
function ReviewSearch({ query, folded, onChange }: ReviewSearchProps) {
  const [open, setOpen] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const toggleRef = React.useRef<HTMLButtonElement>(null);
  const focusOnMount = React.useRef<"input" | "toggle" | null>(null);
  const expanded = open || query !== "";

  React.useEffect(() => {
    if (folded) return;
    const target = focusOnMount.current;
    focusOnMount.current = null;
    if (target === "input") inputRef.current?.focus();
    if (target === "toggle") toggleRef.current?.focus();
  }, [expanded, folded]);

  const clear = () => {
    focusOnMount.current = "toggle";
    onChange("");
    setOpen(false);
  };

  const field = (
    <div {...stylex.props(s.searchWrap, folded && s.searchPopupWrap)}>
      <Search size={12} aria-hidden="true" {...stylex.props(s.searchIcon)} />
      <TextInput
        ref={inputRef}
        aria-label="Filter review rows"
        placeholder="Filter rows…"
        size="dense"
        value={query}
        xstyle={s.searchInput}
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => {
          if (!folded && query === "") setOpen(false);
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (folded && (event.key === "Escape" || event.key === "Enter")) {
            setOpen(false);
          } else if (event.key === "Escape") {
            clear();
          }
        }}
      />
      {query ? (
        <span {...stylex.props(s.searchClear)}>
          <IconButton label="Clear row filter" size="xs" onClick={clear}>
            <X size={12} aria-hidden="true" />
          </IconButton>
        </span>
      ) : null}
    </div>
  );

  if (folded) {
    const filtering = query.trim() !== "";
    return (
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          render={
            <IconButton
              label={
                filtering
                  ? `Filter rows by name: ${query}`
                  : "Filter rows by name"
              }
              size="xs"
              variant={filtering ? "soft" : "ghost"}
              data-decision-search-toggle=""
              data-filtering={filtering ? "" : undefined}
            />
          }
        >
          <Search size={13} aria-hidden="true" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner
            side="bottom"
            align="start"
            sideOffset={6}
            {...stylex.props(s.popoverPositioner)}
          >
            <Popover.Popup
              initialFocus={inputRef}
              {...stylex.props(overlay.popup, s.searchPopup)}
            >
              {field}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    );
  }

  if (!expanded) {
    return (
      <IconButton
        ref={toggleRef}
        label="Filter rows by name"
        size="xs"
        tooltip="kit"
        data-decision-search-toggle=""
        onClick={() => {
          focusOnMount.current = "input";
          setOpen(true);
        }}
      >
        <Search size={13} aria-hidden="true" />
      </IconButton>
    );
  }

  return field;
}

export function TableReviewBar({
  compact = false,
  filter,
  counts,
  onFilterChange,
  searchQuery,
  onSearchChange,
  index,
  total,
  onPrev,
  onNext,
  activeItem,
  canEdit,
  dirtyCount,
  saving,
  canAutoUpdateDownstream = false,
  onSave,
  autoAdvance = true,
  onApprove,
  onReject,
  onSetNote,
  onPickCandidate,
  onRevert,
  onDiscardDraft,
}: TableReviewBarProps) {
  const placement = usePaneSubHeaderPlacement();
  // Up in the pane header the bar shares one 36px row with the title and the
  // pane's tools: Note, Reset and Candidates are icons.
  const folded = placement === "header";
  const position = total === 0 || index < 0 ? 0 : index + 1;
  const hasActiveItem = activeItem !== null;
  // Save shows only while it has something to keep: the bar must not offer a
  // disabled Save beside a project bar that says everything is saved.
  const showSave = canEdit && (dirtyCount > 0 || saving);
  const saveLabel = saving
    ? "Saving…"
    : canAutoUpdateDownstream
      ? "Save & update"
      : "Save";
  // Nothing is left to decide: the per-row tools give way, and the meter says so.
  const reviewComplete = isReviewComplete(counts, filter, searchQuery);
  const activeNote = activeItem?.decision?.note ?? "";
  const showCandidates =
    activeItem !== null &&
    activeItem.mode === "candidate_groups" &&
    activeItem.candidates.length > 0;
  const pickedCandidateId = activeItem?.decision?.pickedCandidate ?? null;
  const canRevert =
    canEdit && activeItem !== null && activeItem.decision !== null;
  // One word for both, so it never reads as dropping every unsaved decision;
  // the tooltip says which of the two it does to this row.
  const revertLabel = activeItem?.isDirty
    ? "Reset: undo unsaved edits on this row"
    : "Reset: set this row back to pending";
  const showDecisions = !reviewComplete;
  // Something of the row loop is drawn left of Save, so a rule parts them.
  const showRowLoop =
    showCandidates || hasActiveItem || canRevert || showDecisions;
  const keyHint = (key: string) =>
    compact ? null : (
      <span aria-hidden="true" {...stylex.props(s.keyHint)}>
        {key}
      </span>
    );

  return (
    <div
      role="toolbar"
      aria-label="Review decisions"
      data-table-review-bar=""
      data-placement={placement}
      {...stylex.props(
        s.bar,
        placement === "row" && s.barRow,
        folded && s.barFolded,
      )}
    >
      <div {...stylex.props(s.group)}>
        <ReviewProgressMenu
          folded={folded}
          counts={counts}
          filter={filter}
          reviewComplete={reviewComplete}
          onFilterChange={onFilterChange}
        />
        {reviewComplete && total === 0 ? null : (
          <span
            aria-hidden="true"
            data-decision-divider=""
            {...stylex.props(s.divider)}
          />
        )}
        {reviewComplete ? (
          <span
            role="status"
            data-decision-complete=""
            {...stylex.props(s.visuallyHidden)}
          >
            {[
              "Review complete",
              `${counts.verified} verified`,
              counts.rejected > 0 ? `${counts.rejected} rejected` : null,
            ]
              .filter(Boolean)
              .join(", ")}
          </span>
        ) : (
          <ReviewSearch
            query={searchQuery}
            folded={folded}
            onChange={onSearchChange}
          />
        )}

        {total === 0 ? null : (
          <span {...stylex.props(s.pager)}>
            <IconButton
              label="Previous record"
              size="xs"
              tooltip="kit"
              shortcut="K"
              disabled={total === 0 || index <= 0}
              onClick={onPrev}
            >
              <ChevronLeft size={14} aria-hidden="true" />
            </IconButton>
            <span
              aria-live="polite"
              data-decision-position=""
              {...stylex.props(s.pagerLabel)}
            >
              {`${position} / ${total}`}
            </span>
            <IconButton
              label="Next record"
              size="xs"
              tooltip="kit"
              shortcut="J"
              disabled={total === 0 || index >= total - 1}
              onClick={onNext}
            >
              <ChevronRight size={14} aria-hidden="true" />
            </IconButton>
          </span>
        )}
      </div>

      <div {...stylex.props(s.actions, folded && s.actionsFolded)}>
        {showCandidates && activeItem ? (
          <Popover.Root>
            <Popover.Trigger
              render={
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={
                    folded
                      ? `Candidates (${activeItem.candidates.length})`
                      : undefined
                  }
                  title={folded ? "Candidates" : undefined}
                  data-decision-candidates=""
                />
              }
            >
              <Layers size={13} aria-hidden="true" />
              {folded
                ? activeItem.candidates.length
                : `Candidates (${activeItem.candidates.length})`}
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner
                side="bottom"
                align="end"
                sideOffset={6}
                {...stylex.props(s.popoverPositioner)}
              >
                <Popover.Popup {...stylex.props(overlay.popup, s.popoverPopup)}>
                  <p {...stylex.props(s.popoverTitle)}>
                    Candidates for {activeItem.title}
                  </p>
                  <div {...stylex.props(s.candidateList)}>
                    {activeItem.candidates.map((candidate) => {
                      const picked = candidate.id === pickedCandidateId;
                      return (
                        <button
                          key={candidate.id}
                          type="button"
                          disabled={!canEdit}
                          {...stylex.props(
                            s.candidateItem,
                            picked ? s.candidateItemPicked : null,
                          )}
                          onClick={() => onPickCandidate(candidate)}
                        >
                          <span {...stylex.props(s.candidateLabel)}>
                            {candidate.label}
                          </span>
                          <span {...stylex.props(s.candidateMeta)}>
                            {candidate.source ? (
                              <span>{candidate.source}</span>
                            ) : null}
                            {candidate.lat !== null &&
                            candidate.lon !== null ? (
                              <span>{`${candidate.lat.toFixed(5)}, ${candidate.lon.toFixed(5)}`}</span>
                            ) : null}
                            {candidate.distanceKm !== null ? (
                              <span>{`${candidate.distanceKm.toFixed(1)} km`}</span>
                            ) : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
        ) : null}

        {hasActiveItem ? (
          <Popover.Root>
            <Popover.Trigger
              render={
                folded ? (
                  <IconButton
                    label={activeNote ? "Note (has text)" : "Note"}
                    size="xs"
                    data-decision-note-trigger=""
                  />
                ) : (
                  <Button
                    variant="ghost"
                    size="xs"
                    data-decision-note-trigger=""
                  />
                )
              }
            >
              {folded ? (
                activeNote ? (
                  <MessageSquareText size={13} aria-hidden="true" />
                ) : (
                  <MessageSquare size={13} aria-hidden="true" />
                )
              ) : (
                <>
                  <MessageSquare size={13} aria-hidden="true" />
                  Note
                  {activeNote ? (
                    <span aria-label="Has note" {...stylex.props(s.noteDot)} />
                  ) : null}
                </>
              )}
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner
                side="bottom"
                align="end"
                sideOffset={6}
                {...stylex.props(s.popoverPositioner)}
              >
                <Popover.Popup {...stylex.props(overlay.popup, s.popoverPopup)}>
                  <p {...stylex.props(s.popoverTitle)}>
                    Note for {activeItem.title}
                  </p>
                  <TextArea
                    aria-label="Decision note"
                    placeholder="Add a note for this row…"
                    readOnly={!canEdit}
                    rows={3}
                    value={activeNote}
                    onChange={(event) => onSetNote(event.target.value)}
                    onKeyDown={(event) => event.stopPropagation()}
                  />
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
        ) : null}

        {canRevert ? (
          folded ? (
            <IconButton
              label={revertLabel}
              size="xs"
              tooltip="kit"
              data-decision-revert=""
              onClick={activeItem?.isDirty ? onDiscardDraft : onRevert}
            >
              <Undo2 size={13} aria-hidden="true" />
            </IconButton>
          ) : (
            <Tooltip label={revertLabel}>
              <Button
                variant="ghost"
                size="xs"
                data-decision-revert=""
                onClick={activeItem?.isDirty ? onDiscardDraft : onRevert}
              >
                <Undo2 size={13} aria-hidden="true" />
                Reset
              </Button>
            </Tooltip>
          )
        ) : null}

        {showDecisions ? (
          <>
            <Tooltip
              label={autoAdvance ? "Reject row and move to next" : "Reject row"}
              shortcut="R"
            >
              <Button
                variant="ghost"
                size="xs"
                xstyle={[s.reject, phoneTouch.rail]}
                disabled={!canEdit || !hasActiveItem}
                aria-keyshortcuts="R"
                data-decision-reject=""
                onClick={onReject}
              >
                <X size={13} aria-hidden="true" />
                Reject
                {keyHint("R")}
              </Button>
            </Tooltip>

            <Tooltip
              label={
                autoAdvance ? "Approve row and move to next" : "Approve row"
              }
              shortcut="X"
            >
              <Button
                variant="primary"
                size="xs"
                xstyle={phoneTouch.rail}
                disabled={!canEdit || !hasActiveItem}
                aria-keyshortcuts="X"
                data-decision-approve=""
                onClick={onApprove}
              >
                <Check size={13} aria-hidden="true" />
                Approve
                {keyHint("X")}
              </Button>
            </Tooltip>
          </>
        ) : null}

        {showSave && showRowLoop ? (
          <span
            aria-hidden="true"
            data-decision-actions-divider=""
            {...stylex.props(s.actionsDivider)}
          />
        ) : null}

        {showSave ? (
          <Tooltip
            label={
              canAutoUpdateDownstream
                ? "Save decisions and refresh downstream views"
                : "Save decisions"
            }
            shortcut="⌘S"
          >
            <Button
              variant={reviewComplete ? "primary" : "secondary"}
              size="xs"
              xstyle={[s.save, phoneTouch.rail]}
              disabled={saving}
              aria-label={
                dirtyCount > 0
                  ? `${saveLabel} ${dirtyCount} unsaved ${dirtyCount === 1 ? "decision" : "decisions"}`
                  : saveLabel
              }
              aria-keyshortcuts="Meta+S Control+S"
              data-decision-save=""
              onClick={onSave}
            >
              <span aria-hidden="true" {...stylex.props(s.saveDot)} />
              <span data-decision-save-label="">{saveLabel}</span>
              {dirtyCount > 0 ? (
                <span data-decision-unsaved="" {...stylex.props(s.saveCount)}>
                  {dirtyCount}
                </span>
              ) : null}
            </Button>
          </Tooltip>
        ) : null}
      </div>
    </div>
  );
}

// --- Inline key-column prompt (replaces graph-topology modal) ----------------

export interface MissingKeyColumnPromptProps {
  readonly workspaceId: string;
  readonly itemsArtifactRef: ArtifactRef;
  readonly canEdit: boolean;
  readonly onPickKeyColumn?: (columnId: string) => void;
  readonly onOpenNodeSettings?: () => void;
}

/**
 * Shown inside the review pane only when no unique identity column could be
 * inferred automatically. Asks one plain question about row identity — never
 * about graph topology or fork vs inline.
 */
export function MissingKeyColumnPrompt({
  workspaceId,
  itemsArtifactRef,
  canEdit,
  onPickKeyColumn,
  onOpenNodeSettings,
}: MissingKeyColumnPromptProps) {
  const { data: schema } = useSWR(
    [
      "table-artifact-schema",
      workspaceId,
      itemsArtifactRef.artifact_id,
    ] as const,
    ([, wsId, artId]) => getArtifactTableSchema(wsId, artId),
  );
  const [selectedColumn, setSelectedColumn] = React.useState<string | null>(
    null,
  );
  const options = React.useMemo(
    () =>
      (schema?.columns ?? []).map((column) => ({
        value: column.id,
        label: column.title ? `${column.title} (${column.id})` : column.id,
      })),
    [schema?.columns],
  );
  const chosen = selectedColumn ?? options[0]?.value ?? null;

  return (
    <div data-decision-unconfigured="" {...stylex.props(s.keyPrompt)}>
      <h2 {...stylex.props(s.keyPromptTitle)}>Choose a row identifier</h2>
      <p {...stylex.props(s.keyPromptBody)}>
        Which column identifies each row if you re-run earlier steps?
      </p>
      {canEdit && onPickKeyColumn && options.length > 0 ? (
        <div {...stylex.props(s.keyPromptControls)}>
          <Select
            aria-label="Row identifier column"
            size="sm"
            value={chosen}
            options={options}
            xstyle={s.keyPromptSelect}
            onValueChange={setSelectedColumn}
          />
          <Button
            variant="primary"
            size="sm"
            disabled={!chosen}
            data-pick-key-column-confirm=""
            onClick={() => {
              if (chosen) onPickKeyColumn(chosen);
            }}
          >
            Start reviewing
          </Button>
        </div>
      ) : null}
      {onOpenNodeSettings ? (
        <Button variant="secondary" size="xs" onClick={onOpenNodeSettings}>
          Open step settings
        </Button>
      ) : null}
    </div>
  );
}

// --- Banners -----------------------------------------------------------------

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
  readonly saveError: string | null;
  readonly onRetrySave: () => void;
  readonly conflict: SharedEditConflict | null;
  readonly onResolveConflict: (choice: "keep_mine" | "use_theirs") => void;
  readonly orphanKeys: readonly string[];
  readonly onPruneOrphans: () => void;
  readonly activeItemHasNewData: boolean;
  readonly onKeepDecisionForNewData: () => void;
  readonly onRevertDecision: () => void;
}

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
