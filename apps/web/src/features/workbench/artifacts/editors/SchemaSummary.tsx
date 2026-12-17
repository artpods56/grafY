"use client";

import * as stylex from "@stylexjs/stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { CardTextBody } from "../artifact-renderers/card-text-body";
import { parseObjectSchema, schemaSummaryRows } from "./schema-editor-reducer";

const s = stylex.create({
  frame: {
    boxSizing: "border-box",
    display: "flex",
    height: "100%",
    overflow: "hidden",
    paddingInline: "10px",
  },
  /** A card one row high has no height to give away. */
  frameTall: { paddingBlock: "8px" },
  row: { display: "flex", gap: "6px", alignItems: "baseline", minWidth: 0 },
  name: { fontWeight: 600, overflowWrap: "anywhere" },
  caption: { color: tokens.colorMuted },
  type: { color: tokens.colorMuted, flexShrink: 0 },
  single: {
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    overflow: "hidden",
  },
  depthGuide: {
    width: "9px",
    flexShrink: 0,
    alignSelf: "stretch",
    borderInlineStartWidth: 1,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: tokens.colorBorderStrong,
  },
});

export function SchemaSummary({
  text,
  truncatedPreview,
  plateHeight,
  canEdit,
  selected,
}: {
  text: string | null;
  truncatedPreview?: string;
  plateHeight: number;
  canEdit: boolean;
  selected: boolean;
}) {
  const parsed = text === null ? null : parseObjectSchema(text);
  const rows = text === null ? [] : schemaSummaryRows(text);
  const fields = rows.filter((row) => row.kind === "field");
  const emptyLabel = canEdit ? "Click to add fields" : "No fields yet";
  const title = rows.find((row) => row.kind === "title");
  const singleLine = plateHeight < 76;
  return (
    <div {...stylex.props(s.frame, !singleLine && s.frameTall)}>
      <CardTextBody height={plateHeight} rendered interactive={selected}>
        {truncatedPreview !== undefined ? (
          <>
            <div {...stylex.props(s.caption)}>Too large to edit here</div>
            <div {...stylex.props(s.single)}>{truncatedPreview}</div>
          </>
        ) : parsed === null || "error" in parsed ? (
          <div {...stylex.props(s.caption)}>Invalid schema</div>
        ) : singleLine ? (
          <div {...stylex.props(s.single)}>
            {(title?.kind === "title" ? title.text : undefined) ??
              (fields.length
                ? fields.map((row) => row.name).join(", ")
                : emptyLabel)}
          </div>
        ) : (
          <>
            {rows.map((row) => (
              <div key={`${row.kind}:${row.path}`} {...stylex.props(s.row)}>
                {Array.from({ length: row.depth }, (_, index) => (
                  <span
                    key={index}
                    aria-hidden="true"
                    {...stylex.props(s.depthGuide)}
                  />
                ))}
                {row.kind === "field" ? (
                  <>
                    <span {...stylex.props(s.name)}>
                      {row.name}
                      {row.required ? "*" : ""}
                    </span>
                    <span {...stylex.props(s.type)}>{row.type}</span>
                  </>
                ) : (
                  <span
                    {...stylex.props(row.kind === "title" ? s.name : s.caption)}
                  >
                    {row.text}
                  </span>
                )}
              </div>
            ))}
            {!fields.length ? (
              <div {...stylex.props(s.caption)}>{emptyLabel}</div>
            ) : null}
          </>
        )}
      </CardTextBody>
    </div>
  );
}
