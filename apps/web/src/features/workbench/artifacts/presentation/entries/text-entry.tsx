"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { SafeMarkdown } from "../../safe-markdown";
import {
  CARD_TEXT_VALUE_BYTES,
  cardTextKey,
  fetchCardText,
  formatCardText,
} from "../../artifact-renderers/card-text";
import { usePaneChrome } from "../pane-chrome-context";
import type { PaneChromeSlots } from "../chrome-types";
import type {
  ArtifactPaneRendererProps,
  ArtifactPresentationEntry,
} from "../types";
import { presentationMetadata } from "./metadata-by-id";

const s = stylex.create({
  scroll: {
    width: "100%",
    height: "100%",
    overflow: "auto",
    boxSizing: "border-box",
    paddingBlock: tokens.space4,
    paddingInline: tokens.space5,
  },
  reading: {
    maxWidth: "72ch",
    marginInline: "auto",
    fontSize: tokens.fontSizeReading,
    lineHeight: 1.6,
    color: tokens.colorText,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    userSelect: "text",
  },
  markdown: { whiteSpace: "normal" },
  quiet: {
    display: "grid",
    placeItems: "center",
    height: "100%",
    paddingInline: tokens.space4,
    textAlign: "center",
    fontSize: tokens.fontSizeSm,
    color: tokens.colorMuted,
  },
});

function statusFor(text: string): string {
  const lines = text === "" ? 0 : text.split("\n").length;
  const characters = t("stage.text.characters", {
    count: Array.from(text).length,
  });
  return `${characters} · ${t("stage.text.lines", { count: lines })}`;
}

export function TextPaneRenderer({
  workspaceId,
  artifact,
  previewKind,
}: ArtifactPaneRendererProps) {
  const markdownKind =
    previewKind === "markdown" || artifact.artifact_type === "text.markdown";
  const [raw, setRaw] = React.useState(false);
  const showRendered = markdownKind && !raw;
  const { data, error } = useSWR(
    cardTextKey(workspaceId, artifact.artifact_id, CARD_TEXT_VALUE_BYTES),
    fetchCardText,
  );
  const text =
    data === undefined || data === null
      ? ""
      : formatCardText(data, artifact.artifact_type);
  const toggleRaw = React.useCallback(() => setRaw((current) => !current), []);
  const slots = React.useMemo<PaneChromeSlots>(() => {
    const loaded = data !== undefined && !error;
    return {
      headerTools: markdownKind ? (
        <Button size="xs" variant="ghost" onClick={toggleRaw}>
          {raw ? t("stage.text.rendered") : t("stage.text.raw")}
        </Button>
      ) : undefined,
      viewportBar: loaded ? { statusText: statusFor(text) } : null,
    };
  }, [data, error, markdownKind, raw, text, toggleRaw]);
  usePaneChrome(slots);

  if (error) {
    return (
      <div role="status" {...stylex.props(s.quiet)}>
        {t("review.error")}
      </div>
    );
  }
  if (data === undefined) {
    return (
      <div role="status" {...stylex.props(s.quiet)}>
        {t("review.loading")}
      </div>
    );
  }
  return (
    <div {...stylex.props(s.scroll)} data-review-text="">
      <div {...stylex.props(s.reading, showRendered && s.markdown)}>
        {showRendered ? <SafeMarkdown>{text}</SafeMarkdown> : text}
      </div>
    </div>
  );
}

export const TEXT_ENTRY: ArtifactPresentationEntry = {
  ...presentationMetadata("text"),
  PaneRenderer: TextPaneRenderer,
};
