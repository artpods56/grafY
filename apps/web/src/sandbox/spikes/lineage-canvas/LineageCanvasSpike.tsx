"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover } from "@base-ui/react/popover";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useSearchParams } from "next/navigation";

import { FLOOR } from "@/features/workbench/cell-canvas/pipe-visuals";
import { layers } from "@/lib/stylex/layers.stylex";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  identyfikacjaPanes,
  recordLineageGraph,
  type RecordLineagePane,
} from "../../fixtures/graphs/record-lineage";
import { SandboxShell } from "../../SandboxShell";
import { LineageCanvas } from "./LineageCanvas";
import {
  buildLineageNeighbourhood,
  type LineageCard,
  type LineageCrumb,
  type LineageNeighbourhood,
  type LineagePort,
} from "./lineage-neighbourhood";

const VARIANTS = [
  { id: "tile", label: "Data flow tile" },
  { id: "drawer", label: "Drawer" },
  { id: "crumb", label: "Breadcrumb popover" },
] as const;

type VariantId = (typeof VARIANTS)[number]["id"];

const NOTES: Record<VariantId, string> = {
  tile: "The lineage of the active pane in a Stage pane of its own. Click a pane to follow it; a step's title or a tail's name centres the graph there; an output opens in the active pane.",
  drawer:
    "A strip under the panes: one line of breadcrumb when closed, the graph when open. It follows the active pane.",
  crumb:
    "Each pane title is its own lineage breadcrumb. The chevron, or a step in the breadcrumb, opens the graph under the title.",
};

const DEFAULT_ZOOM = 0.8;
const MIN_ZOOM = 0.7;

const s = stylex.create({
  view: {
    display: "grid",
    gap: "6px",
    height: "max(560px, calc(100svh - 190px))",
    minWidth: "880px",
  },
  tileGrid: {
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.3fr)",
    gridTemplateRows: "minmax(0, 1fr) minmax(0, 1fr)",
  },
  rowGrid: {
    gridTemplateColumns: "minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 1fr)",
    gridTemplateRows: "minmax(0, 1fr) auto",
  },
  pane: {
    display: "grid",
    gridTemplateRows: "auto minmax(0, 1fr)",
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorSurface,
  },
  paneActive: {
    borderColor: tokens.colorBorderStrong,
  },
  header: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: "6px",
    minWidth: 0,
    height: "34px",
    paddingInline: "12px 6px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: tokens.colorChrome,
  },
  headerLit: {
    backgroundColor: tokens.colorLinkedSoft,
  },
  headerMark: {
    position: "absolute",
    left: 0,
    top: "8px",
    bottom: "8px",
    width: "4px",
    borderRadius: "0 2px 2px 0",
    backgroundColor: tokens.colorLinked,
  },
  headerTitle: {
    minWidth: 0,
    flex: 1,
    overflow: "hidden",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    font: "inherit",
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
    textAlign: "start",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorTextEmphasis,
    cursor: "pointer",
  },
  headerAside: {
    flexShrink: 0,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
  },
  crumbs: {
    display: "flex",
    alignItems: "center",
    minWidth: 0,
    flex: 1,
    overflow: "hidden",
    gap: "4px",
    fontSize: tokens.fontSizeMd,
    whiteSpace: "nowrap",
  },
  crumb: {
    minWidth: 0,
    flexShrink: 1,
    overflow: "hidden",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    font: "inherit",
    textOverflow: "ellipsis",
    color: tokens.colorMuted,
    cursor: "pointer",
    textDecorationLine: { default: "none", ":hover": "underline" },
    textUnderlineOffset: "3px",
  },
  crumbLast: {
    flexShrink: 0,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  crumbSep: {
    flexShrink: 0,
    color: tokens.colorSubtle,
  },
  chevron: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: "22px",
    height: "22px",
    padding: 0,
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    color: tokens.colorMuted,
    cursor: "pointer",
  },
  body: {
    minHeight: 0,
    overflow: "auto",
  },
  scroller: {
    minHeight: 0,
    height: "100%",
    overflow: "auto",
  },
  canvasRow: {
    display: "flex",
    minWidth: "100%",
    minHeight: "100%",
    justifyContent: "center",
    alignItems: "flex-start",
  },
  drawer: {
    gridColumn: "1 / -1",
    display: "grid",
    gridTemplateRows: "auto auto",
    minHeight: 0,
    overflow: "hidden",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorChrome,
  },
  drawerBar: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    height: "32px",
    paddingInline: "12px 6px",
  },
  drawerLabel: {
    flexShrink: 0,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    color: tokens.colorMuted,
  },
  drawerBody: {
    height: "200px",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
  },
  popup: {
    width: "min(760px, calc(100vw - 48px))",
    maxHeight: "min(420px, calc(100vh - 160px))",
    overflow: "hidden",
    padding: 0,
  },
  positioner: {
    zIndex: layers.overlayPanel,
  },
  table: {
    width: "100%",
    borderCollapse: "collapse",
    fontSize: tokens.fontSizeSm,
    fontVariantNumeric: "tabular-nums",
  },
  th: {
    position: "sticky",
    top: 0,
    height: "26px",
    paddingInline: "10px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
    color: tokens.colorMuted,
    fontWeight: 500,
    textAlign: "start",
    whiteSpace: "nowrap",
  },
  td: {
    height: "26px",
    paddingInline: "10px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    whiteSpace: "nowrap",
  },
  rowSelected: {
    backgroundColor: tokens.colorLinkedSoft,
    boxShadow: `inset 3px 0 0 ${tokens.colorLinked}`,
  },
  map: {
    position: "relative",
    height: "100%",
    minHeight: "160px",
    backgroundColor: tokens.colorSurfaceSunken,
    backgroundImage: `linear-gradient(to right, ${tokens.colorGrid} 1px, transparent 1px), linear-gradient(to bottom, ${tokens.colorGrid} 1px, transparent 1px)`,
    backgroundSize: "48px 48px",
  },
  pin: {
    position: "absolute",
    width: "8px",
    height: "8px",
    borderRadius: "50%",
    transform: "translate(-50%, -50%)",
    backgroundColor: tokens.colorMuted,
  },
  pinSelected: {
    width: "12px",
    height: "12px",
    backgroundColor: tokens.colorLinked,
    boxShadow: `0 0 0 4px ${tokens.colorLinkedSoft}`,
  },
  placeholder: {
    display: "grid",
    placeItems: "center",
    height: "100%",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
  },
  reset: {
    justifySelf: "start",
    height: "26px",
    marginBottom: "8px",
    paddingInline: "10px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: tokens.colorSurface,
      ":hover": tokens.colorHover,
    },
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
    cursor: "pointer",
  },
});

// --- Mock pane bodies ----------------------------------------------------------

const PLACES = [
  ["Czausy", "Чаусы", "Czausy", "Accepted"],
  ["Horki", "Горки", "Gorki", "Accepted"],
  ["Mścisław", "Мстиславль", "Mstislavl", "Pending"],
  ["Bychów", "Быхов", "Bykhov", "Accepted"],
  ["Kliczew", "Кличев", "Klichev", "Rejected"],
  ["Rohaczew", "Рогачев", "Rogachev", "Pending"],
  ["Szkłów", "Шклов", "Shklov", "Accepted"],
  ["Czeryków", "Чериков", "Cherikov", "Pending"],
  ["Krzyczew", "Кричев", "Krichev", "Accepted"],
] as const;

const SELECTED_ROW = 2;

function MockTable({ paneId }: { paneId: string }) {
  const ocr = paneId === "ocr";
  const head = ocr
    ? ["Odczyt", "Transliteracja", "Arkusz"]
    : ["Nazwa w spisie", "Odczyt z mapy", "Decyzja"];
  return (
    <table {...stylex.props(s.table)}>
      <thead>
        <tr>
          {head.map((cell) => (
            <th key={cell} {...stylex.props(s.th)}>
              {cell}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {PLACES.map(([pl, ru, lat, decision], index) => (
          <tr
            key={pl}
            {...stylex.props(index === SELECTED_ROW && s.rowSelected)}
          >
            {(ocr ? [ru, lat, `PGM ${47 + index}`] : [pl, lat, decision]).map(
              (cell, column) => (
                <td key={column} {...stylex.props(s.td)}>
                  {cell}
                </td>
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const PINS = [
  [22, 30],
  [38, 52],
  [61, 38],
  [47, 70],
  [72, 62],
  [30, 78],
  [80, 26],
] as const;

function MockMap() {
  return (
    <div {...stylex.props(s.map)} aria-label="Map (sandbox stand-in)">
      {PINS.map(([x, y], index) => (
        <span
          key={`${x}-${y}`}
          style={{ left: `${x}%`, top: `${y}%` }}
          {...stylex.props(s.pin, index === SELECTED_ROW && s.pinSelected)}
        />
      ))}
    </div>
  );
}

interface SpikePane extends RecordLineagePane {
  /** Opened from the lineage: the sandbox has no viewer for it. */
  readonly opened?: boolean;
}

function PaneBody({ pane }: { pane: SpikePane }) {
  if (pane.opened) {
    return <div {...stylex.props(s.placeholder)}>{pane.title} opens here</div>;
  }
  return pane.body === "map" ? <MockMap /> : <MockTable paneId={pane.id} />;
}

// --- The lineage, scrolled to its focus -----------------------------------------

interface LineageHandlers {
  readonly paneTitles: Readonly<Record<string, string>>;
  readonly litPaneId: string | null;
  readonly onFocusStep: (stepId: string) => void;
  readonly onOpenOutput: (card: LineageCard, port: LineagePort) => void;
  readonly onHoverPane: (paneId: string | null) => void;
}

function LineageViewport({
  view,
  zoom,
  handlers,
}: {
  view: LineageNeighbourhood;
  zoom: number;
  handlers: LineageHandlers;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [room, setRoom] = React.useState<number | null>(null);
  const focus = view.cards.find((card) => card.role === "focus");
  React.useLayoutEffect(() => {
    const scroller = ref.current;
    if (!scroller) return;
    const measure = () => setRoom(scroller.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);
  // Shrink to fit the room, but never below a size the labels still read
  // at; past that the graph scrolls, centred on the focus.
  const fitted =
    room === null || view.width === 0
      ? zoom
      : Math.max(MIN_ZOOM, Math.min(zoom, (room - 8) / view.width));
  React.useLayoutEffect(() => {
    const scroller = ref.current;
    if (!scroller || !focus) return;
    const inner = scroller.firstElementChild as HTMLElement | null;
    const offset = inner
      ? Math.max(0, (inner.clientWidth - view.width * fitted) / 2)
      : 0;
    scroller.scrollLeft =
      offset + (focus.x + focus.width / 2) * fitted - scroller.clientWidth / 2;
    scroller.scrollTop =
      (focus.y + focus.height / 2) * fitted - scroller.clientHeight / 2;
  }, [focus, view.width, fitted]);
  if (!focus) {
    return <div {...stylex.props(s.placeholder)}>This pane has no lineage</div>;
  }
  return (
    <div
      ref={ref}
      data-lineage-viewport=""
      style={{ backgroundColor: FLOOR }}
      {...stylex.props(s.scroller)}
    >
      <div {...stylex.props(s.canvasRow)}>
        <LineageCanvas view={view} zoom={fitted} {...handlers} />
      </div>
    </div>
  );
}

function Crumbs({
  crumbs,
  onCrumb,
}: {
  crumbs: readonly LineageCrumb[];
  onCrumb: (crumb: LineageCrumb) => void;
}) {
  return (
    <nav aria-label="Lineage" {...stylex.props(s.crumbs)}>
      {crumbs.map((crumb, index) => {
        const last = index === crumbs.length - 1;
        return (
          <React.Fragment key={`${crumb.label}-${index}`}>
            {index > 0 ? (
              <span aria-hidden="true" {...stylex.props(s.crumbSep)}>
                ›
              </span>
            ) : null}
            <button
              type="button"
              aria-current={last ? "location" : undefined}
              disabled={crumb.stepId === null}
              onClick={() => onCrumb(crumb)}
              {...stylex.props(s.crumb, last && s.crumbLast)}
            >
              {crumb.label}
            </button>
          </React.Fragment>
        );
      })}
    </nav>
  );
}

/** Panes whose output or tail sits in the view: their headers carry the mark. */
function panesInView(view: LineageNeighbourhood | null): Set<string> {
  const ids = new Set<string>();
  if (!view) return ids;
  for (const card of view.cards) {
    for (const port of card.outputs) port.paneIds.forEach((id) => ids.add(id));
  }
  for (const tail of view.tails) tail.link.paneIds.forEach((id) => ids.add(id));
  return ids;
}

function variantOf(value: string | null): VariantId {
  return VARIANTS.find((item) => item.id === value)?.id ?? "tile";
}

function zoomOf(value: string | null): number {
  const zoom = Number(value);
  return zoom >= MIN_ZOOM && zoom <= 1.2 ? zoom : DEFAULT_ZOOM;
}

export function LineageCanvasSpike() {
  const params = useSearchParams();
  const [variant, setVariant] = React.useState<VariantId>(() =>
    variantOf(params.get("variant")),
  );
  const zoom = zoomOf(params.get("zoom"));
  const [panes, setPanes] =
    React.useState<readonly SpikePane[]>(identyfikacjaPanes);
  const [activePaneId, setActivePaneId] = React.useState("review");
  const [focusStepId, setFocusStepId] = React.useState<string | null>(null);
  const [hoverPaneId, setHoverPaneId] = React.useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = React.useState(
    () => params.get("drawer") !== "closed",
  );
  const [popover, setPopover] = React.useState<{
    readonly paneId: string;
    readonly focusStepId: string | null;
  } | null>(null);

  const chooseVariant = (id: string) => {
    const next = VARIANTS.find((item) => item.id === id)?.id ?? "tile";
    setVariant(next);
    setPopover(null);
    const query = new URLSearchParams(window.location.search);
    query.set("variant", next);
    window.history.replaceState(null, "", `?${query.toString()}`);
  };

  const viewFor = React.useCallback(
    (paneId: string, stepId: string | null) =>
      buildLineageNeighbourhood({
        graph: recordLineageGraph,
        panes,
        activePaneId: paneId,
        focusStepId: stepId,
      }),
    [panes],
  );

  const activeView = React.useMemo(
    () => viewFor(activePaneId, focusStepId),
    [viewFor, activePaneId, focusStepId],
  );
  const popoverView = React.useMemo(
    () => (popover ? viewFor(popover.paneId, popover.focusStepId) : null),
    [viewFor, popover],
  );
  const paneTitles = Object.fromEntries(
    panes.map((pane) => [pane.id, pane.title]),
  );
  const shownView = variant === "crumb" ? popoverView : activeView;
  const marked = panesInView(shownView);

  const openOutput = (
    sourcePaneId: string,
    card: LineageCard,
    port: LineagePort,
  ) => {
    const existing = port.paneIds[0];
    if (existing) {
      setActivePaneId(existing);
      setFocusStepId(null);
      setPopover(null);
      return;
    }
    if (!port.source) return;
    const single = card.outputs.filter((item) => !item.isReview).length <= 1;
    const title = port.isReview || single ? card.title : port.label;
    const replaced: SpikePane = {
      id: sourcePaneId,
      title,
      source: port.source,
      body: port.artifactTypeId?.startsWith("geo.") ? "map" : "table",
      opened: true,
    };
    setPanes((current) =>
      current.map((pane) => (pane.id === sourcePaneId ? replaced : pane)),
    );
    setActivePaneId(sourcePaneId);
    setFocusStepId(null);
    setPopover(null);
  };

  const handlers = (sourcePaneId: string): LineageHandlers => ({
    paneTitles,
    litPaneId: hoverPaneId,
    onFocusStep: (stepId) => {
      if (variant === "crumb") {
        setPopover({ paneId: sourcePaneId, focusStepId: stepId });
      } else {
        setFocusStepId(stepId);
      }
    },
    onOpenOutput: (card, port) => openOutput(sourcePaneId, card, port),
    onHoverPane: setHoverPaneId,
  });

  const reset = () => {
    setPanes(identyfikacjaPanes);
    setActivePaneId("review");
    setFocusStepId(null);
    setPopover(null);
    setHoverPaneId(null);
  };

  const activate = (paneId: string) => {
    setActivePaneId(paneId);
    setFocusStepId(null);
  };

  const paneHeader = (pane: SpikePane) => {
    const lit = hoverPaneId === pane.id;
    const hover = {
      onPointerEnter: () => setHoverPaneId(pane.id),
      onPointerLeave: () => setHoverPaneId(null),
    };
    const mark = marked.has(pane.id) ? (
      <span aria-hidden="true" {...stylex.props(s.headerMark)} />
    ) : null;
    if (variant !== "crumb") {
      return (
        <div
          data-pane-header={pane.id}
          {...hover}
          {...stylex.props(s.header, lit && marked.has(pane.id) && s.headerLit)}
        >
          {mark}
          <button
            type="button"
            onClick={() => activate(pane.id)}
            {...stylex.props(s.headerTitle)}
          >
            {pane.title}
          </button>
        </div>
      );
    }
    const crumbs = viewFor(pane.id, null).crumbs;
    const open = popover?.paneId === pane.id;
    return (
      <div
        data-pane-header={pane.id}
        {...hover}
        {...stylex.props(s.header, lit && marked.has(pane.id) && s.headerLit)}
      >
        {mark}
        <Popover.Root
          open={open}
          onOpenChange={(next) =>
            setPopover(next ? { paneId: pane.id, focusStepId: null } : null)
          }
        >
          <Crumbs
            crumbs={
              crumbs.length > 0 ? crumbs : [{ label: pane.title, stepId: null }]
            }
            onCrumb={(crumb) =>
              setPopover({
                paneId: pane.id,
                focusStepId:
                  crumb === crumbs[crumbs.length - 1] ? null : crumb.stepId,
              })
            }
          />
          <Popover.Trigger
            aria-label={`Lineage of ${pane.title}`}
            {...stylex.props(s.chevron)}
          >
            <ChevronDown size={15} aria-hidden="true" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner
              side="bottom"
              align="start"
              sideOffset={4}
              {...stylex.props(s.positioner)}
            >
              <Popover.Popup
                style={{
                  height: popoverView
                    ? Math.ceil(popoverView.height * zoom) + 2
                    : undefined,
                }}
                {...stylex.props(overlay.popup, s.popup)}
              >
                {popoverView ? (
                  <LineageViewport
                    view={popoverView}
                    zoom={zoom}
                    handlers={handlers(pane.id)}
                  />
                ) : null}
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      </div>
    );
  };

  const paneView = (pane: SpikePane) => (
    <section
      key={pane.id}
      data-pane={pane.id}
      onPointerDown={() => variant !== "crumb" && activate(pane.id)}
      {...stylex.props(
        s.pane,
        variant !== "crumb" && pane.id === activePaneId && s.paneActive,
      )}
    >
      {paneHeader(pane)}
      <div {...stylex.props(s.body)}>
        <PaneBody pane={pane} />
      </div>
    </section>
  );

  const activeTitle = paneTitles[activePaneId] ?? "";

  return (
    <SandboxShell
      title="Lineage in the canvas look"
      note={NOTES[variant]}
      variants={VARIANTS}
      activeVariant={variant}
      onVariant={chooseVariant}
    >
      <div style={{ display: "grid" }}>
        <button type="button" onClick={reset} {...stylex.props(s.reset)}>
          Reset the View
        </button>
        {variant === "tile" ? (
          <div {...stylex.props(s.view, s.tileGrid)}>
            {panes.map(paneView)}
            <section data-pane="flow" {...stylex.props(s.pane)}>
              <div {...stylex.props(s.header)}>
                <span {...stylex.props(s.headerTitle)}>Data flow</span>
                <span {...stylex.props(s.headerAside)}>
                  Follows {activeTitle}
                </span>
              </div>
              <LineageViewport
                view={activeView}
                zoom={zoom}
                handlers={handlers(activePaneId)}
              />
            </section>
          </div>
        ) : (
          <div {...stylex.props(s.view, s.rowGrid)}>
            {panes.map(paneView)}
            {variant === "drawer" ? (
              <section data-lineage-drawer="" {...stylex.props(s.drawer)}>
                <div {...stylex.props(s.drawerBar)}>
                  <span {...stylex.props(s.drawerLabel)}>Lineage</span>
                  <Crumbs
                    crumbs={activeView.crumbs}
                    onCrumb={(crumb) => {
                      setDrawerOpen(true);
                      setFocusStepId(
                        crumb ===
                          activeView.crumbs[activeView.crumbs.length - 1]
                          ? null
                          : crumb.stepId,
                      );
                    }}
                  />
                  <button
                    type="button"
                    aria-expanded={drawerOpen}
                    aria-label={drawerOpen ? "Close lineage" : "Open lineage"}
                    onClick={() => setDrawerOpen((open) => !open)}
                    {...stylex.props(s.chevron)}
                  >
                    {drawerOpen ? (
                      <ChevronDown size={15} aria-hidden="true" />
                    ) : (
                      <ChevronUp size={15} aria-hidden="true" />
                    )}
                  </button>
                </div>
                {drawerOpen ? (
                  <div {...stylex.props(s.drawerBody)}>
                    <LineageViewport
                      view={activeView}
                      zoom={zoom}
                      handlers={handlers(activePaneId)}
                    />
                  </div>
                ) : null}
              </section>
            ) : null}
          </div>
        )}
      </div>
    </SandboxShell>
  );
}
