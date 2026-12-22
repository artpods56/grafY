"use client";

import * as stylex from "@stylexjs/stylex";
import type * as React from "react";

import { tokens } from "@/lib/stylex/tokens.stylex";

import { readSchemaBuilderFields } from "../../authoring/schema-builder";
import type { SchemaField } from "../../config-ui/config-schema";
import {
  configControlKind,
  type ConfigControlKind,
} from "../../config-ui/field-footprints";
import { configShelfPlacements, fieldDenseRows } from "../cell-card-geometry";
import {
  ADVANCED_SECTION_KEY,
  advancedGroupIndices,
  objectFieldState,
  objectListItemNoun,
  objectListItems,
  stringListValues,
  unionFieldState,
  type ShelfPlacement,
} from "../cell-config-plan";
import type { CellConfigFieldSpec } from "../cell-contracts";

const ROW = 25;
const LABELLED_BLOCK_HEIGHT = 12 + 3 + ROW;
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";
// Fade type and 1px hairlines through colour so boxes and controls stay calm.
const INK = "var(--cell-micro-text-opacity, 1)";
const HAIRLINE = "var(--cell-hairline-opacity, 1)";
const RULE = `color-mix(in srgb, ${tokens.colorDivider} calc(${HAIRLINE} * 100%), transparent)`;
const BORDER_RULE = `color-mix(in srgb, ${tokens.colorBorder} calc(${HAIRLINE} * 100%), transparent)`;
const BORDER_STRONG_RULE = `color-mix(in srgb, ${tokens.colorBorderStrong} calc(${HAIRLINE} * 100%), transparent)`;
const INK_TEXT = `color-mix(in srgb, ${tokens.colorText} calc(${INK} * 100%), transparent)`;
const INK_EMPHASIS = `color-mix(in srgb, ${tokens.colorTextEmphasis} calc(${INK} * 100%), transparent)`;
const INK_MUTED = `color-mix(in srgb, ${tokens.colorMuted} calc(${INK} * 100%), transparent)`;
const INK_SUBTLE = `color-mix(in srgb, ${tokens.colorSubtle} calc(${INK} * 100%), transparent)`;
const INK_DANGER = `color-mix(in srgb, ${tokens.colorDanger} calc(${INK} * 100%), transparent)`;

function shelfBottomInset(rows: number): number {
  return Math.max(0, (rows * ROW - LABELLED_BLOCK_HEIGHT) / 2);
}

const s = stylex.create({
  band: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gridAutoRows: `${ROW}px`,
    columnGap: "8px",
    rowGap: 0,
    alignItems: "center",
    paddingInline: "10px",
    overflow: "hidden",
  },
  advancedGroup: {
    minWidth: 0,
    alignSelf: "stretch",
    width: "calc(100% + 12px)",
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gridAutoRows: `${ROW}px`,
    columnGap: "8px",
    rowGap: 0,
    alignItems: "center",
    marginInline: "-6px",
    paddingInline: "6px",
    boxSizing: "border-box",
    borderRadius: tokens.radiusSm,
    backgroundColor: `color-mix(in srgb, ${tokens.colorSurfaceRaised} 35%, transparent)`,
    boxShadow: `inset 2px 0 0 0 ${BORDER_RULE}, inset -1px 0 0 0 ${RULE}, inset 0 -1px 0 0 ${RULE}`,
  },
  cell: {
    minWidth: 0,
    minHeight: 0,
    alignSelf: "stretch",
    display: "grid",
    alignContent: "center",
    gap: "3px",
  },
  cellBottom: { alignContent: "end" },
  label: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: INK_MUTED,
    fontSize: "9px",
    fontWeight: 500,
    lineHeight: 1.3,
  },
  labelInvalid: { color: INK_DANGER },
  box: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    minWidth: 0,
    width: "100%",
    height: `${ROW}px`,
    boxSizing: "border-box",
    paddingInline: "6px",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceRaised,
    color: INK_TEXT,
    fontSize: "9px",
    lineHeight: `${ROW}px`,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  boxPlaceholder: { color: INK_SUBTLE },
  boxMono: { fontFamily: MONO },
  boxInvalid: { boxShadow: `inset 0 0 0 1px ${tokens.colorDanger}` },
  boxSelect: {
    paddingRight: "16px",
    "::after": {
      content: '""',
      position: "absolute",
      right: "7px",
      top: "50%",
      width: "4px",
      height: "4px",
      marginTop: "-3px",
      borderRightWidth: "1px",
      borderRightStyle: "solid",
      borderBottomWidth: "1px",
      borderBottomStyle: "solid",
      borderColor: tokens.colorSubtle,
      transform: "rotate(45deg)",
      opacity: INK,
    },
  },
  boxMultiline: {
    display: "block",
    height: "78px",
    paddingBlock: "5px",
    lineHeight: 1.4,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  boxSegmented: {
    height: "24px",
    lineHeight: "24px",
    backgroundColor: tokens.colorSurfaceSunken,
    boxShadow: `inset 0 0 0 1px ${RULE}`,
  },
  boxSlider: {
    height: "22px",
    lineHeight: "22px",
    paddingInline: 0,
    backgroundColor: "transparent",
    color: INK_MUTED,
    fontFamily: MONO,
  },
  colorChip: {
    paddingLeft: "26px",
    fontFamily: MONO,
    "::before": {
      content: '""',
      position: "absolute",
      left: "4px",
      top: "50%",
      width: "16px",
      height: "16px",
      marginTop: "-8px",
      borderRadius: tokens.radiusSm,
      backgroundColor: "var(--summary-swatch, transparent)",
      boxShadow: `inset 0 0 0 1px ${tokens.colorBorder}`,
    },
  },
  switchRow: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    height: `${ROW}px`,
    minWidth: 0,
    paddingLeft: "27px",
    color: INK_TEXT,
    fontSize: "9px",
    lineHeight: 1.3,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    "::before": {
      content: '""',
      position: "absolute",
      left: 0,
      top: "50%",
      width: "22px",
      height: "13px",
      marginTop: "-6.5px",
      boxSizing: "border-box",
      borderRadius: "9999px",
      borderWidth: "1px",
      borderStyle: "solid",
      borderColor: BORDER_RULE,
      backgroundColor: tokens.colorSurfaceRaised,
    },
    "::after": {
      content: '""',
      position: "absolute",
      left: "2px",
      top: "50%",
      width: "9px",
      height: "9px",
      marginTop: "-4.5px",
      borderRadius: "9999px",
      backgroundColor: tokens.colorSwitchThumb,
      boxShadow: tokens.shadowNode,
      opacity: HAIRLINE,
    },
  },
  switchOn: {
    "::before": {
      backgroundColor: `color-mix(in srgb, ${tokens.colorAccent} calc(74% * ${HAIRLINE}), ${tokens.colorSurfaceRaised})`,
      borderColor: `color-mix(in srgb, ${tokens.colorAccent} calc(74% * ${HAIRLINE}), transparent)`,
    },
    "::after": {
      backgroundColor: tokens.colorOnAccent,
      transform: "translateX(9px)",
      opacity: HAIRLINE,
    },
  },
  checkboxRow: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    height: `${ROW}px`,
    minWidth: 0,
    paddingLeft: "17px",
    color: INK_TEXT,
    fontSize: "9px",
    lineHeight: 1.3,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    "::before": {
      content: '""',
      position: "absolute",
      left: 0,
      top: "50%",
      width: "12px",
      height: "12px",
      marginTop: "-6px",
      boxSizing: "border-box",
      borderRadius: "3px",
      borderWidth: "1px",
      borderStyle: "solid",
      borderColor: BORDER_STRONG_RULE,
      backgroundColor: tokens.colorSurfaceSunken,
    },
  },
  checkboxOn: {
    "::before": {
      backgroundColor: `color-mix(in srgb, ${tokens.colorAccent} calc(${HAIRLINE} * 100%), ${tokens.colorSurfaceRaised})`,
      borderColor: `color-mix(in srgb, ${tokens.colorAccent} calc(${HAIRLINE} * 100%), transparent)`,
    },
  },
  frame: {
    minWidth: 0,
    alignSelf: "stretch",
    display: "flex",
    flexDirection: "column",
    justifyContent: "space-between",
    paddingBlock: "4px",
    paddingInline: "6px",
    boxSizing: "border-box",
    borderRadius: tokens.radiusMd,
    backgroundColor: `color-mix(in srgb, ${tokens.colorSurfaceRaised} 45%, transparent)`,
    boxShadow: `inset 0 0 0 1px ${RULE}`,
    overflow: "hidden",
  },
  frameCompact: {
    flexDirection: "row",
    alignItems: "center",
    paddingBlock: 0,
    gap: "6px",
  },
  frameHead: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: INK_EMPHASIS,
    fontSize: "9px",
    fontWeight: 600,
    lineHeight: "17px",
  },
  frameMeta: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: INK_SUBTLE,
    fontSize: "9px",
    lineHeight: "18px",
  },
  sectionRow: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    alignSelf: "center",
    minWidth: 0,
    width: "100%",
    height: "22px",
    paddingLeft: "14px",
    paddingRight: "2px",
    boxSizing: "border-box",
    color: INK_MUTED,
    fontSize: "9px",
    fontWeight: 600,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: RULE,
    "::before": {
      content: '""',
      position: "absolute",
      left: "4px",
      top: "50%",
      width: "4px",
      height: "4px",
      marginTop: "-2.5px",
      borderRightWidth: "1.2px",
      borderRightStyle: "solid",
      borderBottomWidth: "1.2px",
      borderBottomStyle: "solid",
      borderColor: tokens.colorSubtle,
      transform: "rotate(-45deg)",
      opacity: INK,
    },
    "::after": {
      content: "attr(data-count)",
      marginLeft: "auto",
      flexShrink: 0,
      color: INK_SUBTLE,
      fontWeight: 500,
      fontVariantNumeric: "tabular-nums",
    },
  },
  advancedRow: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    alignSelf: "center",
    minWidth: 0,
    width: "calc(100% + 12px)",
    height: "24px",
    marginInline: "-6px",
    paddingLeft: "18px",
    paddingRight: "6px",
    boxSizing: "border-box",
    borderRadius: tokens.radiusSm,
    color: INK_MUTED,
    fontSize: "9px",
    fontWeight: 600,
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: RULE,
    "::before": {
      content: '""',
      position: "absolute",
      left: "8px",
      top: "50%",
      width: "4px",
      height: "4px",
      marginTop: "-2.5px",
      borderRightWidth: "1.2px",
      borderRightStyle: "solid",
      borderBottomWidth: "1.2px",
      borderBottomStyle: "solid",
      borderColor: tokens.colorSubtle,
      transform: "rotate(-45deg)",
      opacity: INK,
    },
    "::after": {
      content: "attr(data-count)",
      marginLeft: "auto",
      flexShrink: 0,
      color: INK_SUBTLE,
      fontWeight: 500,
      fontVariantNumeric: "tabular-nums",
    },
  },
  sectionOpen: {
    "::before": {
      transform: "rotate(45deg)",
    },
  },
  issuesRow: {
    display: "block",
    alignSelf: "center",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: INK_DANGER,
    fontSize: "9px",
    lineHeight: `${ROW}px`,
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

function placementStyle(
  placement: ShelfPlacement,
  firstRow: number,
  spareRows: number,
): React.CSSProperties {
  return {
    gridRow: `${placement.row + firstRow} / span ${placement.rows}`,
    gridColumn:
      placement.column === null ? "1 / -1" : `${placement.column} / span 1`,
    ...(spareRows > 0
      ? { paddingBottom: shelfBottomInset(placement.rows) }
      : null),
  };
}

function resolveOptionLabel(
  field: CellConfigFieldSpec,
  raw: unknown,
): string | null {
  const text = raw === null || raw === undefined ? "" : String(raw);
  if (field.options?.length) {
    const match = field.options.find((option) => option.value === text);
    if (match) return match.label;
  }
  const schema = field.schemaField;
  if (schema?.enumLabels && text in schema.enumLabels) {
    return schema.enumLabels[text] ?? text;
  }
  if (schema?.enumValues?.length) {
    const match = schema.enumValues.find((entry) => String(entry) === text);
    if (match !== undefined) return String(match);
  }
  return text || null;
}

function summarizeScalar(field: CellConfigFieldSpec): {
  text: string;
  placeholder: boolean;
} {
  const schema = field.schemaField;
  const raw = schema ? (field.rawValue ?? schema.defaultValue) : field.value;
  if (raw !== undefined && raw !== null && String(raw) !== "") {
    return { text: String(raw), placeholder: false };
  }
  const example = schema?.examples?.[0];
  const hint =
    field.placeholder ??
    (typeof example === "string" || typeof example === "number"
      ? String(example)
      : "");
  return { text: hint, placeholder: true };
}

function summarizeList(
  field: CellConfigFieldSpec,
  schema: SchemaField,
): string {
  if (schema.type === "object-list" && schema.widget === "schema-fields") {
    const items = readSchemaBuilderFields(field.rawValue);
    return items.length === 0
      ? "+ Add field"
      : items.length === 1
        ? `1 field · ${items[0]?.name || "field"}`
        : `${items.length} fields`;
  }
  if (schema.type === "object-list") {
    const items = objectListItems(schema, field.rawValue);
    const noun = objectListItemNoun(schema);
    return items.length === 0
      ? `+ Add ${noun}`
      : items.length === 1
        ? `1 ${noun}`
        : `${items.length} ${noun}s`;
  }
  if (schema.type === "string-list") {
    const items = stringListValues(schema, field.rawValue);
    return items.length === 0
      ? "+ Add item"
      : items.slice(0, 2).join(", ") +
          (items.length > 2 ? ` +${items.length - 2}` : "");
  }
  if (schema.type === "primitive-list") {
    const items = Array.isArray(field.rawValue) ? field.rawValue : [];
    return items.length === 0 ? "+ Add item" : `${items.length} items`;
  }
  return "+ Add item";
}

function summarizeComposite(
  field: CellConfigFieldSpec,
  schema: SchemaField,
): string {
  if (schema.type === "object") {
    const { enabled } = objectFieldState(schema, field.rawValue);
    if (schema.nullable && !enabled) return "Off";
    return `${schema.fields.length} ${schema.fields.length === 1 ? "setting" : "settings"}`;
  }
  if (schema.type === "discriminated-union") {
    return unionFieldState(schema, field.rawValue)?.branch.label ?? "";
  }
  return "";
}

function resolveKind(field: CellConfigFieldSpec): ConfigControlKind | null {
  if (field.schemaField) return configControlKind(field.schemaField);
  switch (field.kind) {
    case "toggle":
      return "switch";
    case "select":
      return "select";
    case "multiline":
      return "textarea";
    case "number":
      return "number";
    case "text":
      return "text";
    default:
      return null;
  }
}

/**
 * Lightweight static face for an operator card's config band: matches the
 * real 25px lattice, control shapes and values without mounting Base UI or
 * hooks, and keeps bound config-port drop anchors identical.
 */
export function CellConfigSummary({
  fields,
  cardId,
  cardTitle,
  className,
  style,
  onWarm,
  onRequestEdit,
}: {
  fields: readonly CellConfigFieldSpec[];
  cardId: string;
  cardTitle: string;
  className?: string;
  style: React.CSSProperties;
  onWarm?: () => void;
  onRequestEdit: () => void;
}) {
  const { placements } = configShelfPlacements(fields);
  const band = stylex.props(s.band);
  const groupIndices = advancedGroupIndices(fields);
  const groupHead = groupIndices[0];
  const groupStart =
    groupHead === undefined ? 0 : (placements[groupHead]?.row ?? 0);
  let groupRows = 0;
  for (const index of groupIndices) {
    const placement = placements[index];
    if (placement) {
      groupRows = Math.max(
        groupRows,
        placement.row + placement.rows - groupStart,
      );
    }
  }
  const inGroup = new Set(groupIndices);

  const renderEntry = (index: number, firstRow: number): React.ReactNode => {
    const field = fields[index];
    const placement = placements[index];
    if (!field || !placement) return null;
    const spareRows = placement.rows - fieldDenseRows(field);
    const issue = Boolean(
      field.issue || field.section?.issueCount || field.kind === "issues",
    );
    const port = cardId && field.binding?.portId;
    const cellStyle = placementStyle(placement, firstRow, spareRows);
    const dataAttrs = {
      "aria-hidden": true as const,
      "data-config-port": port || undefined,
      "data-input-node-id": port ? cardId : undefined,
      "data-input-port-name": port || undefined,
      "data-config-issue": issue || undefined,
    };

    if (field.kind === "group" || field.kind === "advanced") {
      const advanced = field.kind === "advanced";
      const open = Boolean(field.section?.open);
      const count = field.section?.count;
      return (
        <span
          key={field.id}
          {...dataAttrs}
          data-count={count !== undefined ? String(count) : undefined}
          {...stylex.props(
            advanced ? s.advancedRow : s.sectionRow,
            open && s.sectionOpen,
          )}
          style={cellStyle}
        >
          {field.label}
        </span>
      );
    }

    if (field.kind === "issues") {
      return (
        <span
          key={field.id}
          {...dataAttrs}
          {...stylex.props(s.issuesRow)}
          style={cellStyle}
        >
          {field.label}
        </span>
      );
    }

    const kind = resolveKind(field);
    const schema = field.schemaField;

    if (kind === "switch" || kind === "checkbox") {
      const checked = Boolean(
        schema
          ? (field.rawValue ?? schema.defaultValue ?? field.value)
          : field.value,
      );
      return (
        <span
          key={field.id}
          {...dataAttrs}
          {...stylex.props(
            kind === "switch" ? s.switchRow : s.checkboxRow,
            checked && (kind === "switch" ? s.switchOn : s.checkboxOn),
            spareRows > 0 && s.cellBottom,
          )}
          style={cellStyle}
        >
          {field.label}
        </span>
      );
    }

    if (
      schema &&
      (kind === "string-list" ||
        kind === "primitive-list" ||
        kind === "object-list" ||
        kind === "object" ||
        kind === "discriminated-union")
    ) {
      const meta =
        kind === "object" || kind === "discriminated-union"
          ? summarizeComposite(field, schema)
          : summarizeList(field, schema);
      return (
        <div
          key={field.id}
          {...dataAttrs}
          {...stylex.props(
            s.frame,
            placement.rows === 1 && s.frameCompact,
            issue && s.boxInvalid,
          )}
          style={cellStyle}
        >
          <span {...stylex.props(s.frameHead, issue && s.labelInvalid)}>
            {field.label}
          </span>
          {meta ? <span {...stylex.props(s.frameMeta)}>{meta}</span> : null}
        </div>
      );
    }

    if (kind === "select" || kind === "segmented") {
      const raw = schema
        ? (field.rawValue ?? schema.defaultValue)
        : field.value;
      const optionLabel = resolveOptionLabel(field, raw);
      const isPlaceholder = !optionLabel;
      return (
        <div
          key={field.id}
          {...dataAttrs}
          {...stylex.props(s.cell, spareRows > 0 && s.cellBottom)}
          style={cellStyle}
        >
          <span {...stylex.props(s.label, issue && s.labelInvalid)}>
            {field.label}
          </span>
          <span
            {...stylex.props(
              s.box,
              kind === "select" ? s.boxSelect : s.boxSegmented,
              isPlaceholder && s.boxPlaceholder,
              issue && s.boxInvalid,
            )}
          >
            {optionLabel ?? "Select…"}
          </span>
        </div>
      );
    }

    if (kind === "color") {
      const { text, placeholder } = summarizeScalar(field);
      return (
        <div
          key={field.id}
          {...dataAttrs}
          {...stylex.props(s.cell, spareRows > 0 && s.cellBottom)}
          style={cellStyle}
        >
          <span {...stylex.props(s.label, issue && s.labelInvalid)}>
            {field.label}
          </span>
          <span
            {...stylex.props(
              s.box,
              s.colorChip,
              placeholder && s.boxPlaceholder,
              issue && s.boxInvalid,
            )}
            style={
              !placeholder && text
                ? ({ "--summary-swatch": text } as React.CSSProperties)
                : undefined
            }
          >
            {text}
          </span>
        </div>
      );
    }

    const { text, placeholder } = summarizeScalar(field);
    return (
      <div
        key={field.id}
        {...dataAttrs}
        {...stylex.props(s.cell, spareRows > 0 && s.cellBottom)}
        style={cellStyle}
      >
        <span {...stylex.props(s.label, issue && s.labelInvalid)}>
          {field.label}
        </span>
        <span
          {...stylex.props(
            s.box,
            kind === "textarea" && s.boxMultiline,
            kind === "number" && s.boxMono,
            kind === "slider" && s.boxSlider,
            placeholder && s.boxPlaceholder,
            issue && s.boxInvalid,
          )}
        >
          {text}
        </span>
      </div>
    );
  };

  return (
    <div
      data-config-summary="true"
      onPointerDown={onWarm ? () => onWarm() : undefined}
      className={[band.className, className].filter(Boolean).join(" ")}
      style={{ ...band.style, ...style }}
    >
      {fields.map((field, index) => {
        if (!inGroup.has(index)) return renderEntry(index, 1);
        if (index !== groupHead || groupRows <= 0) return null;
        return (
          <div
            key={`:${ADVANCED_SECTION_KEY}:group`}
            {...stylex.props(s.advancedGroup)}
            style={{
              gridRow: `${groupStart + 1} / span ${groupRows}`,
              gridColumn: "1 / -1",
            }}
          >
            {groupIndices.map((grouped) =>
              renderEntry(grouped, 1 - groupStart),
            )}
          </div>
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
