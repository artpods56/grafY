"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";
import { zoomInk } from "@/lib/stylex/zoom-ink";

import type { AgentCardSurfaceData, AgentToolRowSpec } from "../cell-contracts";
import {
  CellCardShell,
  cellCardMarks as m,
  useResolvedCardState,
  type CellCardBaseProps,
} from "./CellOperatorCard";

/** The agent card on the cell canvas, on the card plane with the shared shell. */

const MONO_FONT =
  "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

const pulse = stylex.keyframes({
  "0%": { opacity: 1 },
  "50%": { opacity: 0.35 },
  "100%": { opacity: 1 },
});

const s = stylex.create({
  modelPill: {
    fontFamily: MONO_FONT,
    maxWidth: "96px",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  pulsing: {
    animationName: {
      default: pulse,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "1.2s",
    animationIterationCount: "infinite",
    animationTimingFunction: "ease-in-out",
  },
  dotIdle: { backgroundColor: tokens.colorSubtle },
  dotThinking: { backgroundColor: tokens.colorWarning },
  dotStreaming: { backgroundColor: tokens.colorInfo },
  dotError: { backgroundColor: tokens.colorDanger },
  dotPending: { backgroundColor: tokens.colorBorderStrong },
  dotDone: { backgroundColor: tokens.colorSuccess },
  // Below the 23px strip, to the plate's lower edge.
  agentBody: {
    position: "absolute",
    top: "23px",
    left: 0,
    right: 0,
    bottom: 0,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
  },
  toolRows: {
    flexShrink: 1,
    minHeight: 0,
    overflow: "hidden",
    paddingBlock: "3px",
  },
  toolRow: {
    boxSizing: "border-box",
    height: "25px",
    display: "flex",
    alignItems: "center",
    gap: "6px",
    paddingInline: "10px",
    fontSize: "10px",
  },
  toolName: {
    flexShrink: 0,
    maxWidth: "40%",
    color: tokens.colorText,
    fontFamily: MONO_FONT,
    fontSize: "9.5px",
  },
  toolSummary: { color: tokens.colorSubtle },
  snippet: {
    flexShrink: 0,
    marginTop: "auto",
    marginInline: "6px",
    marginBottom: "6px",
    paddingBlock: "5px",
    paddingInline: "7px",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorMuted,
    fontSize: "10px",
    lineHeight: 1.4,
    overflow: "hidden",
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
  },
});

// --- Agent card ------------------------------------------------------------

export interface CellAgentCardProps extends CellCardBaseProps {
  surface: AgentCardSurfaceData;
}

const AGENT_STATUS_TEXT: Record<AgentCardSurfaceData["agentStatus"], string> = {
  idle: "Idle",
  thinking: "Thinking",
  streaming: "Streaming",
  error: "Error",
};

function agentDotStyle(
  status: AgentCardSurfaceData["agentStatus"],
): stylex.StyleXStyles {
  switch (status) {
    case "idle":
      return s.dotIdle;
    case "thinking":
      return [s.dotThinking, s.pulsing];
    case "streaming":
      return [s.dotStreaming, s.pulsing];
    case "error":
      return s.dotError;
  }
}

function toolDotStyle(status: AgentToolRowSpec["status"]): stylex.StyleXStyles {
  switch (status) {
    case "pending":
      return s.dotPending;
    case "running":
      return [s.dotStreaming, s.pulsing];
    case "done":
      return s.dotDone;
    case "error":
      return s.dotError;
  }
}

function CellAgentCardImpl(props: CellAgentCardProps) {
  const { card, surface } = props;
  const state = useResolvedCardState(card.id, props);
  const toolRows = surface.recentToolRows ?? [];

  return (
    <CellCardShell
      {...props}
      kind="agent"
      state={state}
      resizable={card.resizable ?? true}
      rootData={{ "data-agent-status": surface.agentStatus }}
      headerExtra={
        <>
          <span
            title={surface.modelLabel}
            {...stylex.props(m.chip, s.modelPill)}
          >
            {surface.modelLabel}
          </span>
          <span
            data-agent-status-indicator={surface.agentStatus}
            {...stylex.props(m.status)}
          >
            <span
              aria-hidden="true"
              {...stylex.props(m.dot, agentDotStyle(surface.agentStatus))}
            />
            {AGENT_STATUS_TEXT[surface.agentStatus]}
          </span>
        </>
      }
      strip={
        <>
          <span {...stylex.props(m.ellipsis, m.grow, zoomInk.micro)}>
            {card.subtitle}
          </span>
          <span
            data-agent-tool-count="true"
            {...stylex.props(m.chip, zoomInk.micro)}
          >
            {surface.linkedToolCount === 1
              ? "1 tool"
              : `${surface.linkedToolCount} tools`}
          </span>
        </>
      }
    >
      <div {...stylex.props(s.agentBody, zoomInk.micro)}>
        {toolRows.length ? (
          <div {...stylex.props(s.toolRows)}>
            {toolRows.map((row) => (
              <div
                key={row.id}
                data-agent-tool-row={row.id}
                data-tool-status={row.status}
                {...stylex.props(s.toolRow)}
              >
                <span {...stylex.props(s.toolName, m.ellipsis)}>
                  {row.toolName}
                </span>
                <span {...stylex.props(s.toolSummary, m.ellipsis, m.grow)}>
                  {row.summary}
                </span>
                <span data-tool-status-badge="true" {...stylex.props(m.chip)}>
                  <span
                    aria-hidden="true"
                    {...stylex.props(m.dot, toolDotStyle(row.status))}
                  />
                  {row.status}
                </span>
              </div>
            ))}
          </div>
        ) : null}
        {surface.lastMessageSnippet ? (
          <p data-agent-message-snippet="true" {...stylex.props(s.snippet)}>
            {surface.lastMessageSnippet}
          </p>
        ) : null}
      </div>
    </CellCardShell>
  );
}

export const CellAgentCard = React.memo(CellAgentCardImpl);
