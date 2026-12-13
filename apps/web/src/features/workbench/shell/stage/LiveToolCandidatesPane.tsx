"use client";

/**
 * The body of a `live-tool` Stage pane: the pinned tool's answer for the
 * record in hand, as a dense table of numbered candidates.
 *
 * Every state names the tool and the record (`formatPinnedToolStatusLine`), so
 * a person clicking fast through records never reads a search that belongs to
 * a row they already left. Row numbers are the numbers on the map's candidate
 * pins; a place with no coordinates has a dash and cannot be chosen. Hovering
 * a row or its pin lights up the other, and `Choose` puts the candidate into
 * the record's decision draft. Nothing here reaches the Graph before the
 * review's `Save`.
 */

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover } from "@base-ui/react/popover";
import { Map as MapIcon, Pause, Play } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { layers } from "@/lib/stylex/layers.stylex";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { PaneMenuItem } from "../../artifacts/presentation/chrome-types";
import { usePaneChrome } from "../../artifacts/presentation/pane-chrome-context";
import type { LiveToolPatch } from "./stage-types";
import type { PinnedLiveToolPhase } from "../../artifacts/presentation/pinned-live-tool-reducer";
import type {
  PlaceCandidateRow,
  PlaceMatchKind,
  PlaceTableColumn,
  ResolvedTablePlaceColumns,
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
  statusActions: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    flexShrink: 0,
  },
  mapsPositioner: { zIndex: layers.popups },
  mapsPopup: {
    display: "grid",
    gap: tokens.space1,
    minWidth: 200,
    maxWidth: "min(280px, calc(100vw - 24px))",
    padding: tokens.space2,
    outline: "none",
  },
  mapsTitle: {
    margin: 0,
    paddingBottom: tokens.space1,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    color: tokens.colorMuted,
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
  /** The result table's columns; absent for the older candidates type. */
  readonly columns?: readonly PlaceTableColumn[];
  /** The columns read as each role. */
  readonly detectedColumns?: ResolvedTablePlaceColumns;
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
  /** True while the pane searches each record the review moves to. */
  readonly following?: boolean;
  /** Pauses or resumes following; absent where the pane cannot follow. */
  readonly onToggleFollow?: () => void;
  /** Open map panes that can carry this pane's candidate pins. */
  readonly availableMaps?: readonly LiveToolMapOption[];
  /** The maps that carry them now. */
  readonly targetMapPaneIds?: readonly string[];
  readonly onSetTargetMaps?: (paneIds: readonly string[]) => void;
  /** Opens where a missing GeoNames account (or other key) is added. */
  readonly onRepairCredential?: () => void;
  /** Opens the tool's Graph on the canvas. */
  readonly onOpenToolInCanvas?: () => void;
  /** Reopens the lookup setup for this pane. */
  readonly onOpenSetup?: () => void;
}

export interface LiveToolMapOption {
  readonly id: string;
  readonly title: string;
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
  const { phase, rows, onHover, onOpenToolInCanvas, onOpenSetup } = model;
  const statusLine = model.statusLine || model.idleMessage;
  const menuItems = React.useMemo<readonly PaneMenuItem[]>(() => {
    const items: PaneMenuItem[] = [];
    if (onOpenSetup)
      items.push({
        id: "live-tool-setup",
        label: "Lookup settings…",
        description: "Change the columns, maps and mode of this lookup",
        onSelect: onOpenSetup,
      });
    if (onOpenToolInCanvas)
      items.push({
        id: "live-tool-open-canvas",
        label: "Open tool in Canvas",
        description: "Leave Review and open the Graph this lookup runs",
        onSelect: onOpenToolInCanvas,
      });
    return items;
  }, [onOpenSetup, onOpenToolInCanvas]);
  const chrome = React.useMemo(
    () => (menuItems.length ? { menuItems } : null),
    [menuItems],
  );
  usePaneChrome(chrome);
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
        <div {...stylex.props(s.statusActions)}>
          {model.credentialStatus === "missing" && model.onRepairCredential ? (
            <Button
              variant="ghost"
              size="xs"
              data-live-tool-repair=""
              onClick={model.onRepairCredential}
            >
              Add key
            </Button>
          ) : null}
          {phase.kind === "idle" && model.onSearchNow ? (
            <Button
              variant="secondary"
              size="xs"
              data-live-tool-search=""
              onClick={model.onSearchNow}
            >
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
          <TargetMapsControl model={model} />
          {model.onToggleFollow ? (
            <Button
              variant="ghost"
              size="xs"
              data-live-tool-follow-toggle={
                model.following ? "pause" : "follow"
              }
              title={
                model.following
                  ? "Stop searching each record"
                  : "Search each record the review moves to"
              }
              onClick={model.onToggleFollow}
            >
              {model.following ? (
                <Pause size={12} aria-hidden="true" />
              ) : (
                <Play size={12} aria-hidden="true" />
              )}
              {model.following ? "Pause" : "Follow"}
            </Button>
          ) : null}
        </div>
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
                const located = row.pinIndex !== null;
                return (
                  <tr
                    key={row.id}
                    data-candidate-row={row.id}
                    data-candidate-number={row.pinIndex ?? undefined}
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
                      {row.pinIndex ?? "—"}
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
                          disabled={!located}
                          title={
                            located
                              ? undefined
                              : "This place has no coordinates"
                          }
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

/**
 * Which open maps carry this pane's pins, shown once there is a choice to
 * make: two or more maps.
 */
function TargetMapsControl({ model }: { readonly model: LiveToolPaneModel }) {
  const maps = model.availableMaps ?? [];
  const onSetTargetMaps = model.onSetTargetMaps;
  if (maps.length < 2 || !onSetTargetMaps) return null;
  const targets = new Set(model.targetMapPaneIds ?? []);
  const shown = maps.filter((map) => targets.has(map.id)).length;
  const toggle = (id: string, on: boolean) => {
    const next = maps
      .map((map) => map.id)
      .filter((mapId) => (mapId === id ? on : targets.has(mapId)));
    onSetTargetMaps(next);
  };
  return (
    <Popover.Root>
      <Popover.Trigger
        data-live-tool-maps=""
        render={
          <Button
            variant="ghost"
            size="xs"
            title="Choose the maps that show these candidates"
          />
        }
      >
        <MapIcon size={12} aria-hidden="true" />
        {`Maps ${shown}/${maps.length}`}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="end"
          sideOffset={6}
          {...stylex.props(s.mapsPositioner)}
        >
          <Popover.Popup {...stylex.props(overlay.popup, s.mapsPopup)}>
            <p {...stylex.props(s.mapsTitle)}>Show candidates on</p>
            {maps.map((map) => (
              <Checkbox
                key={map.id}
                size="sm"
                label={map.title}
                checked={targets.has(map.id)}
                onCheckedChange={(on) => toggle(map.id, on)}
              />
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
