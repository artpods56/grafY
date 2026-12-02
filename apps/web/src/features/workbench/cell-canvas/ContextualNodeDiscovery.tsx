"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Search } from "lucide-react";

import { CellViewportLayer, useCellViewportApi } from "./CellCanvasContext";
import { previewPoints } from "./cell-canvas-interaction-reducer";
import { cellCornerRadius, type CellGlassLook } from "./cell-glass-stage";
import { DEFAULT_CELL_GLASS_LOOK } from "./cell-look";
import { pipePath, twinPaths } from "./pipe-path";
import { PipeBody, pipeDesign } from "./pipe-visuals";
import { Button } from "@/components/ui/button";
import type { NodeRegistry } from "@/lib/api";
import { FINE_POINTER_QUERY, useMediaQuery } from "@/hooks/use-media-query";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { artifactTypeColor } from "../config-ui/nodes.css";
import type { ArtifactTypeCatalog } from "../artifacts/artifact-type-label";
import { portArtifactType, type PortMeta } from "../authoring/types";
import { connectionRouteTitle } from "../authoring/graph-authoring";
import {
  catalogNodeKey,
  catalogNodePortSummary,
  catalogNodeProviderLabel,
  type ContextualCandidate,
  type ContextualRouteChoice,
} from "../authoring/node-catalog";
import type { ServiceEngineCandidateRow } from "../authoring/service-engine-prompt";
export type ContextualDiscoveryDirection = "downstream" | "upstream";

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
  clientAnchor: { x: number; y: number };
  /** World position of the wire drop or service socket. */
  flowPosition: { x: number; y: number };
  candidates: readonly ContextualCandidate[];
  /** Drag keeps the continue-from heading. A port prompt asks for the engine. */
  trigger?: "drag" | "port_prompt";
  /** Capability pills and credential readiness, keyed by catalog node key. */
  engineRows?: Readonly<Record<string, ServiceEngineCandidateRow>>;
}

export interface ContextualNodeDiscoveryProps {
  session: ContextualDiscoverySession | null;
  registry: NodeRegistry;
  canInsert: boolean;
  insertDisabledReason?: string;
  onClose: () => void;
  onPlaceOutputCard?: () => void;
  onConfirm: (
    candidate: ContextualCandidate,
    choice: ContextualRouteChoice,
  ) => void;
}

const DROP_MENU_WIDTH = 260;
const ENGINE_MENU_WIDTH = 240;
const SEARCH_THRESHOLD = 5;
const ANCHOR_INSET = 18;
const POPUP_MAX_HEIGHT = 480;
const PORT_MENU_GAP = 8;
const POPUP_MARGIN = 12;
const MOBILE_OVERLAY_TOP = "var(--grafy-mobile-overlay-top)";
const SAFE_AREA_TOP = "env(safe-area-inset-top, 0px)";
const SAFE_AREA_BOTTOM = "env(safe-area-inset-bottom, 0px)";
const SAFE_AREA_LEFT = "env(safe-area-inset-left, 0px)";
const SAFE_AREA_RIGHT = "env(safe-area-inset-right, 0px)";

interface ViewportGeometry {
  layoutWidth: number;
  visualTop: number;
  visualHeight: number;
  mobileOverlayTop: number;
}

function readViewportGeometry(): ViewportGeometry {
  if (typeof window === "undefined") {
    return {
      layoutWidth: DROP_MENU_WIDTH + POPUP_MARGIN * 2,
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

const s = stylex.create({
  popup: {
    position: "fixed",
    zIndex: {
      default: 40,
      "@media (max-width: 620px)": 85,
    },
    boxSizing: "border-box",
    maxWidth: {
      default: `calc(100vw - ${POPUP_MARGIN * 2}px)`,
      "@media (max-width: 620px)": `calc(100vw - ${POPUP_MARGIN * 2}px - ${SAFE_AREA_LEFT} - ${SAFE_AREA_RIGHT})`,
    },
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
  },
  header: {
    display: "grid",
    gap: "8px",
    padding: "9px 10px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorBorder,
  },
  heading: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: "8px",
  },
  title: {
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeSm,
    fontWeight: 740,
  },
  subtitle: {
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    flexShrink: 0,
  },
  searchWrap: { position: "relative" },
  searchIcon: {
    position: "absolute",
    top: {
      default: "10px",
      "@media (max-width: 620px)": "14px",
      "@media (pointer: coarse)": "14px",
    },
    left: "11px",
    color: tokens.colorSubtle,
    pointerEvents: "none",
  },
  search: {
    width: "100%",
    height: "36px",
    padding: "0 10px 0 32px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: tokens.colorBorder,
      ":focus": tokens.colorBorderStrong,
    },
    borderRadius: tokens.radiusSm,
    outline: "none",
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
  },
  list: {
    minHeight: 0,
    overflowY: "auto",
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    padding: "4px",
  },
  /**
   * An option spans the list with its two lines stacked. `Button` draws the box,
   * the highlight and the focus ring; this only lays out the row.
   */
  item: {
    width: "100%",
    height: "auto",
    minHeight: "32px",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    justifyContent: "stretch",
    justifyItems: "start",
    gap: "4px",
    paddingBlock: "5px",
    paddingInline: "6px",
    textAlign: "left",
    whiteSpace: "normal",
  },
  itemHeading: {
    display: "flex",
    width: "100%",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: "6px",
  },
  itemTitle: {
    width: "100%",
    minWidth: 0,
    overflow: "hidden",
    fontSize: tokens.fontSizeSm,
    fontWeight: 730,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  itemDescription: {
    display: "-webkit-box",
    overflow: "hidden",
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.4,
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
  },
  pills: {
    display: "flex",
    flexWrap: "wrap",
    gap: "4px",
  },
  pill: {
    borderRadius: "9999px",
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.4,
    padding: "1px 6px",
  },
  badge: {
    flexShrink: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorSubtle,
  },
  badgeNeedsKey: {
    color: tokens.colorWarning,
  },
  empty: {
    padding: "28px 16px",
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.45,
    textAlign: "center",
  },
  footer: {
    display: "flex",
    justifyContent: "space-between",
    gap: "8px",
    padding: {
      default: "3px 4px",
      "@media (max-width: 620px)":
        "3px 4px calc(3px + env(safe-area-inset-bottom, 0px))",
    },
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorBorder,
  },
  /**
   * The phone's 44px floor, and a finger's at any width: a phone on its side is
   * wider than 620px yet still a thumb on glass. Local rather than
   * `phoneTouch.on` plus a second rule, because both would set `min-height`.
   */
  touchTarget: {
    minHeight: {
      default: "32px",
      "@media (max-width: 620px)": "44px",
      "@media (pointer: coarse)": "44px",
    },
  },
  hint: {
    alignSelf: "center",
    color: tokens.colorSubtle,
    fontSize: "10px",
  },
  notch: {
    position: "fixed",
    width: "8px",
    height: "8px",
    transform: "translate(-50%, -50%) rotate(45deg)",
    borderRight: `1px solid ${tokens.colorBorder}`,
    borderTop: `1px solid ${tokens.colorBorder}`,
    backgroundColor: tokens.colorSurface,
    zIndex: {
      default: 41,
      "@media (max-width: 620px)": 86,
    },
    pointerEvents: "none",
  },
  canvasEdge: {
    position: "absolute",
    overflow: "visible",
    pointerEvents: "none",
  },
});

type PopupSourceRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

function clientRectFromWorld(
  rect: { x: number; y: number; width: number; height: number },
  worldToScreen: (point: { x: number; y: number }) => { x: number; y: number },
): PopupSourceRect {
  const topLeft = worldToScreen({ x: rect.x, y: rect.y });
  const bottomRight = worldToScreen({
    x: rect.x + rect.width,
    y: rect.y + rect.height,
  });
  return {
    left: topLeft.x,
    top: topLeft.y,
    right: bottomRight.x,
    bottom: bottomRight.y,
  };
}

function clampPopup(value: number, min: number, max: number): number {
  return Math.min(Math.max(min, value), Math.max(min, max));
}

/** Keep the menu beside the drop or socket, moving off the source card when space permits. */
export function discoveryPopupPosition({
  anchor,
  width,
  height,
  bounds,
  direction,
  source,
  portPrompt,
}: {
  anchor: { x: number; y: number };
  width: number;
  height: number;
  bounds: PopupSourceRect;
  direction: ContextualDiscoveryDirection;
  source: PopupSourceRect | null;
  portPrompt: boolean;
}): { left: number; top: number } {
  const maxLeft = bounds.right - width;
  const maxTop = bounds.bottom - height;
  const besideTop = clampPopup(anchor.y - ANCHOR_INSET, bounds.top, maxTop);
  const stackLeft = clampPopup(
    direction === "upstream" ? anchor.x - width : anchor.x,
    bounds.left,
    maxLeft,
  );
  const left = {
    left:
      portPrompt && source
        ? source.left - PORT_MENU_GAP - width
        : anchor.x - width,
    top: besideTop,
  };
  const right = {
    left: portPrompt && source ? source.right + PORT_MENU_GAP : anchor.x,
    top: besideTop,
  };
  const below = {
    left: stackLeft,
    top:
      portPrompt && source
        ? source.bottom + PORT_MENU_GAP
        : anchor.y + PORT_MENU_GAP,
  };
  const above = {
    left: stackLeft,
    top:
      (portPrompt && source ? source.top : anchor.y) - PORT_MENU_GAP - height,
  };
  const preferred = direction === "upstream" ? left : right;
  const opposite = direction === "upstream" ? right : left;
  const positions = [preferred, below, above, opposite];
  const clamped = positions.map(({ left, top }) => ({
    left: clampPopup(left, bounds.left, maxLeft),
    top: clampPopup(top, bounds.top, maxTop),
  }));
  const clearsSource = ({ left, top }: { left: number; top: number }) =>
    !source ||
    left >= source.right ||
    left + width <= source.left ||
    top >= source.bottom ||
    top + height <= source.top;
  return (
    positions.find(
      ({ left, top }) =>
        left >= bounds.left &&
        left <= maxLeft &&
        top >= bounds.top &&
        top <= maxTop &&
        clearsSource({ left, top }),
    ) ??
    clamped.find(clearsSource) ?? {
      left: clampPopup(preferred.left, bounds.left, maxLeft),
      top: besideTop,
    }
  );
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

export function CellContextualNodeDiscovery({
  session,
  registry,
  canInsert,
  insertDisabledReason = "You do not have permission to edit this graph.",
  onClose,
  onConfirm,
  onPlaceOutputCard,
  sourcePoint,
  sourceCardRect = null,
  look = DEFAULT_CELL_GLASS_LOOK,
}: ContextualNodeDiscoveryProps & {
  sourcePoint: { x: number; y: number } | null;
  look?: CellGlassLook;
  /** World bounds of the card the gesture started on. */
  sourceCardRect?: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
}) {
  const finePointer = useMediaQuery(FINE_POINTER_QUERY);
  const [query, setQuery] = React.useState("");
  const [pendingCandidate, setPendingCandidate] =
    React.useState<ContextualCandidate | null>(null);
  const [previewedKey, setPreviewedKey] = React.useState<string | null>(null);
  const [hoveredChoiceIndex, setHoveredChoiceIndex] = React.useState(0);
  const [viewport, setViewport] = React.useState(readViewportGeometry);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [measuredPopup, setMeasuredPopup] = React.useState<{
    key: string | null;
    height: number;
  } | null>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);
  const resultRefs = React.useRef(new Map<string, HTMLButtonElement>());
  const autoFocusSessionKeyRef = React.useRef<string | null>(null);
  const viewportApi = useCellViewportApi();
  const showSearch = (session?.candidates.length ?? 0) > SEARCH_THRESHOLD;

  const backToCandidates = React.useCallback(() => {
    const key = pendingCandidate ? catalogNodeKey(pendingCandidate.spec) : null;
    setPendingCandidate(null);
    setHoveredChoiceIndex(0);
    window.requestAnimationFrame(() => {
      const result = key ? resultRefs.current.get(key) : undefined;
      (result ?? searchRef.current)?.focus({ preventScroll: true });
    });
  }, [pendingCandidate]);

  const autoFocusSessionKey = session
    ? JSON.stringify([
        session.graphId,
        session.sourceNodeId,
        session.sourceEndpoint,
        session.direction,
        session.flowPosition.x,
        session.flowPosition.y,
      ])
    : null;

  React.useEffect(() => {
    if (!autoFocusSessionKey) {
      autoFocusSessionKeyRef.current = null;
      return;
    }
    if (autoFocusSessionKeyRef.current === autoFocusSessionKey) return;
    autoFocusSessionKeyRef.current = autoFocusSessionKey;
    if (!finePointer) return;
    const focusFrame = window.requestAnimationFrame(() => {
      const firstOption = rootRef.current?.querySelector<HTMLButtonElement>(
        '[role="option"]:not(:disabled)',
      );
      (searchRef.current ?? firstOption ?? rootRef.current)?.focus({
        preventScroll: true,
      });
    });
    return () => window.cancelAnimationFrame(focusFrame);
  }, [autoFocusSessionKey, finePointer]);

  React.useEffect(() => {
    if (!session) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const dialog =
        event.target instanceof Element
          ? event.target.closest('[role="dialog"], [role="alertdialog"]')
          : null;
      if (dialog && dialog !== rootRef.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (pendingCandidate) backToCandidates();
      else onClose();
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || rootRef.current?.contains(target))
        return;
      if (
        session.trigger === "port_prompt" &&
        target.closest('[data-pick-engine][aria-expanded="true"]')
      )
        return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, [backToCandidates, onClose, pendingCandidate, session]);

  React.useEffect(() => {
    const trigger = document.activeElement;
    if (
      !(trigger instanceof HTMLElement) ||
      !trigger.matches("[data-pick-engine]")
    )
      return;
    return () => {
      if (trigger.isConnected && document.activeElement === document.body) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, []);

  React.useLayoutEffect(() => {
    const height = rootRef.current?.getBoundingClientRect().height ?? 0;
    if (height <= 0) return;
    const rounded = Math.round(height);
    setMeasuredPopup((current) =>
      current?.key === autoFocusSessionKey && current.height === rounded
        ? current
        : { key: autoFocusSessionKey, height: rounded },
    );
  }, [
    autoFocusSessionKey,
    pendingCandidate,
    query,
    session,
    viewport.layoutWidth,
    viewport.visualHeight,
  ]);

  React.useLayoutEffect(() => {
    if (!session) return;
    const updateViewport = () => setViewport(readViewportGeometry());
    const visualViewport = window.visualViewport;
    updateViewport();
    window.addEventListener("resize", updateViewport);
    visualViewport?.addEventListener("resize", updateViewport);
    visualViewport?.addEventListener("scroll", updateViewport);
    return () => {
      window.removeEventListener("resize", updateViewport);
      visualViewport?.removeEventListener("resize", updateViewport);
      visualViewport?.removeEventListener("scroll", updateViewport);
    };
  }, [session]);

  if (!session) return null;

  const normalized = query.trim().toLowerCase();
  const candidates = session.candidates.filter((candidate) => {
    if (!normalized) return true;
    const engineRow = session.engineRows?.[catalogNodeKey(candidate.spec)];
    const haystack = [
      candidate.spec.title,
      candidate.spec.description,
      catalogNodeProviderLabel(candidate.spec, registry),
      catalogNodePortSummary(candidate.spec, registry),
      ...(engineRow?.pills ?? []),
      engineRow?.readiness ?? "",
      ...candidate.choices.flatMap((choice) => [
        // Match both what the choice reads as and the raw identity behind it.
        choiceLabel(
          session.direction,
          session.sourcePortTitle,
          choice,
          registry.artifact_types,
        ),
        choiceLabel(session.direction, session.sourcePortTitle, choice, null),
      ]),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalized);
  });

  const previewedCandidate =
    pendingCandidate ??
    candidates.find(
      (candidate) => catalogNodeKey(candidate.spec) === previewedKey,
    ) ??
    candidates[0] ??
    null;
  const previewedChoice =
    previewedCandidate?.choices[
      Math.min(
        hoveredChoiceIndex,
        Math.max(0, (previewedCandidate?.choices.length ?? 1) - 1),
      )
    ] ??
    previewedCandidate?.choices[0] ??
    null;
  const representativePort =
    previewedChoice?.candidatePort ??
    (session.direction === "upstream"
      ? (previewedCandidate?.spec.outputs[0] ??
        previewedCandidate?.spec.inputs[0])
      : (previewedCandidate?.spec.inputs[0] ??
        previewedCandidate?.spec.outputs[0]));
  const representativeArtifact = representativePort
    ? portArtifactType(representativePort)
    : null;
  const accent = representativeArtifact
    ? artifactTypeColor(representativeArtifact.id, tokens.colorAccent)
    : tokens.colorAccent;

  const portPrompt = session.trigger === "port_prompt";
  const viewportBottom = viewport.visualTop + viewport.visualHeight;
  const compactViewport = viewport.layoutWidth <= 620;
  const popupWidth = Math.min(
    portPrompt ? ENGINE_MENU_WIDTH : DROP_MENU_WIDTH,
    viewport.layoutWidth - POPUP_MARGIN * 2,
  );
  const popupTopOffset = compactViewport
    ? viewport.mobileOverlayTop
    : POPUP_MARGIN;
  const popupBottomMargin =
    !compactViewport && viewport.visualHeight <= 520 ? 72 : POPUP_MARGIN;
  const popupTopMargin = viewport.visualTop + popupTopOffset;
  const popupHeight = Math.max(
    0,
    Math.min(
      POPUP_MAX_HEIGHT,
      viewportBottom - popupTopMargin - popupBottomMargin,
    ),
  );
  const placementHeight =
    measuredPopup?.key === autoFocusSessionKey
      ? measuredPopup.height
      : popupHeight;
  const screenCard =
    sourceCardRect && viewportApi
      ? clientRectFromWorld(sourceCardRect, viewportApi.worldToScreen)
      : null;
  const anchor = viewportApi
    ? viewportApi.worldToScreen(
        portPrompt
          ? (sourcePoint ?? session.flowPosition)
          : session.flowPosition,
      )
    : session.clientAnchor;
  const position = discoveryPopupPosition({
    anchor,
    width: popupWidth,
    height: placementHeight,
    bounds: {
      left: POPUP_MARGIN,
      top: popupTopMargin,
      right: viewport.layoutWidth - POPUP_MARGIN,
      bottom: viewportBottom - popupBottomMargin,
    },
    direction: session.direction,
    source: screenCard,
    portPrompt,
  });
  const compactPopupTop = `max(${position.top}px, calc(${MOBILE_OVERLAY_TOP} + ${SAFE_AREA_TOP}))`;
  const compactPopupLeft = `clamp(calc(${POPUP_MARGIN}px + ${SAFE_AREA_LEFT}), ${position.left}px, max(calc(${POPUP_MARGIN}px + ${SAFE_AREA_LEFT}), calc(100vw - ${popupWidth + POPUP_MARGIN}px - ${SAFE_AREA_RIGHT})))`;
  const compactPopupMaxHeight = `min(${popupHeight}px, calc(100dvh - ${MOBILE_OVERLAY_TOP} - ${POPUP_MARGIN}px - ${SAFE_AREA_TOP} - ${SAFE_AREA_BOTTOM}))`;
  const browseTitle = portPrompt
    ? `Choose ${session.sourcePortTitle}`
    : `Continue from ${session.sourcePortTitle}`;
  const title = pendingCandidate
    ? `Connect ${pendingCandidate.spec.title}`
    : browseTitle;
  const itemName = portPrompt ? "engine" : "node";

  const selectCandidate = (candidate: ContextualCandidate) => {
    if (!canInsert) return;
    const [only, alternative] = candidate.choices;
    if (only && !alternative) {
      onConfirm(candidate, only);
      return;
    }
    setPendingCandidate(candidate);
    setHoveredChoiceIndex(0);
    window.requestAnimationFrame(() => {
      rootRef.current
        ?.querySelector<HTMLButtonElement>('[role="option"]')
        ?.focus({ preventScroll: true });
    });
  };

  const selectChoice = (choice: ContextualRouteChoice) => {
    if (!pendingCandidate || !canInsert) return;
    onConfirm(pendingCandidate, choice);
  };

  const focusCandidateAt = (index: number) => {
    const candidate = candidates[index];
    if (!candidate) return;
    const key = catalogNodeKey(candidate.spec);
    setPreviewedKey(key);
    resultRefs.current.get(key)?.focus();
  };

  const popupRight = position.left + popupWidth;
  const edgeOnRight =
    (viewportApi && sourcePoint
      ? viewportApi.worldToScreen(sourcePoint).x
      : anchor.x) >
    position.left + popupWidth / 2;
  const edgePoint = {
    x: edgeOnRight ? popupRight : position.left,
    y: clampPopup(
      anchor.y,
      position.top + 10,
      position.top + placementHeight - 10,
    ),
  };
  const previewPipePoints =
    !portPrompt && sourcePoint && previewedCandidate
      ? previewPoints(
          sourcePoint,
          session.direction === "upstream" ? "left" : "right",
          viewportApi?.screenToWorld(edgePoint.x, edgePoint.y) ??
            session.flowPosition,
          look.well === "punched",
        )
      : null;
  const previewSequence =
    representativePort?.shape === "many" &&
    previewedChoice?.collectionMode !== "map";
  const previewPipeDesign = pipeDesign(look.pipe, "opus");
  const previewPipeRadius = cellCornerRadius(look.corners);
  const showNotch =
    portPrompt &&
    !compactViewport &&
    popupRight < anchor.x &&
    anchor.y >= position.top + 10 &&
    anchor.y <= position.top + placementHeight - 10;

  return (
    <div
      data-cell-canvas-chrome="true"
      onPointerDown={(event) => event.stopPropagation()}
    >
      {previewPipePoints ? (
        <CellViewportLayer layer="under-cards">
          <svg
            aria-hidden="true"
            data-discovery-pipe="true"
            width={1}
            height={1}
            {...stylex.props(s.canvasEdge)}
            style={{ left: 0, top: 0 }}
          >
            <g opacity={0.82}>
              <PipeBody
                design={previewPipeDesign}
                {...(previewSequence
                  ? twinPaths(previewPipePoints, previewPipeRadius)
                  : { path: pipePath(previewPipePoints, previewPipeRadius) })}
                color={accent}
                sharp
              />
            </g>
          </svg>
        </CellViewportLayer>
      ) : null}

      {showNotch ? (
        <span
          aria-hidden="true"
          {...stylex.props(s.notch)}
          style={{ left: popupRight, top: anchor.y }}
        />
      ) : null}
      <div
        ref={rootRef}
        role="dialog"
        tabIndex={-1}
        aria-label={title}
        {...stylex.props(overlay.popup, s.popup)}
        style={{
          width: popupWidth,
          left: compactViewport ? compactPopupLeft : position.left,
          top: compactViewport ? compactPopupTop : position.top,
          maxHeight: compactViewport ? compactPopupMaxHeight : popupHeight,
        }}
      >
        <div {...stylex.props(s.header)}>
          <div {...stylex.props(s.heading)}>
            <div {...stylex.props(s.title)}>{title}</div>
            {pendingCandidate ? null : (
              <span {...stylex.props(s.subtitle)}>
                {candidates.length} {itemName}
                {candidates.length === 1 ? "" : "s"}
              </span>
            )}
          </div>
          {showSearch && !pendingCandidate ? (
            <div {...stylex.props(s.searchWrap)}>
              <Search size={13} {...stylex.props(s.searchIcon)} />
              <input
                ref={searchRef}
                aria-label={
                  portPrompt
                    ? "Search compatible engines"
                    : "Search compatible nodes"
                }
                value={query}
                placeholder={portPrompt ? "Search engines…" : "Search nodes…"}
                {...stylex.props(s.search, s.touchTarget)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    focusCandidateAt(
                      event.key === "ArrowDown" ? 0 : candidates.length - 1,
                    );
                  } else if (event.key === "Enter" && previewedCandidate) {
                    event.preventDefault();
                    selectCandidate(previewedCandidate);
                  }
                }}
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                  setPreviewedKey(null);
                }}
              />
            </div>
          ) : null}
        </div>

        {onPlaceOutputCard && !pendingCandidate && !portPrompt ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={!canInsert}
            xstyle={s.touchTarget}
            onClick={onPlaceOutputCard}
          >
            Place output card on canvas
          </Button>
        ) : null}
        <div {...stylex.props(s.list)} role="listbox">
          {pendingCandidate ? (
            pendingCandidate.choices.map((choice, index) => {
              const active = index === hoveredChoiceIndex;
              return (
                <Button
                  key={`${choice.candidatePort.name}-${index}-${connectionRouteTitle(choice.route, null)}`}
                  role="option"
                  aria-selected={active}
                  variant={active ? "soft" : "ghost"}
                  size="sm"
                  disabled={!canInsert}
                  xstyle={[s.item, s.touchTarget]}
                  onMouseEnter={() => setHoveredChoiceIndex(index)}
                  onFocus={() => setHoveredChoiceIndex(index)}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                      event.preventDefault();
                      const options =
                        rootRef.current?.querySelectorAll<HTMLButtonElement>(
                          '[role="option"]',
                        );
                      options?.[
                        index + (event.key === "ArrowDown" ? 1 : -1)
                      ]?.focus();
                    }
                  }}
                  onClick={() => selectChoice(choice)}
                >
                  <span {...stylex.props(s.itemTitle)}>
                    {choice.candidatePort.title ?? choice.candidatePort.name}
                  </span>
                  <span {...stylex.props(s.itemDescription)}>
                    {choiceLabel(
                      session.direction,
                      session.sourcePortTitle,
                      choice,
                      registry.artifact_types,
                    )}
                  </span>
                </Button>
              );
            })
          ) : candidates.length ? (
            candidates.map((candidate, index) => {
              const key = catalogNodeKey(candidate.spec);
              const engineRow = session.engineRows?.[key];
              const active =
                catalogNodeKey(previewedCandidate?.spec ?? candidate.spec) ===
                key;
              return (
                <Button
                  key={key}
                  role="option"
                  aria-selected={active}
                  variant={active ? "soft" : "ghost"}
                  size="sm"
                  disabled={!canInsert}
                  xstyle={[s.item, s.touchTarget]}
                  ref={(element) => {
                    if (element) resultRefs.current.set(key, element);
                    else resultRefs.current.delete(key);
                  }}
                  onMouseEnter={() => setPreviewedKey(key)}
                  onFocus={() => setPreviewedKey(key)}
                  onClick={() => selectCandidate(candidate)}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown") {
                      event.preventDefault();
                      focusCandidateAt(index + 1);
                    } else if (event.key === "ArrowUp") {
                      event.preventDefault();
                      focusCandidateAt(index - 1);
                    } else if (event.key === "Home") {
                      event.preventDefault();
                      focusCandidateAt(0);
                    } else if (event.key === "End") {
                      event.preventDefault();
                      focusCandidateAt(candidates.length - 1);
                    } else if (event.key === "Enter") {
                      event.preventDefault();
                      selectCandidate(candidate);
                    }
                  }}
                >
                  <span {...stylex.props(s.itemHeading)}>
                    <span {...stylex.props(s.itemTitle)}>
                      {candidate.spec.title}
                    </span>
                    {engineRow ? (
                      <span
                        data-engine-readiness={engineRow.readiness}
                        {...stylex.props(
                          s.badge,
                          engineRow.readiness === "Needs API key" &&
                            s.badgeNeedsKey,
                        )}
                      >
                        {engineRow.readiness}
                      </span>
                    ) : null}
                  </span>
                  {engineRow && engineRow.pills.length > 0 ? (
                    <span {...stylex.props(s.pills)}>
                      {engineRow.pills.map((pill) => (
                        <span
                          key={pill}
                          data-engine-pill={pill}
                          {...stylex.props(s.pill)}
                        >
                          {pill}
                        </span>
                      ))}
                    </span>
                  ) : null}
                  {(!portPrompt && candidate.spec.description) ||
                  candidate.choices.length > 1 ? (
                    <span {...stylex.props(s.itemDescription)}>
                      {portPrompt ? null : candidate.spec.description}
                      {candidate.choices.length > 1
                        ? `${!portPrompt && candidate.spec.description ? " · " : ""}${candidate.choices.length} ways to connect`
                        : ""}
                    </span>
                  ) : null}
                </Button>
              );
            })
          ) : (
            <div {...stylex.props(s.empty)}>
              {normalized
                ? `No compatible ${itemName}s match your search.`
                : `No compatible ${itemName}s available.`}
            </div>
          )}
        </div>

        <div {...stylex.props(s.footer)}>
          {pendingCandidate ? (
            <Button
              variant="ghost"
              size="sm"
              xstyle={s.touchTarget}
              onClick={backToCandidates}
            >
              Back
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              xstyle={s.touchTarget}
              onClick={onClose}
            >
              Cancel
            </Button>
          )}
          {canInsert ? null : (
            <span {...stylex.props(s.hint)}>{insertDisabledReason}</span>
          )}
        </div>
      </div>
    </div>
  );
}

export type {
  ContextualCandidate,
  ContextualRouteChoice,
} from "../authoring/node-catalog";
