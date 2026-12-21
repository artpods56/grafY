"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { NodeRegistry, NodeSpec } from "@/lib/api";
import { isComposingKeyEvent } from "@/lib/keyboard";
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
  visibleCatalogTasks,
  catalogNodeKey,
  groupCatalogNodes,
  filterAndSearchCatalogNodes,
  rankContextualMatches,
  type ContextualCandidate,
  type ContextualRouteChoice,
} from "../authoring/node-catalog";
import { CellViewportLayer, useCellViewportApi } from "./CellCanvasContext";
import { portColor, previewPoints } from "./cell-canvas-interaction-reducer";
import { cellCornerRadius, type CellGlassLook } from "./cell-glass-stage";
import { DEFAULT_CELL_GLASS_LOOK } from "./cell-look";
import {
  CARD_HEADER_HEIGHT,
  CARD_HEADER_TOP,
  CARD_PLATE_INSET_X,
  CELL_SIZE,
  cellToWorldOrigin,
  type CellRect,
  type CellPort,
  type WorldPoint,
} from "./cell-model";
import { DiscoverySkeleton } from "./DiscoverySkeleton";
import {
  nearestFreeRect,
  skeletonSocket,
  type DiscoveryDirection as ContextualDiscoveryDirection,
} from "./discovery-slot";
import {
  initialDiscoverySelection,
  discoverySelection,
} from "./discovery-selection";
import { placeOperatorAtPort } from "./cell-operator-adapter";
import {
  filterDiscoveryValues,
  type DiscoveryValueOption,
  type DiscoveryValues,
} from "./discovery-values";
import {
  createCardSettle,
  retargetCardSettle,
  shouldAnimateMotion,
  stepCardSettle,
} from "./cell-transitions";
import { CellOperatorCard } from "./cards/CellOperatorCard";
import { CellCollectionCard } from "./cards/CellArtifactCard";
import { pipePath, twinPaths } from "./pipe-path";
import { ConnectorFitting, PipeBody, pipeDesign } from "./pipe-visuals";
export type ContextualDiscoveryEndpoint =
  | { readonly kind: "artifact-card" }
  /** The placed node itself, offered for a swap from its title tab. */
  | { readonly kind: "node" }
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
  /**
   * Where the wire's drop card was drawn at the release: it glides from there
   * into `slot`, as a dropped card glides into its landing.
   */
  enterFrom?: WorldPoint;
  candidates: readonly ContextualCandidate[];
  /**
   * What a wire dropped from an input port can take besides a node: a new
   * scalar value of the port's type, and the Library artifacts it accepts.
   */
  values?: DiscoveryValues;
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
  /** Swapping a placed node: the pick takes its place. */
  onSwap?: (candidate: ContextualCandidate) => void;
  /** Places a new value or a Library artifact and wires it into the port. */
  onPickValue?: (option: DiscoveryValueOption) => void;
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
/** Air between the list and the search stripe it rises from. */
const STRIPE_GAP = 4;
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

/** How long the search takes to turn into the placed node's title tab. */
const STRIPE_MORPH_MS = 180;
/** The stripe's inline padding, the title tab's own. */
const STRIPE_PADDING_X = 10;
/** The search icon and the gap after it. */
const STRIPE_ICON_WIDTH = 16;

const fadeIn = stylex.keyframes({
  from: { opacity: 0 },
  to: { opacity: 1 },
});

const s = stylex.create({
  popup: {
    position: "fixed",
    zIndex: { default: 40, "@media (max-width: 620px)": 85 },
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
  },
  popupPlacing: {
    opacity: 0,
    pointerEvents: "none",
    transitionProperty: "opacity",
    transitionDuration: "120ms",
  },
  // The card's title tab, made editable. It hugs what is typed and keeps the
  // selected title's ink and type, so on a pick it closes in on the node's
  // name and the placed card's own tab takes over in the same spot.
  stripe: {
    zIndex: 2,
    position: "absolute",
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    overflow: "hidden",
    paddingInline: STRIPE_PADDING_X,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorAccent,
    color: tokens.colorChrome,
    pointerEvents: "auto",
    cursor: "text",
    transitionProperty: "width, left, top",
    transitionDuration: {
      default: `${STRIPE_MORPH_MS}ms`,
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    transitionTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
  },
  stripePlacing: { pointerEvents: "none" },
  stripeIcon: {
    flexShrink: 0,
    display: "inline-flex",
    width: STRIPE_ICON_WIDTH,
    overflow: "hidden",
    transitionProperty: "width, opacity",
    transitionDuration: {
      default: `${STRIPE_MORPH_MS}ms`,
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  stripeIconGone: { width: 0, opacity: 0 },
  // Measures the stripe's text in the input's type.
  sizer: {
    position: "absolute",
    top: 0,
    left: 0,
    visibility: "hidden",
    whiteSpace: "pre",
    fontSize: "12px",
    fontWeight: 500,
    pointerEvents: "none",
  },
  search: {
    flex: 1,
    minWidth: 0,
    height: "100%",
    padding: 0,
    backgroundColor: "transparent",
    color: "inherit",
    borderWidth: 0,
    outline: "none",
    fontFamily: "inherit",
    letterSpacing: "inherit",
    fontSize: "12px",
    fontWeight: 500,
    "::placeholder": {
      color: "color-mix(in srgb, currentColor 58%, transparent)",
    },
  },
  searchSelected: {
    "::placeholder": { color: "inherit", opacity: 1 },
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
  /** A Library row's type, quiet at the row's end. */
  meta: {
    flexShrink: 0,
    marginInlineStart: 8,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
  },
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
    animationName: fadeIn,
    animationDuration: {
      default: "140ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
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

/**
 * Where the list goes: rising from the search stripe in the card's header,
 * so the card, its pipe and its connector stay in view. It flips below the
 * card only when the space above is tighter than the space below.
 */
export function discoveryPopupPosition(
  slot: ScreenRect,
  bounds: ScreenRect,
  contentHeight: number,
  stripeTop: number = slot.top,
) {
  const width = Math.min(
    Math.max(MIN_POPUP_WIDTH, slot.right - slot.left),
    bounds.right - bounds.left,
  );
  const height = Math.min(POPUP_MAX_HEIGHT, contentHeight);
  const above = stripeTop - STRIPE_GAP - bounds.top;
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
  const top = placeAbove
    ? stripeTop - STRIPE_GAP - actualHeight
    : slot.bottom + SLOT_GAP;
  return {
    width,
    maxHeight,
    left: Math.max(bounds.left, Math.min(slot.left, bounds.right - width)),
    top: Math.max(bounds.top, Math.min(top, bounds.bottom - actualHeight)),
    placement,
  };
}

const NO_CARDS: readonly CellRect[] = [];

/**
 * A point gliding from `from` to `to` on the drag's settle spring, frame by
 * frame; `to` at once without `from` or under reduced motion.
 */
function useSettleFrom(from: WorldPoint | undefined, to: WorldPoint) {
  const animate = from !== undefined && shouldAnimateMotion();
  const [current, setCurrent] = React.useState(animate ? from : to);
  const { x: toX, y: toY } = to;
  React.useEffect(() => {
    if (!from || !shouldAnimateMotion()) return;
    let settle = retargetCardSettle(
      createCardSettle(from),
      { x: toX, y: toY },
      performance.now(),
    );
    let frame = requestAnimationFrame(function step(now) {
      settle = stepCardSettle(settle, now);
      setCurrent(settle.current);
      if (settle.active) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [from, toX, toY]);
  return animate ? current : to;
}

export function CellContextualNodeDiscovery({
  session,
  registry,
  canInsert,
  insertDisabledReason,
  onClose,
  onConfirm,
  onPlaceOutputCard,
  onSwap,
  onPickValue,
  sourcePoint,
  sourcePort,
  cards = NO_CARDS,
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
  const listId = React.useId();
  const chrome = React.useRef<HTMLDivElement>(null);
  const root = React.useRef<HTMLDivElement>(null);
  const search = React.useRef<HTMLInputElement>(null);
  const sizer = React.useRef<HTMLSpanElement>(null);
  const [textWidth, setTextWidth] = React.useState(0);
  const confirmRef = React.useRef(onConfirm);
  const swapRef = React.useRef(onSwap);
  // Swapping, the card under the search is the placed node: no ghost, no pipe.
  const swapping = session.sourceEndpoint.kind === "node";
  const searchPlaceholder = swapping ? session.sourcePortTitle : "Search node…";
  const list = React.useRef<HTMLDivElement>(null);
  const previewArea = React.useRef<HTMLDivElement>(null);
  const started = React.useRef(false);
  const byKey = React.useMemo(
    () => new Map(session.candidates.map((c) => [catalogNodeKey(c.spec), c])),
    [session.candidates],
  );
  const groups = React.useMemo(
    () =>
      groupCatalogNodes(
        rankContextualMatches(
          filterAndSearchCatalogNodes(
            session.candidates.map((c) => c.spec),
            [],
            state.query,
            registry,
          ),
          byKey,
          state.query,
        ),
        visibleCatalogTasks(registry),
      ),
    [session.candidates, byKey, state.query, registry],
  );
  // A new value and the Library come first: on a scalar port they are what a
  // person most often wants, ahead of a node that would compute one.
  const valueOptions = React.useMemo(
    () =>
      session.values && onPickValue
        ? filterDiscoveryValues(session.values, state.query)
        : [],
    [session.values, onPickValue, state.query],
  );
  const valueByKey = new Map(
    valueOptions.map((option) => [option.key, option]),
  );
  const valueSections = [
    {
      key: "values-new",
      title: "Value",
      options: valueOptions.filter((option) => option.kind === "new"),
    },
    {
      key: "values-starters",
      title: "Start from",
      options: valueOptions.filter((option) => option.kind === "starter"),
    },
    {
      key: "values-library",
      title: "Library",
      options: valueOptions.filter((option) => option.kind === "library"),
    },
  ].filter((section) => section.options.length > 0);
  const keys = [
    ...valueOptions.map((option) => option.key),
    ...groups.flatMap((group) => group.nodes.map(catalogNodeKey)),
  ];
  const routes = state.phase === "routes";
  // Browsing, the arrow keys rest on a row and Enter places it; with none
  // chosen yet that is the top match.
  const activeKey =
    state.phase === "nodes" &&
    state.activeKey !== null &&
    keys.includes(state.activeKey)
      ? state.activeKey
      : (keys[0] ?? null);
  const placing = state.phase === "placing";
  // The real card shows only once a node is picked: while its connection is
  // chosen, while it is placed, or when it has no room at the drop.
  const selectedKey = state.phase === "nodes" ? null : state.selectedKey;
  const selected = selectedKey ? byKey.get(selectedKey) : undefined;
  const routeIndex = state.phase === "nodes" ? 0 : state.routeIndex;
  const choice = selected?.choices[routeIndex];
  const punched = look.well === "punched";
  const { slot, direction } = session;
  const socket = skeletonSocket(slot, direction, punched);
  // Released over a card, the drop card glides into its free slot; the pipe's
  // end and the search ride along until it lands.
  const slotOrigin = cellToWorldOrigin(slot.col, slot.row);
  const ghostOrigin = useSettleFrom(session.enterFrom, slotOrigin);
  const glide = {
    x: ghostOrigin.x - slotOrigin.x,
    y: ghostOrigin.y - slotOrigin.y,
  };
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
      const placement = placeOperatorAtPort({
        data,
        registry,
        portName: choice.candidatePort.name,
        direction: choice.candidatePort.direction,
        plugId,
        drop: { x: socket.x + gutter, y: socket.y },
        punched,
      });
      if (!placement) return null;
      // A card bigger than the free space at the drop moves to the nearest
      // free cell, as a dropped card does; its pipe follows.
      const free = nearestFreeRect(placement.card, cards);
      const dx = (free.col - placement.card.col) * CELL_SIZE;
      const dy = (free.row - placement.card.row) * CELL_SIZE;
      if (dx === 0 && dy === 0) return placement;
      return {
        ...placement,
        card: { ...placement.card, col: free.col, row: free.row },
        socket: { x: placement.socket.x + dx, y: placement.socket.y + dy },
        position: {
          x: placement.position.x + dx,
          y: placement.position.y + dy,
        },
      };
    },
    [makeNodeData, direction, socket.x, socket.y, registry, punched, cards],
  );
  const preview = React.useMemo(
    () => (selected && choice ? prepare(selected, choice) : null),
    [selected, choice, prepare],
  );
  const rect = preview?.card ?? slot;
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
      right: anchor.x + size.width * zoom - plateInset,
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
    anchor.y + CARD_HEADER_TOP * zoom,
  );
  const radius = cellCornerRadius(look.corners);
  const end = preview?.socket ?? {
    x: socket.x + glide.x,
    y: socket.y + glide.y,
  };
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
  const nodeOptionId = (key: string) => `${listId}-node-${key}`;
  const routeOptionId = (index: number) => `${listId}-route-${index}`;
  const activeOptionId = routes
    ? routeOptionId(routeIndex)
    : activeKey
      ? nodeOptionId(activeKey)
      : undefined;

  const stripeText = placing
    ? (selected?.spec.title ?? "")
    : state.query || (selected ? selected.spec.title : searchPlaceholder);
  const stripeWidth = Math.min(
    size.width - CARD_PLATE_INSET_X * 2,
    STRIPE_PADDING_X * 2 +
      (placing ? 0 : STRIPE_ICON_WIDTH + 2) +
      Math.ceil(textWidth),
  );

  React.useEffect(() => {
    confirmRef.current = onConfirm;
    swapRef.current = onSwap;
  }, [onConfirm, onSwap]);
  // The stripe hugs its text: measure it in the input's type, again once the
  // canvas font has loaded.
  React.useLayoutEffect(() => {
    const element = sizer.current;
    if (!element) return;
    const measure = () => setTextWidth(element.offsetWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [stripeText]);
  // The search closes in on the node's title, then the node is inserted and
  // its own title tab takes the stripe's place.
  React.useEffect(() => {
    if (!placing || !selected) return;
    if (swapping) {
      const timer = window.setTimeout(
        () => swapRef.current?.(selected),
        STRIPE_MORPH_MS,
      );
      return () => window.clearTimeout(timer);
    }
    if (!choice || !preview) return;
    const timer = window.setTimeout(
      () => confirmRef.current(selected, choice, preview),
      STRIPE_MORPH_MS,
    );
    return () => window.clearTimeout(timer);
  }, [placing, swapping, selected, choice, preview]);

  React.useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (finePointer) search.current?.focus({ preventScroll: true });
  }, [finePointer]);
  React.useEffect(() => {
    const trigger = document.activeElement;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isComposingKeyEvent(event)) return;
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
  }, [measure, groups, valueOptions, state.phase, viewport]);

  // Placing is one step: the pick is inserted at once, in the nearest space
  // its card fits.
  const place = (
    candidate: ContextualCandidate,
    route: ContextualRouteChoice,
  ) => {
    const placement =
      candidate === selected && route === choice
        ? preview
        : prepare(candidate, route);
    if (!canInsert || !placement) return;
    if (!shouldAnimateMotion()) onConfirm(candidate, route, placement);
    else
      dispatch({
        type: "placing",
        key: catalogNodeKey(candidate.spec),
        routeIndex: candidate.choices.indexOf(route),
      });
  };
  const pickValue = (option: DiscoveryValueOption) => {
    if (canInsert && !placing) onPickValue?.(option);
  };
  const pick = (key: string) => {
    const value = valueByKey.get(key);
    if (value) {
      pickValue(value);
      return;
    }
    const candidate = byKey.get(key);
    if (!canInsert || placing || !candidate) return;
    if (swapping) {
      if (!shouldAnimateMotion()) onSwap?.(candidate);
      else dispatch({ type: "placing", key, routeIndex: 0 });
      return;
    }
    if (candidate.choices.length > 1) {
      dispatch({ type: "routes", key });
      search.current?.focus({ preventScroll: true });
      return;
    }
    const route = candidate.choices[0];
    if (route) place(candidate, route);
  };
  const pickRoute = (index: number) => {
    const route = selected?.choices[index];
    if (!placing && selected && route) place(selected, route);
  };
  const navigate = (event: React.KeyboardEvent) => {
    if (isComposingKeyEvent(event.nativeEvent)) {
      event.stopPropagation();
      return;
    }
    if (!canInsert || placing) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest("footer")) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (routes) {
        const row = target?.closest<HTMLElement>("[data-route-index]");
        pickRoute(row ? Number(row.dataset.routeIndex) : routeIndex);
        return;
      }
      const key =
        target?.closest<HTMLElement>("[data-node-key]")?.dataset.nodeKey ??
        activeKey;
      if (key) pick(key);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const typing = target === search.current;
    if (typing && (event.key === "Home" || event.key === "End")) return;
    event.preventDefault();
    const count = routes ? (selected?.choices.length ?? 0) : keys.length;
    if (!count) return;
    const current = routes ? routeIndex : keys.indexOf(activeKey ?? "");
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? count - 1
          : Math.max(
              0,
              Math.min(
                count - 1,
                current + (event.key === "ArrowDown" ? 1 : -1),
              ),
            );
    if (routes) dispatch({ type: "route", index: next });
    else dispatch({ type: "highlight", key: keys[next]! });
    // Typing keeps the caret in the stripe; a row that has focus hands it on.
    const option =
      list.current?.querySelectorAll<HTMLElement>('[role="option"]')[next];
    if (typing) option?.scrollIntoView?.({ block: "nearest" });
    else option?.focus();
  };
  const style = { left: origin.x, top: origin.y, ...size };
  const mask =
    fade.top || fade.bottom
      ? `linear-gradient(to bottom, ${fade.top ? "transparent, black 12px" : "black"}, ${fade.bottom ? "black calc(100% - 12px), transparent" : "black"})`
      : undefined;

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
      onKeyDown={navigate}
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
          {swapping ? null : preview ? (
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
                disabled={!canInsert || placing}
                onClick={() => pickRoute(routeIndex)}
              />
            </>
          ) : (
            <>
              <DiscoverySkeleton
                rect={slot}
                offset={glide}
                direction={direction}
                look={look}
                port={{
                  color: pipeAccent,
                  sequence: pipeSequence,
                  connected: points !== null,
                }}
              />
              <div aria-hidden="true" {...stylex.props(s.hit)} style={style} />
            </>
          )}
          <label
            data-discovery-stripe={placing ? "placing" : "search"}
            {...stylex.props(s.stripe, placing && s.stripePlacing)}
            style={{
              left: origin.x + CARD_PLATE_INSET_X,
              top: origin.y + CARD_HEADER_TOP,
              transform: preview
                ? undefined
                : `translate(${glide.x}px, ${glide.y}px)`,
              width: stripeWidth,
              height: CARD_HEADER_HEIGHT,
            }}
          >
            <span
              aria-hidden="true"
              {...stylex.props(s.stripeIcon, placing && s.stripeIconGone)}
            >
              <Search size={11} />
            </span>
            <span ref={sizer} aria-hidden="true" {...stylex.props(s.sizer)}>
              {stripeText}
            </span>
            <input
              ref={search}
              role="combobox"
              aria-label="Search compatible nodes"
              aria-autocomplete="list"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={activeOptionId}
              placeholder={selected ? selected.spec.title : searchPlaceholder}
              value={placing ? "" : state.query}
              {...stylex.props(s.search, selected && s.searchSelected)}
              onChange={(e) =>
                dispatch({ type: "search", query: e.currentTarget.value })
              }
            />
          </label>
        </div>
        {/* A punched ghost takes the wire in its own well. */}
        {points && !preview && !punched && (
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
        data-cell-nowheel="true"
        data-discovery-placement={position.placement}
        ref={root}
        {...stylex.props(overlay.popup, s.popup, placing && s.popupPlacing)}
        style={popupStyle}
      >
        <div
          id={listId}
          role="listbox"
          aria-label={routes ? "Compatible connections" : "Compatible nodes"}
          ref={list}
          data-fade-top={fade.top}
          data-fade-bottom={fade.bottom}
          {...stylex.props(s.list)}
          style={{ maskImage: mask }}
          onScroll={measure}
        >
          {routes && selected
            ? selected.choices.map((route, index) => (
                <Button
                  key={index}
                  id={routeOptionId(index)}
                  role="option"
                  aria-selected={index === routeIndex}
                  size="sm"
                  variant={index === routeIndex ? "soft" : "ghost"}
                  xstyle={s.row}
                  data-route-index={index}
                  disabled={!canInsert}
                  onClick={() => pickRoute(index)}
                >
                  <span {...stylex.props(s.title)}>
                    {choiceLabel(
                      direction,
                      session.sourcePortTitle,
                      route,
                      registry.artifact_types,
                    )}
                  </span>
                </Button>
              ))
            : null}
          {!(routes && selected)
            ? valueSections.map((section) => (
                <div
                  role="group"
                  aria-label={section.title}
                  key={section.key}
                  data-discovery-section={section.key}
                >
                  <div {...stylex.props(s.category)}>{section.title}</div>
                  {section.options.map((option) => {
                    const active = option.key === activeKey;
                    return (
                      <Button
                        key={option.key}
                        id={nodeOptionId(option.key)}
                        role="option"
                        aria-selected={active}
                        size="sm"
                        variant={active ? "soft" : "ghost"}
                        disabled={!canInsert}
                        xstyle={s.row}
                        data-node-key={option.key}
                        data-discovery-value={option.kind}
                        title={
                          option.kind === "library"
                            ? `${option.label} (${option.typeLabel})`
                            : option.title
                        }
                        onClick={() => pickValue(option)}
                      >
                        <span {...stylex.props(s.title)}>{option.label}</span>
                        {option.kind === "library" ? (
                          <span {...stylex.props(s.meta)}>
                            {option.typeLabel}
                          </span>
                        ) : null}
                      </Button>
                    );
                  })}
                </div>
              ))
            : null}
          {!(routes && selected)
            ? groups.map((group) => (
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
                      active = key === activeKey;
                    return (
                      <Button
                        key={key}
                        id={nodeOptionId(key)}
                        role="option"
                        aria-selected={active}
                        size="sm"
                        variant={active ? "soft" : "ghost"}
                        disabled={!canInsert}
                        xstyle={s.row}
                        data-node-key={key}
                        onClick={() => pick(key)}
                      >
                        <span {...stylex.props(s.title)}>{spec.title}</span>
                      </Button>
                    );
                  })}
                </div>
              ))
            : null}
          {!groups.length && !valueOptions.length && (
            <div {...stylex.props(s.empty)}>
              {state.query
                ? "No compatible nodes match your search."
                : "No compatible nodes available."}
            </div>
          )}
        </div>
        {(routes || onPlaceOutputCard || !canInsert) && (
          <footer {...stylex.props(s.footer)}>
            {routes ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  dispatch({ type: "back" });
                  search.current?.focus({ preventScroll: true });
                }}
              >
                Back
              </Button>
            ) : (
              onPlaceOutputCard && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!canInsert}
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
      </div>
    </div>
  );
}
