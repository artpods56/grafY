"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Search, X } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { TextInput } from "@/components/ui/field";
import { phoneTouch } from "@/components/ui/touch-target";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { panelStyles } from "./panel-styles";

const s = stylex.create({
  row: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: tokens.space1,
    paddingInline: tokens.space3,
    paddingBlock: tokens.space2,
  },
  field: {
    position: "relative",
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    color: tokens.colorMuted,
  },
  icon: {
    position: "absolute",
    insetInlineStart: tokens.space2,
    pointerEvents: "none",
  },
  input: {
    backgroundColor: tokens.colorSurfaceSunken,
    borderRadius: tokens.radiusSm,
    paddingInlineStart: "28px",
    paddingInlineEnd: tokens.space2,
    "::-webkit-search-cancel-button": { appearance: "none" },
  },
  filled: {
    paddingInlineEnd: { default: "28px", "@media (max-width: 620px)": "44px" },
  },
  clear: {
    position: "absolute",
    insetInlineEnd: "2px",
  },
});

/** Both scopes keep their own query while sharing the same keyboard behavior. */
export function ExplorerSearch({
  label,
  clearLabel,
  placeholder,
  value,
  onChange,
  children,
}: {
  label: string;
  clearLabel: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  children?: React.ReactNode;
}) {
  const input = React.useRef<HTMLInputElement>(null);

  return (
    <div {...stylex.props(s.row)}>
      <div {...stylex.props(s.field)}>
        <Search size={14} aria-hidden="true" {...stylex.props(s.icon)} />
        <TextInput
          ref={input}
          type="search"
          aria-label={label}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !value) return;
            event.stopPropagation();
            if (event.key === "Escape") {
              event.preventDefault();
              onChange("");
            }
          }}
          xstyle={[s.input, value ? s.filled : null, phoneTouch.on]}
        />
        {value ? (
          <IconButton
            label={clearLabel}
            size="xs"
            xstyle={[panelStyles.iconButton, s.clear, phoneTouch.square]}
            onClick={() => {
              onChange("");
              input.current?.focus();
            }}
          >
            <X size={13} />
          </IconButton>
        ) : null}
      </div>
      {children}
    </div>
  );
}
