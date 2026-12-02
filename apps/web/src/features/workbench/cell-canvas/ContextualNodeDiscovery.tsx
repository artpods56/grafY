"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { NodeRegistry, NodeSpec } from "@/lib/api";
import { FINE_POINTER_QUERY, useMediaQuery } from "@/hooks/use-media-query";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";
import type { ArtifactTypeCatalog } from "../artifacts/artifact-type-label";
import {
  createWorkflowNodeData,
  type PortMeta,
  type WorkflowNodeData,
} from "../authoring/types";
import { connectionRouteTitle } from "../authoring/graph-authoring";
import {
  buildSourceFilters,
  catalogNodeKey,
  groupCatalogNodes,
  filterAndSearchCatalogNodes,
  type ContextualCandidate,
  type ContextualRouteChoice,
} from "../authoring/node-catalog";
import { CellViewportLayer, useCellViewportApi } from "./CellCanvasContext";
import { portColor, previewPoints } from "./cell-canvas-interaction-reducer";
import { cellCornerRadius, type CellGlassLook } from "./cell-glass-stage";
import { DEFAULT_CELL_GLASS_LOOK } from "./cell-look";
import {
  CARD_HEADER_HEIGHT,
  CARD_PLATE_INSET_X,
  CELL_SIZE,
  cellToWorldOrigin,
  type CellRect,
  type CellPort,
  type WorldPoint,
} from "./cell-model";
import { DiscoverySkeleton } from "./DiscoverySkeleton";
import {
  skeletonFitsOnCanvas,
  skeletonSocket,
  type DiscoveryDirection as ContextualDiscoveryDirection,
} from "./discovery-slot";
import {
  initialDiscoverySelection,
  discoverySelection,
} from "./discovery-selection";
import { placeOperatorAtPort } from "./cell-operator-adapter";
import { CellOperatorCard } from "./cards/CellOperatorCard";
import { CellCollectionCard } from "./cards/CellArtifactCard";
import { pipePath, twinPaths } from "./pipe-path";
import { ConnectorFitting, PipeBody, pipeDesign } from "./pipe-visuals";
export type ContextualDiscoveryEndpoint =
  | { readonly kind: "artifact-card" }
  | {
      readonly kind: "port";
      readonly portName: string;
      readonly plugId?: string;
      readonly direction: "input" | "output";
      readonly meta: PortMeta;
    };

export interface ContextualDiscoverySession {
  graphId: string | null;
  /** The port or artifact card the drag started from, always on an existing canvas card. */
  sourceNodeId: string;
  sourceEndpoint: ContextualDiscoveryEndpoint;
  sourcePortTitle: string;
  direction: ContextualDiscoveryDirection;
  slot: CellRect;
  candidates: readonly ContextualCandidate[];
  trigger?: "drag" | "port_prompt";
}

export type DiscoveryPlacement = NonNullable<
  ReturnType<typeof placeOperatorAtPort>
>;
export interface ContextualNodeDiscoveryProps {
  session: ContextualDiscoverySession;
  registry: NodeRegistry;
  canInsert: boolean;
  insertDisabledReason?: string;
  sourcePoint: WorldPoint | null;
  sourcePort?: CellPort;
  look?: CellGlassLook;
  cards?: readonly CellRect[];
  makeNodeData?: (spec: NodeSpec) => WorkflowNodeData;
  onClose: () => void;
  onPlaceOutputCard?: () => void;
  onConfirm: (
    candidate: ContextualCandidate,
    choice: ContextualRouteChoice,
    placement: DiscoveryPlacement,
  ) => void;
}

const POPUP_MARGIN = 12;
const POPUP_MAX_HEIGHT = 320;
const MIN_POPUP_WIDTH = 196;
const SLOT_GAP = 10;
interface ViewportGeometry {
  layoutWidth: number;
  visualTop: number;
  visualHeight: number;
  mobileOverlayTop: number;
}

function readViewportGeometry(): ViewportGeometry {
  if (typeof window === "undefined") {
    return {
      layoutWidth: 300 + POPUP_MARGIN * 2,
      visualTop: 0,
      visualHeight: POPUP_MAX_HEIGHT + POPUP_MARGIN * 2,
      mobileOverlayTop: 0,
    };
  }
  const layoutWidth = window.innerWidth;
  const layoutHeight = window.innerHeight;
  const mobileOverlayTop = Number.parseFloat(
    window
      .getComputedStyle(document.documentElement)
      .getPropertyValue("--grafy-mobile-overlay-top"),
  );
  if (!Number.isFinite(mobileOverlayTop)) {
    throw new Error(
      "--grafy-mobile-overlay-top must resolve to a pixel length",
    );
  }
  return {
    layoutWidth,
    visualTop: window.visualViewport?.offsetTop ?? 0,
    visualHeight: window.visualViewport?.height ?? layoutHeight,
    mobileOverlayTop,
  };
}

function choiceLabel(
  direction: ContextualDiscoveryDirection,
  sourcePortTitle: string,
  choice: ContextualRouteChoice,
  artifactTypes: ArtifactTypeCatalog,
): string {
  const candidateTitle =
    choice.candidatePort.title ?? choice.candidatePort.name;
  const transport =
    choice.collectionMode === "map" ? "map each item" : "direct";
  const route = connectionRouteTitle(choice.route, artifactTypes);
  return [
    direction === "upstream"
      ? `${candidateTitle} → ${sourcePortTitle}`
      : `${sourcePortTitle} → ${candidateTitle}`,
    transport,
    route === "Whole output" ? null : route,
  ]
    .filter(Boolean)
    .join(" · ");
}

const s = stylex.create({
  popup: {
    position: "fixed",
    zIndex: { default: 40, "@media (max-width: 620px)": 85 },
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
  },
  searchWrap: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    padding: "5px 10px",
    color: tokens.colorSubtle,
    borderBottom: `1px solid ${tokens.colorBorder}`,
  },
  searchWrapHeader: {
    borderBottomWidth: 0,
    padding: "2px 10px",
    backgroundColor: tokens.colorAccent,
    color: tokens.colorOnAccent,
  },
  search: {
    width: "100%",
    minWidth: 0,
    backgroundColor: "transparent",
    color: tokens.colorText,
    borderWidth: 0,
    outline: "none",
    fontSize: tokens.fontSizeSm,
    height: { default: 28, "@media (pointer: coarse)": 44 },
  },
  searchHeader: {
    color: tokens.colorOnAccent,
    fontSize: "12px",
    fontWeight: 500,
    height: { default: 26, "@media (pointer: coarse)": 44 },
    "::placeholder": {
      color: "color-mix(in srgb, currentColor 58%, transparent)",
    },
  },
  searchHeaderSelected: {
    "::placeholder": {
      color: tokens.colorOnAccent,
      opacity: 1,
    },
  },
  list: {
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    scrollbarWidth: "thin",
    padding: "4px",
  },
  category: {
    padding: "6px 6px 2px",
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    fontWeight: 650,
  },
  row: {
    width: "100%",
    justifyContent: "space-between",
    height: "auto",
    minHeight: { default: 28, "@media (pointer: coarse)": 44 },
    padding: "2px 6px",
    textAlign: "left",
  },
  title: { overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" },
  empty: {
    padding: 10,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeSm,
  },
  footer: { padding: 4, borderTop: `1px solid ${tokens.colorBorder}` },
  edge: {
    position: "absolute",
    left: 0,
    top: 0,
    overflow: "visible",
    pointerEvents: "none",
  },
  inertCard: {
    position: "absolute",
    left: 0,
    top: 0,
    zIndex: 0,
    pointerEvents: "none",
  },
  hit: {
    zIndex: 1,
    position: "absolute",
    pointerEvents: "auto",
    padding: 0,
    borderWidth: 0,
    borderStyle: "none",
    backgroundColor: "transparent",
    cursor: "pointer",
  },
});

type ScreenRect = { left: number; top: number; right: number; bottom: number };

export function discoveryPopupPosition(
  slot: ScreenRect,
  bounds: ScreenRect,
  contentHeight: number,
  headerBottom: number = slot.top,
) {
  const width = Math.min(
    Math.max(MIN_POPUP_WIDTH, slot.right - slot.left),
    bounds.right - bounds.left,
  );
  const height = Math.min(POPUP_MAX_HEIGHT, contentHeight);
  // Dock the selector on the card's header line with its list rising above,
  // so the dotted footprint, pipe connector, and preview card below stay
  // completely unobstructed and never jump when a row is selected. Flip below
  // only when space above is tighter than space below.
  const above = headerBottom - bounds.top;
  const below = bounds.bottom - slot.bottom - SLOT_GAP;
  const placeAbove = height <= above || (height > below && above >= below);
  const placement: "above" | "below" = placeAbove ? "above" : "below";
  // If the card fills the screen, keep the controls reachable.
  const available = placeAbove ? above : below;
  const maxHeight = Math.min(
    POPUP_MAX_HEIGHT,
    Math.max(110, available),
    bounds.bottom - bounds.top,
  );
  const actualHeight = Math.min(height, maxHeight);
  const top = placeAbove ? headerBottom - actualHeight : slot.bottom + SLOT_GAP;
  return {
    width,
    maxHeight,
    left: Math.max(bounds.left, Math.min(slot.left, bounds.right - width)),
    top: Math.max(bounds.top, Math.min(top, bounds.bottom - actualHeight)),
    placement,
  };
}

export function CellContextualNodeDiscovery({
  session,
  registry,
  canInsert,
  insertDisabledReason,
  onClose,
  onConfirm,
  onPlaceOutputCard,
  sourcePoint,
  sourcePort,
  cards = [],
  makeNodeData = createWorkflowNodeData,
  look = DEFAULT_CELL_GLASS_LOOK,
}: ContextualNodeDiscoveryProps) {
  const [state, dispatch] = React.useReducer(
    discoverySelection,
    initialDiscoverySelection,
  );
  const finePointer = useMediaQuery(FINE_POINTER_QUERY);
  const viewportApi = useCellViewportApi();
  const [viewport, setViewport] = React.useState(readViewportGeometry);
  const [canvasBounds, setCanvasBounds] = React.useState<{
    left: number;
    right: number;
  } | null>(null);
  const [height, setHeight] = React.useState(POPUP_MAX_HEIGHT);
  const [fade, setFade] = React.useState({ top: false, bottom: false });
  const chrome = React.useRef<HTMLDivElement>(null);
  const root = React.useRef<HTMLDivElement>(null);
  const search = React.useRef<HTMLInputElement>(null);
  const list = React.useRef<HTMLDivElement>(null);
  const previewArea = React.useRef<HTMLDivElement>(null);
  const started = React.useRef(false);
  const groups = React.useMemo(
    () =>
      groupCatalogNodes(
        filterAndSearchCatalogNodes(
          session.candidates.map((c) => c.spec),
          [],
          state.query,
          registry,
        ),
        buildSourceFilters(registry),
      ),
    [session.candidates, state.query, registry],
  );
  const byKey = React.useMemo(
    () => new Map(session.candidates.map((c) => [catalogNodeKey(c.spec), c])),
    [session.candidates],
  );
  const keys = groups.flatMap((group) => group.nodes.map(catalogNodeKey));
  const selected = state.selectedKey ? byKey.get(state.selectedKey) : undefined;
  const routeIndex = state.phase === "routes" ? state.routeIndex : 0;
  const choice = selected?.choices[routeIndex];
  const punched = look.well === "punched";
  const { slot, direction } = session;
  const socket = skeletonSocket(slot, direction, punched);
  const prepare = React.useCallback(
    (selected: ContextualCandidate, choice: ContextualRouteChoice) => {
      const data = makeNodeData(selected.spec);
      const binding = choice.route.artifactTypeBinding;
      if (
        binding?.endpoint === (direction === "upstream" ? "source" : "target")
      ) {
        data.artifactTypeBindings = {
          ...data.artifactTypeBindings,
          [binding.variable]: binding.artifactType,
        };
      }
      const plugId = choice.usesInstancePlug
        ? data.inputPlugs.find((p) => p.portName === choice.candidatePort.name)
            ?.id
        : undefined;
      // Flat card ports sit half a cell outside their edge. The empty slot marks the edge itself.
      const gutter = punched
        ? 0
        : direction === "upstream"
          ? CELL_SIZE / 2
          : -CELL_SIZE / 2;
      return placeOperatorAtPort({
        data,
        registry,
        portName: choice.candidatePort.name,
        direction: choice.candidatePort.direction,
        plugId,
        drop: { x: socket.x + gutter, y: socket.y },
        punched,
      });
    },
    [makeNodeData, direction, socket.x, socket.y, registry, punched],
  );
  const preview = React.useMemo(
    () => (selected && choice ? prepare(selected, choice) : null),
    [selected, choice, prepare],
  );
  const rect = preview?.card ?? slot;
  const fits = skeletonFitsOnCanvas(rect, cards);
  const origin = cellToWorldOrigin(rect.col, rect.row);
  const size = {
    width: rect.widthCells * CELL_SIZE,
    height: rect.heightCells * CELL_SIZE,
  };
  const anchor = viewportApi?.worldToScreen(origin) ?? origin;
  const zoom = viewportApi?.viewport.zoom ?? 1;
  const compact = viewport.layoutWidth <= 620;
  const plateInset = CARD_PLATE_INSET_X * zoom;
  const boundsLeft =
    (compact ? 0 : Math.max(0, canvasBounds?.left ?? 0)) + POPUP_MARGIN;
  const boundsRight =
    (compact
      ? viewport.layoutWidth
      : Math.min(
          viewport.layoutWidth,
          canvasBounds?.right ?? viewport.layoutWidth,
        )) - POPUP_MARGIN;
  const position = discoveryPopupPosition(
    {
      left: anchor.x + plateInset,
      top: anchor.y,
      right: anchor.x + rect.widthCells * CELL_SIZE * zoom - plateInset,
      bottom: anchor.y + size.height * zoom,
    },
    {
      left: boundsLeft,
      right: boundsRight,
      top:
        viewport.visualTop +
        (compact ? viewport.mobileOverlayTop : POPUP_MARGIN),
      bottom:
        viewport.visualTop +
        viewport.visualHeight -
        (!compact && viewport.visualHeight <= 520 ? 72 : POPUP_MARGIN),
    },
    height,
    anchor.y + CARD_HEADER_HEIGHT * zoom,
  );
  const dockedHeader = position.placement === "above";
  const radius = cellCornerRadius(look.corners);
  const end = preview?.socket ?? socket;
  const points = sourcePoint
    ? previewPoints(
        sourcePoint,
        direction === "upstream" ? "left" : "right",
        end,
        punched,
      )
    : null;
  const pipeSequence =
    sourcePort?.shape === "many" && choice?.collectionMode !== "map";
  const pipeAccent = sourcePort ? portColor(sourcePort) : tokens.colorAccent;
  const pipeBodyDesign = pipeDesign(look.pipe, "opus");

  React.useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (finePointer) search.current?.focus({ preventScroll: true });
  }, [finePointer]);
  React.useEffect(() => {
    const trigger = document.activeElement;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const dialog =
        event.target instanceof Element &&
        event.target.closest('[role="dialog"], [role="alertdialog"]');
      if (dialog && dialog !== root.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        root.current?.contains(target) ||
        previewArea.current?.contains(target) ||
        target.closest('[data-pick-engine][aria-expanded="true"]')
      )
        return;
      onClose();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", key, true);
      if (
        trigger instanceof HTMLElement &&
        trigger.matches("[data-pick-engine]") &&
        trigger.isConnected &&
        document.activeElement === document.body
      )
        trigger.focus({ preventScroll: true });
    };
  }, [onClose]);

  React.useLayoutEffect(() => {
    const updateCanvasBounds = () => {
      const parent = chrome.current?.parentElement;
      if (!parent) return;
      const box = parent.getBoundingClientRect();
      if (box.width <= 0) return;
      setCanvasBounds((prev) =>
        prev && prev.left === box.left && prev.right === box.right
          ? prev
          : { left: box.left, right: box.right },
      );
    };
    const update = () => {
      setViewport(readViewportGeometry());
      updateCanvasBounds();
    };
    updateCanvasBounds();
    window.addEventListener("resize", update);
    const visual = window.visualViewport;
    visual?.addEventListener("resize", update);
    visual?.addEventListener("scroll", update);
    const parent = chrome.current?.parentElement;
    const observer =
      typeof ResizeObserver !== "undefined" && parent
        ? new ResizeObserver(updateCanvasBounds)
        : null;
    if (observer && parent) observer.observe(parent);
    return () => {
      window.removeEventListener("resize", update);
      visual?.removeEventListener("resize", update);
      visual?.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, []);
  const measure = React.useCallback(() => {
    if (!root.current || !list.current) return;
    const box = list.current;
    const naturalHeight =
      root.current.offsetHeight - box.clientHeight + box.scrollHeight;
    if (naturalHeight > 0) setHeight(naturalHeight);
    const top = box.scrollTop > 1,
      bottom = box.scrollTop + box.clientHeight < box.scrollHeight - 1;
    setFade((previous) =>
      previous.top === top && previous.bottom === bottom
        ? previous
        : { top, bottom },
    );
  }, []);
  React.useLayoutEffect(() => {
    measure();
    if (typeof ResizeObserver === "undefined" || !root.current || !list.current)
      return;
    const observer = new ResizeObserver(measure);
    observer.observe(root.current);
    observer.observe(list.current);
    for (const child of list.current.children) observer.observe(child);
    return () => observer.disconnect();
  }, [measure, groups, state.phase, viewport]);

  const commitRoute = (
    candidate: ContextualCandidate,
    route: ContextualRouteChoice,
  ) => {
    const placement =
      candidate === selected && route === choice
        ? preview
        : prepare(candidate, route);
    if (canInsert && placement && skeletonFitsOnCanvas(placement.card, cards))
      onConfirm(candidate, route, placement);
  };
  const confirm = (candidate = selected) => {
    if (!canInsert || !candidate) return;
    if (state.phase === "nodes" && candidate.choices.length > 1) {
      dispatch({ type: "routes", key: catalogNodeKey(candidate.spec) });
      search.current?.focus({ preventScroll: true });
    } else {
      const route = candidate.choices[routeIndex];
      if (route) commitRoute(candidate, route);
    }
  };
  const selectRow = (key: string) => {
    if (state.selectedKey === key) confirm();
    else dispatch({ type: "select", key });
  };
  const navigate = (event: React.KeyboardEvent) => {
    if (!canInsert) return;
    if (event.target instanceof Element && event.target.closest("footer"))
      return;
    if (event.key === "Enter") {
      event.preventDefault();
      const rowKey =
        event.target instanceof HTMLElement
          ? event.target.closest<HTMLElement>("[data-node-key]")?.dataset
              .nodeKey
          : undefined;
      if (rowKey) selectRow(rowKey);
      else if (selected) confirm();
      else if (keys[0]) dispatch({ type: "select", key: keys[0] });
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    if (
      event.target === search.current &&
      (event.key === "Home" || event.key === "End")
    )
      return;
    event.preventDefault();
    const routes = state.phase === "routes";
    const count = routes ? (selected?.choices.length ?? 0) : keys.length;
    if (!count) return;
    const current = routes ? routeIndex : keys.indexOf(state.selectedKey ?? "");
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End" || (event.key === "ArrowUp" && current < 0)
          ? count - 1
          : Math.max(
              0,
              Math.min(
                count - 1,
                current + (event.key === "ArrowDown" ? 1 : -1),
              ),
            );
    if (routes) dispatch({ type: "route", index: next });
    else dispatch({ type: "select", key: keys[next]! });
    list.current
      ?.querySelectorAll<HTMLButtonElement>('[role="option"]')
      [next]?.focus();
  };
  const style = { left: origin.x, top: origin.y, ...size };
  const mask =
    fade.top || fade.bottom
      ? `linear-gradient(to bottom, ${fade.top ? "transparent, black 12px" : "black"}, ${fade.bottom ? "black calc(100% - 12px), transparent" : "black"})`
      : undefined;

  const searchBar = (
    <label {...stylex.props(s.searchWrap, dockedHeader && s.searchWrapHeader)}>
      <Search size={dockedHeader ? 13 : 14} aria-hidden="true" />
      <input
        ref={search}
        aria-label="Search compatible nodes"
        placeholder={
          dockedHeader && selected ? selected.spec.title : "Search node…"
        }
        value={state.query}
        {...stylex.props(
          s.search,
          dockedHeader && s.searchHeader,
          dockedHeader && selected && s.searchHeaderSelected,
        )}
        onChange={(e) =>
          dispatch({ type: "search", query: e.currentTarget.value })
        }
      />
    </label>
  );

  const popupStyle: React.CSSProperties = {
    width: position.width,
    maxHeight: position.maxHeight,
    left: position.left,
    top: position.top,
    ...(compact && {
      top: `max(${position.top}px, calc(var(--grafy-mobile-overlay-top) + env(safe-area-inset-top, 0px)))`,
      maxHeight: `min(${position.maxHeight}px, calc(100dvh - var(--grafy-mobile-overlay-top) - 12px - env(safe-area-inset-bottom, 0px)))`,
      left: `clamp(calc(12px + env(safe-area-inset-left, 0px)), ${position.left}px, calc(100vw - ${position.width + 12}px - env(safe-area-inset-right, 0px)))`,
      maxWidth:
        "calc(100vw - 24px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px))",
    }),
  };

  return (
    <div
      ref={chrome}
      data-cell-canvas-chrome="true"
      onPointerDown={(e) => e.stopPropagation()}
    >
      {points && (
        <CellViewportLayer layer="under-cards">
          <svg
            aria-hidden="true"
            width={1}
            height={1}
            data-discovery-pipe="true"
            {...stylex.props(s.edge)}
          >
            <g>
              <PipeBody
                design={pipeBodyDesign}
                {...(pipeSequence
                  ? twinPaths(points, radius)
                  : { path: pipePath(points, radius) })}
                color={pipeAccent}
                sharp
              />
            </g>
          </svg>
        </CellViewportLayer>
      )}
      <CellViewportLayer layer="over-cards">
        <div ref={previewArea}>
          {preview ? (
            <>
              <div
                inert
                data-discovery-preview="true"
                {...stylex.props(s.inertCard)}
              >
                {preview.surface.kind === "collection" ? (
                  <CellCollectionCard
                    {...look}
                    selected
                    card={preview.card}
                    surface={preview.surface}
                  />
                ) : (
                  <CellOperatorCard
                    {...look}
                    selected
                    card={preview.card}
                    surface={preview.surface}
                  />
                )}
              </div>
              <button
                type="button"
                aria-label={`Connect ${selected?.spec.title}`}
                {...stylex.props(s.hit)}
                style={style}
                disabled={
                  !canInsert || (!fits && selected?.choices.length === 1)
                }
                onClick={() => confirm()}
              />
              {!fits && (
                <DiscoverySkeleton
                  rect={rect}
                  socket={end}
                  blocked
                  radius={radius}
                />
              )}
            </>
          ) : (
            <>
              <DiscoverySkeleton
                rect={slot}
                socket={socket}
                radius={radius}
                blocked={!fits}
              />
              <div aria-hidden="true" {...stylex.props(s.hit)} style={style} />
            </>
          )}
        </div>
        {points && !preview && (
          <svg
            aria-hidden="true"
            width={1}
            height={1}
            data-discovery-connector="true"
            {...stylex.props(s.edge)}
          >
            <ConnectorFitting
              centre={end}
              color={pipeAccent}
              sequence={pipeSequence}
              design="opus"
            />
          </svg>
        )}
      </CellViewportLayer>
      <div
        role="dialog"
        aria-label="Connect a node"
        data-discovery-placement={position.placement}
        ref={root}
        {...stylex.props(overlay.popup, s.popup)}
        style={popupStyle}
        onKeyDown={navigate}
      >
        {!dockedHeader && searchBar}
        <div
          role="listbox"
          aria-label={
            state.phase === "nodes"
              ? "Compatible nodes"
              : "Compatible connections"
          }
          ref={list}
          data-fade-top={fade.top}
          data-fade-bottom={fade.bottom}
          {...stylex.props(s.list)}
          style={{ maskImage: mask }}
          onScroll={measure}
        >
          {state.phase === "routes" && selected
            ? selected.choices.map((route, index) => (
                <Button
                  key={index}
                  role="option"
                  aria-selected={index === routeIndex}
                  size="sm"
                  variant={index === routeIndex ? "soft" : "ghost"}
                  xstyle={s.row}
                  disabled={!canInsert}
                  onClick={() => {
                    commitRoute(selected, route);
                  }}
                >
                  <span {...stylex.props(s.title)}>
                    {choiceLabel(
                      direction,
                      session.sourcePortTitle,
                      route,
                      registry.artifact_types,
                    )}
                  </span>
                  {index === routeIndex && <Check size={14} />}
                </Button>
              ))
            : groups.map((group) => (
                <div
                  role="group"
                  aria-label={group.title ?? undefined}
                  key={group.key}
                >
                  {group.title && (
                    <div {...stylex.props(s.category)}>{group.title}</div>
                  )}
                  {group.nodes.map((spec) => {
                    const key = catalogNodeKey(spec),
                      active = key === state.selectedKey;
                    return (
                      <Button
                        key={key}
                        role="option"
                        aria-selected={active}
                        size="sm"
                        variant={active ? "soft" : "ghost"}
                        disabled={!canInsert}
                        xstyle={s.row}
                        data-node-key={key}
                        onClick={(e) => {
                          if (e.detail <= 1) selectRow(key);
                        }}
                        onDoubleClick={() => confirm(byKey.get(key))}
                      >
                        <span {...stylex.props(s.title)}>{spec.title}</span>
                        {active && <Check size={14} aria-hidden="true" />}
                      </Button>
                    );
                  })}
                </div>
              ))}
          {!groups.length && (
            <div {...stylex.props(s.empty)}>
              {state.query
                ? "No compatible nodes match your search."
                : "No compatible nodes available."}
            </div>
          )}
        </div>
        {(state.phase === "routes" || onPlaceOutputCard || !canInsert) && (
          <footer {...stylex.props(s.footer)}>
            {state.phase === "routes" ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  dispatch({ type: "back" });
                  search.current?.focus();
                }}
              >
                Back
              </Button>
            ) : (
              onPlaceOutputCard && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!canInsert || !skeletonFitsOnCanvas(slot, cards)}
                  onClick={onPlaceOutputCard}
                >
                  Place output card on canvas
                </Button>
              )
            )}
            {!canInsert && (
              <span {...stylex.props(s.empty)}>
                {insertDisabledReason ??
                  "You do not have permission to edit this graph."}
              </span>
            )}
          </footer>
        )}
        {dockedHeader && searchBar}
      </div>
    </div>
  );
}
