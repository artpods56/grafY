"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  SquarePlus,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { zoomInk } from "@/lib/stylex/zoom-ink";
import type {
  CellExecutionAppendixOutput,
  CellExecutionAppendixSpec,
} from "../cell-contracts";
import { CellOutputPreview } from "./CellOutputPreview";
import { useOverflowsY } from "./use-overflows-y";

type OutputAction = (
  cardId: string,
  output: CellExecutionAppendixOutput,
) => void;

interface Props {
  cardId: string;
  appendix: CellExecutionAppendixSpec;
  bandLayoutStyle: React.CSSProperties;
  onToggleAppendix?: (cardId: string) => void;
  onOutputPortClick?: OutputAction;
  onPlaceOutputPort?: OutputAction;
}

const s = stylex.create({
  tray: {
    position: "absolute",
    insetInline: 0,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    paddingBlock: "4px",
    backgroundColor: tokens.colorSurfaceMuted,
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    fontFamily: "var(--font-geist-sans)",
    fontSize: "10px",
    lineHeight: "14px",
    color: tokens.colorText,
  },
  error: {
    backgroundColor: tokens.colorDangerHover,
    borderTopColor: tokens.colorDanger,
  },
  danger: { color: tokens.colorDanger },
  header: {
    flexShrink: 0,
    height: "20px",
    display: "flex",
    alignItems: "center",
    gap: "5px",
    paddingInline: "10px 6px",
  },
  title: { fontWeight: 600 },
  muted: {
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
    fontWeight: 400,
  },
  right: { marginInlineStart: "auto" },
  time: { fontSize: "9px", whiteSpace: "nowrap" },
  truncate: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  summary: {
    flexShrink: 0,
    margin: 0,
    paddingInline: "10px",
    color: tokens.colorMuted,
  },
  open: { transform: "rotate(180deg)" },
  body: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    touchAction: "none",
    margin: 0,
    paddingInline: "6px",
    paddingBlock: 0,
    listStyle: "none",
  },
  scroll: { touchAction: "pan-y", overscrollBehavior: "contain" },
  errorBody: {
    paddingInline: "10px",
    fontSize: "10.5px",
    lineHeight: 1.45,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    userSelect: "text",
    cursor: "text",
  },
  lines: { paddingInline: "10px", color: tokens.colorMuted },
  item: {
    display: "flex",
    alignItems: "center",
    gap: "3px",
    minWidth: 0,
    minHeight: "25px",
  },
  content: {
    position: "relative",
    paddingInline: "4px",
    paddingBlock: "2px",
    boxSizing: "border-box",
    display: "flex",
    justifyContent: "center",
    flexDirection: "column",
    alignItems: "stretch",
    gap: "1px",
    flex: "1 1 0",
    minWidth: 0,
    textAlign: "left",
    lineHeight: "14px",
    fontWeight: 500,
  },
  action: {
    position: "absolute",
    inset: 0,
    outlineOffset: "-2px",
    ":hover": { backgroundColor: tokens.colorHover },
  },
  preview: { minHeight: "50px" },
  label: { display: "flex", gap: "6px", alignItems: "center", minWidth: 0 },
  type: { flex: "1 2 0" },
  count: { flexShrink: 0 },
  arrow: { flexShrink: 0, color: tokens.colorSubtle },
});

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback.
    }
  }
  if (typeof document !== "undefined" && document.body) {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      area.remove();
    }
  }
  return false;
}

function stopWheelIfScrollable(event: React.WheelEvent<HTMLElement>): void {
  const element = event.currentTarget;
  if (element.scrollHeight > element.clientHeight + 1) {
    event.stopPropagation();
  }
}

function stop(event: React.SyntheticEvent) {
  event.stopPropagation();
}

function stopMouseDrag(event: React.PointerEvent) {
  if (event.pointerType !== "touch") event.stopPropagation();
}

function CopyError({ message }: { message: string }) {
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <IconButton
      size="2xs"
      variant="ghost"
      data-appendix-copy-error="true"
      label={copied ? "Error copied" : "Copy error"}
      onPointerDown={stop}
      onClick={() => void copyTextToClipboard(message).then(setCopied)}
    >
      {copied ? <Check size={11} /> : <Copy size={11} />}
    </IconButton>
  );
}

function typeHint(output: CellExecutionAppendixOutput) {
  const type = output.typeLabel?.trim();
  if (!type || type === output.typeKey) return null;
  return type.toLowerCase() !== output.label.toLowerCase() ? type : null;
}

function OutputRow({
  cardId,
  output,
  onOutputPortClick,
  onPlaceOutputPort,
}: Pick<Props, "cardId" | "onOutputPortClick" | "onPlaceOutputPort"> & {
  output: CellExecutionAppendixOutput;
}) {
  const previewId = React.useId();
  const type = typeHint(output);
  const items = `${output.count} ${output.count === 1 ? "item" : "items"}`;
  const detail = [
    output.label,
    type,
    output.typeKey && output.typeKey !== type ? output.typeKey : null,
    items,
  ]
    .filter(Boolean)
    .join(" · ");
  const canPreview = output.count > 0 && onOutputPortClick;
  const inner = (
    <>
      <span
        aria-hidden={canPreview ? true : undefined}
        {...stylex.props(s.label, zoomInk.micro)}
      >
        <span {...stylex.props(s.truncate)}>{output.label}</span>
        {!output.preview && type ? (
          <span {...stylex.props(s.muted, s.truncate, s.type)}>{type}</span>
        ) : null}
        {output.count !== 1 ? (
          <span
            data-appendix-output-count={output.port}
            {...stylex.props(s.muted, s.count)}
          >
            {items}
          </span>
        ) : null}
        {canPreview && (
          <ArrowUpRight
            size={11}
            aria-hidden="true"
            {...stylex.props(s.arrow)}
          />
        )}
      </span>
      {output.preview ? (
        <CellOutputPreview
          id={previewId}
          output={output}
          fallback={type || items}
        />
      ) : null}
    </>
  );
  return (
    <li data-appendix-output={output.port} {...stylex.props(s.item)}>
      <div
        title={canPreview ? undefined : detail}
        {...stylex.props(s.content, Boolean(output.preview) && s.preview)}
      >
        {inner}
        {/* Keep the data sample in the description. A streaming or long result
            must never become the name of the action that opens it. */}
        {canPreview && (
          <Button
            size="text"
            variant="ghost"
            data-appendix-output-action={output.port}
            data-cell-touch-pan="true"
            title={`Preview ${detail}`}
            aria-label={`Preview ${output.label}`}
            aria-describedby={output.preview ? previewId : undefined}
            aria-description={output.preview ? undefined : detail}
            onClick={() => onOutputPortClick(cardId, output)}
            xstyle={s.action}
          />
        )}
      </div>
      {output.count > 0 && onPlaceOutputPort ? (
        <IconButton
          size="2xs"
          variant="ghost"
          label={`Place ${output.label} on canvas`}
          data-appendix-output-place={output.port}
          onPointerDown={stop}
          onClick={() => onPlaceOutputPort(cardId, output)}
        >
          <SquarePlus size={12} />
        </IconButton>
      ) : null}
    </li>
  );
}

export function CellExecutionAppendix({
  cardId,
  appendix,
  bandLayoutStyle,
  onToggleAppendix,
  onOutputPortClick,
  onPlaceOutputPort,
}: Props) {
  const isError =
    appendix.kind === "error" ||
    (appendix.kind == null && Boolean(appendix.errorText));
  const outputs = appendix.outputs ?? [];
  const errorMessage = appendix.errorText ?? appendix.summaryText;
  const count =
    appendix.itemCount ??
    outputs.reduce((total, output) => total + output.count, 0);
  const [errorRef, errorScrolls] = useOverflowsY<HTMLDivElement>();
  const [listRef, listScrolls] = useOverflowsY<HTMLUListElement>();
  const collapsed = Boolean(appendix.collapsed);
  const toggleLabel = `${collapsed ? "Expand" : "Collapse"} ${isError ? "error" : "outputs"}`;
  const only = outputs.length === 1 ? outputs[0] : undefined;
  const summary = isError
    ? errorMessage
    : only
      ? [only.label, typeHint(only)].filter(Boolean).join(" · ")
      : outputs.map((output) => output.label).join(" · ") ||
        appendix.summaryText;
  const bodyEvents = {
    onPointerDown: stopMouseDrag,
    onWheel: stopWheelIfScrollable,
  };
  return (
    <section
      data-appendix-band={collapsed ? "collapsed" : "expanded"}
      data-appendix-kind={isError ? "error" : "output"}
      {...stylex.props(s.tray, isError && s.error)}
      style={bandLayoutStyle}
      onKeyDown={stop}
      onKeyUp={stop}
      onClick={stop}
      onDoubleClick={stop}
    >
      <div {...stylex.props(s.header)}>
        {isError && (
          <AlertCircle
            size={12}
            aria-hidden="true"
            {...stylex.props(s.danger)}
          />
        )}
        <span {...stylex.props(s.truncate, s.title, zoomInk.micro)}>
          {appendix.title || (isError ? "Run failed" : "Outputs")}
        </span>
        {!isError && count > 1 && (
          <span
            data-appendix-count="true"
            {...stylex.props(s.muted, zoomInk.micro)}
          >
            {count}
          </span>
        )}
        <span {...stylex.props(s.right)} />
        {appendix.completedAtLabel ? (
          <span
            data-appendix-timestamp="true"
            {...stylex.props(s.muted, s.time, zoomInk.micro)}
          >
            {appendix.completedAtLabel}
          </span>
        ) : null}
        {isError && errorMessage ? (
          <CopyError key={errorMessage} message={errorMessage} />
        ) : null}
        <IconButton
          size="2xs"
          variant="ghost"
          aria-expanded={!collapsed}
          disabled={!onToggleAppendix}
          label={toggleLabel}
          onPointerDown={stop}
          onClick={() => onToggleAppendix?.(cardId)}
        >
          <ChevronDown size={12} {...stylex.props(!collapsed && s.open)} />
        </IconButton>
      </div>
      {collapsed || (!isError && !outputs.length) ? (
        summary ? (
          <p
            data-appendix-summary="true"
            data-appendix-error-text={isError ? "true" : undefined}
            title={summary}
            {...stylex.props(s.truncate, s.summary, zoomInk.micro)}
          >
            {!isError && only?.preview ? (
              <CellOutputPreview output={only} fallback={summary} inline />
            ) : (
              summary
            )}
          </p>
        ) : null
      ) : isError ? (
        <div
          ref={errorRef}
          data-appendix-error-text="true"
          {...bodyEvents}
          {...stylex.props(
            s.body,
            s.errorBody,
            errorScrolls && s.scroll,
            zoomInk.micro,
          )}
        >
          {errorMessage}
        </div>
      ) : (
        <ul
          ref={listRef}
          data-appendix-outputs="true"
          {...bodyEvents}
          {...stylex.props(s.body, listScrolls && s.scroll)}
        >
          {outputs.map((output) => (
            <OutputRow
              key={output.port}
              cardId={cardId}
              output={output}
              onOutputPortClick={onOutputPortClick}
              onPlaceOutputPort={onPlaceOutputPort}
            />
          ))}
        </ul>
      )}
      {!collapsed &&
      !isError &&
      !outputs.length &&
      appendix.previewLines?.length ? (
        <ul
          ref={listRef}
          data-appendix-preview="true"
          {...bodyEvents}
          {...stylex.props(s.body, s.lines, listScrolls && s.scroll)}
        >
          {appendix.previewLines.map((line, index) => (
            <li key={index} {...stylex.props(s.truncate)}>
              {line}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
