"use client";

/**
 * The body of a `live-tool` Stage pane: the pinned tool's answer for the
 * record in hand, as a dense table of numbered candidates.
 *
 * Every state names the tool and the record (`formatPinnedToolStatusLine`), so
 * a person clicking fast through records never reads a search that belongs to
 * a row they already left. Row numbers are the numbers on the map's candidate
 * pins; hovering either lights up the other, and `Choose` puts the candidate
 * into the record's decision draft. Nothing here reaches the Graph before the
 * review's `Save`.
 */

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { LiveToolPatch } from "./stage-types";
import type { PinnedLiveToolPhase } from "../../artifacts/presentation/pinned-live-tool-reducer";
import type {
  PlaceCandidateRow,
  PlaceMatchKind,
} from "../../artifacts/presentation/place-candidates-model";

const s = stylex.create({
  root: {
    display: "grid",
    gridTemplateRows: "auto minmax(0, 1fr)",
    height: "100%",
    minHeight: 0,
    minWidth: 0,
  },
  statusRow: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    minHeight: 28,
    paddingInline: tokens.space3,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorBorder,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorMuted,
  },
  statusText: {
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  statusFailed: { color: tokens.colorDanger },
  statusLimited: { color: tokens.colorWarning },
  body: { minHeight: 0, overflow: "auto" },
  detail: {
    margin: 0,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space3,
    fontSize: tokens.fontSizeSm,
    lineHeight: tokens.lineHeightBody,
    color: tokens.colorMuted,
  },
  table: {
    width: "100%",
    borderCollapse: "collapse",
    fontSize: tokens.fontSizeSm,
    lineHeight: tokens.lineHeightTight,
    color: tokens.colorText,
  },
  head: {
    position: "sticky",
    top: 0,
    zIndex: 1,
    backgroundColor: tokens.colorSurface,
  },
  th: {
    paddingBlock: tokens.space1,
    paddingInline: tokens.space2,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorBorder,
    textAlign: "start",
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
  },
  row: {
    height: 28,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorBorder,
  },
  rowHovered: { backgroundColor: tokens.colorHoverStrong },
  // The chosen candidate wears the linked colour, like its pin on the map.
  rowChosen: {
    backgroundColor: tokens.colorLinkedSoft,
    boxShadow: `inset 2px 0 0 ${tokens.colorLinked}`,
  },
  td: {
    paddingBlock: 0,
    paddingInline: tokens.space2,
    verticalAlign: "middle",
  },
  number: {
    width: "2.5ch",
    textAlign: "end",
    fontVariantNumeric: "tabular-nums",
    fontWeight: 700,
    color: tokens.colorMuted,
  },
  numberChosen: { color: tokens.colorLinked },
  label: {
    maxWidth: "24ch",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: 600,
  },
  muted: {
    maxWidth: "32ch",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorMuted,
  },
  distance: {
    textAlign: "end",
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    color: tokens.colorMuted,
  },
  action: { width: "1%", textAlign: "end", whiteSpace: "nowrap" },
  visuallyHidden: {
    position: "absolute",
    width: 1,
    height: 1,
    overflow: "hidden",
    clip: "rect(0 0 0 0)",
    whiteSpace: "nowrap",
  },
});

/** What the `live-tool` pane draws, built by the review that owns the record. */
export interface LiveToolPaneModel {
  /** The node the pane pins; a pane pinning another node shows no answer. */
  readonly toolNodeId: string | null;
  readonly targetKey?: string;
  readonly sourceLabel?: string;
  readonly credentialStatus?: "ready" | "missing" | "unknown";
  readonly onSearchNow?: () => void;
  readonly onUpdateSource?: (patch: LiveToolPatch) => void;
  readonly toolTitle: string;
  readonly phase: PinnedLiveToolPhase;
  /** `formatPinnedToolStatusLine` of the state; `""` while idle. */
  readonly statusLine: string;
  readonly rows: readonly PlaceCandidateRow[];
  /** The candidate the record's decision holds, if it holds one. */
  readonly chosenCandidateId: string | null;
  readonly hoveredCandidateId: string | null;
  /** False for a reader: the table shows candidates but offers no `Choose`. */
  readonly canChoose: boolean;
  /** What the pane says while there is no record to search for. */
  readonly idleMessage: string;
  readonly onChoose: (row: PlaceCandidateRow) => void;
  readonly onHover: (candidateId: string | null) => void;
  readonly onRetry: () => void;
}

const MATCH_LABELS: Readonly<Record<PlaceMatchKind, string>> = {
  name: "Name",
  near: "Near",
  both: "Name and near",
};

/** `3.4 km`; one decimal under 100 km, whole kilometres beyond. */
export function formatCandidateDistance(distanceKm: number | null): string {
  if (distanceKm === null || !Number.isFinite(distanceKm)) return "";
  if (distanceKm >= 100) return `${Math.round(distanceKm)} km`;
  return `${(Math.round(distanceKm * 10) / 10).toFixed(1)} km`;
}

function statusTone(phase: PinnedLiveToolPhase) {
  if (phase.kind !== "error") return null;
  return phase.reason === "rate_limit" ? s.statusLimited : s.statusFailed;
}

export function LiveToolCandidatesPane({
  model,
}: {
  readonly model: LiveToolPaneModel;
}) {
  const { phase, rows, onHover } = model;
  const statusLine = model.statusLine || model.idleMessage;
  return (
    <div
      data-live-tool-pane={phase.kind}
      data-live-tool-node={model.toolNodeId}
      {...stylex.props(s.root)}
    >
      <div {...stylex.props(s.statusRow)}>
        <span
          role="status"
          aria-live="polite"
          data-live-tool-status=""
          title={statusLine}
          {...stylex.props(s.statusText, statusTone(phase))}
        >
          {statusLine}
        </span>
        {phase.kind === "idle" && model.onSearchNow ? (
          <Button variant="ghost" size="xs" onClick={model.onSearchNow}>
            Search
          </Button>
        ) : null}
        {phase.kind === "error" && phase.reason === "failed" ? (
          <Button
            variant="ghost"
            size="xs"
            data-live-tool-retry=""
            onClick={model.onRetry}
          >
            Retry
          </Button>
        ) : null}
      </div>
      <div {...stylex.props(s.body)}>
        {phase.kind === "error" ? (
          <p data-live-tool-detail="" {...stylex.props(s.detail)}>
            {phase.reason === "rate_limit"
              ? `${phase.message} Try again once the limit resets.`
              : phase.message}
          </p>
        ) : null}
        {phase.kind === "ready" && rows.length > 0 ? (
          <table
            aria-label={statusLine}
            data-live-tool-table=""
            onPointerLeave={() => onHover(null)}
            {...stylex.props(s.table)}
          >
            <thead {...stylex.props(s.head)}>
              <tr>
                <th scope="col" {...stylex.props(s.th, s.number)}>
                  #
                </th>
                <th scope="col" {...stylex.props(s.th)}>
                  Place
                </th>
                <th scope="col" {...stylex.props(s.th)}>
                  Detail
                </th>
                <th scope="col" {...stylex.props(s.th, s.distance)}>
                  Distance
                </th>
                <th scope="col" {...stylex.props(s.th)}>
                  Matched by
                </th>
                {model.canChoose ? (
                  <th scope="col" {...stylex.props(s.th, s.action)}>
                    <span {...stylex.props(s.visuallyHidden)}>Choose</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const chosen = row.id === model.chosenCandidateId;
                const hovered = row.id === model.hoveredCandidateId;
                return (
                  <tr
                    key={row.id}
                    data-candidate-row={row.id}
                    data-candidate-number={row.index}
                    data-chosen={chosen ? "true" : undefined}
                    data-hovered={hovered ? "true" : undefined}
                    onPointerEnter={() => onHover(row.id)}
                    {...stylex.props(
                      s.row,
                      hovered && s.rowHovered,
                      chosen && s.rowChosen,
                    )}
                  >
                    <td
                      {...stylex.props(
                        s.td,
                        s.number,
                        chosen && s.numberChosen,
                      )}
                    >
                      {row.index}
                    </td>
                    <td title={row.label} {...stylex.props(s.td, s.label)}>
                      {row.label}
                    </td>
                    <td
                      title={row.detail ?? undefined}
                      {...stylex.props(s.td, s.muted)}
                    >
                      {row.detail ?? ""}
                    </td>
                    <td {...stylex.props(s.td, s.distance)}>
                      {formatCandidateDistance(row.distanceKm)}
                    </td>
                    <td {...stylex.props(s.td, s.muted)}>
                      {row.matchedBy ? MATCH_LABELS[row.matchedBy] : ""}
                    </td>
                    {model.canChoose ? (
                      <td {...stylex.props(s.td, s.action)}>
                        <Button
                          variant={chosen ? "soft" : "ghost"}
                          size="xs"
                          pressed={chosen}
                          aria-label={
                            chosen
                              ? `${row.label} is chosen`
                              : `Choose ${row.label}`
                          }
                          data-candidate-choose={row.id}
                          onFocus={() => onHover(row.id)}
                          onBlur={() => onHover(null)}
                          onClick={() => model.onChoose(row)}
                        >
                          {chosen ? "Chosen" : "Choose"}
                        </Button>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : null}
      </div>
    </div>
  );
}
