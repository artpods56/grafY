"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import type {
  AssistantThinkingPayload,
  ConfirmationRequestedPayload,
  ToolCallPayload,
  ToolResultArtifact,
  ToolResultPayload,
} from "@/lib/api/contract";
import { Button } from "@/components/ui/button";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { ArtifactPicker, hasPickableParts } from "../artifacts/ArtifactPicker";
import { writeArtifactDrop } from "../artifacts/artifact-drop";
import {
  formatArtifactTypeLabel,
  formatArtifactTypeSequence,
  type ArtifactTypeCatalog,
} from "../artifacts/artifact-type-label";

/** Cut to `limit` characters, marking a cut with a trailing ellipsis. */
function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

const s = stylex.create({
  // Every row is a wrapping line of small parts — a sentence, then chips or a
  // button — and a nested line of chips uses the same contract. `minWidth: 0`
  // lets a long summary shrink instead of pushing the thread wider than its
  // card.
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "6px",
    minWidth: 0,
  },
  text: {
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
  },
  failed: {
    color: tokens.colorDanger,
    fontSize: tokens.fontSizeXs,
  },
  // A disclosure is native <details>: it opens and closes with no state of ours, and
  // a keyboard and a screen reader already know what it is. The summary reads like
  // the quiet line it replaces.
  disclosure: {
    minWidth: 0,
    maxWidth: "100%",
  },
  // A disclosure beside a sentence takes a line of its own, open or closed.
  disclosureLine: {
    flexBasis: "100%",
  },
  summary: {
    cursor: "pointer",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    // Inside, so the arrow is part of the row and is not clipped at the thread's edge.
    listStylePosition: "inside",
  },
  detail: {
    margin: "4px 0 0",
    padding: "6px 8px",
    maxHeight: "240px",
    overflow: "auto",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    fontFamily: "inherit",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    borderLeftWidth: 2,
    borderLeftStyle: "solid",
    borderLeftColor: tokens.colorBorder,
  },
  chip: {
    display: "inline-flex",
    cursor: "grab",
    fontSize: tokens.fontSizeXs,
    padding: "2px 8px",
    borderRadius: tokens.radiusMd,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    backgroundColor: tokens.colorSurfaceRaised,
    userSelect: "none",
  },
});

/** One tool call the model made, and the arguments it gave. */
export function ToolCallRow({
  payload,
}: {
  payload: ToolCallPayload;
}): React.ReactElement {
  const pairs = Object.entries(payload.arguments ?? {}).map(([key, value]) =>
    // A string is what a person would have typed; anything else is shown as
    // the JSON it was, so a nested object does not read as `[object Object]`.
    clip(
      `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`,
      60,
    ),
  );
  const summary = pairs.length > 0 ? clip(pairs.join(", "), 160) : null;
  const line = (
    <>
      Called <code>{payload.tool_name}</code>
      {summary === null ? "" : ` with ${summary}`}
    </>
  );
  // What the model gave, in full, is one click away; the line only has room for a clip.
  if (pairs.length === 0) {
    return (
      <div
        role="group"
        aria-label={`Tool call: ${payload.tool_name}`}
        {...stylex.props(s.row)}
      >
        <span {...stylex.props(s.text)}>{line}</span>
      </div>
    );
  }
  return (
    <details
      role="group"
      aria-label={`Tool call: ${payload.tool_name}`}
      {...stylex.props(s.disclosure)}
    >
      <summary {...stylex.props(s.summary)}>{line}</summary>
      <pre {...stylex.props(s.detail)}>
        {JSON.stringify(payload.arguments, null, 2)}
      </pre>
    </details>
  );
}

/** How one tool call ended: what it produced, or why it did not. */
export function ToolResultRow({
  payload,
  artifactTypes,
}: {
  payload: ToolResultPayload;
  artifactTypes: ArtifactTypeCatalog;
}): React.ReactElement {
  if (!payload.ok) {
    return (
      <div
        role="group"
        aria-label={`Tool result: ${payload.tool_name}`}
        {...stylex.props(s.row)}
      >
        <span role="status" {...stylex.props(s.failed)}>
          <code>{payload.tool_name}</code> failed:{" "}
          {payload.error ?? "no reason given"}
        </span>
      </div>
    );
  }
  // A lone plain result is simply itself; a menu would only hide it.
  const only = payload.artifacts.length === 1 ? payload.artifacts[0] : null;
  return (
    <div
      role="group"
      aria-label={`Tool result: ${payload.tool_name}`}
      {...stylex.props(s.row)}
    >
      <span {...stylex.props(s.text)}>
        <code>{payload.tool_name}</code>{" "}
        {payload.artifacts.length > 0 ? "returned" : "returned nothing"}
      </span>
      {only && !hasPickableParts(only.artifact) ? (
        <ArtifactChip
          port={only.port}
          artifact={only.artifact}
          artifactTypes={artifactTypes}
        />
      ) : payload.artifacts.length > 0 ? (
        <ArtifactPicker
          artifacts={payload.artifacts}
          artifactTypes={artifactTypes}
          label={`${payload.artifacts.length} ${payload.artifacts.length === 1 ? "result" : "results"}`}
        />
      ) : null}
      {payload.model_view ? (
        <details {...stylex.props(s.disclosure, s.disclosureLine)}>
          <summary {...stylex.props(s.summary)}>What the model saw</summary>
          <pre {...stylex.props(s.detail)}>{payload.model_view}</pre>
        </details>
      ) : null}
    </div>
  );
}

/** One produced artifact, readable as text and draggable onto the canvas. */
export function ArtifactChip({
  port,
  artifact,
  artifactTypes,
}: {
  port: string;
  artifact: ToolResultArtifact["artifact"];
  artifactTypes: ArtifactTypeCatalog;
}): React.ReactElement {
  const artifactType = {
    id: artifact.artifact_type,
    schema_version: artifact.schema_version,
  };
  const label =
    "item_refs" in artifact
      ? formatArtifactTypeSequence(
          formatArtifactTypeLabel(artifactType, artifactTypes),
        )
      : formatArtifactTypeLabel(artifactType, artifactTypes);
  return (
    <div
      draggable={true}
      aria-label={`${port}: ${label}`}
      title="Drag onto the canvas, an input or the Library"
      onDragStart={(event) => {
        writeArtifactDrop(event.dataTransfer, artifact);
        event.dataTransfer.effectAllowed = "copy";
      }}
      {...stylex.props(s.chip)}
    >
      {port} · {label}
    </div>
  );
}

/** The turn stopped before another tool call: a person decides whether it goes on. */
export function ConfirmationRow({
  payload,
  onContinue,
  disabled,
}: {
  payload: ConfirmationRequestedPayload;
  onContinue: () => void;
  disabled: boolean;
}): React.ReactElement {
  return (
    <div role="group" aria-label="Confirmation needed" {...stylex.props(s.row)}>
      <span {...stylex.props(s.text)}>
        This turn made {payload.tool_calls} tool calls. Carry on?
      </span>
      <Button variant="soft" size="xs" disabled={disabled} onClick={onContinue}>
        Continue
      </Button>
    </div>
  );
}

/** What the model reasoned before it answered: kept, and folded away by default. */
export function ThinkingRow({
  payload,
}: {
  payload: AssistantThinkingPayload;
}): React.ReactElement {
  return (
    <details aria-label="Thought" {...stylex.props(s.disclosure)}>
      <summary {...stylex.props(s.summary)}>Thought</summary>
      <pre {...stylex.props(s.detail)}>{payload.text.trim()}</pre>
    </details>
  );
}
