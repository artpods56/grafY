"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover as BasePopover } from "@base-ui/react/popover";
import {
  Check,
  ChevronDown,
  LoaderCircle,
  RefreshCw,
  Search,
  X,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Field, TextInput } from "@/components/ui/field";
import { isFeedbackFrozen } from "@/features/feedback/use-feedback-freeze";
import type { NodeFieldOption, NodeFieldOptions } from "@/lib/api/contract";
import { isComposingKeyEvent } from "@/lib/keyboard";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { ScalarSchemaField } from "../../config-ui/config-schema";
import {
  cachedFieldOptions,
  fieldOptionsListingReducer,
  filterFieldOptions,
  rememberFieldOptions,
} from "./dynamic-field-options";

const s = stylex.create({
  anchor: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    minWidth: 0,
    width: "100%",
  },
  input: {
    paddingInlineStart: "6px",
    paddingInlineEnd: "22px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: tokens.colorBorder,
      ":hover:not(:disabled)": tokens.colorBorderStrong,
    },
    cursor: {
      default: "pointer",
      ":focus": "text",
      ":disabled": "not-allowed",
    },
    transitionProperty: "background-color, border-color",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  inputInvalid: {
    borderColor: tokens.colorDanger,
  },
  positioner: {
    zIndex: 60,
  },
  popup: {
    width: "240px",
    maxWidth: "min(280px, calc(100vw - 16px))",
    padding: "4px",
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "6px",
    paddingInline: "6px",
    paddingBlock: "3px",
    color: tokens.colorMuted,
    fontSize: "10px",
    fontWeight: 500,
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
    maxHeight: "220px",
    overflowY: "auto",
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
    paddingBlock: "5px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "6px",
    textAlign: "left",
    fontSize: tokens.fontSizeXs,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    cursor: "pointer",
    minWidth: 0,
    width: "100%",
  },
  optionActive: {
    backgroundColor: tokens.colorHover,
  },
  optionLabel: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  hint: {
    paddingInline: "6px",
    paddingBlock: "2px",
    color: tokens.colorMuted,
    fontSize: "10px",
    lineHeight: 1.3,
    fontStyle: "italic",
  },
  check: {
    flexShrink: 0,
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
  footer: {
    paddingInline: "6px",
    paddingTop: "4px",
    paddingBottom: "2px",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    color: tokens.colorMuted,
    fontSize: "10px",
    lineHeight: 1.3,
  },
  trigger: {
    position: "absolute",
    insetInlineEnd: "2px",
    width: "19px",
    height: "19px",
    borderRadius: tokens.radiusSm,
    color: tokens.colorMuted,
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
});

export interface DynamicOptionsFieldProps {
  field: ScalarSchemaField;
  label: React.ReactNode;
  /** Optional control at the right end of the label row (e.g. promote to port). */
  labelAside?: React.ReactNode;
  value: unknown;
  issue?: string;
  readOnly: boolean;
  /** One card field's listing, and what it was listed against. */
  cacheKey: string;
  refreshOnOpen?: boolean;
  listOptions: (includeAll: boolean) => Promise<NodeFieldOptions>;
  xstyle?: stylex.StyleXStyles;
  onChange: (value: unknown) => void;
}

function optionText(option: NodeFieldOption): string {
  return option.label ?? option.value;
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
 * A text field whose family offers suggestions, typed freely in any case.
 *
 * The listing costs the node family an outbound call, so it happens the first
 * time the person reaches for choices and not while the card mounts. Anything
 * they type stands, whether or not the provider listed it.
 */
export function DynamicOptionsField({
  field,
  label,
  labelAside,
  value,
  issue,
  readOnly,
  cacheKey,
  refreshOnOpen = false,
  listOptions,
  xstyle,
  onChange,
}: DynamicOptionsFieldProps) {
  const textValue = typeof value === "string" ? value : "";
  const placeholder =
    typeof field.defaultValue === "string" ? field.defaultValue : undefined;

  const [open, setOpen] = React.useState(false);
  const [filterQuery, setFilterQuery] = React.useState("");
  const [filterDirty, setFilterDirty] = React.useState(false);
  const [highlightedIndex, setHighlightedIndex] = React.useState(0);
  const [allOptionsScope, setAllOptionsScope] = React.useState<string | null>(
    null,
  );
  const includeAll = allOptionsScope === cacheKey;
  const listingKey = JSON.stringify([cacheKey, includeAll, refreshOnOpen]);

  const anchorRef = React.useRef<HTMLDivElement>(null);
  const popupRef = React.useRef<HTMLDivElement>(null);
  const filterInputRef = React.useRef<HTMLInputElement>(null);
  const focusFilterOnOpenRef = React.useRef(false);
  const listboxId = React.useId();

  const [listing, dispatchListing] = useEffectReducer(
    fieldOptionsListingReducer,
    { kind: "idle" },
    ({ request }, dispatch) => {
      const cached =
        request.useCache && !request.refresh
          ? cachedFieldOptions(request.key)
          : undefined;
      if (cached) {
        dispatch({ kind: "loaded", request, result: cached });
        return;
      }
      void listOptions(request.includeAll).then(
        (result) => {
          if (request.useCache) rememberFieldOptions(request.key, result);
          dispatch({ kind: "loaded", request, result });
        },
        (error: unknown) =>
          dispatch({
            kind: "error",
            request,
            message:
              error instanceof Error && error.message.startsWith("Save this ")
                ? error.message
                : `Could not load ${field.title.toLowerCase()}s. Type any value.`,
          }),
      );
    },
  );
  const loadState =
    listing.kind !== "idle" && listing.request.key === listingKey
      ? listing
      : ({ kind: "idle" } as const);
  const loadOptions = React.useCallback(
    (refresh: boolean) =>
      dispatchListing({
        kind: "load",
        request: {
          key: listingKey,
          includeAll,
          useCache: !refreshOnOpen,
          refresh,
        },
      }),
    [dispatchListing, includeAll, listingKey, refreshOnOpen],
  );

  React.useEffect(() => {
    if (open && loadState.kind === "idle") loadOptions(false);
  }, [loadOptions, loadState.kind, open]);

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
    if (open) return;
    setOpen(true);
    setFilterQuery("");
    setFilterDirty(false);
    setHighlightedIndex(0);
  }, [open]);
  const closePicker = React.useCallback(() => {
    // While the feedback picker holds the page, the menu it may be about is a
    // target like any other: the blur and outside presses the picker causes
    // must not dismiss it before its owner gets to mark a row.
    if (isFeedbackFrozen()) return;
    setOpen(false);
    setAllOptionsScope(null);
    setFilterQuery("");
    setFilterDirty(false);
    dispatchListing({ kind: "reset" });
  }, [dispatchListing]);

  const options =
    loadState.kind === "loaded" && loadState.result.status === "ok"
      ? loadState.result.options
      : [];
  const hasPopoverFilter = filterQuery.trim().length > 0;
  const effectiveQuery = hasPopoverFilter ? filterQuery : textValue;
  const isFiltering = hasPopoverFilter || filterDirty;
  const filtered = filterFieldOptions(options, effectiveQuery, isFiltering);
  const activeIndex =
    filtered.length === 0 ? 0 : Math.min(highlightedIndex, filtered.length - 1);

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
  // The fades follow the list actually overflowing, which a row count cannot
  // promise: measure it whenever the rows change, and on every scroll.
  React.useLayoutEffect(() => {
    if (!open) return;
    measureListEdges();
    const element = listboxRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureListEdges);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, measureListEdges, filtered.length, loadState.kind]);
  // A highlighted row that left the viewport has to come back into view now
  // that the list can be taller than the popup shows at once.
  React.useLayoutEffect(() => {
    if (!open) return;
    document
      .getElementById(`${listboxId}-opt-${activeIndex}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, filtered.length, listboxId, open]);

  const selectOption = React.useCallback(
    (option: NodeFieldOption) => {
      onChange(option.value);
      closePicker();
    },
    [closePicker, onChange],
  );

  const handleKeyDown = (
    event: React.KeyboardEvent<HTMLInputElement>,
    closeOnEmptyEnter = true,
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
      if (filtered.length > 0) {
        setHighlightedIndex((activeIndex + 1) % filtered.length);
      }
    } else if (event.key === "ArrowUp" && open && filtered.length > 0) {
      event.preventDefault();
      setHighlightedIndex(
        (activeIndex - 1 + filtered.length) % filtered.length,
      );
    } else if (event.key === "Enter" && open) {
      event.preventDefault();
      const highlighted = filtered[activeIndex];
      if (highlighted) {
        selectOption(highlighted);
      } else if (closeOnEmptyEnter) {
        closePicker();
      }
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      closePicker();
    }
  };

  const popupStyled = stylex.props(overlay.popup, s.popup);
  const listProps = stylex.props(s.list);
  const statusMessage =
    loadState.kind === "loaded" ? loadState.result.message : null;
  const showFilterInput =
    loadState.kind === "loading" ||
    (loadState.kind === "loaded" &&
      loadState.result.status === "ok" &&
      options.length > 0);

  return (
    <Field size="dense" label={label} aside={labelAside} xstyle={xstyle}>
      <div
        ref={anchorRef}
        {...stylex.props(s.anchor)}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (
            open &&
            next instanceof Node &&
            !anchorRef.current?.contains(next) &&
            !popupRef.current?.contains(next)
          ) {
            closePicker();
          }
        }}
      >
        <TextInput
          size="dense"
          type="text"
          role="combobox"
          value={textValue}
          placeholder={placeholder}
          minLength={field.minLength}
          maxLength={field.maxLength}
          disabled={readOnly}
          aria-invalid={issue ? true : undefined}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-autocomplete="list"
          aria-controls={open && filtered.length > 0 ? listboxId : undefined}
          aria-activedescendant={
            open && filtered[activeIndex]
              ? `${listboxId}-opt-${activeIndex}`
              : undefined
          }
          xstyle={[s.input, issue ? s.inputInvalid : null]}
          onFocus={() => openPicker()}
          onClick={() => openPicker()}
          onKeyDown={handleKeyDown}
          onChange={(event) => {
            setFilterQuery("");
            setFilterDirty(true);
            setHighlightedIndex(0);
            if (!open) setOpen(true);
            onChange(event.currentTarget.value);
          }}
        />
        <IconButton
          size="xs"
          label={`Choose ${field.title}`}
          xstyle={s.trigger}
          aria-expanded={open}
          aria-haspopup="listbox"
          disabled={readOnly}
          tabIndex={-1}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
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
            size={11}
            aria-hidden="true"
            {...stylex.props(s.chevron, open ? s.chevronOpen : null)}
          />
        </IconButton>
        <BasePopover.Root
          open={open}
          onOpenChange={(nextOpen, eventDetails) => {
            if (nextOpen) {
              openPicker();
              return;
            }
            // Clicking the input focuses it on mousedown (opening the popup)
            // before the click event bubbles to Base UI's outside-press
            // dismiss listener; treat presses inside the anchor control as
            // part of the combobox rather than an outside dismissal.
            if (
              eventDetails.reason === "outside-press" &&
              eventDetails.event?.target instanceof Node &&
              anchorRef.current?.contains(eventDetails.event.target)
            ) {
              eventDetails.cancel();
              return;
            }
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
                finalFocus={false}
                className={`nodrag nopan nowheel ${popupStyled.className ?? ""}`}
                style={popupStyled.style}
              >
                <div {...stylex.props(s.header)}>
                  <span>{field.title}</span>
                  {(includeAll ||
                    (loadState.kind === "loaded" &&
                      loadState.result.curated)) && (
                    <Button
                      type="button"
                      size="text"
                      variant="ghost"
                      onClick={() => {
                        setAllOptionsScope(includeAll ? null : cacheKey);
                        setHighlightedIndex(0);
                      }}
                    >
                      {includeAll ? "Curated only" : "Show all"}
                    </Button>
                  )}
                  <IconButton
                    size="xs"
                    label={`Refresh ${field.title.toLowerCase()}s`}
                    disabled={loadState.kind === "loading"}
                    onClick={() => loadOptions(true)}
                  >
                    <RefreshCw size={10} />
                  </IconButton>
                </div>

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
                      placeholder={`Filter ${field.title.toLowerCase()}s…`}
                      aria-label={`Filter ${field.title.toLowerCase()}s`}
                      aria-controls={
                        filtered.length > 0 ? listboxId : undefined
                      }
                      aria-activedescendant={
                        filtered[activeIndex]
                          ? `${listboxId}-opt-${activeIndex}`
                          : undefined
                      }
                      autoComplete="off"
                      spellCheck={false}
                      onKeyDown={(event) => handleKeyDown(event, false)}
                      onChange={(event) => {
                        setFilterQuery(event.currentTarget.value);
                        setHighlightedIndex(0);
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
                          setHighlightedIndex(0);
                          filterInputRef.current?.focus();
                        }}
                      >
                        <X size={10} />
                      </IconButton>
                    ) : null}
                  </div>
                ) : null}

                {loadState.kind === "loading" ? (
                  <div {...stylex.props(s.status)}>
                    <LoaderCircle size={12} aria-hidden="true" />
                    <span>Loading…</span>
                  </div>
                ) : loadState.kind === "error" ? (
                  <div {...stylex.props(s.status)}>{loadState.message}</div>
                ) : loadState.kind === "loaded" &&
                  loadState.result.status !== "ok" ? (
                  // A field that cannot offer choices yet is still a field the
                  // person can fill in, so the reason sits here, quietly.
                  <>
                    <div {...stylex.props(s.status)}>
                      {statusMessage ?? "No options right now."}
                    </div>
                    <div {...stylex.props(s.hint)}>or type a value</div>
                  </>
                ) : filtered.length === 0 ? (
                  <div {...stylex.props(s.status)}>
                    {options.length === 0
                      ? "Nothing to offer. Type any value."
                      : hasPopoverFilter
                        ? "No match. Try another filter or type any value in the field above."
                        : "No match. Press Enter or keep typing to use your own value."}
                  </div>
                ) : (
                  <>
                    <div
                      id={listboxId}
                      role="listbox"
                      aria-label={`${field.title} suggestions`}
                      ref={listboxRef}
                      onScroll={measureListEdges}
                      {...listProps}
                      style={{
                        ...listProps.style,
                        maskImage: listFadeMask(listEdges),
                      }}
                    >
                      {filtered.map((option, index) => {
                        const selected = option.value === textValue;
                        return (
                          <button
                            key={option.value}
                            id={`${listboxId}-opt-${index}`}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onMouseDown={(event) => {
                              // Keep input focus from blurring before the pick commits.
                              event.preventDefault();
                            }}
                            onClick={() => selectOption(option)}
                            onMouseEnter={() => setHighlightedIndex(index)}
                            {...stylex.props(
                              s.option,
                              index === activeIndex ? s.optionActive : null,
                            )}
                          >
                            <span
                              {...stylex.props(s.optionLabel)}
                              title={option.value}
                            >
                              {optionText(option)}
                            </span>
                            {selected ? (
                              <Check
                                size={11}
                                aria-hidden="true"
                                {...stylex.props(s.check)}
                              />
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                    {loadState.kind === "loaded" &&
                    loadState.result.truncated ? (
                      <div {...stylex.props(s.footer)}>
                        {`Showing ${filtered.length} of ${
                          isFiltering
                            ? filtered.length
                            : loadState.result.total_count
                        } — filter above to narrow`}
                      </div>
                    ) : null}
                  </>
                )}
              </BasePopover.Popup>
            </BasePopover.Positioner>
          </BasePopover.Portal>
        </BasePopover.Root>
      </div>
    </Field>
  );
}
