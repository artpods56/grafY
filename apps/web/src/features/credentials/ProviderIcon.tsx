"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Globe, KeyRound, Server } from "lucide-react";

import { tokens } from "@/lib/stylex/tokens.stylex";

import type { ProviderIconName } from "./provider-presets";

/**
 * Monochrome provider marks drawn in `currentColor`, so they take the text
 * colour of wherever they sit in both themes. Simplified glyphs, not the
 * providers' artwork: enough to tell rows apart at a glance.
 */

const styles = stylex.create({
  frame: {
    flexShrink: 0,
    display: "inline-grid",
    placeItems: "center",
    boxSizing: "border-box",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceElevated,
    boxShadow: `inset 0 1px 0 light-dark(rgba(255, 255, 255, 0.9), rgba(255, 255, 255, 0.14)), inset 0 0 0 1px ${tokens.colorBorder}, 0 1px 2px light-dark(rgba(15, 23, 42, 0.08), rgba(0, 0, 0, 0.45))`,
    color: tokens.colorTextEmphasis,
  },
  bare: { flexShrink: 0, display: "inline-flex" },
  sm: { width: "24px", height: "24px" },
  md: { width: "28px", height: "28px" },
  lg: { width: "36px", height: "36px" },
});

export type ProviderIconSize = "sm" | "md" | "lg";

const GLYPH_SIZE: Record<ProviderIconSize, number> = { sm: 13, md: 15, lg: 18 };

function Svg({ size, children }: { size: number; children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** Blocks of the stepped "M", as [column, row] on a 5 × 5 grid. */
const MISTRAL_BLOCKS: readonly (readonly [number, number])[] = [
  [0, 0],
  [4, 0],
  [0, 1],
  [1, 1],
  [3, 1],
  [4, 1],
  [0, 2],
  [1, 2],
  [2, 2],
  [3, 2],
  [4, 2],
  [0, 3],
  [2, 3],
  [4, 3],
  [0, 4],
  [4, 4],
];

function Glyph({ name, size }: { name: ProviderIconName; size: number }) {
  switch (name) {
    case "openrouter":
      return (
        <Svg size={size}>
          <path d="M3 12h4.5c3 0 4-5.5 8-5.5H20" />
          <path d="M3 12h4.5c3 0 4 5.5 8 5.5H20" />
          <path d="m17 3.5 3 3-3 3" />
          <path d="m17 14.5 3 3-3 3" />
        </Svg>
      );
    case "openai":
      return (
        <Svg size={size}>
          <ellipse cx="12" cy="12" rx="4" ry="8.5" />
          <ellipse
            cx="12"
            cy="12"
            rx="4"
            ry="8.5"
            transform="rotate(60 12 12)"
          />
          <ellipse
            cx="12"
            cy="12"
            rx="4"
            ry="8.5"
            transform="rotate(120 12 12)"
          />
        </Svg>
      );
    case "gemini":
      return (
        <Svg size={size}>
          <path
            d="M12 2.5c.7 5 4.5 8.8 9.5 9.5-5 .7-8.8 4.5-9.5 9.5-.7-5-4.5-8.8-9.5-9.5 5-.7 8.8-4.5 9.5-9.5Z"
            fill="currentColor"
            stroke="none"
          />
        </Svg>
      );
    case "ollama":
      return (
        <Svg size={size}>
          <path d="M8 9.5V4.5c0-1 .6-1.8 1.4-1.8S10.8 3.5 10.8 4.5v4" />
          <path d="M16 9.5V4.5c0-1-.6-1.8-1.4-1.8s-1.4.8-1.4 1.8v4" />
          <path d="M6.5 21v-6.5a5.5 5.5 0 0 1 11 0V21" />
          <circle cx="10" cy="14" r=".6" fill="currentColor" />
          <circle cx="14" cy="14" r=".6" fill="currentColor" />
          <path d="M10.8 17.2c.7.5 1.7.5 2.4 0" />
        </Svg>
      );
    case "mistral":
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          {MISTRAL_BLOCKS.map(([column, row]) => (
            <rect
              key={`${column}:${row}`}
              x={2 + column * 4}
              y={2 + row * 4}
              width="4"
              height="4"
              opacity={row === 2 || column === 0 || column === 4 ? 1 : 0.6}
            />
          ))}
        </svg>
      );
    case "globe":
      return <Globe size={size} aria-hidden="true" />;
    case "server":
      return <Server size={size} aria-hidden="true" />;
    case "key":
      return <KeyRound size={size} aria-hidden="true" />;
  }
}

/** A provider's mark, bare or on a small rounded tile. */
export function ProviderIcon({
  name,
  size = "sm",
  framed = false,
}: {
  name: ProviderIconName;
  size?: ProviderIconSize;
  framed?: boolean;
}) {
  return (
    <span
      data-provider-icon={name}
      {...stylex.props(framed ? [styles.frame, styles[size]] : styles.bare)}
    >
      <Glyph name={name} size={GLYPH_SIZE[size]} />
    </span>
  );
}
