"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ArrowLeft } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { isComposingKeyEvent } from "@/lib/keyboard";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { isShortcutTarget, SHORTCUT_POPUPS } from "../commands/keymap";
import { StageObservation } from "../presence/view-session-context";
import {
  SplitTreeRenderer,
  type SplitPaneRenderMeta,
} from "./SplitTreeRenderer";
import { listLeafPaneIds } from "./stage-layout-reducer";
import { StageUnavailable } from "./StageBoundary";
import { useStageMode } from "./stage-mode";
import { viewForUse } from "./stage-use-view";
import type { StageDropTarget, StagePane, StageView } from "./stage-types";

export interface StageHostProps {
  readonly view: StageView;
  readonly compact: boolean;
  /**
   * A coordinator's own header (the sequence review's ReviewHeader). Without
   * one the Stage draws its quiet bar on compact only — back, the view's
   * title, the pane count, and `barActions`. Desktop draws no bar: the
   * project bar's `Canvas | View` switch above already owns closing the
   * Stage.
   */
  readonly header?: React.ReactNode;
  /** Lines under the header: a conflict, a new reading, unsaved edits. */
  readonly banners?: React.ReactNode;
  /** A strip under the panes: the pages strip, a compact footer. */
  readonly footer?: React.ReactNode;
  /** The pane a Data flow tile is pointing at, outlined while it is hovered. */
  readonly highlightedPaneId?: string | null;
  /**
   * A pane dragged by its header dropped on another pane or along a Stage
   * edge. Without it the panes cannot be dragged.
   */
  readonly onMovePane?: (sourcePaneId: string, target: StageDropTarget) => void;
  /**
   * Accessible name of the region. Sequence review keeps "Review"; other
   * views use the view title, or "View".
   */
  readonly label?: string;
  /**
   * Replaces the split panes. Review uses it while a reading is loading or
   * failed, and still keeps the header, banners and footer.
   */
  readonly body?: React.ReactNode;
  readonly paneLabel?: (pane: StagePane, index: number) => string;
  readonly compactEditing?: boolean;
  /**
   * Trailing controls in the Stage's compact quiet bar. Ignored on desktop
   * and when `header` is given.
   */
  readonly barActions?: React.ReactNode;
  /**
   * Leave Escape to the coordinator, which closes on it itself. Escape still
   * restores a maximized pane first when `onToggleMaximize` is given.
   */
  readonly disableEscapeClose?: boolean;
  readonly onSaveShortcut?: () => void;
  readonly onSaveNextShortcut?: () => void;
  readonly onCloseStage: () => void;
  /** Restores a maximized pane on Escape. Without it Escape only closes. */
  readonly onToggleMaximize?: (paneId: string) => void;
  readonly onActivatePane: (paneId: string) => void;
  readonly onResizeSplit: (splitId: string, ratio: number) => void;
  readonly renderPane: (
    pane: StagePane,
    meta: SplitPaneRenderMeta,
  ) => React.ReactNode;
}

const enter = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(8px)" },
  to: { opacity: 1, transform: "none" },
});

const s = stylex.create({
  host: {
    display: "grid",
    gridTemplateRows: "auto auto minmax(0, 1fr) auto",
    gridTemplateColumns: "minmax(0, 1fr)",
    width: "100%",
    height: "100%",
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
    backgroundColor: tokens.colorBg,
    animationName: enter,
    animationDuration: {
      default: "160ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    animationTimingFunction: "ease-out",
  },
  // Each part names its row, so an absent header or banner leaves an empty
  // `auto` row (0px) instead of pulling the panes up into it.
  headerRow: { gridRow: 1, minWidth: 0 },
  bannerRow: { gridRow: 2, display: "grid", minWidth: 0 },
  panesRow: { gridRow: 3, minWidth: 0, minHeight: 0 },
  footerRow: { gridRow: 4, minWidth: 0 },
  bar: {
    gridRow: 1,
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
    height: "40px",
    paddingInline: tokens.space2,
    backgroundColor: tokens.colorSurface,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  barCompact: { height: "48px", paddingInline: tokens.space1 },
  titleBlock: {
    display: "flex",
    alignItems: "baseline",
    gap: tokens.space2,
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
  },
  title: {
    margin: 0,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  count: {
    flexShrink: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorSubtle,
    fontVariantNumeric: "tabular-nums",
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
    marginLeft: "auto",
  },
  // While a shared View session is followed, the Stage's edge wears the
  // followed participant's colour; the project bar's chip says who and
  // offers Take over.
  framed: { position: "relative" },
  followFrame: {
    position: "absolute",
    inset: 0,
    zIndex: layers.frame,
    boxSizing: "border-box",
    borderWidth: 2,
    borderStyle: "solid",
    pointerEvents: "none",
  },
});

/**
 * The Stage over the canvas: one header (the coordinator's, or the Stage's
 * compact quiet bar), optional banners, the split panes, and an optional
 * footer. It draws `view` and reports gestures; the reducer owns the layout.
 *
 * Escape (outside fields, menus and dialogs) restores a maximized pane first,
 * then closes the Stage unless a coordinator owns Escape. It listens on
 * `document` so it runs before a coordinator's `window` listener and can
 * mark the key handled.
 */
export function StageHost({
  view,
  compact,
  header,
  banners,
  footer,
  highlightedPaneId = null,
  onMovePane,
  label,
  body,
  paneLabel,
  compactEditing,
  barActions,
  disableEscapeClose = false,
  onSaveShortcut,
  onSaveNextShortcut,
  onCloseStage,
  onToggleMaximize,
  onActivatePane,
  onResizeSplit,
  renderPane,
}: StageHostProps) {
  const mode = useStageMode();
  const useMode = mode === "use";
  const displayed = React.useMemo(
    () => (useMode ? viewForUse(view) : view),
    [useMode, view],
  );
  const paneCount = listLeafPaneIds(view.root).length;
  const maximizedPaneId = view.maximizedPaneId;
  const observation = React.useContext(StageObservation);
  const followingColor =
    !useMode && observation?.following === true
      ? (observation.color ?? null)
      : null;

  React.useEffect(() => {
    if (useMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented || isComposingKeyEvent(event)) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return;
      }
      if (!isShortcutTarget(event.target)) return;
      if (maximizedPaneId !== null && onToggleMaximize) {
        event.preventDefault();
        onToggleMaximize(maximizedPaneId);
        return;
      }
      if (disableEscapeClose) return;
      event.preventDefault();
      onCloseStage();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [
    disableEscapeClose,
    maximizedPaneId,
    onCloseStage,
    onToggleMaximize,
    useMode,
  ]);

  const stageRef = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    if (!onSaveShortcut && !onSaveNextShortcut) return;
    const onSaveKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.defaultPrevented || isComposingKeyEvent(event)) return;
      const key = event.key.toLowerCase();
      const save =
        key === "s"
          ? onSaveShortcut
          : key === "enter"
            ? onSaveNextShortcut
            : undefined;
      if (!save) return;

      // Approving a row can remove the focused element, leaving focus on body.
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target === document.body) {
        if (document.activeElement !== target) return;
      } else if (!stageRef.current?.contains(target)) return;
      if (
        document.querySelector(
          `:is(${SHORTCUT_POPUPS}, [role="listbox"][data-open]):not([hidden], [aria-hidden="true"])`,
        )
      )
        return;

      // Only the active correction and decision drafts own Review's save keys.
      const draft = target.matches(
        "[data-review-editor] :is(input, textarea), [data-review-cell-input]",
      );
      if (!isShortcutTarget(target, draft)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) save();
    };
    document.addEventListener("keydown", onSaveKey, true);
    return () => document.removeEventListener("keydown", onSaveKey, true);
  }, [onSaveShortcut, onSaveNextShortcut]);

  const title = view.title ?? "View";

  return (
    <section
      aria-label={label ?? title}
      data-stage-host="true"
      ref={stageRef}
      data-stage-mode={mode}
      data-compact={compact ? "" : undefined}
      data-view-session-following={followingColor !== null ? "true" : undefined}
      {...stylex.props(s.host, followingColor !== null && s.framed)}
    >
      {followingColor !== null ? (
        <div
          aria-hidden="true"
          data-stage-follow-frame=""
          {...stylex.props(s.followFrame)}
          style={{ borderColor: followingColor }}
        />
      ) : null}
      {header != null ? (
        <div data-stage-header="" {...stylex.props(s.headerRow)}>
          {header}
        </div>
      ) : compact && !useMode ? (
        <div data-stage-bar="" {...stylex.props(s.bar, s.barCompact)}>
          <IconButton
            label={t("review.back")}
            size="md"
            xstyle={phoneTouch.rail}
            onClick={onCloseStage}
          >
            <ArrowLeft size={20} />
          </IconButton>
          <div {...stylex.props(s.titleBlock)}>
            <h2 data-stage-title="" {...stylex.props(s.title)}>
              {title}
            </h2>
            {paneCount > 1 ? (
              <span data-stage-pane-count="" {...stylex.props(s.count)}>
                {paneCount} panes
              </span>
            ) : null}
          </div>
          {barActions != null ? (
            <div {...stylex.props(s.actions)}>{barActions}</div>
          ) : null}
        </div>
      ) : null}
      {banners != null ? (
        <div data-stage-banners="" {...stylex.props(s.bannerRow)}>
          {banners}
        </div>
      ) : null}
      <div {...stylex.props(s.panesRow)}>
        {body ??
          (displayed ? (
            <SplitTreeRenderer
              view={displayed}
              compact={compact}
              paneLabel={paneLabel}
              compactEditing={compactEditing}
              highlightedPaneId={useMode ? null : highlightedPaneId}
              onMovePane={useMode ? undefined : onMovePane}
              onActivatePane={onActivatePane}
              onResizeSplit={onResizeSplit}
              onRestoreSplit={
                !useMode && onToggleMaximize && maximizedPaneId !== null
                  ? () => onToggleMaximize(maximizedPaneId)
                  : undefined
              }
              renderPane={renderPane}
            />
          ) : (
            <StageUnavailable />
          ))}
      </div>
      {footer != null ? (
        <div data-stage-footer="" {...stylex.props(s.footerRow)}>
          {footer}
        </div>
      ) : null}
    </section>
  );
}
