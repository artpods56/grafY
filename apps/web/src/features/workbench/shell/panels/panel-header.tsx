"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

/**
 * The host's top row, for a view to fill. Docked and overlaid, the host draws
 * one 40px row with Hide at its end and the view's row is portalled in before
 * it. The compact sheet has no such row, so the view's row stays in place.
 */
export const PanelHeaderSlotContext = React.createContext<HTMLElement | null>(
  null,
);

const s = stylex.create({
  inline: {
    flexShrink: 0,
    minHeight: "40px",
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    paddingInline: tokens.space3,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  tabs: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
    display: "flex",
    gap: tokens.space3,
    overflow: "hidden",
  },
  tab: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    paddingInline: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    boxShadow: "none",
    color: {
      default: tokens.colorMuted,
      ":hover": tokens.colorText,
    },
    font: "inherit",
    fontSize: tokens.fontSizeSm,
    whiteSpace: "nowrap",
    cursor: "pointer",
    outlineOffset: "-2px",
  },
  tabSelected: {
    boxShadow: `inset 0 -2px 0 ${tokens.colorAccent}`,
    color: {
      default: tokens.colorTextEmphasis,
      ":hover": tokens.colorTextEmphasis,
    },
    fontWeight: 600,
  },
  tabCount: {
    color: tokens.colorMuted,
    fontWeight: 400,
    fontVariantNumeric: "tabular-nums",
  },
  title: {
    flex: 1,
    minWidth: 0,
    margin: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
  },
});

/** A view's top row: in the host's header when it has one, else in place. */
export function PanelHeader({ children }: { children: React.ReactNode }) {
  const slot = React.useContext(PanelHeaderSlotContext);
  if (slot) return createPortal(children, slot);
  return <div {...stylex.props(s.inline)}>{children}</div>;
}

/** Shared underline tab strip for panel headers (Files, Runs, etc.). */
export function PanelHeaderTabs({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div role="tablist" aria-label={label} {...stylex.props(s.tabs)}>
      {children}
    </div>
  );
}

/** One tab inside `PanelHeaderTabs`, with optional tabular count badge. */
export function PanelHeaderTab({
  selected,
  onSelect,
  label,
  count,
}: {
  selected: boolean;
  onSelect: () => void;
  label: string;
  count?: number;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (
          event.key !== "ArrowLeft" &&
          event.key !== "ArrowRight" &&
          event.key !== "Home" &&
          event.key !== "End"
        ) {
          return;
        }
        const tabs = Array.from(
          event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
            '[role="tab"]',
          ) ?? [],
        );
        if (tabs.length === 0) return;
        const index = tabs.indexOf(event.currentTarget);
        let target: HTMLButtonElement | undefined;
        if (event.key === "Home") target = tabs[0];
        else if (event.key === "End") target = tabs[tabs.length - 1];
        else if (event.key === "ArrowRight")
          target = tabs[(index + 1) % tabs.length];
        else target = tabs[(index - 1 + tabs.length) % tabs.length];
        if (!target) return;
        event.preventDefault();
        target.focus();
        target.click();
      }}
      {...stylex.props(s.tab, selected ? s.tabSelected : null)}
    >
      {label}
      {count === undefined ? null : (
        <span {...stylex.props(s.tabCount)}>{count}</span>
      )}
    </button>
  );
}

/** Quiet single-line summary/title inside `PanelHeader` for non-tabbed views. */
export function PanelHeaderTitle({ children }: { children: React.ReactNode }) {
  return <p {...stylex.props(s.title)}>{children}</p>;
}
