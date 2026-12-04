"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  MoreHorizontal,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@/components/ui/menu";
import { Select } from "@/components/ui/select";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { CompareMenu } from "./CompareMenu";
import { entryCount, type ReviewFilter } from "./review-reducer";
import { reviewFilters, type ReviewView } from "./review-view";
import { unitLabel } from "./unit-for";

const s = stylex.create({
  header: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
    height: "44px",
    paddingInline: tokens.space3,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
  },
  compactTop: {
    height: "52px",
    paddingInline: tokens.space1,
  },
  divider: {
    width: "1px",
    alignSelf: "stretch",
    marginBlock: "10px",
    backgroundColor: tokens.colorDivider,
    flexShrink: 0,
  },
  outputButton: {
    minWidth: 0,
    maxWidth: "36ch",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  pager: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    flexShrink: 0,
  },
  pagerLabel: {
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  pageInput: {
    width: "6ch",
    height: "28px",
    paddingInline: tokens.space1,
    fontSize: tokens.fontSizeSm,
    fontVariantNumeric: "tabular-nums",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorderStrong,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorText,
  },
  chips: {
    display: { default: "none", [breakpoints.roomy]: "flex" },
    gap: tokens.space1,
    minWidth: 0,
  },
  select: {
    display: { default: "block", [breakpoints.roomy]: "none" },
  },
  spacer: { flexGrow: 1 },
  compactTitle: {
    flexGrow: 1,
    minWidth: 0,
    display: "flex",
    justifyContent: "center",
  },
});

function OutputPicker({
  view,
  compact,
}: {
  view: ReviewView;
  compact: boolean;
}) {
  const current = view.current;
  const count = entryCount(view.state);
  const label = compact
    ? count > 0
      ? t("review.compactTitle", {
          output: view.outputTitle,
          index: view.state.index + 1,
          count,
        })
      : view.outputTitle
    : t("review.output", { step: view.stepTitle, output: view.outputTitle });
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            aria-label={t("review.outputMenu", { output: view.outputTitle })}
            xstyle={[s.outputButton, phoneTouch.rail]}
          />
        }
      >
        <span {...stylex.props(s.outputButton)}>{label}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </MenuTrigger>
      <MenuContent align="start">
        <MenuRadioGroup
          value={current ? `${current.nodeId}:${current.port}` : ""}
        >
          {view.outputs.map((output) => {
            const key = `${output.nodeId}:${output.port}`;
            return (
              <MenuRadioItem
                key={key}
                value={key}
                onClick={() => view.onPickOutput(output)}
              >
                {t("review.output", {
                  step: output.stepTitle,
                  output: output.outputTitle,
                })}
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

function Pager({ view }: { view: ReviewView }) {
  const [typing, setTyping] = React.useState(false);
  const count = entryCount(view.state);
  const unit = unitLabel(view.unit);
  const disabled = view.state.phase.kind !== "reading" || count === 0;
  const index = view.state.index;
  return (
    <span {...stylex.props(s.pager)}>
      <IconButton
        label={t(
          view.unit === "page" ? "review.prev.page" : "review.prev.item",
        )}
        size="sm"
        disabled={disabled || index <= 0}
        onClick={() => view.dispatch({ type: "prev" })}
      >
        <ChevronLeft size={16} />
      </IconButton>
      {typing ? (
        <input
          // A typed page lands on submit; Esc or leaving cancels.
          autoFocus
          type="number"
          min={1}
          max={count}
          defaultValue={index + 1}
          aria-label={t("review.goTo", { unit })}
          {...stylex.props(s.pageInput)}
          onBlur={() => setTyping(false)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setTyping(false);
            }
            if (event.key !== "Enter") return;
            const value = Number.parseInt(event.currentTarget.value, 10);
            if (Number.isFinite(value)) {
              view.dispatch({ type: "goTo", index: value - 1 });
            }
            setTyping(false);
          }}
        />
      ) : (
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled}
          aria-label={t("review.goTo", { unit })}
          onClick={() => setTyping(true)}
        >
          <span {...stylex.props(s.pagerLabel)}>
            {t("review.pager", {
              unit,
              index: count === 0 ? 0 : index + 1,
              count,
            })}
          </span>
        </Button>
      )}
      <IconButton
        label={t(
          view.unit === "page" ? "review.next.page" : "review.next.item",
        )}
        size="sm"
        disabled={disabled || index >= count - 1}
        onClick={() => view.dispatch({ type: "next" })}
      >
        <ChevronRight size={16} />
      </IconButton>
    </span>
  );
}

/** Chips at ≥ 1280, a "Show ▾" select below (§8.2 Header). */
export function FilterControl({ view }: { view: ReviewView }) {
  const filters = reviewFilters(view.state, { marks: Boolean(view.marksAt) });
  const set = (filter: ReviewFilter) =>
    view.dispatch({ type: "setFilter", filter });
  return (
    <>
      <span
        role="group"
        aria-label={t("review.filters")}
        {...stylex.props(s.chips)}
      >
        {filters.map((filter) => (
          <Button
            key={filter.value}
            variant="ghost"
            size="sm"
            pressed={view.state.filter === filter.value}
            onClick={() => set(filter.value)}
          >
            {filter.label}
          </Button>
        ))}
      </span>
      <Select
        size="sm"
        aria-label={t("review.filters")}
        value={view.state.filter}
        xstyle={s.select}
        onChange={(event) => set(event.currentTarget.value as ReviewFilter)}
      >
        {filters.map((filter) => (
          <option key={filter.value} value={filter.value}>
            {filter.label}
          </option>
        ))}
      </Select>
    </>
  );
}

/** ✓ Checked, next (X): marks the page and moves on in the filter (§8.4). */
export function CheckButton({
  view,
  size = "sm",
}: {
  view: ReviewView;
  size?: "sm" | "md";
}) {
  if (!view.canCheck) return null;
  const entry = view.entryAt(view.state.index);
  const disabled =
    view.state.phase.kind !== "reading" ||
    view.state.filter === "failed" ||
    entry.output === null;
  return (
    <Button
      variant="primary"
      size={size}
      xstyle={phoneTouch.rail}
      disabled={disabled}
      aria-keyshortcuts="X"
      title={
        entry.mark?.state === "checked" && entry.mark.by
          ? t("review.checkedBy", { name: entry.mark.by })
          : undefined
      }
      data-review-check=""
      onClick={() => view.dispatch({ type: "check" })}
    >
      <Check size={14} aria-hidden="true" />
      {t("review.check")}
    </Button>
  );
}

function MoreMenu({ view }: { view: ReviewView }) {
  const entry = view.entryAt(view.state.index);
  const reading = view.state.phase.kind === "reading";
  const canUncheck = Boolean(view.canCheck && entry.mark && reading);
  const canRemove = Boolean(
    view.corrections &&
    entry.correction &&
    reading &&
    view.editing?.available &&
    !view.editing.disabled,
  );
  const useEarlier =
    reading && view.compare?.on ? view.compare.useEarlier : undefined;
  if (!view.onShowOnCanvas && !canUncheck && !canRemove && !useEarlier) {
    return null;
  }
  return (
    <Menu>
      <MenuTrigger
        render={
          <IconButton
            label={t("review.more")}
            size="sm"
            xstyle={phoneTouch.rail}
          />
        }
      >
        <MoreHorizontal size={16} />
      </MenuTrigger>
      <MenuContent align="end">
        {canUncheck ? (
          <MenuItem onClick={() => view.dispatch({ type: "uncheck" })}>
            {t("review.uncheck")}
          </MenuItem>
        ) : null}
        {canRemove ? (
          <MenuItem onClick={view.corrections?.remove}>
            {t("review.remove")}
          </MenuItem>
        ) : null}
        {useEarlier ? (
          <MenuItem onClick={useEarlier}>{t("review.useEarlier")}</MenuItem>
        ) : null}
        {view.onShowOnCanvas ? (
          <MenuItem onClick={view.onShowOnCanvas}>
            {t("canvas.showOnCanvas")}
          </MenuItem>
        ) : null}
      </MenuContent>
    </Menu>
  );
}

/**
 * Review's header (§8.2, 44px): "{step} › {output} ▾" · ‹ Page 57 of 200 › ·
 * filters · ⋯. Compact (§3.6, 52px): ‹ · "{output} ▾ · 57 of 200" · ⋯, the
 * pager moving to the footer.
 */
export function ReviewHeader({
  view,
  compact,
  onBack,
}: {
  view: ReviewView;
  compact: boolean;
  onBack: () => void;
}) {
  if (compact) {
    return (
      <div {...stylex.props(s.header, s.compactTop)}>
        <IconButton
          label={t("review.back")}
          size="md"
          xstyle={phoneTouch.rail}
          onClick={onBack}
        >
          <ChevronLeft size={22} />
        </IconButton>
        <span {...stylex.props(s.compactTitle)}>
          <OutputPicker view={view} compact />
        </span>
        <CompareMenu
          compare={view.compare}
          compact
          disabled={view.state.phase.kind !== "reading"}
        />
        <MoreMenu view={view} />
      </div>
    );
  }
  return (
    <div {...stylex.props(s.header)}>
      <OutputPicker view={view} compact={false} />
      <span aria-hidden="true" {...stylex.props(s.divider)} />
      <Pager view={view} />
      <span aria-hidden="true" {...stylex.props(s.divider)} />
      <FilterControl view={view} />
      <span {...stylex.props(s.spacer)} />
      <CompareMenu
        compare={view.compare}
        disabled={view.state.phase.kind !== "reading"}
      />
      <CheckButton view={view} />
      <MoreMenu view={view} />
    </div>
  );
}
