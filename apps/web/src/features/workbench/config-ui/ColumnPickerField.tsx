"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover as BasePopover } from "@base-ui/react/popover";
import {
  Check,
  ChevronDown,
  LoaderCircle,
  Search,
  TriangleAlert,
  X,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Field, TextInput } from "@/components/ui/field";
import { isFeedbackFrozen } from "@/features/feedback/use-feedback-freeze";
import { isComposingKeyEvent } from "@/lib/keyboard";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { useReportDraft } from "./CommitOnBlur";

/** One column of the table the field reads, as the column picker shows it. */
export interface ColumnPickerColumn {
  readonly id: string;
  readonly title: string;
  readonly value_type: string;
}

/** Where the column listing stands; every state still takes a typed name. */
export type ColumnPickerState =
  | { readonly status: "unconnected"; readonly portLabel: string }
  | { readonly status: "not_run"; readonly sourceLabel: string }
  | { readonly status: "loading"; readonly sourceLabel: string }
  | {
      readonly status: "ready";
      readonly columns: readonly ColumnPickerColumn[];
      readonly sourceLabel: string;
    }
  | {
      readonly status: "error";
      readonly message: string;
      readonly sourceLabel: string;
    };

export interface ColumnPickerFieldProps {
  /** `"dense"` for compact 25px Canvas cards; `"md"` for comfortable NodeConfigPane in View. */
  readonly size: "dense" | "md";
  readonly title: string;
  /** Label rendered by `Field` (pass `undefined` if host already wraps in a Field). */
  readonly label?: React.ReactNode;
  readonly labelAside?: React.ReactNode;
  readonly description?: string;
  readonly value: unknown;
  readonly nullable?: boolean;
  readonly placeholder?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly issue?: string;
  readonly readOnly?: boolean;
  /** Expected table value types from `x-grafy-column-from-port.valueTypes`; matching columns float to top. */
  readonly valueTypes?: readonly string[];
  readonly state: ColumnPickerState;
  /** Optional 1-click auto-fill callback (e.g., on `table.apply_decisions`). */
  readonly onAutoFill?: () => void;
  readonly autoFillLabel?: string;
  readonly xstyle?: stylex.StyleXStyles;
  readonly onChange: (value: string | null) => void;
}

const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

const spin = stylex.keyframes({
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
});

const s = stylex.create({
  root: {
    display: "grid",
    gap: "4px",
    minWidth: 0,
  },
  anchor: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    minWidth: 0,
    width: "100%",
  },
  input: {
    cursor: {
      default: "pointer",
      ":focus": "text",
      ":disabled": "not-allowed",
    },
  },
  /** The canvas card's combobox keeps the hairline its siblings draw. */
  inputDense: {
    paddingInlineStart: "6px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: tokens.colorBorder,
      ":hover:not(:disabled)": tokens.colorBorderStrong,
    },
    transitionProperty: "background-color, border-color",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  inputDenseInvalid: {
    borderColor: {
      default: tokens.colorDanger,
      ":hover:not(:disabled)": tokens.colorDanger,
    },
  },
  inputDenseMissing: {
    borderColor: {
      default: tokens.colorWarning,
      ":hover:not(:disabled)": tokens.colorWarning,
    },
  },
  // The input's text stops short of the buttons drawn over its end.
  padDense1: { paddingInlineEnd: "22px" },
  padDense2: { paddingInlineEnd: "40px" },
  padDense3: { paddingInlineEnd: "58px" },
  padMd1: { paddingInlineEnd: "32px" },
  padMd2: { paddingInlineEnd: "56px" },
  padMd3: { paddingInlineEnd: "80px" },
  adornments: {
    position: "absolute",
    insetInlineEnd: "2px",
    display: "flex",
    alignItems: "center",
    gap: 0,
  },
  adornmentsMd: {
    insetInlineEnd: "4px",
  },
  adornmentDense: {
    width: "18px",
    height: "19px",
    borderRadius: tokens.radiusSm,
    color: tokens.colorMuted,
  },
  adornmentMd: {
    width: "24px",
    height: "24px",
    borderRadius: tokens.radiusSm,
    color: tokens.colorMuted,
  },
  missingMark: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    color: tokens.colorWarning,
    cursor: "help",
  },
  chevron: {
    transitionProperty: "transform",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  chevronOpen: {
    transform: "rotate(180deg)",
  },
  missingCaption: {
    display: "flex",
    alignItems: "center",
    gap: "5px",
    margin: 0,
    color: tokens.colorWarning,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.4,
    minWidth: 0,
  },
  missingCaptionText: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  positioner: {
    zIndex: 60,
  },
  popup: {
    padding: "4px",
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    boxSizing: "border-box",
  },
  popupDense: {
    width: "max(240px, var(--anchor-width))",
    maxWidth: "min(320px, calc(100vw - 16px))",
  },
  popupMd: {
    width: "max(260px, var(--anchor-width))",
    maxWidth: "min(420px, calc(100vw - 16px))",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "6px",
    minHeight: "20px",
    paddingInline: "6px",
    paddingBlock: "2px",
    color: tokens.colorMuted,
    fontSize: "10px",
    fontWeight: 500,
  },
  headerTitle: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  headerSource: {
    color: tokens.colorSubtle,
    fontWeight: 400,
  },
  banner: {
    display: "flex",
    alignItems: "flex-start",
    gap: "6px",
    marginInline: "2px",
    paddingInline: "6px",
    paddingBlock: "5px",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorWarningSoft,
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.35,
  },
  bannerIcon: {
    flexShrink: 0,
    marginTop: "1px",
    color: tokens.colorWarning,
  },
  searchRow: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    paddingInline: "2px",
    paddingBottom: "2px",
  },
  searchIcon: {
    position: "absolute",
    left: "8px",
    color: tokens.colorSubtle,
    pointerEvents: "none",
  },
  searchInput: {
    width: "100%",
    minWidth: 0,
    height: "24px",
    boxSizing: "border-box",
    margin: 0,
    paddingLeft: "22px",
    paddingRight: "22px",
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceRaised,
    color: tokens.colorText,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeXs,
    outline: {
      default: "none",
      ":focus": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
    "::placeholder": { color: tokens.colorSubtle },
  },
  searchClear: {
    position: "absolute",
    right: "5px",
    width: "16px",
    height: "16px",
    borderRadius: tokens.radiusSm,
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "1px",
    maxHeight: "240px",
    overflowY: "auto",
  },
  group: {
    display: "flex",
    flexDirection: "column",
    gap: "1px",
  },
  divider: {
    marginTop: "4px",
    paddingInline: "6px",
    paddingTop: "5px",
    paddingBottom: "2px",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    color: tokens.colorSubtle,
    fontSize: "10px",
    fontWeight: 500,
  },
  option: {
    appearance: "none",
    borderWidth: 0,
    borderStyle: "none",
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
    },
    color: tokens.colorText,
    borderRadius: tokens.radiusSm,
    paddingInline: "6px",
    paddingBlock: "4px",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto 11px",
    alignItems: "center",
    columnGap: "8px",
    textAlign: "left",
    fontFamily: "inherit",
    cursor: "pointer",
    minWidth: 0,
    width: "100%",
  },
  optionMd: {
    paddingInline: "8px",
    paddingBlock: "5px",
    gridTemplateColumns: "minmax(0, 1fr) auto 13px",
  },
  optionActive: {
    backgroundColor: tokens.colorHover,
  },
  optionText: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  optionTitle: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    lineHeight: 1.35,
  },
  optionTitleMd: {
    fontSize: tokens.fontSizeSm,
  },
  optionId: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorMuted,
    fontFamily: MONO,
    fontSize: "10px",
    lineHeight: 1.35,
  },
  optionType: {
    color: tokens.colorSubtle,
    fontFamily: MONO,
    fontSize: "10px",
    whiteSpace: "nowrap",
  },
  optionTypeMatch: {
    color: tokens.colorMuted,
  },
  check: {
    color: tokens.colorAccent,
  },
  status: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    paddingInline: "6px",
    paddingBlock: "6px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.35,
  },
  spinner: {
    flexShrink: 0,
    animationName: {
      default: spin,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "900ms",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
  hint: {
    paddingInline: "6px",
    paddingBottom: "4px",
    color: tokens.colorMuted,
    fontSize: "10px",
    lineHeight: 1.3,
    fontStyle: "italic",
  },
});

const PAD_DENSE = [s.padDense1, s.padDense2, s.padDense3] as const;
const PAD_MD = [s.padMd1, s.padMd2, s.padMd3] as const;

/**
 * The id of the column `reference` names: an exact id, or a title only one
 * column carries. The same rule as `resolve_table_column` on the server, so the
 * picker warns about exactly the names a run would reject.
 */
function resolveColumn(
  columns: readonly ColumnPickerColumn[],
  reference: string,
) {
  const titled: string[] = [];
  for (const column of columns) {
    if (column.id === reference) return { id: column.id };
    if (column.title === reference) titled.push(column.id);
  }
  if (titled.length === 1) return { id: titled[0]! };
  if (titled.length === 0) return { id: null };
  return {
    id: null,
    ambiguity: `"${reference}" is ambiguous. Use a column ID (${titled.join(", ")}).`,
  };
}

export function resolveColumnId(
  columns: readonly ColumnPickerColumn[],
  reference: string,
): string | null {
  return resolveColumn(columns, reference).id;
}

/** Columns whose title, id or value type contain the query, in any case. */
export function filterColumns(
  columns: readonly ColumnPickerColumn[],
  query: string,
): readonly ColumnPickerColumn[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return columns;
  return columns.filter(
    (column) =>
      column.title.toLowerCase().includes(needle) ||
      column.id.toLowerCase().includes(needle) ||
      column.value_type.toLowerCase().includes(needle),
  );
}

/**
 * Columns of an expected value type first, every other column after. The
 * others stay choosable: a text column holding numbers is still a fair pick.
 */
export function partitionColumns(
  columns: readonly ColumnPickerColumn[],
  valueTypes: readonly string[] | undefined,
): {
  matching: readonly ColumnPickerColumn[];
  others: readonly ColumnPickerColumn[];
} {
  if (!valueTypes || valueTypes.length === 0) {
    return { matching: columns, others: [] };
  }
  const matching: ColumnPickerColumn[] = [];
  const others: ColumnPickerColumn[] = [];
  for (const column of columns) {
    if (valueTypes.includes(column.value_type)) matching.push(column);
    else others.push(column);
  }
  return { matching, others };
}

const LIST_FADE_PX = 8;
const NO_LIST_EDGES = { above: false, below: false };

/** The listbox fades out at each edge that has more rows beyond it. */
function listFadeMask({ above, below }: typeof NO_LIST_EDGES) {
  if (!above && !below) return undefined;
  return `linear-gradient(to bottom, ${
    above ? `transparent, black ${LIST_FADE_PX}px` : "black"
  }, ${below ? `black calc(100% - ${LIST_FADE_PX}px), transparent` : "black"})`;
}

/**
 * A text field naming one column of a connected table, with the table's
 * columns offered as suggestions.
 *
 * Keep the typed text intact until commit, even if a prefix names a column.
 * Save the ID when known and keep unresolved names editable before a run.
 */
export function ColumnPickerField({
  size,
  title,
  label,
  labelAside,
  description,
  value,
  nullable = false,
  placeholder,
  minLength,
  maxLength,
  issue,
  readOnly = false,
  valueTypes,
  state,
  onAutoFill,
  autoFillLabel,
  xstyle,
  onChange,
}: ColumnPickerFieldProps) {
  const dense = size === "dense";
  const [draft, setDraft] = React.useState<string | null>(null);
  const textValue = draft ?? (typeof value === "string" ? value : "");
  const columns = state.status === "ready" ? state.columns : [];
  useReportDraft(draft !== null);

  const [open, setOpen] = React.useState(false);
  const [filterQuery, setFilterQuery] = React.useState("");
  const [highlightedIndex, setHighlightedIndex] = React.useState<number | null>(
    null,
  );

  const anchorRef = React.useRef<HTMLDivElement>(null);
  const popupRef = React.useRef<HTMLDivElement>(null);
  const filterInputRef = React.useRef<HTMLInputElement>(null);
  const chooserRef = React.useRef<HTMLButtonElement>(null);
  const returnToChooser = React.useRef(false);
  const focusFilterOnOpenRef = React.useRef(false);
  const listboxId = React.useId();
  const otherGroupId = `${listboxId}-others`;

  const selectedColumn = resolveColumn(columns, textValue);
  const missing =
    state.status === "ready" && textValue.trim() && selectedColumn.id === null
      ? (selectedColumn.ambiguity ??
        `"${textValue}" is not in the current table`)
      : undefined;

  const hasPopoverFilter = filterQuery.trim().length > 0;
  const query = hasPopoverFilter ? filterQuery : (draft ?? "");
  const match = hasPopoverFilter
    ? resolveColumn(columns, filterQuery.trim())
    : selectedColumn;
  const { matching, others } = partitionColumns(
    filterColumns(columns, query),
    valueTypes,
  );
  const flat = [...matching, ...others];
  const showDivider = matching.length > 0 && others.length > 0;
  // Only the search box suggests a partial match. The main field accepts
  // free text, and a duplicate title always needs an explicit choice.
  let defaultIndex = -1;
  if (match.id !== null) {
    defaultIndex = flat.findIndex((column) => column.id === match.id);
  } else if (!match.ambiguity && (hasPopoverFilter || draft === null)) {
    defaultIndex = 0;
  }
  const activeIndex = Math.min(
    highlightedIndex ?? defaultIndex,
    flat.length - 1,
  );
  const activeOptionId =
    open && flat[activeIndex] ? `${listboxId}-opt-${activeIndex}` : undefined;

  const setFilterInputRef = React.useCallback(
    (node: HTMLInputElement | null) => {
      filterInputRef.current = node;
      if (node && focusFilterOnOpenRef.current) {
        focusFilterOnOpenRef.current = false;
        node.focus();
      }
    },
    [],
  );

  const openPicker = React.useCallback(() => {
    if (open || readOnly) return;
    returnToChooser.current = focusFilterOnOpenRef.current;
    setOpen(true);
    setFilterQuery("");
    setHighlightedIndex(null);
  }, [open, readOnly]);
  const closePicker = React.useCallback(() => {
    // While the feedback picker holds the page, this menu is a target like any
    // other: the blur and outside presses it causes must not dismiss it.
    if (isFeedbackFrozen()) return;
    setOpen(false);
    setFilterQuery("");
  }, []);

  const listboxRef = React.useRef<HTMLDivElement>(null);
  const [listEdges, setListEdges] = React.useState(NO_LIST_EDGES);
  const measureListEdges = React.useCallback(() => {
    const element = listboxRef.current;
    const next = element
      ? {
          above: element.scrollTop > 1,
          below:
            element.scrollTop + element.clientHeight < element.scrollHeight - 1,
        }
      : NO_LIST_EDGES;
    setListEdges((current) =>
      current.above === next.above && current.below === next.below
        ? current
        : next,
    );
  }, []);
  React.useLayoutEffect(() => {
    if (!open) return;
    measureListEdges();
    const element = listboxRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureListEdges);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, measureListEdges, flat.length, state.status]);
  React.useLayoutEffect(() => {
    if (!open || activeIndex < 0) return;
    document
      .getElementById(`${listboxId}-opt-${activeIndex}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, flat.length, listboxId, open]);

  const save = (name: string) => {
    const next =
      name === "" && nullable ? null : (resolveColumnId(columns, name) ?? name);
    if (!readOnly && next !== value) onChange(next);
  };

  // Closing a pane mid-edit can unmount the field without a blur.
  const saveOnUnmount = React.useEffectEvent(() => {
    if (draft !== null) save(draft);
  });
  React.useEffect(() => () => saveOnUnmount(), []);

  const commit = (name: string) => {
    setDraft(null);
    save(name);
    closePicker();
  };

  const handleKeyDown = (
    event: React.KeyboardEvent<HTMLInputElement>,
    fromFilter: boolean,
  ) => {
    if (isComposingKeyEvent(event.nativeEvent)) {
      event.stopPropagation();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) {
        openPicker();
        return;
      }
      if (flat.length > 0) setHighlightedIndex((activeIndex + 1) % flat.length);
    } else if (event.key === "ArrowUp" && open && flat.length > 0) {
      event.preventDefault();
      setHighlightedIndex(activeIndex <= 0 ? flat.length - 1 : activeIndex - 1);
    } else if (event.key === "Enter" && (open || draft !== null)) {
      event.preventDefault();
      const highlighted = open ? flat[activeIndex] : undefined;
      if (highlighted && (fromFilter || highlightedIndex !== null)) {
        commit(highlighted.id);
      } else if (match.ambiguity) {
        return;
      } else if (fromFilter && hasPopoverFilter) commit(filterQuery.trim());
      else if (draft !== null || selectedColumn.id !== null) commit(textValue);
      else closePicker();
    } else if (event.key === "Escape" && (open || draft !== null)) {
      event.preventDefault();
      event.stopPropagation();
      setDraft(null);
      closePicker();
    }
  };

  const changeText = (input: HTMLInputElement) => {
    // Autofill without focus has no later blur to commit the name.
    if (document.activeElement !== input) {
      save(input.value);
      return;
    }
    setDraft(input.value);
    setFilterQuery("");
    setHighlightedIndex(null);
    if (!open && !readOnly) setOpen(true);
  };

  const canClear = nullable && !readOnly && textValue !== "";
  const showMissingMark = dense && missing;
  const adornmentCount = 1 + (canClear ? 1 : 0) + (showMissingMark ? 1 : 0);
  const adornment = dense ? s.adornmentDense : s.adornmentMd;
  const iconSize = dense ? 11 : 14;

  const canAutoFill =
    onAutoFill != null &&
    state.status === "ready" &&
    state.columns.length > 0 &&
    !readOnly;
  const sourceLabel = state.status === "unconnected" ? null : state.sourceLabel;
  const showFilterInput = state.status === "ready" && columns.length > 0;

  const renderOption = (column: ColumnPickerColumn, index: number) => {
    const selected = column.id === selectedColumn.id;
    const typeMatches = valueTypes?.includes(column.value_type) ?? false;
    return (
      <button
        key={column.id}
        id={`${listboxId}-opt-${index}`}
        type="button"
        role="option"
        aria-selected={selected}
        data-column-id={column.id}
        title={column.id}
        onMouseDown={(event) => {
          // Keep input focus from blurring before the pick commits.
          event.preventDefault();
        }}
        onClick={() => commit(column.id)}
        onMouseEnter={() => setHighlightedIndex(index)}
        {...stylex.props(
          s.option,
          dense ? null : s.optionMd,
          index === activeIndex ? s.optionActive : null,
        )}
      >
        <span {...stylex.props(s.optionText)}>
          <span
            {...stylex.props(s.optionTitle, dense ? null : s.optionTitleMd)}
          >
            {column.title}
          </span>
          {column.id !== column.title ? (
            <span {...stylex.props(s.optionId)}>{column.id}</span>
          ) : null}
        </span>
        <span
          {...stylex.props(
            s.optionType,
            typeMatches ? s.optionTypeMatch : null,
          )}
        >
          {column.value_type}
        </span>
        {selected ? (
          <Check
            size={iconSize}
            aria-hidden="true"
            {...stylex.props(s.check)}
          />
        ) : (
          <span aria-hidden="true" />
        )}
      </button>
    );
  };

  const body = (() => {
    switch (state.status) {
      case "unconnected":
        return (
          <div {...stylex.props(s.status)}>
            {`Connect ${state.portLabel} to load columns — or type a name`}
          </div>
        );
      case "not_run":
        return (
          <div {...stylex.props(s.status)}>
            {`Run ${state.sourceLabel} to load columns — or type a name`}
          </div>
        );
      case "loading":
        return (
          <div {...stylex.props(s.status)} role="status">
            <LoaderCircle
              size={12}
              aria-hidden="true"
              {...stylex.props(s.spinner)}
            />
            <span>Loading columns…</span>
          </div>
        );
      case "error":
        return (
          <>
            <div {...stylex.props(s.status)}>{state.message}</div>
            <div {...stylex.props(s.hint)}>or type a name</div>
          </>
        );
      case "ready":
        break;
    }
    if (columns.length === 0) {
      return (
        <div {...stylex.props(s.status)}>
          This table has no columns yet — or type a name
        </div>
      );
    }
    if (flat.length === 0) {
      return (
        <div {...stylex.props(s.status)}>
          No matching column — press Enter or type any name
        </div>
      );
    }
    const listProps = stylex.props(s.list);
    return (
      <div
        id={listboxId}
        role="listbox"
        aria-label={`${title} columns`}
        ref={listboxRef}
        onScroll={measureListEdges}
        {...listProps}
        style={{ ...listProps.style, maskImage: listFadeMask(listEdges) }}
      >
        {showDivider ? (
          <>
            <div
              role="group"
              aria-label={`${valueTypes!.join(", ")} columns`}
              {...stylex.props(s.group)}
            >
              {matching.map((column, index) => renderOption(column, index))}
            </div>
            <div
              role="group"
              aria-labelledby={otherGroupId}
              {...stylex.props(s.group)}
            >
              <div
                id={otherGroupId}
                role="presentation"
                data-column-divider=""
                {...stylex.props(s.divider)}
              >
                Other columns
              </div>
              {others.map((column, index) =>
                renderOption(column, matching.length + index),
              )}
            </div>
          </>
        ) : (
          flat.map((column, index) => renderOption(column, index))
        )}
      </div>
    );
  })();

  const popupStyled = stylex.props(
    overlay.popup,
    s.popup,
    dense ? s.popupDense : s.popupMd,
  );

  const control = (
    <div
      ref={anchorRef}
      {...stylex.props(s.anchor)}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (
          isFeedbackFrozen() ||
          (next instanceof Node &&
            (anchorRef.current?.contains(next) ||
              popupRef.current?.contains(next)))
        ) {
          return;
        }
        if (draft !== null) commit(draft);
        else closePicker();
      }}
    >
      <TextInput
        size={size}
        type="text"
        role="combobox"
        value={textValue}
        placeholder={placeholder}
        minLength={minLength}
        maxLength={maxLength}
        disabled={readOnly}
        autoComplete="off"
        spellCheck={false}
        title={issue ?? missing}
        aria-invalid={issue ? true : undefined}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-autocomplete="list"
        aria-controls={open && flat.length > 0 ? listboxId : undefined}
        aria-activedescendant={activeOptionId}
        xstyle={[
          s.input,
          dense ? s.inputDense : null,
          dense && missing ? s.inputDenseMissing : null,
          dense && issue ? s.inputDenseInvalid : null,
          (dense ? PAD_DENSE : PAD_MD)[adornmentCount - 1],
        ]}
        onFocus={() => openPicker()}
        onClick={() => openPicker()}
        onKeyDown={(event) => handleKeyDown(event, false)}
        onChange={(event) => changeText(event.currentTarget)}
      />
      <span {...stylex.props(s.adornments, dense ? null : s.adornmentsMd)}>
        {showMissingMark ? (
          <span
            data-column-missing="true"
            title={missing}
            aria-label={missing}
            role="img"
            {...stylex.props(adornment, s.missingMark)}
          >
            <TriangleAlert size={iconSize} aria-hidden="true" />
          </span>
        ) : null}
        {canClear ? (
          <IconButton
            size="xs"
            label={`Clear ${title}`}
            xstyle={adornment}
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              commit("");
            }}
          >
            <X size={iconSize} />
          </IconButton>
        ) : null}
        <IconButton
          size="xs"
          ref={chooserRef}
          label={`Choose ${title}`}
          xstyle={adornment}
          aria-expanded={open}
          aria-haspopup="listbox"
          disabled={readOnly}
          tabIndex={-1}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.stopPropagation();
            if (open) {
              closePicker();
            } else {
              focusFilterOnOpenRef.current = true;
              openPicker();
            }
          }}
        >
          <ChevronDown
            size={iconSize}
            aria-hidden="true"
            {...stylex.props(s.chevron, open ? s.chevronOpen : null)}
          />
        </IconButton>
      </span>
      <BasePopover.Root
        open={open}
        onOpenChange={(nextOpen, eventDetails) => {
          if (nextOpen) {
            openPicker();
            return;
          }
          // A press on the input opens the popup on mousedown before the click
          // reaches Base UI's outside-press listener: it belongs to the combobox.
          if (
            eventDetails.reason === "outside-press" &&
            eventDetails.event?.target instanceof Node &&
            anchorRef.current?.contains(eventDetails.event.target)
          ) {
            eventDetails.cancel();
            return;
          }
          if (eventDetails.reason !== "escape-key")
            returnToChooser.current = false;
          closePicker();
        }}
      >
        <BasePopover.Portal>
          <BasePopover.Positioner
            anchor={anchorRef}
            side="bottom"
            align="start"
            sideOffset={4}
            collisionPadding={8}
            {...stylex.props(s.positioner)}
          >
            <BasePopover.Popup
              ref={popupRef}
              initialFocus={false}
              finalFocus={() =>
                returnToChooser.current ? chooserRef.current : false
              }
              className={`nodrag nopan nowheel ${popupStyled.className ?? ""}`}
              style={popupStyled.style}
              onKeyDown={(event) => {
                // The popup is portaled, but React still bubbles its keys
                // through the card: Delete and F must not reach the canvas.
                event.stopPropagation();
                if (event.key === "Escape") closePicker();
              }}
            >
              <div {...stylex.props(s.header)}>
                <span {...stylex.props(s.headerTitle)}>
                  {title}
                  {sourceLabel ? (
                    <span {...stylex.props(s.headerSource)}>
                      {` from ${sourceLabel}`}
                    </span>
                  ) : null}
                </span>
                {canAutoFill ? (
                  <Button
                    type="button"
                    size="text"
                    variant="ghost"
                    data-column-autofill=""
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setDraft(null);
                      onAutoFill();
                      closePicker();
                    }}
                  >
                    {autoFillLabel ?? "Auto-fill columns"}
                  </Button>
                ) : null}
              </div>

              {(hasPopoverFilter && match.ambiguity) || (dense && missing) ? (
                <div data-column-missing-banner="" {...stylex.props(s.banner)}>
                  <TriangleAlert
                    size={11}
                    aria-hidden="true"
                    {...stylex.props(s.bannerIcon)}
                  />
                  <span>{match.ambiguity ?? missing}</span>
                </div>
              ) : null}

              {showFilterInput ? (
                <div {...stylex.props(s.searchRow)}>
                  <Search
                    size={11}
                    aria-hidden="true"
                    {...stylex.props(s.searchIcon)}
                  />
                  <input
                    ref={setFilterInputRef}
                    type="text"
                    value={filterQuery}
                    placeholder="Filter columns…"
                    aria-label={`Filter ${title} columns`}
                    aria-controls={flat.length > 0 ? listboxId : undefined}
                    aria-activedescendant={activeOptionId}
                    autoComplete="off"
                    spellCheck={false}
                    onKeyDown={(event) => {
                      event.stopPropagation();
                      handleKeyDown(event, true);
                    }}
                    onChange={(event) => {
                      setFilterQuery(event.currentTarget.value);
                      setHighlightedIndex(null);
                    }}
                    {...stylex.props(s.searchInput)}
                  />
                  {filterQuery.length > 0 ? (
                    <IconButton
                      size="xs"
                      label="Clear filter"
                      xstyle={s.searchClear}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setFilterQuery("");
                        setHighlightedIndex(null);
                        filterInputRef.current?.focus();
                      }}
                    >
                      <X size={10} />
                    </IconButton>
                  ) : null}
                </div>
              ) : null}

              {body}
            </BasePopover.Popup>
          </BasePopover.Positioner>
        </BasePopover.Portal>
      </BasePopover.Root>
    </div>
  );

  // The comfortable size says what is wrong under the field; the canvas card
  // has no row to spare, so its input carries the mark and the popup the words.
  const missingCaption =
    !dense && missing ? (
      <p data-column-missing="true" {...stylex.props(s.missingCaption)}>
        <TriangleAlert size={12} aria-hidden="true" />
        <span {...stylex.props(s.missingCaptionText)}>{missing}</span>
      </p>
    ) : null;

  if (label === undefined) {
    return (
      <div {...stylex.props(s.root, xstyle)}>
        {control}
        {missingCaption}
      </div>
    );
  }
  return (
    <Field
      size={size}
      label={label}
      aside={labelAside}
      description={description}
      error={dense ? undefined : issue}
      xstyle={xstyle}
    >
      {control}
      {missingCaption}
    </Field>
  );
}
