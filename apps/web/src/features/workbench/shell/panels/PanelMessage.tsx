import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

const s = stylex.create({
  message: {
    margin: 0,
    padding: tokens.space4,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.45,
  },
});

/** A panel's one-line state: the draft, nothing yet. */
export function PanelMessage({ children }: { children: React.ReactNode }) {
  return <p {...stylex.props(s.message)}>{children}</p>;
}
