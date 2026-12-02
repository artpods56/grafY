"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { Check, ChevronDown, LoaderCircle, RefreshCw } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { Field, TextInput } from "@/components/ui/field";
import type { ProviderModelList } from "@/lib/api";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { ScalarSchemaField } from "../../config-ui/config-schema";
import type { CellSecretInputSpec } from "../cell-contracts";
import {
  MAX_VISIBLE_PROVIDER_MODELS,
  filterProviderModels,
  modelSourceFromSecrets,
} from "./provider-model-options";

const MAX_CACHE_ENTRIES = 32;
const modelListCache = new Map<string, ProviderModelList>();

function rememberModels(key: string, result: ProviderModelList): void {
  if (modelListCache.has(key)) {
    modelListCache.delete(key);
  } else if (modelListCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = modelListCache.keys().next().value;
    if (oldest !== undefined) modelListCache.delete(oldest);
  }
  modelListCache.set(key, result);
}

/** Test hook to isolate cached provider model lists between test cases. */
export function clearProviderModelCache(): void {
  modelListCache.clear();
}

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
  | { readonly kind: "loaded"; readonly result: ProviderModelList }
  | { readonly kind: "error"; readonly message: string };

export interface ProviderModelFieldProps {
  field: ScalarSchemaField;
  label: React.ReactNode;
  value: unknown;
  issue?: string;
  readOnly: boolean;
  secretInputs?: readonly CellSecretInputSpec[];
  xstyle?: stylex.StyleXStyles;
  onChange: (value: unknown) => void;
}

export function ProviderModelField({
  field,
  label,
  value,
  issue,
  readOnly,
  secretInputs,
  xstyle,
  onChange,
}: ProviderModelFieldProps) {
  const source = modelSourceFromSecrets(secretInputs);
  const canPick = Boolean(source?.configured && !readOnly);
  const textValue = typeof value === "string" ? value : "";
  const placeholder =
    typeof field.defaultValue === "string" ? field.defaultValue : undefined;

  const [open, setOpen] = React.useState(false);
  const [filterDirty, setFilterDirty] = React.useState(false);
  const [highlightedIndex, setHighlightedIndex] = React.useState(0);
  const [scopedLoad, setScopedLoad] = React.useState<{
    readonly cacheKey: string | null;
    readonly state: LoadState;
  }>({ cacheKey: source?.cacheKey ?? null, state: { kind: "idle" } });

  const anchorRef = React.useRef<HTMLDivElement>(null);
  const requestIdRef = React.useRef(0);
  const cacheKey = source?.cacheKey ?? null;

  const loadState: LoadState = React.useMemo(() => {
    if (!cacheKey) return { kind: "idle" };
    if (scopedLoad.cacheKey === cacheKey && scopedLoad.state.kind !== "idle") {
      return scopedLoad.state;
    }
    const cached = modelListCache.get(cacheKey);
    return cached ? { kind: "loaded", result: cached } : { kind: "idle" };
  }, [cacheKey, scopedLoad]);

  const fetchModels = React.useCallback(
    async (force: boolean) => {
      if (!source || !source.configured) return;
      if (!force) {
        const cached = modelListCache.get(source.cacheKey);
        if (cached) {
          setScopedLoad({
            cacheKey: source.cacheKey,
            state: { kind: "loaded", result: cached },
          });
          return;
        }
      }
      const id = ++requestIdRef.current;
      setScopedLoad({
        cacheKey: source.cacheKey,
        state: { kind: "loading" },
      });
      try {
        const result = await source.listModels();
        if (requestIdRef.current !== id) return;
        if (result.status === "ok") {
          rememberModels(source.cacheKey, result);
        }
        setScopedLoad({
          cacheKey: source.cacheKey,
          state: { kind: "loaded", result },
        });
      } catch {
        if (requestIdRef.current !== id) return;
        setScopedLoad({
          cacheKey: source.cacheKey,
          state: {
            kind: "error",
            message: "Could not load models. Type any model ID.",
          },
        });
      }
    },
    [source],
  );

  const openPicker = React.useCallback(() => {
    if (!canPick) return;
    setOpen(true);
    setFilterDirty(false);
    setHighlightedIndex(0);
    if (loadState.kind === "idle" || loadState.kind === "error") {
      void fetchModels(false);
    }
  }, [canPick, fetchModels, loadState.kind]);

  const models =
    loadState.kind === "loaded" && loadState.result.status === "ok"
      ? loadState.result.models
      : [];
  const filtered = filterProviderModels(
    models,
    textValue,
    MAX_VISIBLE_PROVIDER_MODELS,
    filterDirty,
  );
  const activeIndex =
    filtered.visible.length === 0
      ? 0
      : Math.min(highlightedIndex, filtered.visible.length - 1);

  const selectModel = React.useCallback(
    (modelId: string) => {
      onChange(modelId);
      setFilterDirty(false);
      setOpen(false);
    },
    [onChange],
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!canPick) return;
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
    } else if (event.key === "Enter" && open && filtered.visible[activeIndex]) {
      event.preventDefault();
      selectModel(filtered.visible[activeIndex]);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
    }
  };

  const labelAside = canPick ? (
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
          openPicker();
        }
      }}
    >
      <ChevronDown size={10} />
    </IconButton>
  ) : undefined;

  const popupStyled = stylex.props(overlay.popup, s.popup);

  const input = (
    <TextInput
      size="dense"
      type="text"
      value={textValue}
      placeholder={placeholder}
      minLength={field.minLength}
      maxLength={field.maxLength}
      disabled={readOnly}
      aria-invalid={issue ? true : undefined}
      onFocus={() => {
        if (canPick) openPicker();
      }}
      onKeyDown={handleKeyDown}
      onChange={(event) => {
        setFilterDirty(true);
        setHighlightedIndex(0);
        if (canPick && !open) {
          setOpen(true);
          if (loadState.kind === "idle") void fetchModels(false);
        }
        onChange(event.currentTarget.value);
      }}
    />
  );

  return (
    <Field size="dense" label={label} aside={labelAside} xstyle={xstyle}>
      <div ref={anchorRef} {...stylex.props(s.anchor)}>
        {input}
        {canPick ? (
          <BasePopover.Root
            open={open}
            onOpenChange={(nextOpen) => {
              setOpen(nextOpen);
              if (!nextOpen) setFilterDirty(false);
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
                    <span>Provider models</span>
                    <IconButton
                      size="xs"
                      label="Refresh provider models"
                      disabled={loadState.kind === "loading"}
                      onClick={() => void fetchModels(true)}
                    >
                      <RefreshCw size={10} />
                    </IconButton>
                  </div>

                  {loadState.kind === "loading" ? (
                    <div {...stylex.props(s.status)}>
                      <LoaderCircle size={12} aria-hidden="true" />
                      <span>Loading models…</span>
                    </div>
                  ) : loadState.kind === "error" ? (
                    <div {...stylex.props(s.status)}>{loadState.message}</div>
                  ) : loadState.kind === "loaded" &&
                    loadState.result.status !== "ok" ? (
                    <div {...stylex.props(s.status)}>
                      {loadState.result.message ??
                        "Could not list models. Type any model ID."}
                    </div>
                  ) : filtered.visible.length === 0 ? (
                    <div {...stylex.props(s.status)}>
                      {models.length === 0
                        ? "No models returned. Type any model ID."
                        : "No matching models. Press Enter or keep typing to use a custom ID."}
                    </div>
                  ) : (
                    <>
                      <div
                        role="listbox"
                        aria-label={`${field.title} suggestions`}
                        {...stylex.props(s.list)}
                      >
                        {filtered.visible.map((modelId, index) => {
                          const selected = modelId === textValue;
                          return (
                            <button
                              key={modelId}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              onMouseDown={(event) => {
                                // Keep input focus from blurring before selection commits.
                                event.preventDefault();
                              }}
                              onClick={() => selectModel(modelId)}
                              onMouseEnter={() => setHighlightedIndex(index)}
                              {...stylex.props(
                                s.option,
                                index === activeIndex ? s.optionActive : null,
                              )}
                            >
                              <span
                                {...stylex.props(s.optionLabel)}
                                title={modelId}
                              >
                                {modelId}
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
                            loadState.kind === "loaded" && !filterDirty
                              ? loadState.result.total_count
                              : filtered.matchCount
                          } — type to filter`}
                        </div>
                      ) : null}
                    </>
                  )}
                </BasePopover.Popup>
              </BasePopover.Positioner>
            </BasePopover.Portal>
          </BasePopover.Root>
        ) : null}
      </div>
    </Field>
  );
}
