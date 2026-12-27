"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

const s = stylex.create({
  footer: {
    flexShrink: 0,
    minHeight: "28px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.space2,
    paddingBlock: "5px",
    paddingInline: tokens.space3,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
    boxShadow: tokens.shadowNode,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
  },
  warning: {
    color: tokens.colorWarning,
  },
  left: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  right: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
  },
});

/**
 * Quiet bottom status strip shared by Files, Steps and Runs.
 */
export function PanelFooter({
  left,
  right,
  warning = false,
  dataAttr,
}: {
  readonly left: React.ReactNode;
  readonly right?: React.ReactNode;
  readonly warning?: boolean;
  readonly dataAttr?: string;
}) {
  return (
    <footer
      role="status"
      {...(dataAttr ? { [dataAttr]: "" } : {})}
      {...stylex.props(s.footer, warning && s.warning)}
    >
      <span {...stylex.props(s.left)}>{left}</span>
      {right ? <span {...stylex.props(s.right)}>{right}</span> : null}
    </footer>
  );
}
