"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, Search, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { TextArea, TextInput } from "@/components/ui/field";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { usePaneChrome } from "../../artifacts/presentation/pane-chrome-context";
import type {
  RecordDecision,
  RecordDraft,
} from "../../artifacts/presentation/shared-record-edit-reducer";
import type { DecisionQueueFilter } from "./DecisionQueueHeader";

// --- Props -------------------------------------------------------------------

export interface DecisionQueueColumn {
  readonly id: string;
  readonly title: string;
  readonly valueType?: string;
  readonly editable?: boolean;
}

export interface DecisionQueueCandidate {
  readonly id: string;
  /** Where the candidate came from: `Map OCR`, `GeoNames`, `Wikidata`, `SGKP`. */
  readonly source: string;
  readonly label: string;
  readonly lon: number | null;
  readonly lat: number | null;
  /** Distance from the record's reference point, when there is one. */
  readonly distanceKm?: number | null;
  readonly fields?: Readonly<Record<string, unknown>>;
}

export interface DecisionQueueItem {
  readonly key: string;
  readonly title: string;
  readonly subtitle?: string | null;
  readonly mode: "single_row" | "candidate_groups";
  readonly autoResolved: boolean;
  readonly hasNewData: boolean;
  readonly currentHash: string;
  readonly baseRow: Readonly<Record<string, unknown>>;
  readonly candidates: readonly DecisionQueueCandidate[];
  readonly decision: RecordDecision | RecordDraft | null;
  readonly isDirty: boolean;
  readonly effectiveLon: number | null;
  readonly effectiveLat: number | null;
}

export interface DecisionQueuePaneProps {
  /** The items the header's filter lets through, in queue order. */
  readonly items: readonly DecisionQueueItem[];
  /** The item in hand. It may sit outside `items` once the filter drops it. */
  readonly activeItem: DecisionQueueItem | null;
  readonly columns: readonly DecisionQueueColumn[];
  readonly canEdit: boolean;
  /** The header's filter, for the empty state's words. */
  readonly filter?: DecisionQueueFilter;
  readonly onShowAll?: () => void;
  /** Shown above the list when the pane is drawn outside a `PaneShell`. */
  readonly title?: string;

  readonly onSelectKey: (key: string) => void;
  readonly onPickCandidate: (
    item: DecisionQueueItem,
    candidate: DecisionQueueCandidate,
  ) => void;
  readonly onEditField: (
    item: DecisionQueueItem,
    columnId: string,
    value: unknown,
  ) => void;
  readonly onSetNote: (item: DecisionQueueItem, note: string) => void;
  readonly onApprove: (item: DecisionQueueItem) => void;
  readonly onReject: (item: DecisionQueueItem) => void;
  readonly onRevert: (key: string) => void;
  readonly onDiscardDraft: (key: string) => void;
}

// --- Row status --------------------------------------------------------------

export type DecisionQueueMark = "pending" | "done" | "rejected" | "attention";

export interface DecisionQueueRowStatus {
  readonly mark: DecisionQueueMark;
  readonly label: string;
}

const DECIDED_LABEL = {
  approved: "Approved",
  picked: "Picked",
  manual_pin: "Manual pin",
  edited: "Edited",
  rejected: "Rejected",
} as const;

/**
 * One row's mark and word. Unsaved work outranks new source data, which
 * outranks the decision itself; an undecided row is Auto when the pipeline
 * settled it and Pending otherwise.
 */
export function decisionQueueRowStatus(
  item: DecisionQueueItem,
): DecisionQueueRowStatus {
  if (item.isDirty) return { mark: "attention", label: "Unsaved" };
  if (item.hasNewData && item.decision) {
    return { mark: "attention", label: "New data" };
  }
  if (item.decision) {
    const status = item.decision.status;
    return {
      mark: status === "rejected" ? "rejected" : "done",
      label: DECIDED_LABEL[status],
    };
  }
  if (item.autoResolved) return { mark: "done", label: "Auto" };
  return { mark: "pending", label: "Pending" };
}

/** `53.90070, 30.33130`: latitude first, as a gazetteer reads it. */
export function formatCoordinates(
  lat: number | null,
  lon: number | null,
): string | null {
  if (lat == null || lon == null) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

export function formatDistanceKm(km: number | null | undefined): string | null {
  if (km == null || !Number.isFinite(km)) return null;
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
}

function formatCellValue(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

type Parsed = { ok: true; value: unknown } | { ok: false };

/** Reads typed text back as the column's type; `ok: false` keeps the draft. */
export function parseCellValue(text: string, valueType?: string): Parsed {
  const trimmed = text.trim();
  switch (valueType) {
    case "number":
    case "integer":
    case "float": {
      if (trimmed === "") return { ok: true, value: null };
      const value = Number(trimmed);
      if (!Number.isFinite(value)) return { ok: false };
      if (valueType === "integer" && !Number.isInteger(value)) {
        return { ok: false };
      }
      return { ok: true, value };
    }
    case "boolean":
      if (trimmed === "") return { ok: true, value: null };
      if (trimmed === "true") return { ok: true, value: true };
      if (trimmed === "false") return { ok: true, value: false };
      return { ok: false };
    case "json":
      if (trimmed === "") return { ok: true, value: null };
      try {
        return { ok: true, value: JSON.parse(trimmed) as unknown };
      } catch {
        return { ok: false };
      }
    default:
      return { ok: true, value: text };
  }
}

// --- Keys --------------------------------------------------------------------

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Typing a note or a value never reaches the queue's J, K and X or the
 * workbench's Delete. Escape still leaves what it leaves, and ⌘S still saves:
 * a value commits as it is typed, so nothing is left behind.
 */
function isolateTypingKeys(event: React.KeyboardEvent<HTMLElement>) {
  if (!isEditableTarget(event.target)) return;
  if (event.key === "Escape") return;
  const mod = event.metaKey || event.ctrlKey;
  if (mod && event.key.toLowerCase() === "s") return;
  event.stopPropagation();
}

// --- Styles ------------------------------------------------------------------

const s = stylex.create({
  // The list and the item in hand share the height two to three; each scrolls.
  root: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    backgroundColor: tokens.colorSurface,
    color: tokens.colorText,
    fontSize: tokens.fontSizeMd,
    lineHeight: tokens.lineHeightBody,
  },
  standaloneTitle: {
    margin: 0,
    paddingTop: tokens.space3,
    paddingInline: tokens.space3,
    fontSize: tokens.fontSizeBase,
    fontWeight: 600,
  },
  searchRow: {
    flexShrink: 0,
    position: "relative",
    paddingBlock: tokens.space2,
    paddingInline: tokens.space3,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  searchIcon: {
    position: "absolute",
    top: "50%",
    left: `calc(${tokens.space3} + 9px)`,
    transform: "translateY(-50%)",
    color: tokens.colorSubtle,
    pointerEvents: "none",
  },
  searchInput: {
    width: "100%",
    paddingLeft: 28,
  },
  // --- List
  list: {
    margin: 0,
    padding: 0,
    listStyle: "none",
    flex: "2 1 0%",
    minHeight: 96,
    overflowY: "auto",
    overscrollBehavior: "contain",
    outline: "none",
  },
  row: {
    display: "grid",
    gridTemplateColumns: "10px minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: 10,
    minHeight: 36,
    paddingBlock: 6,
    paddingInline: tokens.space3,
    borderTopWidth: { default: 1, ":first-child": 0 },
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    boxShadow: "inset 2px 0 0 transparent",
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    cursor: "pointer",
    outline: "none",
    ":focus-visible": {
      boxShadow: `inset 0 0 0 2px ${tokens.colorAccentBorder}`,
    },
  },
  rowActive: {
    backgroundColor: {
      default: tokens.colorAccentSoft,
      ":hover": tokens.colorAccentSoft,
    },
    boxShadow: `inset 2px 0 0 ${tokens.colorAccent}`,
  },
  rowMain: {
    display: "flex",
    alignItems: "baseline",
    gap: tokens.space2,
    minWidth: 0,
  },
  rowTitle: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: 500,
  },
  rowKey: {
    flexShrink: 0,
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorSubtle,
  },
  rowStatus: {
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
  },
  rowStatusAttention: {
    color: tokens.colorWarning,
  },
  // --- Marks: a ring waits, a dot is settled, a cross is set aside.
  mark: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 8,
    height: 8,
    borderRadius: "50%",
  },
  markPending: {
    boxShadow: `inset 0 0 0 1.5px ${tokens.colorBorderStrong}`,
  },
  markDone: {
    backgroundColor: tokens.colorSuccess,
  },
  markAttention: {
    backgroundColor: tokens.colorWarning,
  },
  markRejected: {
    width: 10,
    height: 10,
    borderRadius: 0,
    color: tokens.colorSubtle,
  },
  // --- Detail
  detail: {
    flex: "3 1 0%",
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorBorder,
    backgroundColor: tokens.colorSurface,
  },
  detailInner: {
    paddingInline: tokens.space4,
    paddingBottom: tokens.space5,
  },
  detailHead: {
    display: "grid",
    gap: 2,
    paddingTop: tokens.space4,
  },
  detailTitleLine: {
    display: "flex",
    alignItems: "baseline",
    gap: tokens.space2,
    minWidth: 0,
  },
  detailTitle: {
    margin: 0,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeBase,
    fontWeight: 600,
  },
  detailMeta: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: tokens.space3,
    rowGap: 2,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  tabular: {
    fontVariantNumeric: "tabular-nums",
  },
  coordinates: {
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorText,
  },
  coordinatesMissing: {
    color: tokens.colorSubtle,
  },
  detailStatus: {
    flexShrink: 0,
    marginLeft: "auto",
    fontSize: tokens.fontSizeXs,
    whiteSpace: "nowrap",
    color: tokens.colorMuted,
  },
  actionRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.space1,
    paddingTop: tokens.space3,
  },
  spacer: { flexGrow: 1 },
  section: {
    marginTop: tokens.space4,
    paddingTop: tokens.space3,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
  },
  sectionHead: {
    display: "flex",
    alignItems: "baseline",
    gap: tokens.space2,
    marginBottom: tokens.space2,
  },
  sectionTitle: {
    margin: 0,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    letterSpacing: "0.02em",
  },
  sectionCount: {
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorSubtle,
  },
  // --- Candidates
  candidates: {
    display: "grid",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  candidate: {
    display: "grid",
    gridTemplateColumns: "18px 12px minmax(0, 1fr) auto",
    alignItems: "baseline",
    columnGap: tokens.space2,
    width: "100%",
    margin: 0,
    paddingBlock: 7,
    paddingInline: tokens.space2,
    borderWidth: 0,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    borderRadius: 0,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
    },
    color: tokens.colorText,
    font: "inherit",
    textAlign: "left",
    cursor: { default: "pointer", ":disabled": "default" },
    outline: "none",
    ":focus-visible": {
      boxShadow: `inset 0 0 0 2px ${tokens.colorAccentBorder}`,
    },
  },
  candidateFirst: {
    borderTopWidth: 0,
  },
  candidatePicked: {
    backgroundColor: {
      default: tokens.colorAccentSoft,
      ":hover:not(:disabled)": tokens.colorAccentSoft,
    },
  },
  candidateNumber: {
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorSubtle,
    textAlign: "right",
  },
  radio: {
    alignSelf: "center",
    width: 10,
    height: 10,
    borderRadius: "50%",
    boxShadow: `inset 0 0 0 1.5px ${tokens.colorBorderStrong}`,
  },
  radioOn: {
    boxShadow: `inset 0 0 0 3px ${tokens.colorAccent}`,
  },
  candidateMain: {
    display: "grid",
    gap: 1,
    minWidth: 0,
  },
  candidateLabel: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: 500,
  },
  candidateMeta: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: tokens.space3,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  candidateSource: {
    color: tokens.colorText,
  },
  candidateDistance: {
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
  },
  // --- Fields
  fields: {
    display: "grid",
    gridTemplateColumns: "minmax(96px, max-content) minmax(0, 1fr)",
    alignItems: "center",
    columnGap: tokens.space3,
    rowGap: tokens.space2,
  },
  fieldLabel: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeSm,
    color: tokens.colorMuted,
  },
  fieldLabelEdited: {
    color: tokens.colorText,
    fontWeight: 500,
  },
  numeric: {
    fontVariantNumeric: "tabular-nums",
  },
  note: {
    width: "100%",
    resize: "vertical",
  },
  // --- Empty
  listEmpty: {
    flex: "2 1 0%",
    minHeight: 96,
  },
  empty: {
    display: "grid",
    justifyItems: "start",
    alignContent: "start",
    gap: tokens.space2,
    paddingBlock: tokens.space5,
    paddingInline: tokens.space4,
    color: tokens.colorMuted,
  },
  emptyText: {
    margin: 0,
  },
  // A cleared queue says so in the colour of a settled row.
  emptyDone: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    color: tokens.colorText,
    fontWeight: 500,
  },
  emptyDoneIcon: {
    flexShrink: 0,
    color: tokens.colorSuccess,
  },
});

// --- Parts -------------------------------------------------------------------

function StatusMark({ mark }: { mark: DecisionQueueMark }) {
  if (mark === "rejected") {
    return (
      <span aria-hidden="true" {...stylex.props(s.mark, s.markRejected)}>
        <X size={10} strokeWidth={2.5} />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      {...stylex.props(
        s.mark,
        mark === "pending" && s.markPending,
        mark === "done" && s.markDone,
        mark === "attention" && s.markAttention,
      )}
    />
  );
}

const QueueRow = React.memo(function QueueRow({
  item,
  active,
  onSelectKey,
}: {
  item: DecisionQueueItem;
  active: boolean;
  onSelectKey: (key: string) => void;
}) {
  const status = decisionQueueRowStatus(item);
  const ref = React.useRef<HTMLLIElement>(null);
  React.useEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    // jsdom has no layout and no scrollIntoView.
    if (typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ block: "nearest" });
    }
  }, [active]);
  return (
    <li
      ref={ref}
      role="option"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      data-decision-key={item.key}
      data-decision-active={active ? "true" : undefined}
      data-decision-status={status.label}
      {...stylex.props(s.row, active && s.rowActive)}
      onClick={() => onSelectKey(item.key)}
    >
      <StatusMark mark={status.mark} />
      <span {...stylex.props(s.rowMain)}>
        <span {...stylex.props(s.rowTitle)}>{item.title}</span>
        <span {...stylex.props(s.rowKey)}>{item.key}</span>
      </span>
      <span
        {...stylex.props(
          s.rowStatus,
          status.mark === "attention" && s.rowStatusAttention,
        )}
      >
        {status.label}
      </span>
    </li>
  );
});

function CandidateList({
  item,
  canEdit,
  onPickCandidate,
}: {
  item: DecisionQueueItem;
  canEdit: boolean;
  onPickCandidate: DecisionQueuePaneProps["onPickCandidate"];
}) {
  const picked = item.decision?.pickedCandidate ?? null;
  return (
    <section data-decision-candidates="" {...stylex.props(s.section)}>
      <div {...stylex.props(s.sectionHead)}>
        <h4 {...stylex.props(s.sectionTitle)}>Candidates</h4>
        <span {...stylex.props(s.sectionCount)}>{item.candidates.length}</span>
      </div>
      <ol
        role="radiogroup"
        aria-label={`Candidates for ${item.title}`}
        {...stylex.props(s.candidates)}
      >
        {item.candidates.map((candidate, index) => {
          const on = picked === candidate.id;
          const coordinates = formatCoordinates(candidate.lat, candidate.lon);
          const distance = formatDistanceKm(candidate.distanceKm);
          return (
            <li key={candidate.id}>
              <button
                type="button"
                role="radio"
                aria-checked={on}
                aria-keyshortcuts={index < 9 ? String(index + 1) : undefined}
                disabled={!canEdit}
                data-candidate-id={candidate.id}
                {...stylex.props(
                  s.candidate,
                  index === 0 && s.candidateFirst,
                  on && s.candidatePicked,
                )}
                onClick={() => onPickCandidate(item, candidate)}
              >
                <span {...stylex.props(s.candidateNumber)}>{index + 1}</span>
                <span
                  aria-hidden="true"
                  {...stylex.props(s.radio, on && s.radioOn)}
                />
                <span {...stylex.props(s.candidateMain)}>
                  <span {...stylex.props(s.candidateLabel)}>
                    {candidate.label}
                  </span>
                  <span {...stylex.props(s.candidateMeta)}>
                    <span {...stylex.props(s.candidateSource)}>
                      {candidate.source}
                    </span>
                    <span {...stylex.props(s.tabular)}>
                      {coordinates ?? "No coordinates"}
                    </span>
                  </span>
                </span>
                <span {...stylex.props(s.candidateDistance)}>
                  {distance ?? ""}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function FieldRow({
  item,
  column,
  canEdit,
  onEditField,
}: {
  item: DecisionQueueItem;
  column: DecisionQueueColumn;
  canEdit: boolean;
  onEditField: DecisionQueuePaneProps["onEditField"];
}) {
  const overrides = item.decision?.fieldOverrides ?? {};
  const edited = Object.prototype.hasOwnProperty.call(overrides, column.id);
  const value = edited ? overrides[column.id] : item.baseRow[column.id];
  // While focused the typed text stands, so `53.` is not read back as `53`.
  const [draft, setDraft] = React.useState<string | null>(null);
  const [invalid, setInvalid] = React.useState(false);
  const id = `decision-field-${item.key}-${column.id}`;
  const numeric =
    column.valueType === "number" ||
    column.valueType === "integer" ||
    column.valueType === "float";
  return (
    <>
      <label
        htmlFor={id}
        title={column.title}
        {...stylex.props(s.fieldLabel, edited && s.fieldLabelEdited)}
      >
        {column.title}
      </label>
      <TextInput
        id={id}
        value={draft ?? formatCellValue(value)}
        disabled={!canEdit}
        inputMode={numeric ? "decimal" : undefined}
        aria-invalid={invalid || undefined}
        data-decision-field={column.id}
        xstyle={numeric ? s.numeric : undefined}
        onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
          const text = event.currentTarget.value;
          setDraft(text);
          const parsed = parseCellValue(text, column.valueType);
          setInvalid(!parsed.ok);
          if (parsed.ok) onEditField(item, column.id, parsed.value);
        }}
        onBlur={() => {
          setDraft(null);
          setInvalid(false);
        }}
      />
    </>
  );
}

function NoteField({
  item,
  canEdit,
  onSetNote,
}: {
  item: DecisionQueueItem;
  canEdit: boolean;
  onSetNote: DecisionQueuePaneProps["onSetNote"];
}) {
  const id = `decision-note-${item.key}`;
  return (
    <section {...stylex.props(s.section)}>
      <div {...stylex.props(s.sectionHead)}>
        <label htmlFor={id} {...stylex.props(s.sectionTitle)}>
          Note
        </label>
      </div>
      <TextArea
        id={id}
        rows={2}
        value={item.decision?.note ?? ""}
        placeholder="Add a note for this decision…"
        disabled={!canEdit}
        data-decision-note=""
        xstyle={s.note}
        onChange={(event) => onSetNote(item, event.currentTarget.value)}
      />
    </section>
  );
}

function revertable(decision: DecisionQueueItem["decision"]): boolean {
  if (decision === null) return false;
  // A draft that was never committed is discarded, not reverted.
  return !("dirty" in decision && decision.dirty);
}

function ActiveItemDetail({
  item,
  columns,
  canEdit,
  onPickCandidate,
  onEditField,
  onSetNote,
  onApprove,
  onReject,
  onRevert,
  onDiscardDraft,
}: Omit<
  DecisionQueuePaneProps,
  "items" | "activeItem" | "filter" | "onShowAll" | "title" | "onSelectKey"
> & { item: DecisionQueueItem }) {
  const status = decisionQueueRowStatus(item);
  const coordinates = formatCoordinates(item.effectiveLat, item.effectiveLon);
  const editable = columns.filter((column) => column.editable);
  return (
    <div
      data-decision-detail={item.key}
      data-decision-readonly={canEdit ? undefined : "true"}
      {...stylex.props(s.detailInner)}
    >
      <header {...stylex.props(s.detailHead)}>
        <div {...stylex.props(s.detailTitleLine)}>
          <StatusMark mark={status.mark} />
          <h3 {...stylex.props(s.detailTitle)}>{item.title}</h3>
          <span
            data-decision-detail-status=""
            {...stylex.props(
              s.detailStatus,
              status.mark === "attention" && s.rowStatusAttention,
            )}
          >
            {status.label}
          </span>
        </div>
        <div {...stylex.props(s.detailMeta)}>
          <span {...stylex.props(s.tabular)}>{item.key}</span>
          {item.subtitle ? <span>{item.subtitle}</span> : null}
          <span
            data-decision-coordinates=""
            {...stylex.props(
              s.coordinates,
              coordinates === null && s.coordinatesMissing,
            )}
          >
            {coordinates ?? "No coordinates"}
          </span>
        </div>
        <div {...stylex.props(s.actionRow)}>
          {item.isDirty ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onDiscardDraft(item.key)}
            >
              Discard changes
            </Button>
          ) : null}
          {revertable(item.decision) ? (
            <Button
              variant="ghost"
              size="xs"
              disabled={!canEdit}
              onClick={() => onRevert(item.key)}
            >
              Revert decision
            </Button>
          ) : null}
          <span {...stylex.props(s.spacer)} />
          <Button
            variant="secondary"
            size="xs"
            disabled={!canEdit}
            onClick={() => onReject(item)}
          >
            <X size={13} aria-hidden="true" />
            Reject
          </Button>
          <Button
            variant="primary"
            size="xs"
            disabled={!canEdit}
            onClick={() => onApprove(item)}
          >
            <Check size={13} aria-hidden="true" />
            Approve
          </Button>
        </div>
      </header>
      {item.candidates.length > 0 ? (
        <CandidateList
          item={item}
          canEdit={canEdit}
          onPickCandidate={onPickCandidate}
        />
      ) : null}
      {editable.length > 0 ? (
        <section data-decision-fields="" {...stylex.props(s.section)}>
          <div {...stylex.props(s.sectionHead)}>
            <h4 {...stylex.props(s.sectionTitle)}>Fields</h4>
          </div>
          <div {...stylex.props(s.fields)}>
            {editable.map((column) => (
              <FieldRow
                key={column.id}
                item={item}
                column={column}
                canEdit={canEdit}
                onEditField={onEditField}
              />
            ))}
          </div>
        </section>
      ) : null}
      <NoteField item={item} canEdit={canEdit} onSetNote={onSetNote} />
    </div>
  );
}

function matchesQuery(item: DecisionQueueItem, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (needle === "") return true;
  if (item.title.toLocaleLowerCase().includes(needle)) return true;
  return item.key.toLocaleLowerCase().includes(needle);
}

// --- Pane --------------------------------------------------------------------

/** What an empty filter says. Pending's cleared state is drawn on its own. */
const EMPTY: Record<DecisionQueueFilter, string> = {
  pending: "All items reviewed.",
  verified: "No verified items yet.",
  rejected: "No rejected items.",
  new_data: "No items with new data.",
  all: "No items to review.",
};

/**
 * The queue in a pane: a search box, the rows the header's filter lets
 * through, and the item in hand under them. Candidates, field values and the
 * note edit the item's draft; Approve, Reject, Revert and Discard settle it.
 */
export function DecisionQueuePane({
  items,
  activeItem,
  columns,
  canEdit,
  filter = "all",
  onShowAll,
  title,
  onSelectKey,
  ...detailProps
}: DecisionQueuePaneProps) {
  const [query, setQuery] = React.useState("");
  const visible = React.useMemo(
    () => items.filter((item) => matchesQuery(item, query)),
    [items, query],
  );
  const activeKey = activeItem?.key ?? null;

  const statusText =
    query.trim() === ""
      ? `${items.length} ${items.length === 1 ? "item" : "items"}`
      : `${visible.length} of ${items.length} match`;
  const slots = React.useMemo(
    () => ({ viewportBar: { statusText } }),
    [statusText],
  );
  const hosted = usePaneChrome(slots);

  const onListKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (visible.length === 0) return;
    event.preventDefault();
    const at = visible.findIndex((item) => item.key === activeKey);
    const step = event.key === "ArrowDown" ? 1 : -1;
    const next =
      at < 0 ? 0 : Math.min(visible.length - 1, Math.max(0, at + step));
    const target = visible[next];
    if (target) onSelectKey(target.key);
  };

  let empty: React.ReactNode = null;
  if (visible.length === 0) {
    const searching = query.trim() !== "" && items.length > 0;
    const cleared = !searching && filter === "pending";
    empty = (
      <div
        data-decision-empty={cleared ? "cleared" : ""}
        {...stylex.props(s.empty, s.listEmpty)}
      >
        {cleared ? (
          <p {...stylex.props(s.emptyText, s.emptyDone)}>
            <Check
              size={16}
              aria-hidden="true"
              {...stylex.props(s.emptyDoneIcon)}
            />
            All items reviewed.
          </p>
        ) : (
          <p {...stylex.props(s.emptyText)}>
            {searching ? `No items match “${query.trim()}”.` : EMPTY[filter]}
          </p>
        )}
        {searching ? (
          <Button variant="secondary" size="xs" onClick={() => setQuery("")}>
            Clear search
          </Button>
        ) : filter !== "all" && onShowAll ? (
          <Button variant="secondary" size="xs" onClick={onShowAll}>
            Show all items
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      data-decision-queue-pane=""
      data-decision-readonly={canEdit ? undefined : "true"}
      onKeyDown={isolateTypingKeys}
      {...stylex.props(s.root)}
    >
      {hosted ? null : (
        <h2 {...stylex.props(s.standaloneTitle)}>{title ?? "Decisions"}</h2>
      )}
      <div role="search" {...stylex.props(s.searchRow)}>
        <span aria-hidden="true" {...stylex.props(s.searchIcon)}>
          <Search size={13} />
        </span>
        <TextInput
          type="search"
          aria-label="Find by name or key"
          placeholder="Find by name or key"
          value={query}
          data-decision-search=""
          xstyle={s.searchInput}
          onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
            setQuery(event.currentTarget.value)
          }
        />
      </div>
      {empty ?? (
        <ul
          role="listbox"
          aria-label="Decision queue"
          {...stylex.props(s.list)}
          onKeyDown={onListKeyDown}
        >
          {visible.map((item) => (
            <QueueRow
              key={item.key}
              item={item}
              active={item.key === activeKey}
              onSelectKey={onSelectKey}
            />
          ))}
        </ul>
      )}
      <div {...stylex.props(s.detail)}>
        {activeItem ? (
          <ActiveItemDetail
            // A new item starts with fresh field drafts.
            key={activeItem.key}
            item={activeItem}
            columns={columns}
            canEdit={canEdit}
            {...detailProps}
          />
        ) : (
          <div {...stylex.props(s.empty)}>
            <p {...stylex.props(s.emptyText)}>Select an item to review it.</p>
          </div>
        )}
      </div>
    </div>
  );
}
