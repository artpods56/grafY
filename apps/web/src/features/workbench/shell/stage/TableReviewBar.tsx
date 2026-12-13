"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover } from "@base-ui/react/popover";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Layers,
  MessageSquare,
  MessageSquareText,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import useSWR from "swr";

import { Button, IconButton } from "@/components/ui/button";
import { TextArea, TextInput } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { phoneTouch } from "@/components/ui/touch-target";
import { getArtifactTableSchema, type ArtifactRef } from "@/lib/api";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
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

const s = stylex.create({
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
  // Folded into the pane header: the header's row, padding and rule are the
  // bar's, so it keeps to one line and draws none of its own.
  barFolded: {
    flexGrow: 1,
    flexWrap: "nowrap",
    height: "100%",
    paddingBlock: 0,
    paddingInline: tokens.space2,
    borderBottomWidth: 0,
    backgroundColor: "transparent",
  },
  group: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    minWidth: 0,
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
  filterSelect: {
    display: { default: "block", [breakpoints.roomy]: "none" },
  },
  filterSelectAlways: {
    display: "block",
  },
  searchWrap: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    width: "160px",
    minWidth: "110px",
  },
  searchWrapFolded: {
    width: "120px",
  },
  searchIcon: {
    position: "absolute",
    left: "8px",
    color: tokens.colorSubtle,
    pointerEvents: "none",
  },
  searchInput: {
    height: "26px",
    paddingLeft: "26px",
    paddingRight: "24px",
    fontSize: tokens.fontSizeXs,
  },
  searchClear: {
    position: "absolute",
    right: "2px",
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
  spacer: {
    flexGrow: 1,
    minWidth: tokens.space1,
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    flexShrink: 0,
    flexWrap: "wrap",
  },
  actionsFolded: {
    flexWrap: "nowrap",
  },
  // A plain word in the warning colour: the decisions Save would keep.
  unsaved: {
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    color: tokens.colorWarning,
  },
  // Unsaved count and Save read as one thing, apart from the row actions.
  saveGroup: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space2,
    marginInlineStart: tokens.space2,
  },
  done: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
    marginInlineStart: tokens.space2,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
  },
  doneTitle: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space1,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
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
  readonly onApproveAndNext: () => void;
  readonly onReject: () => void;
  readonly onSetNote: (note: string) => void;
  readonly onPickCandidate: (candidate: DecisionQueueCandidate) => void;
  readonly onRevert: () => void;
  readonly onDiscardDraft: () => void;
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
  onApproveAndNext,
  onReject,
  onSetNote,
  onPickCandidate,
  onRevert,
  onDiscardDraft,
}: TableReviewBarProps) {
  // Up in the pane header the bar shares one 36px row with the title and the
  // pane's tools: the filter is a select, and Note and Reset are icons.
  const folded = usePaneSubHeaderPlacement() === "header";
  const filterAsSelect = compact || folded;
  const filters = decisionQueueFilters(counts, filter);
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
  // Nothing is left to decide: the per-row tools give way to a summary.
  const reviewComplete = isReviewComplete(counts, filter, searchQuery);
  const activeNote = activeItem?.decision?.note ?? "";
  const showCandidates =
    activeItem !== null &&
    activeItem.mode === "candidate_groups" &&
    activeItem.candidates.length > 0;
  const pickedCandidateId = activeItem?.decision?.pickedCandidate ?? null;
  const canRevert =
    canEdit && activeItem !== null && activeItem.decision !== null;

  return (
    <div
      role="toolbar"
      aria-label="Review decisions"
      data-table-review-bar=""
      data-placement={folded ? "header" : "row"}
      {...stylex.props(s.bar, folded && s.barFolded)}
    >
      <div {...stylex.props(s.group)}>
        {filterAsSelect ? null : (
          <div
            role="group"
            aria-label="Filter queue"
            {...stylex.props(s.chips)}
          >
            {filters.map((entry) => {
              const active = entry.value === filter;
              return (
                <Button
                  key={entry.value}
                  variant={active ? "soft" : "ghost"}
                  size="xs"
                  aria-pressed={active}
                  data-decision-filter={entry.value}
                  onClick={() => onFilterChange(entry.value)}
                >
                  {entry.label}
                  <span {...stylex.props(s.chipCount)}>{entry.count}</span>
                </Button>
              );
            })}
          </div>
        )}
        <div
          {...stylex.props(
            filterAsSelect ? s.filterSelectAlways : s.filterSelect,
          )}
        >
          <Select
            aria-label="Filter queue"
            size={folded ? "sm" : "dense"}
            block={false}
            value={filter}
            options={filters.map((entry) => ({
              value: entry.value,
              label: `${entry.label} (${entry.count})`,
            }))}
            onValueChange={(value) =>
              onFilterChange(value as DecisionQueueFilter)
            }
          />
        </div>

        {reviewComplete ? (
          <span
            role="status"
            data-decision-complete=""
            {...stylex.props(s.done)}
          >
            <span {...stylex.props(s.doneTitle)}>
              <Check
                size={13}
                aria-hidden="true"
                {...stylex.props(s.doneMark)}
              />
              Review complete
            </span>
            <span>{`${counts.verified} verified`}</span>
            {counts.rejected > 0 ? (
              <span>{`${counts.rejected} rejected`}</span>
            ) : null}
          </span>
        ) : (
          <div {...stylex.props(s.searchWrap, folded && s.searchWrapFolded)}>
            <Search
              size={12}
              aria-hidden="true"
              {...stylex.props(s.searchIcon)}
            />
            <TextInput
              aria-label="Filter review rows"
              placeholder="Filter rows…"
              size="dense"
              value={searchQuery}
              xstyle={s.searchInput}
              onChange={(event) => onSearchChange(event.target.value)}
              onKeyDown={(event) => event.stopPropagation()}
            />
            {searchQuery ? (
              <span {...stylex.props(s.searchClear)}>
                <IconButton
                  label="Clear row filter"
                  size="xs"
                  onClick={() => onSearchChange("")}
                >
                  <X size={12} aria-hidden="true" />
                </IconButton>
              </span>
            ) : null}
          </div>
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

      <span {...stylex.props(s.spacer)} />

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
                            {[
                              candidate.source,
                              candidate.lat !== null && candidate.lon !== null
                                ? `${candidate.lat.toFixed(5)}, ${candidate.lon.toFixed(5)}`
                                : null,
                              candidate.distanceKm !== null
                                ? `${candidate.distanceKm.toFixed(1)} km`
                                : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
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

        {canRevert && folded ? (
          <IconButton
            label={
              activeItem?.isDirty
                ? "Discard unsaved edits on this row"
                : "Reset this row back to Pending"
            }
            size="xs"
            tooltip="kit"
            data-decision-revert=""
            onClick={activeItem?.isDirty ? onDiscardDraft : onRevert}
          >
            <RotateCcw size={12} aria-hidden="true" />
          </IconButton>
        ) : canRevert ? (
          <Tooltip
            label={
              activeItem?.isDirty
                ? "Discard unsaved edits on this row"
                : "Reset this row back to Pending"
            }
          >
            <Button
              variant="ghost"
              size="xs"
              data-decision-revert=""
              onClick={activeItem?.isDirty ? onDiscardDraft : onRevert}
            >
              <RotateCcw size={12} aria-hidden="true" />
              {activeItem?.isDirty ? "Discard" : "Reset"}
            </Button>
          </Tooltip>
        ) : null}

        {reviewComplete ? null : (
          <>
            <Tooltip label="Reject active row">
              <Button
                variant="ghost"
                size="xs"
                xstyle={phoneTouch.rail}
                disabled={!canEdit || !hasActiveItem}
                data-decision-reject=""
                onClick={onReject}
              >
                <X size={13} aria-hidden="true" />
                Reject
              </Button>
            </Tooltip>

            <Tooltip label="Approve and go to the next row" shortcut="X">
              <Button
                variant="primary"
                size="xs"
                xstyle={phoneTouch.rail}
                disabled={!canEdit || !hasActiveItem}
                aria-keyshortcuts="X"
                data-decision-approve-next=""
                onClick={onApproveAndNext}
              >
                <Check size={13} aria-hidden="true" />
                {compact ? "Approve" : "Approve & next"}
              </Button>
            </Tooltip>
          </>
        )}

        {showSave ? (
          <span {...stylex.props(s.saveGroup)}>
            {dirtyCount > 0 && !saving ? (
              <span data-decision-unsaved="" {...stylex.props(s.unsaved)}>
                {`${dirtyCount} unsaved`}
              </span>
            ) : null}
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
                xstyle={phoneTouch.rail}
                disabled={saving}
                aria-keyshortcuts="Meta+S Control+S"
                data-decision-save=""
                onClick={onSave}
              >
                {saveLabel}
              </Button>
            </Tooltip>
          </span>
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
