"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Search } from "lucide-react";

import { CellViewportLayer, useCellViewportApi } from "./CellCanvasContext";
import { previewPoints } from "./cell-canvas-interaction-reducer";
import { cellCornerRadius } from "./cell-glass-stage";
import { DEFAULT_CELL_GLASS_LOOK } from "./cell-look";
import { pipePath, twinPaths } from "./pipe-path";
import { PipeBody, pipeDesign } from "./pipe-visuals";
import { PunchedPortSocket } from "./punched-port";
import { Button } from "@/components/ui/button";
import type { NodeRegistry, Port } from "@/lib/api";
import { FINE_POINTER_QUERY, useMediaQuery } from "@/hooks/use-media-query";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { DEFAULT_NODE_PLACEMENT_HEIGHT } from "../authoring/node-layout";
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
import {
  CATALOG_PREVIEW_WIDTH,
  CatalogNodePreview,
  catalogPreviewInputHandleOffset,
  catalogPreviewOutputHandleOffset,
  portKey,
} from "../config-ui/CatalogNodePreview";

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
  /**
   * Left edge and vertical center of the ghost card. A port prompt computes
   * this to the left of the consumer so the ghost never covers it.
   */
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

const POPUP_WIDTH = 340;
const POPUP_MAX_HEIGHT = 480;
const POPUP_GAP = 16;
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
      layoutWidth: POPUP_WIDTH + POPUP_MARGIN * 2,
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
    width: {
      default: `min(${POPUP_WIDTH}px, calc(100vw - ${POPUP_MARGIN * 2}px))`,
      "@media (max-width: 620px)": `min(${POPUP_WIDTH}px, calc(100vw - ${POPUP_MARGIN * 2}px - ${SAFE_AREA_LEFT} - ${SAFE_AREA_RIGHT}))`,
    },
    maxHeight: {
      default: `min(${POPUP_MAX_HEIGHT}px, calc(100svh - ${POPUP_MARGIN * 2}px))`,
      "@media (max-width: 620px)": `min(${POPUP_MAX_HEIGHT}px, calc(100svh - ${MOBILE_OVERLAY_TOP} - ${POPUP_MARGIN}px - ${SAFE_AREA_TOP}))`,
    },
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
  },
  header: {
    display: "grid",
    gap: "10px",
    padding: "14px 14px 12px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorBorder,
  },
  title: {
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeSm,
    fontWeight: 740,
  },
  subtitle: {
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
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
    gap: "6px",
    padding: "10px",
  },
  /**
   * An option spans the list with its two lines stacked. `Button` draws the box,
   * the highlight and the focus ring; this only lays out the row.
   */
  item: {
    width: "100%",
    height: "auto",
    minHeight: "58px",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    justifyContent: "stretch",
    justifyItems: "start",
    gap: "4px",
    paddingBlock: "12px",
    paddingInline: "14px",
    textAlign: "left",
    whiteSpace: "normal",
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
      default: "8px 12px",
      "@media (max-width: 620px)":
        "8px 12px calc(8px + env(safe-area-inset-bottom, 0px))",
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
      default: "unset",
      "@media (max-width: 620px)": "44px",
      "@media (pointer: coarse)": "44px",
    },
  },
  hint: {
    alignSelf: "center",
    color: tokens.colorSubtle,
    fontSize: "10px",
  },
  canvasPreview: {
    position: "absolute",
    pointerEvents: "none",
  },
  canvasEdge: {
    position: "absolute",
    overflow: "visible",
    pointerEvents: "none",
  },
});

export interface PopupPreviewBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface PopupSourceSpace {
  point?: { readonly x: number; readonly y: number };
  rect?: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
}

function clientRectFromWorld(
  rect: { x: number; y: number; width: number; height: number },
  worldToScreen: (point: { x: number; y: number }) => { x: number; y: number },
): NonNullable<PopupSourceSpace["rect"]> {
  const topLeft = worldToScreen({ x: rect.x, y: rect.y });
  const bottomRight = worldToScreen({
    x: rect.x + rect.width,
    y: rect.y + rect.height,
  });
  return {
    left: Math.min(topLeft.x, bottomRight.x),
    top: Math.min(topLeft.y, bottomRight.y),
    right: Math.max(topLeft.x, bottomRight.x),
    bottom: Math.max(topLeft.y, bottomRight.y),
  };
}

function clampPopup(value: number, min: number, max: number): number {
  return Math.min(Math.max(min, value), max);
}

function popupCoversSource(
  box: { left: number; top: number },
  width: number,
  height: number,
  source: PopupSourceSpace | undefined,
): boolean {
  if (!source) return false;
  const right = box.left + width;
  const bottom = box.top + height;
  const rect = source.rect;
  if (
    rect &&
    box.left < rect.right &&
    right > rect.left &&
    box.top < rect.bottom &&
    bottom > rect.top
  ) {
    return true;
  }
  const point = source.point;
  if (!point) return false;
  return (
    point.x >= box.left &&
    point.x <= right &&
    point.y >= box.top &&
    point.y <= bottom
  );
}

/**
 * Where the discovery menu sits relative to the ghost.
 * Downstream stays off the source wire: right, then below, then above.
 * Upstream stays off the consumer: left, then below, then above.
 * The opposite side is used only when nothing else fits; otherwise the menu
 * clamps into the viewport and scrolls.
 */
export function popupPositionBesidePreview(
  preview: PopupPreviewBox | null,
  fallback: { x: number; y: number },
  width: number,
  height: number,
  viewport: { width: number; height: number },
  direction: ContextualDiscoveryDirection = "downstream",
  source?: PopupSourceSpace,
): { left: number; top: number } {
  const maxLeft = Math.max(POPUP_MARGIN, viewport.width - width - POPUP_MARGIN);
  const maxTop = Math.max(
    POPUP_MARGIN,
    viewport.height - height - POPUP_MARGIN,
  );

  if (!preview) {
    return {
      left: clampPopup(fallback.x, POPUP_MARGIN, maxLeft),
      top: clampPopup(fallback.y, POPUP_MARGIN, maxTop),
    };
  }

  const rightLeft = preview.right + POPUP_GAP;
  const leftLeft = preview.left - POPUP_GAP - width;
  const belowTop = preview.bottom + POPUP_GAP;
  const aboveTop = preview.top - POPUP_GAP - height;
  const besideTop = clampPopup(preview.top, POPUP_MARGIN, maxTop);
  const stackedLeft = clampPopup(preview.left, POPUP_MARGIN, maxLeft);

  const right =
    rightLeft >= POPUP_MARGIN &&
    rightLeft + width <= viewport.width - POPUP_MARGIN
      ? { left: rightLeft, top: besideTop }
      : null;
  const left =
    leftLeft >= POPUP_MARGIN &&
    leftLeft + width <= viewport.width - POPUP_MARGIN
      ? { left: leftLeft, top: besideTop }
      : null;
  const below =
    belowTop >= POPUP_MARGIN &&
    belowTop + height <= viewport.height - POPUP_MARGIN
      ? { left: stackedLeft, top: belowTop }
      : null;
  const above =
    aboveTop >= POPUP_MARGIN &&
    aboveTop + height <= viewport.height - POPUP_MARGIN
      ? { left: stackedLeft, top: aboveTop }
      : null;

  const ordered =
    direction === "upstream"
      ? [left, below, above, right]
      : [right, below, above, left];
  const fitting = ordered.filter(
    (candidate): candidate is { left: number; top: number } =>
      candidate !== null,
  );
  const clear = fitting.find(
    (candidate) => !popupCoversSource(candidate, width, height, source),
  );
  if (clear) return clear;
  const first = fitting[0];
  if (first) return first;

  const preferredLeft = direction === "upstream" ? leftLeft : rightLeft;
  return {
    left: clampPopup(preferredLeft, POPUP_MARGIN, maxLeft),
    top: clampPopup(preview.top, POPUP_MARGIN, maxTop),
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

function renderDiscoveryPortSocket(
  port: Port,
  accent: string,
): React.ReactNode {
  return (
    <PunchedPortSocket
      side={port.direction === "output" ? "right" : "left"}
      color={accent}
      sequence={port.shape === "many"}
      connected={false}
      hot={false}
    />
  );
}

function previewFlowPosition(flowPosition: { x: number; y: number }): {
  x: number;
  y: number;
} {
  return {
    x: flowPosition.x,
    y: flowPosition.y - DEFAULT_NODE_PLACEMENT_HEIGHT / 2,
  };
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
}: ContextualNodeDiscoveryProps & {
  sourcePoint: { x: number; y: number } | null;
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
  const [previewBox, setPreviewBox] = React.useState<DOMRect | null>(null);
  const [viewport, setViewport] = React.useState(readViewportGeometry);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [measuredPopup, setMeasuredPopup] = React.useState<{
    key: string | null;
    height: number;
  } | null>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);
  const previewRef = React.useRef<HTMLDivElement>(null);
  const resultRefs = React.useRef(new Map<string, HTMLButtonElement>());
  const autoFocusSessionKeyRef = React.useRef<string | null>(null);
  const focusRestoreRef = React.useRef<HTMLElement | null>(null);
  const viewportApi = useCellViewportApi();
  const canvasViewport = viewportApi?.viewport;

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
    const focusFrame = window.requestAnimationFrame(() =>
      searchRef.current?.focus(),
    );
    return () => window.cancelAnimationFrame(focusFrame);
  }, [autoFocusSessionKey, finePointer]);

  React.useEffect(() => {
    if (!session) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (pendingCandidate) {
          setPendingCandidate(null);
          setHoveredChoiceIndex(0);
        } else onClose();
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, [onClose, pendingCandidate, session]);

  React.useLayoutEffect(() => {
    const box = previewRef.current?.getBoundingClientRect() ?? null;
    const active = document.activeElement;
    if (active instanceof HTMLElement && rootRef.current?.contains(active)) {
      focusRestoreRef.current = active;
    }
    setPreviewBox((current) => {
      if (
        current?.left === box?.left &&
        current?.top === box?.top &&
        current?.right === box?.right &&
        current?.bottom === box?.bottom &&
        current?.height === box?.height
      ) {
        return current;
      }
      return box;
    });
  }, [
    canvasViewport?.x,
    canvasViewport?.y,
    canvasViewport?.zoom,
    hoveredChoiceIndex,
    pendingCandidate,
    previewedKey,
    query,
    session,
  ]);

  React.useLayoutEffect(() => {
    const saved = focusRestoreRef.current;
    if (!(saved instanceof HTMLElement) || !saved.isConnected) return;
    if (document.activeElement !== document.body) return;
    if (!rootRef.current?.contains(saved)) return;
    saved.focus({ preventScroll: true });
  }, [previewBox]);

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
    hoveredChoiceIndex,
    pendingCandidate,
    previewedKey,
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
  const previewPosition = previewFlowPosition(session.flowPosition);
  const targetOffset = previewedCandidate
    ? session.direction === "upstream"
      ? catalogPreviewOutputHandleOffset(
          previewedCandidate.spec,
          previewedChoice?.candidatePort.name,
        )
      : catalogPreviewInputHandleOffset(
          previewedCandidate.spec,
          previewedChoice?.candidatePort.name,
        )
    : { x: 0, y: 0 };
  const targetPoint = {
    x: previewPosition.x + targetOffset.x,
    y: previewPosition.y + targetOffset.y,
  };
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

  const viewportBottom = viewport.visualTop + viewport.visualHeight;
  const compactViewport = viewport.layoutWidth <= 620;
  const popupWidth = Math.min(
    POPUP_WIDTH,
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
  const screenSource =
    sourcePoint && viewportApi ? viewportApi.worldToScreen(sourcePoint) : null;
  const screenCard =
    sourceCardRect && viewportApi
      ? clientRectFromWorld(sourceCardRect, viewportApi.worldToScreen)
      : null;
  const sourceSpace =
    screenSource || screenCard
      ? {
          ...(screenSource ? { point: screenSource } : {}),
          ...(screenCard ? { rect: screenCard } : {}),
        }
      : undefined;
  const unclampedPosition = popupPositionBesidePreview(
    previewBox,
    session.clientAnchor,
    popupWidth,
    placementHeight,
    {
      width: viewport.layoutWidth,
      height: viewportBottom - (popupBottomMargin - POPUP_MARGIN),
    },
    session.direction,
    sourceSpace,
  );
  const position = {
    left: unclampedPosition.left,
    top: Math.max(popupTopMargin, unclampedPosition.top),
  };
  const compactPopupTop = `max(${position.top}px, calc(${MOBILE_OVERLAY_TOP} + ${SAFE_AREA_TOP}))`;
  const compactPopupLeft = `max(${position.left}px, calc(${POPUP_MARGIN}px + ${SAFE_AREA_LEFT}))`;
  const compactPopupMaxHeight = `min(${popupHeight}px, calc(100dvh - ${MOBILE_OVERLAY_TOP} - ${POPUP_MARGIN}px - ${SAFE_AREA_TOP} - ${SAFE_AREA_BOTTOM}))`;
  const portPrompt = session.trigger === "port_prompt";
  const browseTitle = portPrompt
    ? `Choose ${session.sourcePortTitle}`
    : `Continue from ${session.sourcePortTitle}`;

  const selectCandidate = (candidate: ContextualCandidate) => {
    if (!canInsert) return;
    if (candidate.choices.length === 1) {
      onConfirm(candidate, candidate.choices[0]!);
      return;
    }
    setPendingCandidate(candidate);
    setHoveredChoiceIndex(0);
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

  const previewPipePoints =
    sourcePoint && previewedCandidate
      ? previewPoints(
          sourcePoint,
          session.direction === "upstream" ? "left" : "right",
          targetPoint,
          true,
        )
      : null;
  const previewSequence =
    representativePort?.shape === "many" &&
    previewedChoice?.collectionMode !== "map";
  const previewPipeDesign = pipeDesign(DEFAULT_CELL_GLASS_LOOK.pipe, "opus");
  const previewPipeRadius = cellCornerRadius(DEFAULT_CELL_GLASS_LOOK.corners);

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

      <CellViewportLayer layer="over-cards">
        {previewedCandidate ? (
          <div
            key={catalogNodeKey(previewedCandidate.spec)}
            ref={previewRef}
            data-discovery-preview="true"
            className="grafy-discovery-preview"
            {...stylex.props(s.canvasPreview)}
            style={{
              left: previewPosition.x,
              top: previewPosition.y,
              width: CATALOG_PREVIEW_WIDTH,
            }}
          >
            <CatalogNodePreview
              spec={previewedCandidate.spec}
              registry={registry}
              fields={[]}
              variant="canvas-ghost"
              renderPortSocket={renderDiscoveryPortSocket}
              selectedPortKey={
                previewedChoice ? portKey(previewedChoice.candidatePort) : null
              }
            />
          </div>
        ) : null}
      </CellViewportLayer>

      <div
        ref={rootRef}
        role="dialog"
        aria-label={browseTitle}
        {...stylex.props(overlay.popup, s.popup)}
        style={{
          left: compactViewport ? compactPopupLeft : position.left,
          top: compactViewport ? compactPopupTop : position.top,
          maxHeight: compactViewport ? compactPopupMaxHeight : popupHeight,
        }}
      >
        <div {...stylex.props(s.header)}>
          <div>
            <div {...stylex.props(s.title)}>
              {pendingCandidate
                ? `Connect ${pendingCandidate.spec.title}`
                : browseTitle}
            </div>
            <div {...stylex.props(s.subtitle)}>
              {pendingCandidate
                ? session.direction === "upstream"
                  ? "Choose which result fills this input"
                  : "Choose how this result arrives"
                : portPrompt
                  ? `${candidates.length} compatible ${candidates.length === 1 ? "engine" : "engines"}`
                  : `${candidates.length} compatible ${candidates.length === 1 ? "node" : "nodes"}`}
            </div>
          </div>
          {!pendingCandidate ? (
            <div {...stylex.props(s.searchWrap)}>
              <Search size={13} {...stylex.props(s.searchIcon)} />
              <input
                ref={searchRef}
                aria-label="Search compatible nodes"
                value={query}
                placeholder="Search compatible nodes…"
                {...stylex.props(s.search, s.touchTarget)}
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
                  xstyle={s.item}
                  onMouseEnter={() => setHoveredChoiceIndex(index)}
                  onFocus={() => setHoveredChoiceIndex(index)}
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
                  xstyle={s.item}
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
                      if (previewedCandidate)
                        selectCandidate(previewedCandidate);
                    }
                  }}
                >
                  <span {...stylex.props(s.itemTitle)}>
                    {candidate.spec.title}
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
                  <span {...stylex.props(s.itemDescription)}>
                    {candidate.spec.description || "No description yet."}
                    {candidate.choices.length > 1
                      ? ` · ${candidate.choices.length} ways to connect`
                      : ""}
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
                </Button>
              );
            })
          ) : (
            <div {...stylex.props(s.empty)}>
              No compatible nodes match this{" "}
              {session.direction === "upstream" ? "input" : "output"}
              {normalized ? " and search" : ""}.
            </div>
          )}
        </div>

        <div {...stylex.props(s.footer)}>
          {pendingCandidate ? (
            <Button
              variant="ghost"
              size="sm"
              xstyle={s.touchTarget}
              onClick={() => {
                setPendingCandidate(null);
                setHoveredChoiceIndex(0);
              }}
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
          <span {...stylex.props(s.hint)}>
            {canInsert
              ? finePointer
                ? "Hover to preview · Enter adds"
                : "Tap to choose a node"
              : insertDisabledReason}
          </span>
        </div>
      </div>
    </div>
  );
}

export type {
  ContextualCandidate,
  ContextualRouteChoice,
} from "../authoring/node-catalog";
