import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

export type KbdProps = {
  /** The key or chord as people read it, e.g. "⌘K" or "Shift R". */
  children: React.ReactNode;
  /** Plain class names added after the StyleX ones. */
  className?: string;
  /** Caller overrides made with stylex.create, applied last. */
  xstyle?: stylex.StyleXStyles;
};

const s = stylex.create({
  key: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    minWidth: "18px",
    height: "18px",
    paddingInline: tokens.space1,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: "4px",
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorMuted,
    // The app's own face, not a monospace one: a key cap reads as a label.
    fontFamily: "inherit",
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    lineHeight: 1,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
});

function joinClassNames(...names: Array<string | undefined>) {
  return names.filter(Boolean).join(" ") || undefined;
}

/** A key cap for a keyboard shortcut, in a tooltip, a menu row or help text. */
export function Kbd({ children, className, xstyle }: KbdProps) {
  const styled = stylex.props(s.key, xstyle);
  return (
    <kbd
      className={joinClassNames(styled.className, className)}
      style={styled.style}
    >
      {children}
    </kbd>
  );
}
