"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover } from "@base-ui/react/popover";
import { ChevronDown, Square, X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { layers } from "@/lib/stylex/layers.stylex";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { useNodeProgress } from "../use-node-progress";
import type {
  CellNodeLiveProgress,
  CellNodeProgressFrame,
} from "../cell-contracts";

const s = stylex.create({
  row: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    cursor: "default",
    fontSize: tokens.fontSizeXs,
  },
  status: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
  },
  trigger: {
    gap: "4px",
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
  },
  count: {
    flexShrink: 0,
    color: tokens.colorText,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  progress: {
    position: "absolute",
    insetInline: 0,
    bottom: "-2px",
    pointerEvents: "none",
    opacity: 0.65,
  },
  positioner: { zIndex: layers.popups },
  popup: {
    boxSizing: "border-box",
    width: "min(310px, var(--available-width))",
    maxHeight: "var(--available-height)",
    padding: "8px 10px 10px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.4,
  },
  heading: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
  },
  title: {
    margin: 0,
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeSm,
    fontWeight: 560,
    overflowWrap: "anywhere",
  },
  list: {
    display: "grid",
    gap: "6px",
    maxHeight: "220px",
    overflowY: "auto",
    overscrollBehavior: "contain",
    touchAction: "pan-y",
    margin: 0,
    padding: 0,
    listStyle: "none",
    color: tokens.colorMuted,
    userSelect: "text",
  },
  event: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: "12px",
    overflowWrap: "anywhere",
  },
  latest: { color: tokens.colorText },
});

type Count = { current: number; total: number };

function hasCount(
  frame: Pick<CellNodeLiveProgress, "current" | "total">,
): frame is Count {
  return (
    frame.current !== null &&
    frame.total !== null &&
    frame.total > 0 &&
    frame.current >= 0 &&
    frame.current <= frame.total
  );
}

// Mapped runs supply their own overall count. Otherwise a message-only
// frame (e.g. "Parsing OCR layout…") must not clear the latest count.
function progressCount(progress: CellNodeLiveProgress | null) {
  if (!progress) return null;
  if (hasCount(progress)) return progress;
  for (const frame of progress.recentMessages) {
    if (hasCount(frame)) return frame;
  }
  return null;
}

// A batch can send the same message for every item. Keep transitions and
// measured progress distinct, grouping only identical adjacent frames.
function recentEvents(messages: readonly CellNodeProgressFrame[]) {
  const rows: { frame: CellNodeProgressFrame; repeats: number }[] = [];
  for (const frame of messages) {
    const last = rows.at(-1);
    if (
      last &&
      frame.message === last.frame.message &&
      frame.current === last.frame.current &&
      frame.total === last.frame.total
    ) {
      last.repeats += 1;
    } else {
      rows.push({ frame, repeats: 1 });
    }
  }
  return rows;
}

function stopPropagation(event: React.SyntheticEvent) {
  event.stopPropagation();
}

export function CellOperatorRunHeader({
  title,
  queued,
  progress: fallback,
  nodeId,
  cancelling,
  canCancel,
  onCancel,
}: {
  title: string;
  queued: boolean;
  nodeId?: string;
  progress: CellNodeLiveProgress | null;
  cancelling: boolean;
  canCancel: boolean;
  onCancel?: () => void;
}) {
  const progress = useNodeProgress(nodeId) ?? fallback;
  const status = cancelling ? "Cancelling" : queued ? "Queued" : "Working";
  const count = queued ? null : progressCount(progress);
  const counter = count ? `${count.current}/${count.total}` : null;
  const rows = recentEvents(progress?.recentMessages ?? []);
  const summary = counter ? `${status} ${counter}` : status;

  return (
    <span
      data-card-live="true"
      onPointerDown={stopPropagation}
      onDoubleClick={stopPropagation}
      {...stylex.props(s.row)}
    >
      <span {...stylex.props(s.status)}>
        <Popover.Root>
          <Popover.Trigger
            render={<Button size="text" variant="ghost" xstyle={s.trigger} />}
            data-card-live-event="true"
            aria-label={`${summary} · Show run events for ${title}`}
            title="Show run events"
          >
            <span data-card-run-queued={queued ? "true" : undefined}>
              {status}
            </span>
            {counter ? (
              <span data-card-live-count="true" {...stylex.props(s.count)}>
                {counter}
              </span>
            ) : null}
            <ChevronDown size={10} aria-hidden="true" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner
              side="bottom"
              align="end"
              sideOffset={6}
              collisionPadding={8}
              {...stylex.props(s.positioner)}
            >
              <Popover.Popup
                data-card-live-trail="true"
                {...stylex.props(overlay.popup, s.popup)}
                onWheel={stopPropagation}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") event.stopPropagation();
                }}
                onKeyPress={stopPropagation}
                onKeyUp={stopPropagation}
              >
                <div {...stylex.props(s.heading)}>
                  <Popover.Title {...stylex.props(s.title)}>
                    Run events · {title}
                  </Popover.Title>
                  <Popover.Close
                    render={<IconButton label="Close run events" size="2xs" />}
                  >
                    <X size={12} />
                  </Popover.Close>
                </div>
                <ol
                  aria-label="Recent events, newest first"
                  {...stylex.props(s.list)}
                >
                  {rows.length ? (
                    rows.map(({ frame: row, repeats }, index) => (
                      <li
                        key={row.sequence}
                        {...stylex.props(s.event, index === 0 && s.latest)}
                      >
                        <span>
                          {row.message}
                          {repeats > 1 ? ` × ${repeats}` : null}
                        </span>
                        {hasCount(row) ? (
                          <span {...stylex.props(s.count)}>
                            {row.current}/{row.total}
                          </span>
                        ) : null}
                      </li>
                    ))
                  ) : (
                    <li>{progress?.latestMessage ?? summary}</li>
                  )}
                </ol>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
        {!queued ? (
          <Progress
            label={`${title} progress`}
            value={count?.current ?? null}
            max={count?.total}
            valueText={summary}
            xstyle={s.progress}
          />
        ) : null}
      </span>
      {canCancel || cancelling ? (
        <IconButton
          size="2xs"
          variant="ghost"
          label={
            cancelling
              ? `Cancelling run for ${title}`
              : `Cancel run for ${title}`
          }
          title={cancelling ? "Cancelling run" : "Cancel run"}
          disabled={cancelling || !canCancel}
          data-card-cancel-run={cancelling ? "cancelling" : "ready"}
          onClick={onCancel}
        >
          <Square size={9} fill="currentColor" />
        </IconButton>
      ) : null}
    </span>
  );
}
