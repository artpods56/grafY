"use client";

/**
 * The body of a `live-tool` Stage pane: the pinned tool's answer for the
 * record in hand, as a dense table of numbered candidates.
 *
 * Inside a pane the controls go to the pane's chrome, so the pane spends one
 * header and one strip on them: the header names the tool (the pane title)
 * and holds the mode (`Follow records` or `On request`), the maps that carry
 * the pins by name, the answer's columns and the lookup's settings, which open
 * as the pane's own inspector. The strip says what is searched, from which
 * column, near what, and how the search went. The full sentence
 * (`formatPinnedToolStatusLine`) stays in the live region, so a person
 * clicking fast through records never hears a search that belongs to a row
 * they already left.
 *
 * Row numbers are the numbers on the map's candidate pins; a place with no
 * coordinates has a dash and cannot be chosen, though its scan still opens. A
 * table answer shows the columns it has something in
 * (`planCandidateTableColumns`) until a person picks their own with the
 * table's column picker. Hovering a row or its pin lights up the other, and
 * `Choose` puts the candidate into the record's decision draft. Nothing here
 * reaches the Graph before the review's `Save`.
 */

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover } from "@base-ui/react/popover";
import {
  RefreshCw,
  ExternalLink,
  Map as MapIcon,
  Search,
  SlidersHorizontal,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { layers } from "@/lib/stylex/layers.stylex";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";
import type { TableSchema } from "@/lib/api";

import {
  moveVisibleColumn,
  moveColumnByStep,
  reconcileColumnOrder,
  showAllColumns,
  toggleColumnVisibility,
  type ColumnPlacement,
} from "../../artifacts/artifact-renderers/table/column-order";
import { TableColumnPicker } from "../../artifacts/artifact-renderers/table/column-picker";
import { s as table } from "../../artifacts/artifact-renderers/table/styles";
import type {
  PaneChromeSlots,
  PaneMenuItem,
} from "../../artifacts/presentation/chrome-types";
import { usePaneChrome } from "../../artifacts/presentation/pane-chrome-context";
import type { LiveToolPatch } from "./stage-types";
import type { PinnedLiveToolPhase } from "../../artifacts/presentation/pinned-live-tool-reducer";
import type {
  PlaceCandidateRow,
  PlaceTableColumn,
  ResolvedTablePlaceColumns,
} from "../../artifacts/presentation/place-candidates-model";
import {
  candidateCellText,
  planCandidateTableColumns,
  type CandidateTableColumn,
} from "./candidate-table-columns";

export { formatCandidateDistance } from "./candidate-table-columns";

/** From this pane width the strip shares the header row (ADR 0030). */
const STRIP_FOLD_WIDTH = 820;

const s = stylex.create({
  root: {
    display: "grid",
    gridTemplateRows: "minmax(0, 1fr)",
    height: "100%",
    minHeight: 0,
    minWidth: 0,
  },
  // Outside a pane the tools and the strip keep a row of their own.
  rootStandalone: { gridTemplateRows: "auto auto minmax(0, 1fr)" },
  // Inside another pane's body: one bar, then the table.
  rootEmbedded: { gridTemplateRows: "auto minmax(0, 1fr)" },
  rootCollapsed: { gridTemplateRows: "auto" },
  embeddedBar: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    minHeight: 30,
    minWidth: 0,
    paddingInline: tokens.space2,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorBorder,
  },
  embeddedLeading: { display: "flex", alignItems: "center", flexShrink: 0 },
  standaloneBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: tokens.space1,
    minHeight: 30,
    paddingInline: tokens.space2,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorBorder,
  },
  standaloneStrip: {
    minHeight: 28,
    paddingInline: tokens.space3,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorBorder,
  },
  tools: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    flexShrink: 0,
  },
  fullMode: {
    display: {
      default: "inline-flex",
      "@container (max-width: 530px)": "none",
    },
  },
  smallMode: {
    display: {
      default: "none",
      "@container (max-width: 530px)": "inline-flex",
    },
  },
  actionText: {
    display: { default: "inline", "@container (max-width: 460px)": "none" },
  },
  strip: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space3,
    minWidth: 0,
    width: "100%",
    flex: "1 1 0%",
    containerType: "inline-size",
    fontSize: tokens.fontSizeSm,
    lineHeight: tokens.lineHeightTight,
    color: tokens.colorMuted,
  },
  query: {
    display: "flex",
    alignItems: "baseline",
    gap: tokens.space2,
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
  },
  queryText: {
    flexShrink: 0,
    maxWidth: "55%",
    minWidth: "4ch",
    overflow: "hidden",
    textOverflow: "ellipsis",
    fontWeight: 600,
    color: tokens.colorText,
  },
  queryFacet: {
    flexShrink: 2,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  nearFacet: {
    display: { default: "inline", "@container (max-width: 325px)": "none" },
  },
  queryColumn: { color: tokens.colorText },
  phase: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    flexShrink: 0,
    marginInlineStart: "auto",
    whiteSpace: "nowrap",
  },
  phaseOnly: {
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  statusFailed: { color: tokens.colorDanger },
  statusLimited: { color: tokens.colorWarning },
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
  mapsLabel: {
    display: { default: "inline", "@container (max-width: 460px)": "none" },
    maxWidth: "18ch",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  body: { minHeight: 0, overflow: "auto" },
  standaloneSettings: {
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorBorder,
  },
  detail: {
    margin: 0,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space3,
    fontSize: tokens.fontSizeSm,
    lineHeight: tokens.lineHeightBody,
    color: tokens.colorMuted,
  },
  // The shared table cells, a step narrower: a lookup pane is a side pane.
  cell: { minWidth: 0, maxWidth: "32ch", verticalAlign: "middle" },
  headerCell: { minWidth: 0, maxWidth: "32ch" },
  numberChosen: { color: tokens.colorLinked, fontWeight: 700 },
  label: { fontWeight: 600 },
  muted: { color: tokens.colorMuted },
  distance: {
    textAlign: "end",
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorMuted,
  },
  action: {
    width: "1%",
    paddingBlock: 2,
    textAlign: "end",
    whiteSpace: "nowrap",
  },
  scanLink: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space1,
    color: {
      default: tokens.colorMuted,
      ":hover": tokens.colorText,
      ":focus-visible": tokens.colorText,
    },
    textDecorationLine: "none",
    whiteSpace: "nowrap",
  },
  unlocalized: {
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
  },
  visuallyHidden: {
    position: "absolute",
    width: 1,
    height: 1,
    overflow: "hidden",
    clip: "rect(0 0 0 0)",
    whiteSpace: "nowrap",
  },
});

/** What the record's search reads, as the strip names it. */
export interface LiveToolQuery {
  /** The text searched for, e.g. `Kraków`. */
  readonly text: string;
  /** Where it comes from: a column's title, or `Record name`. */
  readonly column: string;
  /** What it is searched near, e.g. `the record's pin`; `null` for nothing. */
  readonly near: string | null;
}

/** The lookup's settings form, shown as the pane's own inspector. */
export interface LiveToolSettings {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The form, built by the review that owns the lookup. */
  readonly body: React.ReactNode;
}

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
  /** What the record's search reads; absent while there is nothing to search. */
  readonly query?: LiveToolQuery | null;
  readonly rows: readonly PlaceCandidateRow[];
  /** The result table's columns; absent for the older candidates type. */
  readonly columns?: readonly PlaceTableColumn[];
  /** The columns read as each role. */
  readonly detectedColumns?: ResolvedTablePlaceColumns;
  /** The answer columns a person chose to show; `null` keeps the plan. */
  readonly visibleColumns?: readonly string[] | null;
  readonly onVisibleColumnsChange?: (columns: readonly string[] | null) => void;
  /** The candidate the record's decision holds, if it holds one. */
  readonly chosenCandidateId: string | null;
  readonly hoveredCandidateId: string | null;
  /** False for a reader: the table shows candidates but offers no `Choose`. */
  readonly canChoose: boolean;
  /** What the pane says while there is no record to search for. */
  readonly idleMessage: string;
  readonly onChoose: (row: PlaceCandidateRow) => void;
  readonly previewId?: string | null;
  readonly onPreview?: (id: string | null) => void;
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
  /** The lookup's settings, opened beside the candidates. */
  readonly settings?: LiveToolSettings | null;
  /**
   * True where a candidate without a point can be chosen too: a related
   * candidate stands for a row, not only for a place.
   */
  readonly chooseWithoutPoint?: boolean;
  /**
   * Whether a row can be chosen at all, beside its point; absent allows every
   * row. A row this refuses says why in `unchoosableReason`.
   */
  readonly isChoosable?: (row: PlaceCandidateRow) => boolean;
  readonly unchoosableReason?: string;
  /** What `Choose` is called on a row, `Choose` when absent. */
  readonly chooseLabel?: string;
}

/**
 * Drawn inside another pane's body rather than as a pane: the pane's chrome
 * stays its owner's, and the candidates keep one bar of their own.
 */
export interface LiveToolEmbedding {
  /** The bar's leading control, e.g. the section's fold toggle and title. */
  readonly leading: React.ReactNode;
  /** True shows the bar only. */
  readonly collapsed: boolean;
}

export interface LiveToolMapOption {
  readonly id: string;
  readonly title: string;
}

type LookupMode = "follow" | "manual";
type TableValueType = TableSchema["columns"][number]["value_type"];

/** One cell of a candidate row, drawn the way its column's kind reads. */
function CandidateCell({
  column,
  row,
  chosen,
  onPreview,
  previewing,
}: {
  readonly onPreview?: (id: string | null) => void;
  readonly previewing: boolean;
  readonly column: CandidateTableColumn;
  readonly row: PlaceCandidateRow;
  readonly chosen: boolean;
}) {
  const text = candidateCellText(column, row);
  switch (column.kind) {
    case "number":
      return (
        <td
          {...stylex.props(
            table.tableIndexCell,
            chosen && table.tableIndexCellSelected,
            chosen && s.numberChosen,
          )}
        >
          {onPreview && row.pinIndex != null ? (
            <Button
              size="xs"
              variant={previewing ? "soft" : "ghost"}
              pressed={previewing}
              title={previewing ? "Show all candidates" : "Preview on map"}
              aria-label={
                previewing
                  ? "Show all candidates"
                  : `Preview ${row.label || row.id} on map`
              }
              onClick={() => onPreview(previewing ? null : row.id)}
            >
              {text}
            </Button>
          ) : (
            text
          )}
        </td>
      );
    case "label":
      return (
        <td title={text} {...stylex.props(table.tableCell, s.cell, s.label)}>
          {text}
        </td>
      );
    case "distance":
      return (
        <td {...stylex.props(table.tableCell, s.cell, s.distance)}>{text}</td>
      );
    case "scan":
      return (
        <td {...stylex.props(table.tableCell, s.cell)}>
          {row.scanUrl ? (
            <a
              href={row.scanUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open the scan of ${row.label || "this entry"}`}
              data-candidate-scan={row.id}
              onClick={(event) => event.stopPropagation()}
              {...stylex.props(s.scanLink)}
            >
              <ExternalLink size={12} aria-hidden="true" />
              Scan
            </a>
          ) : null}
        </td>
      );
    case "matchedBy":
    case "text":
      return (
        <td
          title={text || undefined}
          {...stylex.props(table.tableCell, s.cell, s.muted)}
        >
          {text}
        </td>
      );
  }
}

function statusTone(phase: PinnedLiveToolPhase) {
  if (phase.kind !== "error") return null;
  return phase.reason === "rate_limit" ? s.statusLimited : s.statusFailed;
}

/** The phase in a word or two, beside the query the strip already names. */
function phaseWords(model: LiveToolPaneModel): string {
  const { phase } = model;
  switch (phase.kind) {
    case "idle":
      return model.idleMessage;
    case "loading":
      return "Searching…";
    case "ready": {
      const count = model.rows.length;
      return `${count} ${count === 1 ? "candidate" : "candidates"}`;
    }
    case "empty":
      return "No matches";
    case "error":
      return phase.reason === "rate_limit" ? "Limit reached" : "Search failed";
  }
}

/** What the record's search reads, and how it went. */
function QueryStrip({ model }: { readonly model: LiveToolPaneModel }) {
  const { phase, query } = model;
  const statusLine = model.statusLine || model.idleMessage;
  // A paused or waiting pane still says what it would search.
  const showQuery = query != null && query.text !== "";
  return (
    <div data-live-tool-strip="" {...stylex.props(s.strip)}>
      <span
        role="status"
        aria-live="polite"
        data-live-tool-status=""
        {...stylex.props(s.visuallyHidden)}
      >
        {statusLine}
      </span>
      {showQuery ? (
        <span
          data-live-tool-query=""
          title={`${query.text} from ${query.column}${query.near ? " near " + query.near : ""}`}
          {...stylex.props(s.query)}
        >
          <span data-live-tool-query-text="" {...stylex.props(s.queryText)}>
            {query.text}
          </span>
          <span data-live-tool-query-column="" {...stylex.props(s.queryFacet)}>
            from <span {...stylex.props(s.queryColumn)}>{query.column}</span>
          </span>
          {query.near ? (
            <span
              data-live-tool-query-near=""
              {...stylex.props(s.queryFacet, s.nearFacet)}
            >
              near <span {...stylex.props(s.queryColumn)}>{query.near}</span>
            </span>
          ) : null}
        </span>
      ) : null}
      <span
        data-live-tool-phase={phase.kind}
        {...stylex.props(s.phase, !showQuery && s.phaseOnly)}
      >
        <span aria-hidden="true" {...stylex.props(statusTone(phase))}>
          {showQuery || phase.kind !== "idle" ? phaseWords(model) : statusLine}
        </span>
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
      </span>
    </div>
  );
}

/** The header's controls: mode, search, maps, columns and settings. */
function LookupTools({
  model,
  tableColumns,
}: {
  readonly model: LiveToolPaneModel;
  readonly tableColumns: readonly CandidateTableColumn[];
}) {
  const { phase, settings } = model;
  const mode: LookupMode = model.following ? "follow" : "manual";
  return (
    <span {...stylex.props(s.tools)}>
      {model.onToggleFollow ? (
        <>
          <span {...stylex.props(s.smallMode)}>
            <IconButton
              size="xs"
              label={
                mode === "follow"
                  ? "Following records · Switch to on request"
                  : "On request · Follow records"
              }
              pressed={mode === "follow"}
              onClick={model.onToggleFollow}
            >
              <RefreshCw size={13} aria-hidden="true" />
            </IconButton>
          </span>
          <span
            {...stylex.props(s.fullMode)}
            data-live-tool-mode={mode}
            title={
              mode === "follow"
                ? "Searching each record the review moves to"
                : "Searching only when you press Search"
            }
          >
            <SegmentedControl<LookupMode>
              size="sm"
              aria-label="When to search"
              value={mode}
              options={[
                {
                  value: "follow",
                  label: "Follow records",
                },
                {
                  value: "manual",
                  label: "On request",
                },
              ]}
              onValueChange={(next) => {
                if (next !== mode) model.onToggleFollow?.();
              }}
            />
          </span>
        </>
      ) : null}
      {phase.kind === "idle" && model.onSearchNow ? (
        <Button
          variant="secondary"
          size="xs"
          aria-label="Search"
          data-live-tool-search=""
          title="Search for the record in hand"
          onClick={model.onSearchNow}
        >
          <Search size={12} aria-hidden="true" />
          <span {...stylex.props(s.actionText)}>Search</span>
        </Button>
      ) : null}
      <TargetMapsControl model={model} />
      <CandidateColumnsControl model={model} tableColumns={tableColumns} />
      {settings ? (
        <IconButton
          label="Lookup settings"
          size="xs"
          tooltip="kit"
          pressed={settings.open}
          data-live-tool-settings=""
          onClick={() => settings.onOpenChange(!settings.open)}
        >
          <SlidersHorizontal size={13} aria-hidden="true" />
        </IconButton>
      ) : null}
    </span>
  );
}

export function LiveToolCandidatesPane({
  model,
  embedded = null,
}: {
  readonly model: LiveToolPaneModel;
  readonly embedded?: LiveToolEmbedding | null;
}) {
  const { phase, rows, onHover, onOpenToolInCanvas, settings } = model;
  const statusLine = model.statusLine || model.idleMessage;
  const tableColumns = React.useMemo(
    () =>
      planCandidateTableColumns({
        columns: model.columns,
        detectedColumns: model.detectedColumns,
        rows,
        visibleColumnIds: model.visibleColumns,
      }),
    [model.columns, model.detectedColumns, model.visibleColumns, rows],
  );
  const menuItems = React.useMemo<readonly PaneMenuItem[]>(
    () =>
      onOpenToolInCanvas
        ? [
            {
              id: "live-tool-open-canvas",
              label: "Open tool in Canvas",
              description: "Leave Review and open the Graph this lookup runs",
              onSelect: onOpenToolInCanvas,
            },
          ]
        : [],
    [onOpenToolInCanvas],
  );
  const tools = <LookupTools model={model} tableColumns={tableColumns} />;
  const strip = <QueryStrip model={model} />;
  const chrome: PaneChromeSlots = {
    headerTools: tools,
    subHeader: strip,
    subHeaderFoldWidth: STRIP_FOLD_WIDTH,
    menuItems: menuItems.length ? menuItems : undefined,
    inspector:
      settings?.open === true
        ? {
            title: "Lookup settings",
            onClose: () => settings.onOpenChange(false),
            body: settings.body,
          }
        : null,
  };
  const hosted = usePaneChrome(embedded ? null : chrome);
  const inPane = hosted && !embedded;
  if (embedded?.collapsed) {
    return (
      <div
        data-live-tool-pane={phase.kind}
        data-live-tool-embedded="collapsed"
        {...stylex.props(s.root, s.rootCollapsed)}
      >
        <div {...stylex.props(s.embeddedBar)}>
          <span {...stylex.props(s.embeddedLeading)}>{embedded.leading}</span>
          {strip}
        </div>
      </div>
    );
  }
  return (
    <div
      data-live-tool-pane={phase.kind}
      data-live-tool-node={model.toolNodeId}
      data-live-tool-embedded={embedded ? "open" : undefined}
      {...stylex.props(
        s.root,
        embedded ? s.rootEmbedded : !inPane && s.rootStandalone,
      )}
    >
      {embedded ? (
        <div {...stylex.props(s.embeddedBar)}>
          <span {...stylex.props(s.embeddedLeading)}>{embedded.leading}</span>
          {strip}
          {tools}
        </div>
      ) : inPane ? null : (
        <>
          <div {...stylex.props(s.standaloneBar)}>{tools}</div>
          <div {...stylex.props(s.standaloneStrip)}>{strip}</div>
        </>
      )}
      <div {...stylex.props(s.body)}>
        {!inPane && settings?.open ? (
          <div
            data-live-tool-settings-body=""
            {...stylex.props(s.standaloneSettings)}
          >
            {settings.body}
          </div>
        ) : null}
        {phase.kind === "error" ? (
          <p data-live-tool-detail="" {...stylex.props(s.detail)}>
            {phase.reason === "rate_limit"
              ? `${phase.message} Try again once the limit resets.`
              : phase.message}
          </p>
        ) : null}
        {phase.kind === "ready" && phase.notice ? (
          <p role="status" {...stylex.props(s.detail)}>
            {phase.notice}
          </p>
        ) : null}
        {phase.kind === "ready" && rows.length > 0 ? (
          <table
            aria-label={statusLine}
            data-live-tool-table=""
            onPointerLeave={() => onHover(null)}
            {...stylex.props(table.dataTable)}
          >
            <thead>
              <tr>
                {tableColumns.map((column) =>
                  column.kind === "number" ? (
                    <th
                      key={column.key}
                      scope="col"
                      data-candidate-column={column.key}
                      {...stylex.props(table.tableIndexHeader)}
                    >
                      {column.title}
                    </th>
                  ) : (
                    <th
                      key={column.key}
                      scope="col"
                      data-candidate-column={column.key}
                      {...stylex.props(table.tableHeader, s.headerCell)}
                    >
                      <span {...stylex.props(table.tableHeaderTitle)}>
                        {column.title}
                      </span>
                    </th>
                  ),
                )}
                {model.canChoose ? (
                  <th
                    scope="col"
                    {...stylex.props(table.tableHeader, s.headerCell, s.action)}
                  >
                    <span {...stylex.props(s.visuallyHidden)}>Choose</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const chosen = row.id === model.chosenCandidateId;
                const hovered = row.id === model.hoveredCandidateId;
                const located = row.lon !== null && row.lat !== null;
                const identified = model.isChoosable?.(row) ?? true;
                const choosable =
                  identified && (located || model.chooseWithoutPoint === true);
                const chooseLabel = model.chooseLabel ?? "Choose";
                return (
                  <tr
                    key={JSON.stringify([row.index, row.id])}
                    data-candidate-row={row.id}
                    data-candidate-number={row.pinIndex ?? undefined}
                    data-chosen={chosen ? "true" : undefined}
                    data-hovered={hovered ? "true" : undefined}
                    onPointerEnter={() => onHover(row.id)}
                    {...stylex.props(
                      table.tableRow,
                      hovered && table.tableRowHighlighted,
                      chosen && table.tableRowSelected,
                    )}
                  >
                    {tableColumns.map((column) => (
                      <CandidateCell
                        key={column.key}
                        column={column}
                        row={row}
                        chosen={chosen}
                        previewing={model.previewId === row.id}
                        onPreview={
                          model.targetMapPaneIds?.length && identified
                            ? model.onPreview
                            : undefined
                        }
                      />
                    ))}
                    {model.canChoose ? (
                      <td {...stylex.props(table.tableCell, s.cell, s.action)}>
                        {choosable ? (
                          <Button
                            variant={chosen ? "soft" : "ghost"}
                            size="xs"
                            pressed={chosen}
                            aria-label={
                              chosen
                                ? `${row.label || row.id} is chosen`
                                : `${chooseLabel} ${row.label || row.id}`
                            }
                            data-candidate-choose={row.id}
                            onFocus={() => onHover(row.id)}
                            onBlur={() => onHover(null)}
                            onClick={() => model.onChoose(row)}
                          >
                            {chosen ? "Chosen" : chooseLabel}
                          </Button>
                        ) : !identified ? (
                          <span
                            data-candidate-unchoosable={row.id}
                            title={
                              model.unchoosableReason ??
                              "This row cannot be chosen"
                            }
                            {...stylex.props(s.unlocalized)}
                          >
                            No id
                          </span>
                        ) : (
                          <span
                            data-candidate-unlocalized={row.id}
                            title="This place has no coordinates"
                            {...stylex.props(s.unlocalized)}
                          >
                            No coords
                          </span>
                        )}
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

/** `Seats map`, `2 maps`, or `No map`: where the pins are, by name. */
export function targetMapsLabel(
  maps: readonly LiveToolMapOption[],
  targetIds: readonly string[],
): string {
  const shown = maps.filter((map) => targetIds.includes(map.id));
  if (shown.length === 0) return "No map";
  if (shown.length === 1) return shown[0]?.title ?? "No map";
  return `${shown.length} maps`;
}

/**
 * Which open maps carry this pane's pins, named on the trigger, whenever a
 * map is open: even one map can be told to drop them.
 */
function TargetMapsControl({ model }: { readonly model: LiveToolPaneModel }) {
  const maps = model.availableMaps ?? [];
  const onSetTargetMaps = model.onSetTargetMaps;
  if (maps.length === 0 || !onSetTargetMaps) return null;
  const targetIds = model.targetMapPaneIds ?? [];
  const targets = new Set(targetIds);
  const label = targetMapsLabel(maps, targetIds);
  const names = maps
    .filter((map) => targets.has(map.id))
    .map((map) => map.title)
    .join(", ");
  const toggle = (id: string, on: boolean) => {
    const next = maps
      .map((map) => map.id)
      .filter((mapId) => (mapId === id ? on : targets.has(mapId)));
    onSetTargetMaps(next);
  };
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={`Pins on ${label}`}
        data-live-tool-maps=""
        render={
          <Button
            variant="ghost"
            size="xs"
            title={
              names
                ? `Candidate pins show on ${names}`
                : "Candidate pins show on no map"
            }
          />
        }
      >
        <MapIcon size={12} aria-hidden="true" />
        <span {...stylex.props(s.mapsLabel)}>{`Pins on ${label}`}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="end"
          sideOffset={6}
          {...stylex.props(s.mapsPositioner)}
        >
          <Popover.Popup {...stylex.props(overlay.popup, s.mapsPopup)}>
            <p {...stylex.props(s.mapsTitle)}>Show candidate pins on</p>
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

/**
 * The table's own column picker over the answer's columns, for a table
 * answer: identifying columns the plan leaves out can be shown here too.
 */
function CandidateColumnsControl({
  model,
  tableColumns,
}: {
  readonly model: LiveToolPaneModel;
  readonly tableColumns: readonly CandidateTableColumn[];
}) {
  const { columns, onVisibleColumnsChange } = model;
  const pickerColumns = React.useMemo(
    () =>
      (columns ?? []).map((column) => ({
        id: column.id,
        title: column.title,
        value_type: (column.valueType ?? "text") as TableValueType,
      })),
    [columns],
  );
  const [localOrder, setLocalOrder] = React.useState<readonly string[] | null>(
    null,
  );
  if (!columns?.length || !onVisibleColumnsChange) return null;
  const visibleIds = tableColumns.flatMap((column) =>
    column.columnId === null ? [] : [column.columnId],
  );
  const order = reconcileColumnOrder(pickerColumns, localOrder ?? visibleIds);
  const commit = (next: ColumnPlacement) => {
    setLocalOrder(next.order);
    onVisibleColumnsChange(next.visibleIds);
  };
  return (
    <span data-live-tool-columns="">
      <TableColumnPicker
        columns={pickerColumns}
        visibleColumnIds={visibleIds}
        columnOrder={order}
        onToggleColumn={(id) =>
          commit(toggleColumnVisibility(pickerColumns, order, visibleIds, id))
        }
        onMoveColumn={(from, to) =>
          commit(moveVisibleColumn(order, visibleIds, from, to))
        }
        onMoveColumnByStep={(id, delta) => {
          const next = moveColumnByStep(order, id, delta);
          commit({
            order: next,
            visibleIds: next.filter((key) => visibleIds.includes(key)),
          });
        }}
        onShowAll={() => commit(showAllColumns(pickerColumns, order))}
        onReset={() => {
          setLocalOrder(null);
          onVisibleColumnsChange(null);
        }}
      />
    </span>
  );
}
