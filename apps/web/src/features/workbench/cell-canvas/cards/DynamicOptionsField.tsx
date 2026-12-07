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

import { IconButton } from "@/components/ui/button";
import { Field, TextInput } from "@/components/ui/field";
import type { NodeFieldOption, NodeFieldOptions } from "@/lib/api";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { ScalarSchemaField } from "../../config-ui/config-schema";
import {
  MAX_VISIBLE_FIELD_OPTIONS,
  cachedFieldOptions,
  filterFieldOptions,
  rememberFieldOptions,
} from "./dynamic-field-options";

const s = stylex.create({
  anchor: {
    minWidth: 0,
    width: "100%",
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
    width: "16px",
    height: "14px",
    borderRadius: tokens.radiusSm,
  },
});

type LoadState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "loaded"; readonly result: NodeFieldOptions }
  | { readonly kind: "error"; readonly message: string };

export interface DynamicOptionsFieldProps {
  field: ScalarSchemaField;
  label: React.ReactNode;
  value: unknown;
  issue?: string;
  readOnly: boolean;
  /** One card field's listing, and what it was listed against. */
  cacheKey: string;
  listOptions: () => Promise<NodeFieldOptions>;
  xstyle?: stylex.StyleXStyles;
  onChange: (value: unknown) => void;
}

function optionText(option: NodeFieldOption): string {
  return option.label ?? option.value;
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
  value,
  issue,
  readOnly,
  cacheKey,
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
  const [scopedLoad, setScopedLoad] = React.useState<{
    readonly cacheKey: string;
    readonly state: LoadState;
  }>({ cacheKey, state: { kind: "idle" } });

  const anchorRef = React.useRef<HTMLDivElement>(null);
  const filterInputRef = React.useRef<HTMLInputElement>(null);
  const focusFilterOnOpenRef = React.useRef(false);
  const requestIdRef = React.useRef(0);
  const listboxId = React.useId();

  const loadState: LoadState = React.useMemo(() => {
    if (scopedLoad.cacheKey === cacheKey && scopedLoad.state.kind !== "idle") {
      return scopedLoad.state;
    }
    const cached = cachedFieldOptions(cacheKey);
    return cached ? { kind: "loaded", result: cached } : { kind: "idle" };
  }, [cacheKey, scopedLoad]);

  const errorMessageFor = React.useCallback(
    (error: unknown): string => {
      if (error instanceof Error && error.message.startsWith("Save this ")) {
        return error.message;
      }
      return `Could not load ${field.title.toLowerCase()}s. Type any value.`;
    },
    [field.title],
  );

  const loadOptions = React.useCallback(
    async (force: boolean) => {
      if (!force) {
        const cached = cachedFieldOptions(cacheKey);
        if (cached) {
          setScopedLoad({
            cacheKey,
            state: { kind: "loaded", result: cached },
          });
          return;
        }
      }
      const id = ++requestIdRef.current;
      setScopedLoad({ cacheKey, state: { kind: "loading" } });
      try {
        const result = await listOptions();
        if (requestIdRef.current !== id) return;
        rememberFieldOptions(cacheKey, result);
        setScopedLoad({ cacheKey, state: { kind: "loaded", result } });
      } catch (error) {
        if (requestIdRef.current !== id) return;
        setScopedLoad({
          cacheKey,
          state: {
            kind: "error",
            message: errorMessageFor(error),
          },
        });
      }
    },
    [cacheKey, errorMessageFor, listOptions],
  );

  // If a credential rebinds while the popover is already open, refetch for the
  // new cacheKey without calling setState synchronously inside the effect.
  React.useEffect(() => {
    if (!open || loadState.kind !== "idle") return;
    let cancelled = false;
    const id = ++requestIdRef.current;
    void listOptions().then(
      (result) => {
        if (cancelled || requestIdRef.current !== id) return;
        rememberFieldOptions(cacheKey, result);
        setScopedLoad({ cacheKey, state: { kind: "loaded", result } });
      },
      (error: unknown) => {
        if (cancelled || requestIdRef.current !== id) return;
        setScopedLoad({
          cacheKey,
          state: { kind: "error", message: errorMessageFor(error) },
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [cacheKey, errorMessageFor, listOptions, loadState.kind, open]);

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
    setOpen(true);
    setFilterQuery("");
    setFilterDirty(false);
    setHighlightedIndex(0);
    if (loadState.kind === "idle" || loadState.kind === "error") {
      void loadOptions(false);
    }
  }, [loadOptions, loadState.kind]);

  const options =
    loadState.kind === "loaded" && loadState.result.status === "ok"
      ? loadState.result.options
      : [];
  const hasPopoverFilter = filterQuery.trim().length > 0;
  const effectiveQuery = hasPopoverFilter ? filterQuery : textValue;
  const isFiltering = hasPopoverFilter || filterDirty;
  const filtered = filterFieldOptions(
    options,
    effectiveQuery,
    MAX_VISIBLE_FIELD_OPTIONS,
    isFiltering,
  );
  const activeIndex =
    filtered.visible.length === 0
      ? 0
      : Math.min(highlightedIndex, filtered.visible.length - 1);

  const selectOption = React.useCallback(
    (option: NodeFieldOption) => {
      onChange(option.value);
      setFilterQuery("");
      setFilterDirty(false);
      setOpen(false);
    },
    [onChange],
  );

  const handleKeyDown = (
    event: React.KeyboardEvent<HTMLInputElement>,
    closeOnEmptyEnter = true,
  ) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) {
        openPicker();
        return;
      }
      if (filtered.visible.length > 0) {
        setHighlightedIndex((activeIndex + 1) % filtered.visible.length);
      }
    } else if (event.key === "ArrowUp" && open && filtered.visible.length > 0) {
      event.preventDefault();
      setHighlightedIndex(
        (activeIndex - 1 + filtered.visible.length) % filtered.visible.length,
      );
    } else if (event.key === "Enter" && open) {
      event.preventDefault();
      const highlighted = filtered.visible[activeIndex];
      if (highlighted) {
        selectOption(highlighted);
      } else if (closeOnEmptyEnter) {
        setOpen(false);
      }
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setFilterQuery("");
      setFilterDirty(false);
      setOpen(false);
    }
  };

  const labelAside = (
    <IconButton
      size="xs"
      label={`Choose ${field.title}`}
      xstyle={s.trigger}
      aria-expanded={open}
      onClick={(event) => {
        event.stopPropagation();
        if (open) {
          setOpen(false);
        } else {
          focusFilterOnOpenRef.current = true;
          openPicker();
        }
      }}
    >
      <ChevronDown size={10} />
    </IconButton>
  );

  const popupStyled = stylex.props(overlay.popup, s.popup);
  const statusMessage =
    loadState.kind === "loaded" ? loadState.result.message : null;
  const showFilterInput =
    loadState.kind === "loading" ||
    (loadState.kind === "loaded" &&
      loadState.result.status === "ok" &&
      options.length > 0);

  return (
    <Field size="dense" label={label} aside={labelAside} xstyle={xstyle}>
      <div ref={anchorRef} {...stylex.props(s.anchor)}>
        <TextInput
          size="dense"
          type="text"
          value={textValue}
          placeholder={placeholder}
          minLength={field.minLength}
          maxLength={field.maxLength}
          disabled={readOnly}
          aria-invalid={issue ? true : undefined}
          aria-controls={
            open && filtered.visible.length > 0 ? listboxId : undefined
          }
          aria-activedescendant={
            open && filtered.visible[activeIndex]
              ? `${listboxId}-opt-${activeIndex}`
              : undefined
          }
          onFocus={() => openPicker()}
          onKeyDown={handleKeyDown}
          onChange={(event) => {
            setFilterQuery("");
            setFilterDirty(true);
            setHighlightedIndex(0);
            if (!open) {
              setOpen(true);
              if (loadState.kind === "idle") void loadOptions(false);
            }
            onChange(event.currentTarget.value);
          }}
        />
        <BasePopover.Root
          open={open}
          onOpenChange={(nextOpen) => {
            setOpen(nextOpen);
            if (!nextOpen) {
              setFilterQuery("");
              setFilterDirty(false);
            }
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
                initialFocus={false}
                finalFocus={false}
                className={`nodrag nopan nowheel ${popupStyled.className ?? ""}`}
                style={popupStyled.style}
              >
                <div {...stylex.props(s.header)}>
                  <span>{field.title}</span>
                  <IconButton
                    size="xs"
                    label={`Refresh ${field.title.toLowerCase()}s`}
                    disabled={loadState.kind === "loading"}
                    onClick={() => void loadOptions(true)}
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
                        filtered.visible.length > 0 ? listboxId : undefined
                      }
                      aria-activedescendant={
                        filtered.visible[activeIndex]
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
                ) : filtered.visible.length === 0 ? (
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
                      {...stylex.props(s.list)}
                    >
                      {filtered.visible.map((option, index) => {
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
                    {filtered.hiddenCount > 0 ||
                    (loadState.kind === "loaded" &&
                      loadState.result.truncated) ? (
                      <div {...stylex.props(s.footer)}>
                        {`Showing ${filtered.visible.length} of ${
                          loadState.kind === "loaded" && !isFiltering
                            ? loadState.result.total_count
                            : filtered.matchCount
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
