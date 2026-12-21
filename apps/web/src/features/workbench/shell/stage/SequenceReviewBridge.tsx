"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { isShortcutTarget } from "../commands/keymap";
import { ComparePane } from "../review/ComparePane";
import { ConfirmCorrectionsStep } from "../review/ConfirmCorrectionsStep";
import { ConflictBanner } from "../review/ConflictBanner";
import { NewReadingBanner } from "../review/NewReadingBanner";
import {
  CheckButton,
  FilterControl,
  ReviewHeader,
} from "../review/ReviewHeader";
import { ReviewLine } from "../review/ReviewLine";
import { OutputPane } from "../review/OutputPane";
import { PagesStrip } from "../review/PagesStrip";
import { ReviewEmptyState } from "../review/ReviewEmptyState";
import { entryCount } from "../review/review-reducer";
import type { ReviewView } from "../review/review-view";
import { SourcePane } from "../review/SourcePane";
import { samePaneSource, type PaneSourceOption } from "./PaneSourcePicker";
import { StageHost } from "./StageHost";
import { StageUnavailable } from "./StageBoundary";
import { StagePaneHost } from "./StagePaneHost";
import { useStageMode } from "./stage-mode";
import type { SplitPaneRenderMeta } from "./SplitTreeRenderer";
import type {
  PaneSource,
  SplitAxis,
  StageDropTarget,
  StagePane,
  StageView,
} from "./stage-types";

/** A horizontal swipe on the footer longer than this pages (px). */
const SWIPE_MIN = 48;

const s = stylex.create({
  emptyHost: {
    display: "grid",
    gridTemplateRows: "auto minmax(0, 1fr)",
    height: "100%",
    minHeight: 0,
    minWidth: 0,
    backgroundColor: tokens.colorBg,
  },
  banner: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space3,
    minHeight: "36px",
    paddingBlock: tokens.space1,
    paddingInline: tokens.space3,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorText,
    backgroundColor: tokens.colorWarningSoft,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  bannerError: { backgroundColor: tokens.colorDangerHover },
  bannerText: { flexGrow: 1, minWidth: 0 },
  lines: { display: "grid", minWidth: 0 },
  filter: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    minHeight: "44px",
    paddingInline: tokens.space2,
    backgroundColor: tokens.colorSurface,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  readingTitle: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
  },
  footer: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: tokens.space2,
    alignItems: "center",
    height: "64px",
    paddingInline: tokens.space2,
    paddingBottom: "env(safe-area-inset-bottom, 0px)",
    boxSizing: "content-box",
    backgroundColor: tokens.colorSurface,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    touchAction: "pan-y",
  },
  footerThree: { gridTemplateColumns: "1fr 1.4fr 1fr" },
});

/** Review with nothing open yet: the empty notice, and a back control on a phone. */
export function ReviewStageEmpty({
  view,
  compact,
  onBack,
}: {
  readonly view: ReviewView;
  readonly compact: boolean;
  readonly onBack: () => void;
}) {
  const mode = useStageMode();
  if (mode === "use") return <StageUnavailable />;
  return (
    <section aria-label={t("review.region")} {...stylex.props(s.emptyHost)}>
      {compact ? <ReviewHeader view={view} compact onBack={onBack} /> : null}
      <ReviewEmptyState
        text={view.empty?.text ?? t("review.nothing")}
        action={view.empty?.action}
      />
    </section>
  );
}

export interface SequenceReviewBridgeProps {
  readonly reviewView: ReviewView;
  readonly stageView: StageView;
  readonly compact: boolean;
  readonly options: readonly PaneSourceOption[];
  readonly onBack: () => void;
  readonly onToggleMaximize: (paneId: string) => void;
  readonly onActivatePane: (paneId: string) => void;
  readonly onResizeSplit: (splitId: string, ratio: number) => void;
  readonly onSplitPane: (
    paneId: string,
    axis: SplitAxis,
    source: PaneSource,
  ) => void;
  readonly onClosePane: (paneId: string) => void;
  readonly onSetSource: (paneId: string, source: PaneSource) => void;
  /** The pane a Data flow tile points at. */
  readonly highlightedPaneId?: string | null;
  /** A pane dragged by its header dropped on another pane or a Stage edge. */
  readonly onMovePane?: (sourcePaneId: string, target: StageDropTarget) => void;
  /** Optional Stage-level banners (e.g. View freshness) rendered above Review banners. */
  readonly topBanners?: React.ReactNode;
}

/**
 * Sequence review inside the Stage. The header, banners and footer are
 * Review's; the panes are the Stage's split tree, so a third pane can sit
 * beside the source and the output.
 */
export function SequenceReviewBridge({
  reviewView: view,
  stageView,
  compact,
  options,
  onBack,
  onToggleMaximize,
  onActivatePane,
  onResizeSplit,
  onSplitPane,
  onClosePane,
  onSetSource,
  highlightedPaneId = null,
  onMovePane,
  topBanners,
}: SequenceReviewBridgeProps) {
  const useMode = useStageMode() === "use";
  // Keep the saved source and output while paging. Sequence corrections
  // create steps, unlike decisions submitted by the table review coordinator.
  const reviewView = React.useMemo<ReviewView>(
    () =>
      useMode
        ? {
            ...view,
            editing: undefined,
            corrections: undefined,
            orphans: null,
            compare: undefined,
            banner: null,
            onShowOnCanvas: undefined,
            outputs: [],
            levels: [],
            entryAt: (index) => {
              const entry = view.entryAt(index);
              if (!entry.failure) return entry;
              return { ...entry, failure: { ...entry.failure, reason: "" } };
            },
          }
        : view,
    [useMode, view],
  );
  const [left, setLeft] = React.useState<"earlier" | "source">("earlier");
  const comparing = Boolean(reviewView.compare?.on);
  const { dispatch: rawDispatch } = reviewView;
  const pendingSaveNextRef = React.useRef(false);
  const dispatch = React.useCallback(
    (action: Parameters<typeof rawDispatch>[0]) => {
      if (action.type === "save" && action.next === undefined) {
        const next = pendingSaveNextRef.current;
        pendingSaveNextRef.current = false;
        rawDispatch(next ? { ...action, next: true } : action);
        return;
      }
      if (action.type === "discard" || action.type === "close") {
        pendingSaveNextRef.current = false;
      }
      rawDispatch(action);
    },
    [rawDispatch],
  );
  const swipeRef = React.useRef<{ x: number; y: number } | null>(null);
  const phase = reviewView.state.phase.kind;
  const editingNow = !useMode && phase === "editing";
  const hasStep = reviewView.editing?.hasStep ?? false;
  const canEdit = Boolean(
    reviewView.editing?.available && !reviewView.editing.disabled,
  );
  const canCheck = Boolean(reviewView.canCheck);
  const reading = !reviewView.empty && phase === "reading";
  const boundView = React.useMemo(
    () => ({ ...reviewView, dispatch }),
    [dispatch, reviewView],
  );
  const requestTableSave = React.useCallback(
    (next?: boolean) => {
      const tableEditor = document.querySelector(
        "[data-review-editor] [data-table-editor]",
      );
      if (tableEditor) {
        pendingSaveNextRef.current = next === true;
        const request = new CustomEvent("grafy:review-save-request", {
          cancelable: true,
        });
        if (!tableEditor.dispatchEvent(request)) return;
        pendingSaveNextRef.current = false;
      }
      dispatch(
        next === undefined
          ? { type: "save", hasStep }
          : { type: "save", next, hasStep },
      );
    },
    [dispatch, hasStep],
  );

  React.useEffect(() => {
    if (!editingNow) {
      pendingSaveNextRef.current = false;
      return;
    }
    const onRejected = () => {
      pendingSaveNextRef.current = false;
    };
    window.addEventListener("grafy:review-save-rejected", onRejected);
    return () =>
      window.removeEventListener("grafy:review-save-rejected", onRejected);
  }, [editingNow]);

  React.useEffect(() => {
    if (useMode && !reading) return;
    const onSaveKey = (event: KeyboardEvent) => {
      if (!editingNow || event.isComposing) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== "s" && key !== "enter") return;
      event.preventDefault();
      event.stopPropagation();
      requestTableSave(key === "enter");
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!isShortcutTarget(event.target)) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (key === "j" || key === "ArrowRight") dispatch({ type: "next" });
      else if (key === "k" || key === "ArrowLeft") dispatch({ type: "prev" });
      else if (key === "Escape" && !useMode) dispatch({ type: "close" });
      else if (key === "x" && canCheck) dispatch({ type: "check" });
      else if (key === "e" && canEdit) dispatch({ type: "edit" });
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onSaveKey, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onSaveKey, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    canCheck,
    canEdit,
    dispatch,
    editingNow,
    hasStep,
    requestTableSave,
    useMode,
    reading,
  ]);

  if (reviewView.empty) {
    return (
      <ReviewStageEmpty view={reviewView} compact={compact} onBack={onBack} />
    );
  }

  const statePhase = reviewView.state.phase;
  const entry =
    statePhase.kind === "loading" || statePhase.kind === "error"
      ? null
      : reviewView.entryAt(reviewView.state.index);
  const lines: React.ReactNode[] = [];
  if (!useMode && statePhase.kind === "conflict") {
    lines.push(
      <ConflictBanner
        key="conflict"
        name={statePhase.name === "" ? null : statePhase.name}
        onKeepMine={() => dispatch({ type: "keepMine" })}
        onUseTheirs={() => dispatch({ type: "useTheirs" })}
      />,
    );
  }
  if (!useMode && statePhase.kind === "editing" && statePhase.ask) {
    lines.push(
      <ReviewLine
        key="unsaved"
        kind="unsaved"
        tone="warning"
        role="alert"
        text={t("review.unsaved")}
        actions={[
          {
            label: t("review.save"),
            primary: true,
            onClick: () => requestTableSave(),
          },
          {
            label: t("review.discard"),
            onClick: () => dispatch({ type: "discard" }),
          },
          {
            label: t("review.keepEditing"),
            onClick: () => dispatch({ type: "keepEditing" }),
          },
        ]}
      />,
    );
  }
  if (
    statePhase.kind === "reading" &&
    entry?.correction?.newReading &&
    reviewView.corrections
  ) {
    lines.push(
      <NewReadingBanner
        key="newReading"
        disabled={!canEdit}
        onKeep={reviewView.corrections.keep}
        onUseNew={reviewView.corrections.useNew}
      />,
    );
  }
  if (comparing && reviewView.compare?.note) {
    lines.push(
      <ReviewLine
        key="compare"
        kind="compare"
        tone="info"
        text={reviewView.compare.note}
        actions={[
          {
            label: t("review.compare.off"),
            onClick: () => reviewView.compare?.pick(null),
          },
        ]}
      />,
    );
  }
  if (reviewView.orphans && reviewView.orphans.count > 0) {
    lines.push(
      <ReviewLine
        key="orphans"
        kind="orphans"
        tone="info"
        text={t("review.orphans", { count: reviewView.orphans.count })}
        actions={[
          {
            label: t("review.removeOrphans"),
            onClick: reviewView.orphans.remove,
            disabled: !canEdit,
          },
        ]}
      />,
    );
  }

  const banner = reviewView.banner;
  const bannerLine = banner ? (
    <div
      role="status"
      data-review-banner={banner.kind}
      {...stylex.props(s.banner, banner.kind === "failed" && s.bannerError)}
    >
      <span {...stylex.props(s.bannerText)}>{banner.text}</span>
      {banner.action ? (
        <Button
          variant="secondary"
          size="xs"
          xstyle={phoneTouch.rail}
          onClick={banner.action.onClick}
        >
          {banner.action.label}
        </Button>
      ) : null}
    </div>
  ) : null;
  const banners =
    compact || bannerLine || lines.length > 0 ? (
      <div {...stylex.props(s.lines)}>
        {compact ? (
          <div {...stylex.props(s.filter)}>
            <FilterControl view={reviewView} />
          </div>
        ) : null}
        {bannerLine}
        {lines}
      </div>
    ) : null;

  const blocked =
    statePhase.kind === "loading" ? (
      <ReviewEmptyState text={t("review.loading")} />
    ) : statePhase.kind === "error" ? (
      <ReviewEmptyState
        text={
          useMode
            ? t("review.error")
            : (statePhase.message ?? t("review.error"))
        }
        action={{
          label: t("review.retry"),
          onClick: () => dispatch({ type: "retry" }),
        }}
      />
    ) : null;

  const confirmEarlier = reviewView.compare?.confirm;
  const confirm = reviewView.editing ? (
    <>
      <ConfirmCorrectionsStep
        open={statePhase.kind === "confirmStep"}
        step={reviewView.editing.producerTitle}
        onConfirm={() => dispatch({ type: "confirmStep" })}
        onCancel={() => dispatch({ type: "cancelConfirm" })}
      />
      {confirmEarlier ? (
        <ConfirmCorrectionsStep
          open={confirmEarlier.open}
          step={reviewView.editing.producerTitle}
          onConfirm={confirmEarlier.onConfirm}
          onCancel={confirmEarlier.onCancel}
        />
      ) : null}
    </>
  ) : null;

  const openSources = Object.values(stageView.panes).map((pane) => pane.source);
  const count = entryCount(reviewView.state);
  const index = reviewView.state.index;
  const paging = statePhase.kind === "reading";
  const footer = compact ? (
    <div
      data-review-footer=""
      {...stylex.props(s.footer, !editingNow && canCheck && s.footerThree)}
      onPointerDown={(event) => {
        swipeRef.current = { x: event.clientX, y: event.clientY };
      }}
      onPointerUp={(event) => {
        const start = swipeRef.current;
        swipeRef.current = null;
        if (!start) return;
        const dx = event.clientX - start.x;
        if (
          Math.abs(dx) < SWIPE_MIN ||
          Math.abs(dx) < Math.abs(event.clientY - start.y)
        ) {
          return;
        }
        dispatch({ type: dx < 0 ? "next" : "prev" });
      }}
    >
      {editingNow ? (
        <>
          <Button
            variant="secondary"
            size="md"
            xstyle={phoneTouch.rail}
            onClick={() => dispatch({ type: "discard" })}
          >
            {t("review.discard")}
          </Button>
          <Button
            variant="primary"
            size="md"
            xstyle={phoneTouch.rail}
            onClick={() => requestTableSave()}
          >
            {t("review.save")}
          </Button>
        </>
      ) : (
        <>
          <Button
            variant="secondary"
            size="md"
            xstyle={phoneTouch.rail}
            disabled={!paging || index <= 0}
            aria-label={t(
              reviewView.unit === "page"
                ? "review.prev.page"
                : "review.prev.item",
            )}
            onClick={() => dispatch({ type: "prev" })}
          >
            <ChevronLeft size={16} aria-hidden="true" />
            {t("review.prevShort")}
          </Button>
          {canCheck ? <CheckButton view={reviewView} size="md" /> : null}
          <Button
            variant="secondary"
            size="md"
            xstyle={phoneTouch.rail}
            disabled={!paging || index >= count - 1}
            aria-label={t(
              reviewView.unit === "page"
                ? "review.next.page"
                : "review.next.item",
            )}
            onClick={() => dispatch({ type: "next" })}
          >
            {t("review.nextShort")}
            <ChevronRight size={16} aria-hidden="true" />
          </Button>
        </>
      )}
    </div>
  ) : (
    <PagesStrip view={reviewView} />
  );

  const renderReviewSlot = (
    pane: StagePane,
    meta: SplitPaneRenderMeta,
    windowControls: React.ReactNode,
  ) => {
    if (pane.source.kind !== "review-slot") return null;
    if (pane.source.role === "output") {
      return (
        <OutputPane
          view={boundView}
          windowControls={windowControls}
          onHeaderDragStart={meta.onHeaderDragStart}
        />
      );
    }
    if (comparing && left === "earlier") {
      return (
        <ComparePane
          view={reviewView}
          onShowSource={() => setLeft("source")}
          windowControls={windowControls}
          onHeaderDragStart={meta.onHeaderDragStart}
        />
      );
    }
    return (
      <SourcePane
        view={reviewView}
        onShowEarlier={comparing ? () => setLeft("earlier") : undefined}
        windowControls={windowControls}
        onHeaderDragStart={meta.onHeaderDragStart}
      />
    );
  };

  return (
    <>
      <StageHost
        view={stageView}
        compact={compact}
        label={t("review.region")}
        header={
          useMode ? (
            compact ? null : (
              <div {...stylex.props(s.filter)}>
                <span {...stylex.props(s.readingTitle)}>
                  {count
                    ? t("review.compactTitle", {
                        output: reviewView.outputTitle,
                        index: index + 1,
                        count,
                      })
                    : reviewView.outputTitle}
                </span>
                <FilterControl view={reviewView} />
                <CheckButton view={reviewView} />
              </div>
            )
          ) : (
            <ReviewHeader view={reviewView} compact={compact} onBack={onBack} />
          )
        }
        banners={
          topBanners || banners ? (
            <>
              {topBanners}
              {banners}
            </>
          ) : null
        }
        footer={footer}
        highlightedPaneId={highlightedPaneId}
        onMovePane={onMovePane}
        compactEditing={editingNow}
        disableEscapeClose
        body={blocked}
        onCloseStage={onBack}
        onToggleMaximize={onToggleMaximize}
        onActivatePane={onActivatePane}
        onResizeSplit={onResizeSplit}
        paneLabel={(pane, paneIndex) => {
          if (pane.source.kind === "review-slot") {
            if (pane.source.role === "output") {
              return comparing
                ? t("review.toggle.now")
                : t("review.toggle.text");
            }
            return comparing && left === "earlier"
              ? t("review.toggle.earlier")
              : t("review.toggle.scan");
          }
          return (
            options.find((option) => samePaneSource(option.source, pane.source))
              ?.label ?? `Pane ${paneIndex + 1}`
          );
        }}
        renderPane={(pane, meta) => (
          <StagePaneHost
            pane={pane}
            meta={meta}
            options={options}
            openSources={openSources}
            onSplit={onSplitPane}
            onClosePane={onClosePane}
            onToggleMaximize={onToggleMaximize}
            onSetSource={onSetSource}
            renderReviewSlot={renderReviewSlot}
          />
        )}
      />
      {confirm}
    </>
  );
}
