"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, Play, X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type {
  MatchedGraphTool,
  PaneToolResultPreview,
} from "./selection-tools";

const DEFAULT_LABEL = "Tools";
const NO_RUN_PERMISSION = "You need permission to run this Project's Graphs.";

const pulse = stylex.keyframes({
  "0%": { opacity: 1, transform: "scale(1)" },
  "50%": { opacity: 0.35, transform: "scale(0.7)" },
  "100%": { opacity: 1, transform: "scale(1)" },
});

const s = stylex.create({
  cluster: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    minWidth: 0,
  },
  // The same mark and line of text as the pane's run status: a word, not a badge.
  status: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    paddingInline: tokens.space1,
    fontSize: tokens.fontSizeXs,
    lineHeight: tokens.lineHeightTight,
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
  },
  // The header's tools do not shrink, so a long step title stops here.
  statusText: {
    minWidth: 0,
    maxWidth: "26ch",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  dot: {
    flexShrink: 0,
    width: 7,
    height: 7,
    borderRadius: "50%",
    backgroundColor: tokens.colorAccent,
    animationName: {
      default: pulse,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "1.4s",
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
  },
  // A disabled button takes no pointer events, so the reason rides on its wrapper.
  triggerWrap: {
    display: "inline-flex",
  },
  triggerLabel: {
    display: {
      default: "inline",
      "@container pane-editor (max-width: 419px)": "none",
    },
  },
  triggerIcon: {
    flexShrink: 0,
    opacity: 0.75,
  },
  triggerChevron: {
    flexShrink: 0,
    marginInlineStart: -2,
    color: tokens.colorSubtle,
  },
  bar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: tokens.space2,
    rowGap: 6,
    flex: "1 1 auto",
    minWidth: 0,
  },
  // One short rule says which kind of strip this is; the words carry the rest.
  mark: {
    flexShrink: 0,
    alignSelf: "stretch",
    width: 2,
    minHeight: 14,
    borderRadius: 1,
  },
  markPreview: {
    backgroundColor: tokens.colorAccent,
  },
  markError: {
    backgroundColor: tokens.colorDanger,
  },
  message: {
    flex: "1 1 14ch",
    minWidth: 0,
    overflowWrap: "anywhere",
    color: tokens.colorText,
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.space1,
    minWidth: 0,
    marginInlineStart: "auto",
  },
});

export interface LiveToolRunnerMenuProps {
  readonly tools: readonly MatchedGraphTool[];
  readonly canStartRun: boolean;
  readonly runningTool: MatchedGraphTool | null;
  /**
   * What the tools run on, e.g. "Selected area" or "3 regions". It names the
   * menu when several steps match and adds context to a lone step's tooltip.
   */
  readonly label?: string;
  readonly onRunTool: (tool: MatchedGraphTool) => void;
  readonly onCancel: () => void;
}

/**
 * A pane header's way to run a Graph step on what is selected in the pane.
 * Nothing while no step matches the selection; the step itself, by name, when
 * only one matches; a menu of the matching steps otherwise; a live mark with
 * Stop while one of them runs.
 */
export function LiveToolRunnerMenu({
  tools,
  canStartRun,
  runningTool,
  label,
  onRunTool,
  onCancel,
}: LiveToolRunnerMenuProps) {
  if (runningTool !== null) {
    const text = `Running ${runningTool.title}…`;
    return (
      <span {...stylex.props(s.cluster)}>
        <span
          role="status"
          aria-live="polite"
          title={text}
          data-live-tool-status="running"
          {...stylex.props(s.status)}
        >
          <span aria-hidden="true" {...stylex.props(s.dot)} />
          <span {...stylex.props(s.statusText)}>{text}</span>
        </span>
        <Button size="xs" variant="ghost" onClick={onCancel}>
          Stop
        </Button>
      </span>
    );
  }

  if (tools.length === 0) return null;

  const [onlyTool] = tools;
  if (tools.length === 1 && onlyTool) {
    return (
      <span
        title={
          onlyTool.disabledReason ??
          directToolTitle(onlyTool, label, canStartRun)
        }
        data-live-tool-menu=""
        {...stylex.props(s.triggerWrap)}
      >
        <Button
          size="xs"
          variant="secondary"
          aria-label={onlyTool.title}
          disabled={!canStartRun || !!onlyTool.disabledReason}
          data-live-tool-node={onlyTool.nodeId ?? onlyTool.toolKey}
          onClick={() => onRunTool(onlyTool)}
        >
          <Play size={12} aria-hidden="true" {...stylex.props(s.triggerIcon)} />
          <span {...stylex.props(s.triggerLabel)}>{onlyTool.title}</span>
        </Button>
      </span>
    );
  }

  const triggerLabel = label ?? DEFAULT_LABEL;
  return (
    <span
      title={canStartRun ? undefined : NO_RUN_PERMISSION}
      data-live-tool-menu=""
      {...stylex.props(s.triggerWrap)}
    >
      <Menu>
        <MenuTrigger
          aria-label={triggerLabel}
          disabled={!canStartRun}
          render={
            <Button size="xs" variant="secondary" disabled={!canStartRun} />
          }
        >
          <Play size={12} aria-hidden="true" {...stylex.props(s.triggerIcon)} />
          <span {...stylex.props(s.triggerLabel)}>{triggerLabel}</span>
          <ChevronDown
            size={12}
            aria-hidden="true"
            {...stylex.props(s.triggerChevron)}
          />
        </MenuTrigger>
        <MenuContent align="end" aria-label={triggerLabel}>
          {tools.map((tool) => (
            <MenuItem
              key={tool.toolKey ?? tool.nodeId}
              disabled={!!tool.disabledReason}
              hint={tool.disabledReason ?? tool.engineLabel ?? undefined}
              data-live-tool-node={tool.nodeId ?? tool.toolKey}
              onClick={() => onRunTool(tool)}
            >
              {tool.title}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
    </span>
  );
}

/** "1 region: Detect text (Tesseract)", and why it cannot run when it cannot. */
function directToolTitle(
  tool: MatchedGraphTool,
  label: string | undefined,
  canStartRun: boolean,
): string {
  let title = tool.title;
  if (tool.engineLabel) title = `${title} (${tool.engineLabel})`;
  if (label) title = `${label}: ${title}`;
  return canStartRun ? title : `${title}\n${NO_RUN_PERMISSION}`;
}

export interface LiveToolResultBarProps {
  readonly preview?: PaneToolResultPreview | null;
  readonly error?: string | null;
  readonly onRetry?: () => void;
  readonly onDismiss: () => void;
}

/**
 * The pane's sub-header line for a live call's outcome: what it found and what
 * to do with it, or why it failed. A failure wins over an older result.
 */
export function LiveToolResultBar({
  preview,
  error,
  onRetry,
  onDismiss,
}: LiveToolResultBarProps) {
  if (error != null) {
    return (
      <div role="alert" data-live-tool-bar="error" {...stylex.props(s.bar)}>
        <span aria-hidden="true" {...stylex.props(s.mark, s.markError)} />
        <span {...stylex.props(s.message)}>{error}</span>
        <span {...stylex.props(s.actions)}>
          {onRetry ? (
            <Button size="xs" variant="secondary" onClick={onRetry}>
              Retry
            </Button>
          ) : null}
          <IconButton size="xs" label="Dismiss" onClick={onDismiss}>
            <X size={13} />
          </IconButton>
        </span>
      </div>
    );
  }

  if (preview == null) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-live-tool-bar="preview"
      {...stylex.props(s.bar)}
    >
      <span aria-hidden="true" {...stylex.props(s.mark, s.markPreview)} />
      <span {...stylex.props(s.message)}>{preview.summary}</span>
      <span {...stylex.props(s.actions)}>
        {preview.actions.map((action) => (
          <Button
            key={action.id}
            size="xs"
            variant={action.primary ? "primary" : "secondary"}
            onClick={action.onSelect}
          >
            {action.label}
          </Button>
        ))}
        <IconButton
          size="xs"
          label="Dismiss result"
          onClick={preview.onDismiss}
        >
          <X size={13} />
        </IconButton>
      </span>
    </div>
  );
}
