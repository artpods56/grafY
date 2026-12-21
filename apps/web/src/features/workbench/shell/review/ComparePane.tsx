"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWR from "swr";
import { History } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import type { ArtifactRef } from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  CARD_TEXT_VALUE_BYTES,
  cardTextKey,
  fetchCardText,
  formatCardText,
} from "../../artifacts/artifact-renderers/card-text";
import { PaneMessage, ReviewArtifactView } from "./ReviewArtifactView";
import type { ReviewView } from "./review-view";
import { paneStyles } from "./SourcePane";
import { hasChanges, wordDiff } from "./text-diff";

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
  // Underline and strike carry the meaning as well as the colour (§7.6).
  insert: {
    color: tokens.colorSuccess,
    textDecorationLine: "underline",
    textDecorationThickness: "2px",
    textUnderlineOffset: "3px",
  },
  delete: {
    color: tokens.colorDanger,
    textDecorationLine: "line-through",
  },
  legend: {
    maxWidth: "72ch",
    marginInline: "auto",
    marginBottom: tokens.space3,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  spacer: { flexGrow: 1 },
  label: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorText,
  },
});

/** Whether a preview kind reads as text, so it can be word-diffed. */
function isText(kind: string | null): boolean {
  return (
    kind !== "tiff-window" &&
    kind !== "image" &&
    kind !== "tiff" &&
    kind !== "pdf" &&
    kind !== "table"
  );
}

function useText(workspaceId: string, ref: ArtifactRef | null) {
  const { data, error } = useSWR(
    ref
      ? cardTextKey(workspaceId, ref.artifact_id, CARD_TEXT_VALUE_BYTES)
      : null,
    fetchCardText,
  );
  if (!ref) return { text: "", ready: true, error: false };
  return {
    text: data ? formatCardText(data, ref.artifact_type) : "",
    ready: data !== undefined,
    error: Boolean(error),
  };
}

/** The earlier text with what changed since struck through or underlined. */
function DiffText({
  workspaceId,
  earlier,
  now,
}: {
  workspaceId: string;
  earlier: ArtifactRef;
  now: ArtifactRef | null;
}) {
  const before = useText(workspaceId, earlier);
  const after = useText(workspaceId, now);
  const segments = React.useMemo(
    () =>
      before.ready && after.ready ? wordDiff(before.text, after.text) : null,
    [after.ready, after.text, before.ready, before.text],
  );
  if (before.error) return <PaneMessage>{t("review.error")}</PaneMessage>;
  if (!segments) return <PaneMessage>{t("review.loading")}</PaneMessage>;
  return (
    <div {...stylex.props(s.scroll)} data-review-diff="">
      <p {...stylex.props(s.legend)}>
        {hasChanges(segments)
          ? t("review.compare.legend")
          : t("review.compare.unchanged")}
      </p>
      <div {...stylex.props(s.reading)}>
        {segments.map((segment, index) =>
          segment.kind === "insert" ? (
            <ins key={index} {...stylex.props(s.insert)}>
              {segment.text}
            </ins>
          ) : segment.kind === "delete" ? (
            <del key={index} {...stylex.props(s.delete)}>
              {segment.text}
            </del>
          ) : (
            <span key={index}>{segment.text}</span>
          ),
        )}
      </div>
    </div>
  );
}

/**
 * The Earlier side of Compare (§7.6, §3.6): the earlier output's item for
 * this page, under "Earlier · 14:02 · Model: gpt-4.1-mini". Text is a word
 * diff against what the Now side shows; tables and pictures sit side by
 * side. Source brings the scan back in its place.
 */
export function ComparePane({
  view,
  onShowSource,
  windowControls,
  onHeaderDragStart,
}: {
  view: ReviewView;
  onShowSource?: () => void;
  /** Stage split, maximize and close, drawn in this pane's header. */
  windowControls?: React.ReactNode;
  /** A press on the header that may drag this pane elsewhere in the Stage. */
  onHeaderDragStart?: (event: React.PointerEvent<HTMLElement>) => void;
}) {
  const detailsId = React.useId();
  const compare = view.compare;
  if (!compare) return null;
  const entry = view.entryAt(view.state.index);
  const details = compare.choices.find(
    (choice) => choice.id === compare.selectedId,
  )?.details;
  const earlier = compare.earlierAt(view.state.index);
  const now = entry.correction?.ref ?? entry.output;
  const kind = earlier ? view.previewKindOf(earlier) : null;
  const reading = view.state.phase.kind === "reading";

  let body: React.ReactNode;
  if (!compare.selectedId) {
    body = (
      <PaneMessage>{compare.note ?? t("review.compare.none")}</PaneMessage>
    );
  } else if (!earlier) {
    body = <PaneMessage>{t("review.compare.noItem")}</PaneMessage>;
  } else if (isText(kind) && (!now || isText(view.previewKindOf(now)))) {
    body = (
      <DiffText workspaceId={view.workspaceId} earlier={earlier} now={now} />
    );
  } else {
    body = (
      <ReviewArtifactView
        workspaceId={view.workspaceId}
        artifact={earlier}
        previewKind={kind}
        name={compare.earlierLabel}
      />
    );
  }

  return (
    <section
      aria-label={t("review.compare.earlier")}
      aria-describedby={details ? detailsId : undefined}
      data-review-pane="earlier"
      {...stylex.props(paneStyles.pane)}
    >
      {details ? (
        <span id={detailsId} hidden>
          {details}
        </span>
      ) : null}
      <div onPointerDown={onHeaderDragStart} {...stylex.props(paneStyles.head)}>
        <span
          {...stylex.props(s.label)}
          title={details ?? compare.earlierLabel}
        >
          {compare.earlierLabel}
        </span>
        <span {...stylex.props(s.spacer)} />
        {compare.useEarlier && reading ? (
          <Button
            variant="secondary"
            size="xs"
            xstyle={phoneTouch.rail}
            onClick={compare.useEarlier}
          >
            <History size={13} aria-hidden="true" />
            {t("review.useEarlier")}
          </Button>
        ) : null}
        {onShowSource && view.levels.length > 0 ? (
          <Button variant="ghost" size="xs" onClick={onShowSource}>
            {t("review.source")}
          </Button>
        ) : null}
        {windowControls}
      </div>
      <div {...stylex.props(paneStyles.body)}>{body}</div>
    </section>
  );
}
