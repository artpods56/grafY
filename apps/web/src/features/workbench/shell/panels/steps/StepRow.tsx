"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, CornerDownRight, MoreHorizontal } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Progress } from "@/components/ui/progress";
import { phoneTouch } from "@/components/ui/touch-target";
import {
  OPENAI_COMPATIBLE_PRESETS,
  type ProviderIconName,
} from "@/features/credentials/provider-presets";
import { ProviderIcon } from "@/features/credentials/ProviderIcon";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { useInstanceOutputs } from "../../../artifacts/use-graph-outputs";
import { RailGutter, type SpineLane } from "../flow/RailGutter";
import type { PanelContext, StepsPanelContext } from "../panel-module";

import { OutputRow } from "./OutputRow";
import { StatusChip } from "./StatusChip";
import type { EngineLine, StepRowModel } from "./steps-model";

const PRESET_HOSTS: readonly {
  readonly host: string;
  readonly icon: ProviderIconName;
}[] = OPENAI_COMPATIBLE_PRESETS.flatMap((preset) => {
  if (!preset.baseUrl) return [];
  try {
    return [
      { host: new URL(preset.baseUrl).host.toLowerCase(), icon: preset.icon },
    ];
  } catch {
    return [];
  }
});

/** Picks a bare provider mark from an engine's service host or title. */
export function providerIconForEngine(
  engine: Pick<EngineLine, "title"> & { readonly host?: string | null },
): ProviderIconName {
  const host = engine.host?.toLowerCase() ?? "";
  if (host) {
    const matched = PRESET_HOSTS.find(
      (candidate) =>
        host === candidate.host || host.endsWith(`.${candidate.host}`),
    );
    if (matched) return matched.icon;
  }
  const title = engine.title.toLowerCase();
  if (title.includes("mistral")) return "mistral";
  if (title.includes("openai")) return "openai";
  if (title.includes("anthropic") || title.includes("claude"))
    return "anthropic";
  if (title.includes("gemini") || title.includes("google")) return "gemini";
  if (title.includes("openrouter")) return "openrouter";
  if (title.includes("deepseek")) return "deepseek";
  if (title.includes("groq")) return "groq";
  if (title.includes("ollama")) return "ollama";
  return host ? "globe" : "server";
}

const s = stylex.create({
  group: {
    display: "grid",
    marginBlock: "5px",
    marginInlineEnd: tokens.space2,
    borderRadius: tokens.radiusLg,
    backgroundImage: `linear-gradient(165deg, ${tokens.colorSurface}, color-mix(in srgb,${tokens.colorSurface} 68%, transparent))`,
    boxShadow: {
      default: `inset 0 1px 0 light-dark(white,rgb(255 255 255 / 0.14)), ${tokens.shadowNode}`,
      ":hover": tokens.shadowNodeRaised,
      ":focus-within": tokens.shadowNodeRaised,
    },
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorSurface,
      ":focus-within": tokens.colorSurface,
    },
  },
  row: {
    borderRadius: "inherit",
    display: "grid",
    gridTemplateColumns: "20px minmax(0, 1fr) 72px 24px",
    "--rail-anchor": { default: "16px", "@media (max-width: 620px)": "22px" },
    alignItems: "start",
    columnGap: "6px",
    paddingInlineEnd: "6px",
    ":hover": { backgroundColor: tokens.colorHover },
  },
  divider: {
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  content: {
    gridColumn: "2 / span 3",
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) 72px 24px",
      "@media (max-width: 620px)": "minmax(0, 1fr) 68px 44px",
    },
    alignItems: "start",
    columnGap: "6px",
    paddingBlock: { default: "6px", "@media (max-width: 620px)": "0 4px" },
  },
  mainWrap: {
    minWidth: 0,
    display: "grid",
    gap: "3px",
  },
  titleLine: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    minWidth: 0,
  },
  main: {
    minWidth: 0,
    flex: "0 1 auto",
    display: "inline-flex",
    alignItems: "center",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
    outlineOffset: "2px",
  },
  title: {
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
    overflowWrap: "anywhere",
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    lineHeight: "20px",
    color: tokens.colorTextEmphasis,
  },
  outputsToggle: {
    flexShrink: 0,
    display: "inline-grid",
    placeItems: "center",
    width: "18px",
    height: "18px",
    padding: 0,
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHoverStrong,
    },
    color: tokens.colorSubtle,
    cursor: "pointer",
  },
  outputsChevron: {
    transitionProperty: "transform",
    transitionDuration: "120ms",
  },
  outputsChevronClosed: {
    transform: "rotate(-90deg)",
  },
  engineRow: {
    display: "flex",
    alignItems: "center",
    gap: "5px",
    minWidth: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  providerGlyph: {
    flexShrink: 0,
    display: "inline-flex",
  },
  engineHost: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontFamily: tokens.fontMono,
    fontSize: "11px",
  },
  engineTitle: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  noKey: {
    flexShrink: 0,
    fontWeight: 600,
    color: tokens.colorWarning,
  },
  metaLine: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
  },
  progressBlock: {
    display: "grid",
    gap: "3px",
    paddingTop: "2px",
  },
  statusCell: {
    display: "flex",
    justifyContent: "flex-end",
    alignItems: "center",
    minHeight: { default: "20px", "@media (max-width: 620px)": "44px" },
    textAlign: "end",
  },
  menuCell: {
    display: "flex",
    justifyContent: "flex-end",
    alignItems: "center",
    minHeight: "20px",
  },
  callRow: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  outputs: {
    display: "grid",
  },
  outputsDivider: {
    position: "relative",
    "::after": {
      content: '""',
      position: "absolute",
      left: "26px",
      right: "6px",
      bottom: 0,
      height: "1px",
      backgroundColor: tokens.colorDivider,
    },
  },
  noteRow: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: "20px minmax(0, 1fr)",
    columnGap: "6px",
    paddingBlock: "3px",
  },
  noteText: {
    margin: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorSubtle,
  },
  noteRail: {
    position: "relative",
    width: "20px",
    alignSelf: "stretch",
  },
  railLine: {
    position: "absolute",
    left: "10px",
    top: 0,
    bottom: 0,
    width: "1px",
    backgroundColor: tokens.colorBorderStrong,
  },
  busLine: {
    position: "absolute",
    left: "3px",
    top: 0,
    bottom: 0,
    width: "1px",
    backgroundColor: tokens.colorBorderStrong,
  },
});

/**
 * One step on the DAG flow spine: marker + curved connectors on the left,
 * title + bare provider/host line in the centre, plain right-aligned status
 * column, and collapsible outputs branching cleanly off the spine below.
 */
export function StepRow({
  row,
  spine,
  outputsExpanded,
  onToggleOutputs,
  isLast = false,
  panel,
  steps,
  onShow,
}: {
  readonly row: StepRowModel;
  readonly spine: SpineLane;
  readonly outputsExpanded: boolean;
  readonly onToggleOutputs: () => void;
  readonly isLast?: boolean;
  readonly panel: PanelContext;
  readonly steps: StepsPanelContext;
  readonly onShow: () => void;
}) {
  const { outputs, createdAt, loading, error } = useInstanceOutputs({
    workspaceId: panel.workspaceId,
    projectId: panel.projectId,
    nodeId: row.id,
    resultFingerprint: row.kind === "step" ? row.resultFingerprint : null,
    refreshToken: panel.refreshToken,
  });

  const hasOutputs = outputs.length > 0;
  const showOutputs = hasOutputs && outputsExpanded;
  const showNote =
    (loading && outputs.length === 0) ||
    (error !== null && outputs.length === 0);
  const showBelowChildren = showOutputs || showNote;
  const busPassesChild = spine.busThrough || spine.busOut;

  const menu = [
    steps.canStart && row.kind === "step"
      ? {
          key: "run",
          label: t("steps.action.run"),
          run: () => steps.onRunStep(row.id),
        }
      : null,
    {
      key: "large",
      label: t("selection.openLarge"),
      run: () => steps.onOpenLarge(row.id),
    },
    steps.canReviewDecisions?.(row.id) && steps.onReviewDecisions
      ? {
          key: "decisions",
          label: t("steps.action.reviewDecisions"),
          run: () => steps.onReviewDecisions?.(row.id),
        }
      : null,
    row.needsEngine && steps.canEdit
      ? {
          key: "engine",
          label: t("selection.pickEngine"),
          run: () => steps.onPickEngine(row.id),
        }
      : null,
    row.engineMissingKey
      ? {
          key: "key",
          label: t("selection.addKey"),
          run: () => {
            if (row.engineMissingKey) steps.onAddKey(row.engineMissingKey);
          },
        }
      : null,
    row.itemsFailed && steps.canStart
      ? {
          key: "retry",
          label: t("run.menu.retry"),
          run: () => steps.onRetryFailed(row.id),
        }
      : null,
    { key: "runs", label: t("steps.action.showRuns"), run: steps.onShowRuns },
  ].filter((item) => item !== null);

  return (
    <div data-step-row-group={row.id} {...stylex.props(s.group)}>
      <div {...stylex.props(s.row)}>
        <RailGutter
          lane={spine}
          kind={row.kind}
          state={row.chip}
          hasChildren={showOutputs}
        />
        <div
          {...stylex.props(
            s.content,
            !isLast && !showBelowChildren ? s.divider : null,
          )}
        >
          <div {...stylex.props(s.mainWrap)}>
            <div {...stylex.props(s.titleLine)}>
              <button
                type="button"
                data-step-row={row.id}
                title={row.title}
                onClick={onShow}
                {...stylex.props(s.main, phoneTouch.on)}
              >
                <span {...stylex.props(s.title)}>{row.title}</span>
              </button>
              {hasOutputs ? (
                <button
                  type="button"
                  aria-expanded={outputsExpanded}
                  aria-label={t("steps.outputsToggle", { step: row.title })}
                  onClick={onToggleOutputs}
                  {...stylex.props(s.outputsToggle, phoneTouch.square)}
                >
                  <ChevronDown
                    size={12}
                    aria-hidden="true"
                    {...stylex.props(
                      s.outputsChevron,
                      !outputsExpanded ? s.outputsChevronClosed : null,
                    )}
                  />
                </button>
              ) : null}
            </div>

            {row.engines.map((engine) => (
              <span key={engine.id} {...stylex.props(s.engineRow)}>
                <span aria-hidden="true" {...stylex.props(s.providerGlyph)}>
                  <ProviderIcon
                    name={providerIconForEngine(engine)}
                    size="sm"
                  />
                </span>
                <span
                  {...stylex.props(engine.host ? s.engineHost : s.engineTitle)}
                  title={engine.text}
                >
                  {engine.host ?? engine.title}
                </span>
                {engine.key === "missing" ? (
                  <span {...stylex.props(s.noKey)}>{t("steps.key.noKey")}</span>
                ) : null}
              </span>
            ))}

            {row.items ? (
              <div {...stylex.props(s.progressBlock)}>
                <Progress
                  value={row.items.done}
                  max={Math.max(1, row.items.total)}
                  tone="info"
                  thickness="thin"
                  label={row.title}
                  valueText={row.progress ?? undefined}
                />
                {row.progress ? (
                  <span {...stylex.props(s.metaLine)}>{row.progress}</span>
                ) : null}
              </div>
            ) : row.progress ? (
              <span {...stylex.props(s.metaLine)}>{row.progress}</span>
            ) : null}

            {row.reason ? (
              <span {...stylex.props(s.metaLine)}>{row.reason}</span>
            ) : null}

            {row.kind === "call" && row.calleeGraphId ? (
              <span {...stylex.props(s.callRow)}>
                <CornerDownRight size={11} aria-hidden="true" />
                <span>
                  {t("steps.callGraph", { graph: row.calleeName ?? row.title })}
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  xstyle={phoneTouch.on}
                  onClick={() => {
                    if (row.calleeGraphId)
                      steps.onOpenCall(row.id, row.calleeGraphId);
                  }}
                >
                  {t("steps.callOpen")}
                </Button>
              </span>
            ) : null}
          </div>

          <span {...stylex.props(s.statusCell)}>
            {row.kind === "step" || row.kind === "call" ? (
              <StatusChip chip={row.chip} showMark={false} />
            ) : null}
          </span>

          <span {...stylex.props(s.menuCell)}>
            <Menu>
              <MenuTrigger
                render={
                  <IconButton
                    label={t("steps.row.menu", { step: row.title })}
                    size="xs"
                    xstyle={phoneTouch.square}
                  />
                }
              >
                <MoreHorizontal size={14} />
              </MenuTrigger>
              <MenuContent align="end">
                {menu.map((item) => (
                  <MenuItem key={item.key} onClick={item.run}>
                    {item.label}
                  </MenuItem>
                ))}
              </MenuContent>
            </Menu>
          </span>
        </div>
      </div>

      {showNote ? (
        <div
          {...stylex.props(
            s.noteRow,
            !isLast && !showOutputs ? s.outputsDivider : null,
          )}
        >
          <span aria-hidden="true" {...stylex.props(s.noteRail)}>
            {busPassesChild ? <span {...stylex.props(s.busLine)} /> : null}
            {spine.below ? <span {...stylex.props(s.railLine)} /> : null}
          </span>
          {loading ? (
            <p {...stylex.props(s.noteText)}>{t("steps.output.loading")}</p>
          ) : (
            <p role="alert" {...stylex.props(s.noteText)}>
              {t("steps.output.error")}
            </p>
          )}
        </div>
      ) : null}

      {showOutputs ? (
        <div {...stylex.props(s.outputs, !isLast ? s.outputsDivider : null)}>
          {outputs.map((output, index) => (
            <OutputRow
              key={output.port}
              workspaceId={panel.workspaceId}
              output={output}
              title={steps.outputTitleOf(row.id, output.port)}
              createdAt={createdAt}
              earlier={row.earlier}
              registry={panel.registry}
              canEdit={steps.canEdit}
              canSave={panel.canSave}
              last={index === outputs.length - 1}
              spineThrough={spine.below}
              busThrough={busPassesChild}
              onShow={onShow}
              onPlace={() => steps.onPlaceOutput(row.id, output.port)}
              onReview={
                steps.onReviewOutput && steps.canReview?.(row.id, output.port)
                  ? () => steps.onReviewOutput?.(row.id, output.port)
                  : undefined
              }
              onSave={() => steps.onSaveOutput(row.id, output)}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
