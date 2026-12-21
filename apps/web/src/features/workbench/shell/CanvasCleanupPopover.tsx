"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { LayoutGrid, RotateCcw, Undo2, X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import {
  SegmentedControl,
  type SegmentedOption,
} from "@/components/ui/segmented-control";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  DEFAULT_CELL_CLEANUP_PARAMS,
  type CellCleanupAlgorithm,
  type CellCleanupCardSizePreset,
  type CellCleanupParams,
} from "../cell-canvas/cleanup/contract";
import { CELL_SIZE } from "../cell-canvas/cell-model";

export type CleanupScope = "all" | "selected";

export interface CanvasCleanupPopoverProps {
  readonly params: CellCleanupParams;
  readonly onChange: (next: CellCleanupParams) => void;
  readonly onReset: () => void;
  readonly onApply: (scope: CleanupScope) => void;
  readonly onUndo?: () => void;
  readonly onRevertInitial?: () => void;
  readonly onClose: () => void;
  readonly selectedCount: number;
  readonly canApply: boolean;
  readonly undoCount: number;
}

export const CLEANUP_LAYOUTS = (
  ["flow", "compact", "vertical", "lanes"] as const
).map((value) => ({
  value,
  label: t(`canvas.tidyUp.${value}`),
  help: t(`canvas.tidyUp.${value}.help`),
}));

const CARD_SIZE_OPTIONS: readonly SegmentedOption<CellCleanupCardSizePreset>[] =
  [
    { value: "compact", label: t("canvas.cleanup.compact") },
    { value: "default", label: t("canvas.cleanup.default") },
    { value: "roomy", label: t("canvas.cleanup.roomy") },
  ];

function isDefaultParams(params: CellCleanupParams): boolean {
  return (
    Object.keys(DEFAULT_CELL_CLEANUP_PARAMS) as (keyof CellCleanupParams)[]
  ).every((key) => params[key] === DEFAULT_CELL_CLEANUP_PARAMS[key]);
}

const formatPx = (cells: number) => `${cells * CELL_SIZE}`;

const s = stylex.create({
  panel: {
    // In a phone's scrolling dock an absolute popover would be clipped, so it
    // leaves the dock: full width when upright, beside the rail when sideways.
    position: {
      default: "absolute",
      "@media (max-width: 720px)": "fixed",
      "@media (max-height: 500px)": "fixed",
    },
    right: {
      default: 0,
      "@media (max-width: 720px) and (min-height: 501px)":
        "calc(12px + env(safe-area-inset-right, 0px))",
      "@media (max-height: 500px)": "auto",
    },
    left: {
      default: "auto",
      "@media (max-width: 720px)":
        "calc(var(--grafy-rail-width, 0px) + 12px + env(safe-area-inset-left, 0px))",
      "@media (max-height: 500px)":
        "calc(var(--grafy-rail-width, 0px) + 12px + env(safe-area-inset-left, 0px))",
    },
    bottom: {
      default: "calc(100% + 10px)",
      "@media (max-width: 720px) and (min-height: 501px)":
        "calc(80px + env(safe-area-inset-bottom))",
      "@media (max-height: 500px)": "calc(72px + env(safe-area-inset-bottom))",
    },
    zIndex: 45,
    width: {
      default: "296px",
      "@media (max-width: 720px) and (min-height: 501px)": "auto",
      "@media (max-height: 500px)": "296px",
    },
    maxHeight: {
      default: "min(520px, calc(100svh - 110px))",
      "@media (max-height: 500px)": "calc(100svh - 84px)",
    },
    display: "flex",
    flexDirection: "column",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "light-dark(rgba(15, 23, 42, 0.1), rgba(255, 255, 255, 0.15))",
    borderRadius: tokens.radiusLg,
    backgroundColor:
      "light-dark(rgba(255, 255, 255, 0.96), rgba(30, 35, 44, 0.95))",
    backdropFilter: "blur(14px)",
    WebkitBackdropFilter: "blur(14px)",
    boxShadow: tokens.shadowNodeRaised,
    color: tokens.colorText,
    overflow: "hidden",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    paddingBlock: "9px",
    paddingInline: "12px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    flexShrink: 0,
  },
  titleGroup: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    minWidth: 0,
  },
  title: {
    margin: 0,
    fontSize: tokens.fontSizeSm,
    fontWeight: 650,
    color: tokens.colorTextEmphasis,
  },
  headerActions: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    flexShrink: 0,
  },
  body: {
    display: "grid",
    gap: "12px",
    paddingBlock: "10px",
    paddingInline: "12px",
    overflowY: "auto",
    overscrollBehavior: "contain",
    minHeight: 0,
  },
  section: {
    display: "grid",
    gap: "8px",
  },
  layoutHelp: {
    margin: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.4,
  },
  sectionHeading: {
    margin: 0,
    fontSize: tokens.fontSizeXs,
    fontWeight: 650,
    letterSpacing: "0.04em",
    textTransform: "uppercase",
    color: tokens.colorSubtle,
  },
  divider: {
    height: "1px",
    backgroundColor: tokens.colorDivider,
  },
  switches: {
    display: "grid",
    gap: "7px",
  },
  footer: {
    display: "grid",
    gap: "6px",
    paddingBlock: "9px",
    paddingInline: "12px",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    flexShrink: 0,
  },
  footerRow: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
  },
  footerSplitButton: {
    flexGrow: 1,
    flexBasis: 0,
  },
  applyButton: {
    flexGrow: 1,
  },
});

export function CanvasCleanupPopover({
  params,
  onChange,
  onReset,
  onApply,
  onUndo,
  onRevertInitial,
  onClose,
  selectedCount,
  canApply,
  undoCount,
}: CanvasCleanupPopoverProps) {
  const hasSelection = selectedCount > 1;
  const [scope, setScope] = React.useState<CleanupScope>(
    hasSelection ? "selected" : "all",
  );
  const effectiveScope: CleanupScope = hasSelection ? scope : "all";
  const atDefaults = isDefaultParams(params);

  const patch = <K extends keyof CellCleanupParams>(
    key: K,
    value: CellCleanupParams[K],
  ) => {
    onChange({ ...params, [key]: value });
  };

  return (
    <div
      role="dialog"
      aria-label={t("canvas.cleanup.title")}
      data-canvas-cleanup-panel="true"
      {...stylex.props(s.panel)}
    >
      <div {...stylex.props(s.header)}>
        <div {...stylex.props(s.titleGroup)}>
          <LayoutGrid size={13} />
          <h2 {...stylex.props(s.title)}>{t("canvas.cleanup.title")}</h2>
        </div>
        <div {...stylex.props(s.headerActions)}>
          <IconButton
            size="xs"
            variant="ghost"
            label={t("canvas.cleanup.reset")}
            title={t("canvas.cleanup.resetHint")}
            disabled={atDefaults}
            onClick={onReset}
          >
            <RotateCcw size={12} />
          </IconButton>
          <IconButton
            size="xs"
            variant="ghost"
            label={t("canvas.cleanup.close")}
            onClick={onClose}
          >
            <X size={13} />
          </IconButton>
        </div>
      </div>

      <div {...stylex.props(s.body)}>
        <div {...stylex.props(s.section)}>
          <p {...stylex.props(s.sectionHeading)}>{t("canvas.tidyUp.layout")}</p>
          <SegmentedControl<CellCleanupAlgorithm>
            aria-label={t("canvas.tidyUp.layout")}
            size="sm"
            value={params.algorithm}
            onValueChange={(value) => patch("algorithm", value)}
            options={CLEANUP_LAYOUTS}
          />
          <p aria-live="polite" {...stylex.props(s.layoutHelp)}>
            {t(`canvas.tidyUp.${params.algorithm}.help`)}
          </p>
        </div>
        <span aria-hidden="true" {...stylex.props(s.divider)} />
        {hasSelection ? (
          <>
            <div {...stylex.props(s.section)}>
              <p {...stylex.props(s.sectionHeading)}>
                {t("canvas.cleanup.scope")}
              </p>
              <SegmentedControl
                aria-label={t("canvas.cleanup.scopeLabel")}
                size="sm"
                value={effectiveScope}
                onValueChange={setScope}
                options={[
                  { value: "all", label: t("canvas.cleanup.all") },
                  {
                    value: "selected",
                    label: t("canvas.cleanup.selection", {
                      count: selectedCount,
                    }),
                  },
                ]}
              />
            </div>
            <span aria-hidden="true" {...stylex.props(s.divider)} />
          </>
        ) : null}

        <div {...stylex.props(s.section)}>
          <p {...stylex.props(s.sectionHeading)}>
            {t("canvas.cleanup.spacing")}
          </p>
          <Slider
            label={t("canvas.cleanup.column")}
            value={params.columnGapCells}
            min={2}
            max={10}
            step={1}
            format={formatPx}
            onValueChange={(value) => patch("columnGapCells", value)}
          />
          <Slider
            label={t("canvas.cleanup.branch")}
            value={params.laneGapCells}
            min={1}
            max={8}
            step={1}
            format={formatPx}
            onValueChange={(value) => patch("laneGapCells", value)}
          />
          <Slider
            label={t("canvas.cleanup.stack")}
            value={params.stackGapCells}
            min={1}
            max={6}
            step={1}
            format={formatPx}
            onValueChange={(value) => patch("stackGapCells", value)}
          />
          <Slider
            label={t("canvas.cleanup.experiment")}
            value={params.experimentGapCells}
            min={2}
            max={12}
            step={1}
            format={formatPx}
            onValueChange={(value) => patch("experimentGapCells", value)}
          />
        </div>

        <span aria-hidden="true" {...stylex.props(s.divider)} />

        <div {...stylex.props(s.section)}>
          <p {...stylex.props(s.sectionHeading)}>{t("canvas.cleanup.size")}</p>
          <Switch
            size="sm"
            label={t("canvas.cleanup.resize")}
            checked={params.resizeCards}
            onCheckedChange={(checked) => patch("resizeCards", checked)}
          />
          <SegmentedControl
            aria-label={t("canvas.cleanup.preset")}
            size="sm"
            value={params.cardSize}
            disabled={!params.resizeCards}
            onValueChange={(value) => patch("cardSize", value)}
            options={CARD_SIZE_OPTIONS}
          />
        </div>

        <span aria-hidden="true" {...stylex.props(s.divider)} />

        <div {...stylex.props(s.section)}>
          <p {...stylex.props(s.sectionHeading)}>
            {t("canvas.cleanup.connections")}
          </p>
          <div {...stylex.props(s.switches)}>
            <Switch
              size="sm"
              label={t("canvas.cleanup.tuck")}
              checked={params.tuckProviders}
              onCheckedChange={(checked) => patch("tuckProviders", checked)}
            />
            <Switch
              size="sm"
              label={t("canvas.cleanup.align")}
              checked={params.alignPorts}
              onCheckedChange={(checked) => patch("alignPorts", checked)}
            />
            <Switch
              size="sm"
              label={t("canvas.cleanup.pairs")}
              checked={params.keepCompanions}
              onCheckedChange={(checked) => patch("keepCompanions", checked)}
            />
            <Switch
              size="sm"
              label={t("canvas.cleanup.clear")}
              checked={params.clearRouteOffsets}
              onCheckedChange={(checked) => patch("clearRouteOffsets", checked)}
            />
          </div>
        </div>
      </div>

      <div {...stylex.props(s.footer)}>
        {undoCount > 1 && onUndo && onRevertInitial ? (
          <div {...stylex.props(s.footerRow)}>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              title={t("canvas.cleanup.undoHint")}
              xstyle={s.footerSplitButton}
              disabled={!canApply}
              onClick={onUndo}
            >
              <Undo2 size={13} />
              {t("canvas.cleanup.undo")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              title={t("canvas.cleanup.originalHint")}
              xstyle={s.footerSplitButton}
              disabled={!canApply}
              onClick={onRevertInitial}
            >
              <RotateCcw size={12} />
              {t("canvas.cleanup.original")}
            </Button>
          </div>
        ) : null}
        <div {...stylex.props(s.footerRow)}>
          {undoCount === 1 && onUndo ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              title={t("canvas.cleanup.restore")}
              disabled={!canApply}
              onClick={onUndo}
            >
              <Undo2 size={13} />
              {t("notice.undo")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={!canApply}
            xstyle={s.applyButton}
            onClick={() => onApply(effectiveScope)}
          >
            <LayoutGrid size={13} />
            {effectiveScope === "selected"
              ? t("canvas.cleanup.selected", { count: selectedCount })
              : t("canvas.tidyUp")}
          </Button>
        </div>
      </div>
    </div>
  );
}
