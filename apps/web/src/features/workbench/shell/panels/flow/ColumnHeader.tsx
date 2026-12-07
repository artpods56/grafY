"use client";

import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

const s = stylex.create({
  bar: {
    position: "sticky",
    top: 0,
    zIndex: 1,
    flexShrink: 0,
    height: "24px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.space2,
    paddingInline: tokens.space3,
    backgroundColor: tokens.colorSurface,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    fontSize: "10px",
    fontWeight: 600,
    letterSpacing: "0.05em",
    textTransform: "uppercase",
    color: tokens.colorSubtle,
    userSelect: "none",
  },
  right: {
    flexShrink: 0,
    textAlign: "end",
    paddingInlineEnd: "24px",
  },
  rightFlush: {
    paddingInlineEnd: 0,
  },
});

/**
 * Sticky 24px column header strip shared across Steps, Runs and Files so every
 * panel reads as a structured, scannable table.
 */
export function ColumnHeader({
  left,
  right,
  reserveActionColumn = true,
}: {
  readonly left: string;
  readonly right: string;
  /** Leaves room for the trailing 24px row action slot so labels align cleanly. */
  readonly reserveActionColumn?: boolean;
}) {
  return (
    <div aria-hidden="true" {...stylex.props(s.bar)}>
      <span>{left}</span>
      <span {...stylex.props(s.right, !reserveActionColumn && s.rightFlush)}>
        {right}
      </span>
    </div>
  );
}
