"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { SegmentedControl } from "@/components/ui/segmented-control";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { prettyJson } from "./JsonArtifactEditor";
import { parseObjectSchema, schemaSummaryRows } from "./schema-editor-reducer";

const s = stylex.create({
  root: {
    display: "grid",
    gap: "12px",
    minWidth: 0,
    fontSize: tokens.fontSizeSm,
    userSelect: "text",
  },
  toolbar: { display: "flex", gap: "8px", alignItems: "center", minWidth: 0 },
  title: {
    flex: 1,
    minWidth: 0,
    margin: 0,
    fontSize: tokens.fontSizeReading,
    fontWeight: 600,
    overflowWrap: "anywhere",
  },
  muted: { margin: 0, color: tokens.colorMuted },
  row: { display: "flex", minWidth: 0 },
  guide: {
    alignSelf: "stretch",
    flexShrink: 0,
    boxSizing: "border-box",
    width: "16px",
    marginInlineStart: "10px",
    borderInlineStartWidth: 1,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: tokens.colorBorderStrong,
  },
  field: {
    flex: 1,
    display: "grid",
    gridTemplateColumns: "minmax(0, 1.35fr) minmax(0, 1fr) 72px",
    columnGap: "12px",
    rowGap: "2px",
    paddingBlock: "8px",
    minWidth: 0,
    overflowWrap: "anywhere",
  },
  name: { fontWeight: 600 },
  type: { "::first-letter": { textTransform: "uppercase" } },
  under: { gridColumn: "1 / -1", color: tokens.colorMuted },
  json: {
    margin: 0,
    font: "12px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
});

/** An Answer format as it reads when it cannot be edited: the editor's lines, as text. */
export function SchemaReading({ text }: { text: string }) {
  const parsed = parseObjectSchema(text);
  const [mode, setMode] = React.useState<"fields" | "json">("fields");
  const rows = schemaSummaryRows(text);
  const title = rows.find((row) => row.kind === "title");
  const invalid = "error" in parsed;
  const showJson = mode === "json" || invalid;
  return (
    <div {...stylex.props(s.root)}>
      <div {...stylex.props(s.toolbar)}>
        <h3 {...stylex.props(s.title)}>
          {title?.kind === "title" ? title.text : "Answer format"}
        </h3>
        <SegmentedControl
          aria-label="Show as"
          size="sm"
          value={showJson ? "json" : "fields"}
          options={[
            { value: "fields", label: "Fields", disabled: invalid },
            { value: "json", label: "JSON" },
          ]}
          onValueChange={setMode}
        />
      </div>
      {showJson ? (
        <pre {...stylex.props(s.json)}>
          {invalid ? text : prettyJson(parsed.schema)}
        </pre>
      ) : (
        <div>
          {rows.map((row) => {
            if (row.kind === "title") return null;
            return (
              <div key={`${row.kind}:${row.path}`} {...stylex.props(s.row)}>
                {Array.from({ length: row.depth }, (_, index) => (
                  <span
                    key={index}
                    aria-hidden="true"
                    {...stylex.props(s.guide)}
                  />
                ))}
                {row.kind === "field" ? (
                  <div {...stylex.props(s.field)}>
                    <span {...stylex.props(s.name)}>{row.name}</span>
                    <span {...stylex.props(s.type)}>{row.type}</span>
                    <span {...stylex.props(s.muted)}>
                      {row.required ? "Required" : ""}
                    </span>
                    {row.choices ? (
                      <span {...stylex.props(s.under)}>
                        {row.choices.join(", ")}
                      </span>
                    ) : null}
                    {row.note ? (
                      <span {...stylex.props(s.under)}>{row.note}</span>
                    ) : null}
                  </div>
                ) : (
                  <p {...stylex.props(s.muted)}>{row.text}</p>
                )}
              </div>
            );
          })}
          {rows.some((row) => row.kind === "field") ? null : (
            <p {...stylex.props(s.muted)}>No fields yet</p>
          )}
        </div>
      )}
    </div>
  );
}
