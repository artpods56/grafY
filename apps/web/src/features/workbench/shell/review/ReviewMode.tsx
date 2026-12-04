"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { isShortcutTarget } from "../commands/keymap";
import { ComparePane } from "./ComparePane";
import { ConfirmCorrectionsStep } from "./ConfirmCorrectionsStep";
import { ConflictBanner } from "./ConflictBanner";
import { NewReadingBanner } from "./NewReadingBanner";
import { CheckButton, FilterControl, ReviewHeader } from "./ReviewHeader";
import { ReviewLine } from "./ReviewLine";
import { OutputPane } from "./OutputPane";
import { PagesStrip } from "./PagesStrip";
import { ReviewEmptyState } from "./ReviewEmptyState";
import { entryCount } from "./review-reducer";
import type { ReviewView } from "./review-view";
import { SourcePane } from "./SourcePane";

/** What the phone shows (§3.6): the scan, the text, or both stacked. */
export type CompactPaneView = "scan" | "text" | "both";

/** A horizontal swipe on the footer longer than this pages (px). */
const SWIPE_MIN = 48;

const enter = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(8px)" },
  to: { opacity: 1, transform: "none" },
});

const s = stylex.create({
  mode: {
    display: "grid",
    gridTemplateRows: "auto auto minmax(0, 1fr) auto",
    minWidth: 0,
    minHeight: 0,
    height: "100%",
    backgroundColor: tokens.colorBg,
    animationName: enter,
    animationDuration: {
      default: "160ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    animationTimingFunction: "ease-out",
  },
  panes: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
    gap: "1px",
    minHeight: 0,
    backgroundColor: tokens.colorDivider,
  },
  stack: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "minmax(0, 1fr)",
    gap: "1px",
    minHeight: 0,
    backgroundColor: tokens.colorDivider,
  },
  both: { gridTemplateRows: "minmax(0, 45fr) minmax(0, 55fr)" },
  // Editing on a phone: the scan collapses to a strip over the editor.
  bothEditing: { gridTemplateRows: "96px minmax(0, 1fr)" },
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
  toggles: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    height: "44px",
    paddingInline: tokens.space2,
    backgroundColor: tokens.colorSurface,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  toggleGroup: { flexGrow: 1, maxWidth: "260px" },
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
  lines: { display: "grid", minWidth: 0 },
  compactRows: { gridTemplateRows: "auto auto auto minmax(0, 1fr) auto" },
  paneCell: { display: "grid", minHeight: 0, minWidth: 0 },
  hidden: { display: "none" },
  empty: { gridRow: "1 / -1", minHeight: 0 },
});

/**
 * Review mode (§8.2, §3.6): a reader in the main region beside the activity
 * bar, a sibling of the canvas, which stays mounted underneath. It draws
 * `view` and dispatches; `useReviewSession` owns the state.
 *
 * Keys: J or → next, K or ← previous, Esc back to the canvas. They never
 * fire in a text field, a menu or a dialog (the canvas guard).
 */
export function ReviewMode({
  view,
  compact,
  onBack,
}: {
  view: ReviewView;
  compact: boolean;
  onBack: () => void;
}) {
  const [paneView, setPaneView] = React.useState<CompactPaneView>("both");
  // With Compare on, the source side shows the earlier output unless the
  // scan is asked back (§3.6).
  const [left, setLeft] = React.useState<"earlier" | "source">("earlier");
  const comparing = Boolean(view.compare?.on);
  const leftPane =
    comparing && left === "earlier" ? (
      <ComparePane view={view} onShowSource={() => setLeft("source")} />
    ) : (
      <SourcePane
        view={view}
        onShowEarlier={comparing ? () => setLeft("earlier") : undefined}
      />
    );
  const { dispatch } = view;
  const swipeRef = React.useRef<{ x: number; y: number } | null>(null);

  const phase = view.state.phase.kind;
  const editingNow = phase === "editing";
  const hasStep = view.editing?.hasStep ?? false;
  const canEdit = Boolean(view.editing?.available && !view.editing.disabled);
  const canCheck = Boolean(view.canCheck);
  React.useEffect(() => {
    // ⌘S and ⌘↵ save from inside the editor, before the Project's keymap
    // (where ⌘↵ would run).
    const onSaveKey = (event: KeyboardEvent) => {
      if (!editingNow || event.isComposing) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== "s" && key !== "enter") return;
      event.preventDefault();
      event.stopPropagation();
      dispatch({ type: "save", next: key === "enter", hasStep });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!isShortcutTarget(event.target)) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (key === "j" || key === "ArrowRight") dispatch({ type: "next" });
      else if (key === "k" || key === "ArrowLeft") dispatch({ type: "prev" });
      else if (key === "Escape") dispatch({ type: "close" });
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
  }, [canCheck, canEdit, dispatch, editingNow, hasStep]);

  const count = entryCount(view.state);
  const banner = view.banner;
  const header = <ReviewHeader view={view} compact={compact} onBack={onBack} />;

  if (view.empty) {
    return (
      <section
        aria-label={t("review.region")}
        data-review-mode=""
        {...stylex.props(s.mode)}
      >
        {compact ? header : null}
        <div {...stylex.props(s.empty)}>
          <ReviewEmptyState text={view.empty.text} action={view.empty.action} />
        </div>
      </section>
    );
  }

  const statePhase = view.state.phase;
  const entry =
    statePhase.kind === "loading" || statePhase.kind === "error"
      ? null
      : view.entryAt(view.state.index);
  const lines: React.ReactNode[] = [];
  if (statePhase.kind === "conflict") {
    lines.push(
      <ConflictBanner
        key="conflict"
        name={statePhase.name === "" ? null : statePhase.name}
        onKeepMine={() => dispatch({ type: "keepMine" })}
        onUseTheirs={() => dispatch({ type: "useTheirs" })}
      />,
    );
  }
  if (statePhase.kind === "editing" && statePhase.ask) {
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
            onClick: () => dispatch({ type: "save", hasStep }),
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
    view.corrections
  ) {
    lines.push(
      <NewReadingBanner
        key="newReading"
        disabled={!canEdit}
        onKeep={view.corrections.keep}
        onUseNew={view.corrections.useNew}
      />,
    );
  }
  if (comparing && view.compare?.note) {
    lines.push(
      <ReviewLine
        key="compare"
        kind="compare"
        tone="info"
        text={view.compare.note}
        actions={[
          {
            label: t("review.compare.off"),
            onClick: () => view.compare?.pick(null),
          },
        ]}
      />,
    );
  }
  if (view.orphans && view.orphans.count > 0) {
    lines.push(
      <ReviewLine
        key="orphans"
        kind="orphans"
        tone="info"
        text={t("review.orphans", { count: view.orphans.count })}
        actions={[
          {
            label: t("review.removeOrphans"),
            onClick: view.orphans.remove,
            disabled: !canEdit,
          },
        ]}
      />,
    );
  }
  const confirmEarlier = view.compare?.confirm;
  const confirm = view.editing ? (
    <>
      <ConfirmCorrectionsStep
        open={statePhase.kind === "confirmStep"}
        step={view.editing.producerTitle}
        onConfirm={() => dispatch({ type: "confirmStep" })}
        onCancel={() => dispatch({ type: "cancelConfirm" })}
      />
      {confirmEarlier ? (
        <ConfirmCorrectionsStep
          open={confirmEarlier.open}
          step={view.editing.producerTitle}
          onConfirm={confirmEarlier.onConfirm}
          onCancel={confirmEarlier.onCancel}
        />
      ) : null}
    </>
  ) : null;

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
  const bannerNode =
    bannerLine || lines.length > 0 ? (
      <div {...stylex.props(s.lines)}>
        {bannerLine}
        {lines}
      </div>
    ) : null;

  const reading =
    view.state.phase.kind === "loading" ? (
      <ReviewEmptyState text={t("review.loading")} />
    ) : view.state.phase.kind === "error" ? (
      <ReviewEmptyState
        text={view.state.phase.message ?? t("review.error")}
        action={{
          label: t("review.retry"),
          onClick: () => dispatch({ type: "retry" }),
        }}
      />
    ) : null;

  if (!compact) {
    return (
      <section
        aria-label={t("review.region")}
        data-review-mode=""
        {...stylex.props(s.mode)}
      >
        {header}
        {bannerNode ?? <span />}
        {reading ?? (
          <div {...stylex.props(s.panes)}>
            {leftPane}
            <OutputPane view={view} />
          </div>
        )}
        <PagesStrip view={view} />
        {confirm}
      </section>
    );
  }

  const index = view.state.index;
  const paging = view.state.phase.kind === "reading";
  return (
    <section
      aria-label={t("review.region")}
      data-review-mode=""
      data-compact=""
      {...stylex.props(s.mode, s.compactRows)}
    >
      {header}
      <div {...stylex.props(s.toggles)}>
        <SegmentedControl<CompactPaneView>
          aria-label={t("review.view")}
          size="sm"
          value={paneView}
          onValueChange={setPaneView}
          xstyle={s.toggleGroup}
          options={
            comparing
              ? [
                  { value: "scan", label: t("review.toggle.earlier") },
                  { value: "text", label: t("review.toggle.now") },
                  { value: "both", label: t("review.toggle.both") },
                ]
              : [
                  { value: "scan", label: t("review.toggle.scan") },
                  { value: "text", label: t("review.toggle.text") },
                  { value: "both", label: t("review.toggle.both") },
                ]
          }
        />
        <FilterControl view={view} />
      </div>
      {bannerNode ?? <span />}
      {reading ?? (
        <div
          {...stylex.props(
            s.stack,
            paneView === "both" && (editingNow ? s.bothEditing : s.both),
          )}
        >
          <div {...stylex.props(s.paneCell, paneView === "text" && s.hidden)}>
            {leftPane}
          </div>
          <div {...stylex.props(s.paneCell, paneView === "scan" && s.hidden)}>
            <OutputPane view={view} />
          </div>
        </div>
      )}
      <div
        data-review-footer=""
        {...stylex.props(s.footer, !editingNow && canCheck && s.footerThree)}
        // A swipe pages here only, never on the scan, so it never fights
        // pinch and pan (§8.2 Compact).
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
          )
            return;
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
              onClick={() => dispatch({ type: "save", hasStep })}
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
                view.unit === "page" ? "review.prev.page" : "review.prev.item",
              )}
              onClick={() => dispatch({ type: "prev" })}
            >
              <ChevronLeft size={16} aria-hidden="true" />
              {t("review.prevShort")}
            </Button>
            {canCheck ? <CheckButton view={view} size="md" /> : null}
            <Button
              variant="secondary"
              size="md"
              xstyle={phoneTouch.rail}
              disabled={!paging || index >= count - 1}
              aria-label={t(
                view.unit === "page" ? "review.next.page" : "review.next.item",
              )}
              onClick={() => dispatch({ type: "next" })}
            >
              {t("review.nextShort")}
              <ChevronRight size={16} aria-hidden="true" />
            </Button>
          </>
        )}
      </div>
      {confirm}
    </section>
  );
}
