"use client";

import * as stylex from "@stylexjs/stylex";
import type * as React from "react";

import { tokens } from "@/lib/stylex/tokens.stylex";

import { configShelfPlacements } from "../cell-card-geometry";
import type { CellConfigFieldSpec } from "../cell-contracts";
import { CELL_SIZE } from "../cell-model";

const s = stylex.create({
  band: (row: number) => ({
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gridAutoRows: `${row}px`,
    columnGap: "8px",
    paddingInline: "10px",
    overflow: "hidden",
  }),
  shelf: {
    position: "relative",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorMuted,
    fontSize: "9px",
    lineHeight: "20px",
    "::after": {
      content: '""',
      position: "absolute",
      inset: "20px 0 5px",
      borderRadius: tokens.radiusSm,
      backgroundColor: `color-mix(in srgb, ${tokens.colorText} 6%, transparent)`,
      boxShadow: `inset 0 0 0 1px ${tokens.colorDivider}`,
    },
  },
  compact: {
    lineHeight: "24px",
    textIndent: "6px",
    "::after": { inset: "2px 0" },
  },
  issue: {
    color: tokens.colorDanger,
    "::after": {
      backgroundColor: `color-mix(in srgb, ${tokens.colorDanger} 8%, transparent)`,
      boxShadow: `inset 3px 0 ${tokens.colorDanger}`,
    },
  },
  edit: {
    position: "absolute",
    top: "3px",
    left: "10px",
    height: "19px",
    paddingInline: "6px",
    fontSize: "10px",
    color: tokens.colorText,
    backgroundColor: tokens.colorSurface,
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    outline: `2px solid ${tokens.colorAccent}`,
    opacity: { default: 0, ":focus-visible": 1 },
    pointerEvents: { default: "none", ":focus-visible": "auto" },
  },
});

/** One mark per shelf cell, with the same drop target as the inline editor. */
export function CellConfigSummary({
  fields,
  cardId,
  cardTitle,
  className,
  style,
  onRequestEdit,
}: {
  fields: readonly CellConfigFieldSpec[];
  cardId: string;
  cardTitle: string;
  className?: string;
  style: React.CSSProperties;
  onRequestEdit: () => void;
}) {
  const { placements } = configShelfPlacements(fields);
  const band = stylex.props(s.band(CELL_SIZE));
  return (
    <div
      data-config-summary="true"
      className={[band.className, className].filter(Boolean).join(" ")}
      style={{ ...band.style, ...style }}
    >
      {fields.map((field, index) => {
        const placement = placements[index];
        if (!placement) return null;
        const { row, rows, column } = placement;
        const issue = Boolean(
          field.issue || field.section?.issueCount || field.kind === "issues",
        );
        const port = cardId && field.binding?.portId;
        return (
          <span
            key={field.id}
            aria-hidden="true"
            data-config-port={port}
            data-input-node-id={port ? cardId : undefined}
            data-input-port-name={port}
            data-config-issue={issue || undefined}
            {...stylex.props(
              s.shelf,
              rows === 1 && s.compact,
              issue && s.issue,
            )}
            style={{
              gridRow: `${row + 1} / span ${rows}`,
              gridColumn: column === null ? "1 / -1" : `${column} / span 1`,
            }}
          >
            {field.label}
          </span>
        );
      })}
      <button
        type="button"
        aria-label={`Edit ${cardTitle} configuration`}
        {...stylex.props(s.edit)}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        onKeyUp={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onRequestEdit();
        }}
      >
        Edit configuration
      </button>
    </div>
  );
}
