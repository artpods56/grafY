"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { TextArea } from "@/components/ui/field";
import { isComposingKeyEvent } from "@/lib/keyboard";
import { tokens } from "@/lib/stylex/tokens.stylex";

const s = stylex.create({
  row: {
    display: "flex",
    minHeight: 0,
    flex: 1,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceMuted,
  },
  gutter: {
    flexShrink: 0,
    overflow: "hidden",
    whiteSpace: "pre",
    textAlign: "right",
    paddingBlock: "8px",
    paddingInline: "8px",
    fontFamily: tokens.fontMono,
    fontSize: "13px",
    lineHeight: "20px",
    color: tokens.colorSubtle,
    userSelect: "none",
    margin: 0,
  },
  area: {
    flex: 1,
    width: 0,
    minWidth: 0,
    minHeight: 0,
    height: "100%",
    fontSize: "13px",
    lineHeight: "20px",
    tabSize: 4,
    overflow: "auto",
    whiteSpace: "pre",
    fontFamily: tokens.fontMono,
  },
  compact: {
    fontSize: "10px",
    lineHeight: "15px",
    paddingBlock: "5px",
    paddingInline: "5px",
  },
});

function indent(area: HTMLTextAreaElement, outdent: boolean) {
  const { value, selectionStart: start, selectionEnd: end } = area;
  if (!outdent && start === end) {
    area.setRangeText("    ", start, end, "end");
    return;
  }
  const first = start === 0 ? 0 : value.lastIndexOf("\n", start - 1) + 1;
  const last = end > start && value[end - 1] === "\n" ? end - 1 : end;
  const lines = value.slice(first, last).split("\n");
  const changed = lines.map((line) =>
    outdent ? line.replace(/^( {1,4}|\t)/, "") : "    " + line,
  );
  const replacement = changed.join("\n");
  const delta = replacement.length - (last - first);
  area.setRangeText(replacement, first, last, "preserve");
  area.setSelectionRange(
    Math.max(first, start + changed[0]!.length - lines[0]!.length),
    Math.max(first, end + delta),
  );
}

export function stopEditorEvent(event: React.SyntheticEvent) {
  event.stopPropagation();
}

export const editorEvents = {
  onKeyDown: stopEditorEvent,
  onKeyUp: stopEditorEvent,
  onKeyPress: stopEditorEvent,
  onPointerDown: stopEditorEvent,
  onMouseDown: stopEditorEvent,
  onDoubleClick: stopEditorEvent,
};

export function CodeArea({
  code,
  onEdit,
  onApply,
  compact,
  readOnly,
  invalid,
}: {
  code: string;
  onEdit: (value: string) => void;
  onApply: () => void;
  compact: boolean;
  readOnly: boolean;
  invalid: boolean;
}) {
  const gutter = React.useRef<HTMLPreElement>(null);
  const helpId = React.useId();
  const allowTab = React.useRef(false);
  return (
    <div {...stylex.props(s.row)} {...editorEvents}>
      <span hidden id={helpId}>
        Tab indents. Shift Tab unindents. Press Escape then Tab to leave the
        editor. Control or Command Enter applies changes.
      </span>
      <pre
        ref={gutter}
        aria-hidden="true"
        {...stylex.props(s.gutter, compact && s.compact)}
      >
        {code
          .split("\n")
          .map((_, index) => index + 1)
          .join("\n")}
      </pre>
      <TextArea
        aria-label="Python code"
        aria-describedby={helpId}
        aria-invalid={invalid}
        size={compact ? "dense" : "md"}
        mono
        wrap="off"
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        xstyle={[s.area, compact && s.compact]}
        value={code}
        readOnly={readOnly}
        onScroll={(event) => {
          if (gutter.current)
            gutter.current.scrollTop = event.currentTarget.scrollTop;
        }}
        onChange={(event) => onEdit(event.currentTarget.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (readOnly || isComposingKeyEvent(event.nativeEvent)) return;
          if (event.key === "Escape") {
            event.preventDefault();
            allowTab.current = true;
            return;
          }
          if (event.key === "Tab" && allowTab.current) {
            allowTab.current = false;
            return;
          }
          allowTab.current = false;
          if (
            event.key === "Tab" &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey
          ) {
            event.preventDefault();
            indent(event.currentTarget, event.shiftKey);
            onEdit(event.currentTarget.value);
          } else if (
            event.key === "Enter" &&
            (event.ctrlKey || event.metaKey)
          ) {
            event.preventDefault();
            onApply();
          }
        }}
      />
    </div>
  );
}
