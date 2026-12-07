"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

type FooterAction = {
  label: string;
  onClick: () => void;
  variant?: "default" | "primary" | "quiet";
  disabled?: boolean;
  expanded?: boolean;
  controls?: string;
};

const s = stylex.create({
  footer: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: "6px",
    borderTopStyle: "solid",
    borderTopWidth: 1,
    borderTopColor: tokens.colorDivider,
    paddingTop: "4px",
    fontSize: "9.5px",
    color: tokens.colorMuted,
  },
  gripClear: { paddingInlineEnd: "8px" },
  status: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  danger: { color: tokens.colorDanger },
  warning: { color: tokens.colorWarning },
  actions: {
    display: "flex",
    flexShrink: 0,
    gap: "4px",
    marginInlineStart: "auto",
  },
  button: {
    minHeight: "18px",
    paddingInline: "6px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: tokens.colorSurfaceRaised,
      ":hover:not(:disabled)": tokens.colorHover,
    },
    color: tokens.colorText,
    font: "inherit",
    cursor: { default: "pointer", ":disabled": "not-allowed" },
    opacity: { default: 1, ":disabled": 0.5 },
  },
  primary: {
    borderColor: tokens.colorAccent,
    backgroundColor: {
      default: tokens.colorAccent,
      ":hover:not(:disabled)": `color-mix(in srgb, ${tokens.colorAccent} 85%, ${tokens.colorChrome})`,
    },
    color: tokens.colorChrome,
  },
  quiet: {
    borderColor: "transparent",
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
    },
  },
});

export function InlineEditFooter({
  status,
  tone = "muted",
  actions = [],
  gripClear = false,
}: {
  status?: string | null;
  tone?: "danger" | "warning" | "muted";
  actions?: readonly FooterAction[];
  gripClear?: boolean;
}) {
  return (
    <div {...stylex.props(s.footer, gripClear && s.gripClear)}>
      {status ? (
        <span
          role={tone === "danger" ? "alert" : "status"}
          title={status}
          {...stylex.props(
            s.status,
            tone === "danger" && s.danger,
            tone === "warning" && s.warning,
          )}
        >
          {status}
        </span>
      ) : null}
      {actions.length ? (
        <div {...stylex.props(s.actions)}>
          {actions.map(
            ({ label, onClick, variant, disabled, expanded, controls }) => (
              <button
                key={label}
                type="button"
                disabled={disabled}
                aria-expanded={expanded}
                aria-controls={controls}
                onMouseDown={(event) => event.preventDefault()}
                onClick={onClick}
                {...stylex.props(
                  s.button,
                  variant === "primary" && s.primary,
                  variant === "quiet" && s.quiet,
                )}
              >
                {label}
              </button>
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}
