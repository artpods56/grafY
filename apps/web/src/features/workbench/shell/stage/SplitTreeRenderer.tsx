"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ChevronsDown,
  ChevronsLeft,
  ChevronsRight,
  ChevronsUp,
} from "lucide-react";

import {
  MenuContent,
  MenuItem,
  MenuSubmenu,
  MenuSubmenuTrigger,
} from "@/components/ui/menu";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useResizeGesture } from "@/hooks/use-resize-gesture";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  ViewSessionPaneProvider,
  type ViewSessionPane,
} from "../../artifacts/presentation/view-session-context";
import { PaneMoveMenu } from "../../artifacts/presentation/pane-window-controls";
import { stopCanvasShortcut } from "../../cell-canvas/canvas-shortcuts";
import { StageObservation } from "../presence/view-session-context";
import { useStageMode } from "./stage-mode";

import {
  IDLE_PANE_DRAG,
  reducePaneDrag,
  resolveStageDropTarget,
  type PaneDragAction,
  type PaneDragEffect,
  type PaneDragState,
} from "./stage-drop-target";
import {
  clampRatio,
  DEFAULT_SPLIT_RATIO,
  listLeafPaneIds,
  previewMovePaneRoot,
} from "./stage-layout-reducer";
import {
  MAX_SPLIT_RATIO,
  MAX_STAGE_PANES,
  MIN_SPLIT_RATIO,
  type SplitAxis,
  type SplitNode,
  type StageDropTarget,
  type StagePane,
  type StageView,
} from "./stage-types";

export interface SplitPaneRenderMeta {
  readonly isActive: boolean;
  readonly isMaximized: boolean;
  readonly paneCount: number;
  readonly canSplit: boolean;
  readonly canClose: boolean;
  /**
   * Hand to the pane header's `onPointerDown` (`PaneShell`'s
   * `onHeaderDragStart`): a press there can drag the pane elsewhere in the
   * Stage. Absent on compact, while a pane is maximized, and for a lone pane.
   */
  readonly onHeaderDragStart?: (event: React.PointerEvent<HTMLElement>) => void;
}

export interface SplitTreeRendererProps {
  readonly view: StageView;
  readonly compact: boolean;
  /** Optional per-pane label for the compact switcher (falls back to "Pane 1", "Pane 2", …). */
  readonly paneLabel?: (pane: StagePane, index: number) => string;
  /** Compact "Both" while a pane is editing: the first pane becomes a 96px strip. */
  readonly compactEditing?: boolean;
  readonly onActivatePane: (paneId: string) => void;
  readonly onResizeSplit: (splitId: string, ratio: number) => void;
  /** Restores the split while a pane is maximized. */
  readonly onRestoreSplit?: () => void;
  /** A pane outlined from outside, as the Data flow tile points at it. */
  readonly highlightedPaneId?: string | null;
  /** A pane dragged by its header dropped on another pane or a Stage edge. */
  readonly onMovePane?: (sourcePaneId: string, target: StageDropTarget) => void;
  readonly renderPane: (
    pane: StagePane,
    meta: SplitPaneRenderMeta,
  ) => React.ReactNode;
}

/** One arrow-key press moves a divider by this share. */
export const SPLIT_KEY_STEP = 0.05;

/** The compact switcher's value for "both panes stacked". Never a pane id. */
const BOTH = "stage:both";

/**
 * A press on one of these inside a pane header is that control's own: it
 * never starts a pane drag. The header's grip is the one exception.
 */
const NO_PANE_DRAG_SELECTOR = [
  "button",
  "a",
  "input",
  "select",
  "textarea",
  '[role="button"]',
  '[role="menuitem"]',
  '[role="combobox"]',
  "[data-no-pane-drag]",
].join(", ");

function startsPaneDrag(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("[data-pane-drag-handle]")) return true;
  return target.closest(NO_PANE_DRAG_SELECTOR) === null;
}

/** A box as fractions of the Stage's split area, 0..1 on each axis. */
export interface SplitRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface SplitLayout {
  /** Leaf panes in reading order (first child before second). */
  readonly panes: readonly {
    readonly paneId: string;
    readonly rect: SplitRect;
  }[];
  /** One divider per split, with the box of the split it divides. */
  readonly dividers: readonly {
    readonly splitId: string;
    readonly axis: SplitAxis;
    readonly ratio: number;
    readonly rect: SplitRect;
  }[];
}

/**
 * Where every pane and divider of `root` sits, as fractions of the whole. The
 * renderer places panes from this flat list rather than nesting a grid per
 * split, so a pane keeps its React identity (and its map, scan zoom, scroll)
 * when a sibling splits, closes, or the Stage maximizes one pane.
 */
export function layoutSplitTree(root: SplitNode): SplitLayout {
  const panes: { paneId: string; rect: SplitRect }[] = [];
  const dividers: {
    splitId: string;
    axis: SplitAxis;
    ratio: number;
    rect: SplitRect;
  }[] = [];
  const walk = (node: SplitNode, rect: SplitRect) => {
    if (node.kind === "leaf") {
      panes.push({ paneId: node.paneId, rect });
      return;
    }
    const ratio = clampRatio(node.ratio);
    dividers.push({ splitId: node.id, axis: node.axis, ratio, rect });
    if (node.axis === "row") {
      const firstW = rect.w * ratio;
      walk(node.first, { ...rect, w: firstW });
      walk(node.second, { ...rect, x: rect.x + firstW, w: rect.w - firstW });
    } else {
      const firstH = rect.h * ratio;
      walk(node.first, { ...rect, h: firstH });
      walk(node.second, { ...rect, y: rect.y + firstH, h: rect.h - firstH });
    }
  };
  walk(root, { x: 0, y: 0, w: 1, h: 1 });
  return { panes, dividers };
}

/** The width (or height) of the strip a pane collapses to while a sibling fills the Stage. */
export const COLLAPSED_RAIL_SIZE = 32;

/** The edge of the split area a collapsed pane's rail hugs. */
export type CollapsedRailSide = "left" | "right" | "top" | "bottom";

export interface CollapsedRail {
  /** The panes the rail stands in for, in reading order. */
  readonly paneIds: readonly string[];
  readonly side: CollapsedRailSide;
  /** Px from the area's edge on `side` to this rail's outer edge. */
  readonly offset: number;
  /** Px insets on the perpendicular sides at the depth the rail was cut. */
  readonly crossStart: number;
  readonly crossEnd: number;
}

export interface MaximizedCollapseLayout {
  /** The px that frame the maximized pane's box on each side. */
  readonly insets: Readonly<{
    left: number;
    top: number;
    right: number;
    bottom: number;
  }>;
  readonly rails: readonly CollapsedRail[];
}

/**
 * Where a maximized Stage puts its collapsed panes: every subtree hanging off
 * the path from the root to the maximized pane becomes one thin rail on the
 * side of the split it was cut from, so a collapsed pane keeps a visible
 * place on the side it came from instead of vanishing. Null when
 * `maximizedPaneId` is not a leaf of `root`.
 */
export function layoutMaximizedCollapse(
  root: SplitNode,
  maximizedPaneId: string,
  railSize: number = COLLAPSED_RAIL_SIZE,
): MaximizedCollapseLayout | null {
  const insets = { left: 0, top: 0, right: 0, bottom: 0 };
  const rails: CollapsedRail[] = [];
  let node = root;
  while (node.kind === "split") {
    const inFirst = containsLeaf(node.first, maximizedPaneId);
    const inSecond = containsLeaf(node.second, maximizedPaneId);
    if (inFirst === inSecond) return null;
    // Row splits cut left from right; column splits cut top from bottom. The
    // sibling keeps the side it was on, and the path keeps the rest.
    const side: CollapsedRailSide =
      node.axis === "row"
        ? inFirst
          ? "right"
          : "left"
        : inFirst
          ? "bottom"
          : "top";
    rails.push({
      paneIds: listLeafPaneIds(inFirst ? node.second : node.first),
      side,
      offset: insets[side],
      crossStart: node.axis === "row" ? insets.top : insets.left,
      crossEnd: node.axis === "row" ? insets.bottom : insets.right,
    });
    insets[side] += railSize;
    node = inFirst ? node.first : node.second;
  }
  if (node.paneId !== maximizedPaneId) return null;
  return { insets, rails };
}

/** Whether a tree holds `paneId`. */
function containsLeaf(node: SplitNode, paneId: string): boolean {
  if (node.kind === "leaf") return node.paneId === paneId;
  return containsLeaf(node.first, paneId) || containsLeaf(node.second, paneId);
}

/**
 * A rail's box, with the same hairline rule as {@link paneBox}: a box gives
 * up its first pixel on an edge where another box sits before it. Rails on
 * the start edges (left, top) keep their outer pixel and let the content
 * inset; rails on the end edges (right, bottom) always have content on their
 * lead side, so they give that pixel up themselves.
 */
function railBox(rail: CollapsedRail, railSize: number): React.CSSProperties {
  const crossPx = rail.crossStart + (rail.crossStart > 0 ? 1 : 0);
  const cross = crossPx > 0 ? `${crossPx}px` : 0;
  const crossSpan = `calc(100% - ${crossPx + rail.crossEnd}px)`;
  switch (rail.side) {
    case "left": {
      const lead = rail.offset + (rail.offset > 0 ? 1 : 0);
      return {
        left: lead > 0 ? `${lead}px` : 0,
        top: cross,
        width: railSize - (rail.offset > 0 ? 1 : 0),
        height: crossSpan,
      };
    }
    case "right":
      return {
        left: `calc(100% - ${rail.offset + railSize - 1}px)`,
        top: cross,
        width: railSize - 1,
        height: crossSpan,
      };
    case "top": {
      const lead = rail.offset + (rail.offset > 0 ? 1 : 0);
      return {
        left: cross,
        top: lead > 0 ? `${lead}px` : 0,
        width: crossSpan,
        height: railSize - (rail.offset > 0 ? 1 : 0),
      };
    }
    case "bottom":
      return {
        left: cross,
        top: `calc(100% - ${rail.offset + railSize - 1}px)`,
        width: crossSpan,
        height: railSize - 1,
      };
  }
}

/** The maximized pane's box: the whole area minus the rails that frame it. */
function maximizedBox(
  insets: MaximizedCollapseLayout["insets"],
): React.CSSProperties {
  const leadX = insets.left + (insets.left > 0 ? 1 : 0);
  const leadY = insets.top + (insets.top > 0 ? 1 : 0);
  const widthPx = leadX + insets.right;
  const heightPx = leadY + insets.bottom;
  return {
    left: leadX > 0 ? `${leadX}px` : 0,
    top: leadY > 0 ? `${leadY}px` : 0,
    width: widthPx > 0 ? `calc(100% - ${widthPx}px)` : "100%",
    height: heightPx > 0 ? `calc(100% - ${heightPx}px)` : "100%",
  };
}

export interface PanePixelBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The starting CSS transform for a GPU-composited FLIP transition from `prev`
 * to `next` (with `transform-origin: 0 0`), or null when the pane barely moved.
 * Equal-sized swaps translate without scaling so text and maps stay sharp.
 */
export function computePaneFlipTransform(
  prev: PanePixelBox,
  next: PanePixelBox,
): string | null {
  if (next.width <= 0 || next.height <= 0) return null;
  const dx = prev.left - next.left;
  const dy = prev.top - next.top;
  const sameWidth = Math.abs(prev.width - next.width) <= 2;
  const sameHeight = Math.abs(prev.height - next.height) <= 2;
  if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1 && sameWidth && sameHeight) {
    return null;
  }
  if (sameWidth && sameHeight) {
    return `translate3d(${dx}px, ${dy}px, 0)`;
  }
  const sx = prev.width / next.width;
  const sy = prev.height / next.height;
  return `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

const PANE_FLIP_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const PANE_FLIP_DURATION_MS = 240;
const PANE_ENTER_DURATION_MS = 180;

/** The ratio a divider key asks for, or null for a key the divider ignores. */
export function ratioForSplitKey(key: string, ratio: number): number | null {
  switch (key) {
    case "ArrowLeft":
    case "ArrowUp":
      return clampRatio(ratio - SPLIT_KEY_STEP);
    case "ArrowRight":
    case "ArrowDown":
      return clampRatio(ratio + SPLIT_KEY_STEP);
    case "Home":
      return MIN_SPLIT_RATIO;
    case "End":
      return MAX_SPLIT_RATIO;
    case "Enter":
      return DEFAULT_SPLIT_RATIO;
    default:
      return null;
  }
}

const pct = (fraction: number) => `${fraction * 100}%`;

/**
 * A pane's box. A pane that does not touch the left or top edge gives up its
 * first pixel there, and the area's divider colour shows through as the hairline.
 */
function paneBox(rect: SplitRect): React.CSSProperties {
  const insetX = rect.x > 0 ? 1 : 0;
  const insetY = rect.y > 0 ? 1 : 0;
  return {
    left: insetX ? `calc(${pct(rect.x)} + 1px)` : 0,
    top: insetY ? `calc(${pct(rect.y)} + 1px)` : 0,
    width: insetX ? `calc(${pct(rect.w)} - 1px)` : pct(rect.w),
    height: insetY ? `calc(${pct(rect.h)} - 1px)` : pct(rect.h),
  };
}

/** A divider's hit area, centred on the hairline at the split's cut. */
function dividerBox(
  axis: SplitAxis,
  ratio: number,
  rect: SplitRect,
): React.CSSProperties {
  if (axis === "row") {
    const cut = rect.x + rect.w * ratio;
    return {
      left: pct(cut),
      transform: "translateX(-50%)",
      top: pct(rect.y),

      height: pct(rect.h),
    };
  }
  const cut = rect.y + rect.h * ratio;
  return {
    left: pct(rect.x),
    top: pct(cut),
    transform: "translateY(-50%)",
    width: pct(rect.w),
  };
}

const FULL: React.CSSProperties = {
  left: 0,
  top: 0,
  width: "100%",
  height: "100%",
};

const s = stylex.create({
  root: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "minmax(0, 1fr)",
    width: "100%",
    height: "100%",
    minWidth: 0,
    minHeight: 0,
  },
  announcement: {
    position: "absolute",
    width: 1,
    height: 1,
    overflow: "hidden",
    clipPath: "inset(50%)",
  },
  rootWithBar: { gridTemplateRows: "44px minmax(0, 1fr)" },
  bar: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
    paddingInline: tokens.space2,
    backgroundColor: tokens.colorSurface,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  switcher: { flexGrow: 1, minWidth: 0, maxWidth: "360px" },
  switcherLabel: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  // The area paints the divider colour; the 1px a pane gives up at a cut is the
  // hairline, so there is one line and nothing to keep in step with it.
  area: {
    position: "relative",
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
    backgroundColor: tokens.colorDivider,
  },
  areaDragging: { userSelect: "none" },
  areaDraggingRow: { cursor: "col-resize" },
  areaDraggingCol: { cursor: "row-resize" },
  cell: {
    position: "absolute",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "minmax(0, 1fr)",
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
    backgroundColor: tokens.colorBg,
    transitionProperty: "opacity, transform",
    transitionDuration: {
      default: "140ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    transitionTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
  },
  hidden: { display: "none" },
  cellDragging: { opacity: 0.55, transform: "scale(0.985)" },
  /** Dragged pane seated inside its live post-drop landing slot. */
  cellDraggingLanding: { opacity: 0.35 },
  areaPaneDragging: { userSelect: "none", cursor: "grabbing" },
  // Where the dragged pane would land: one quiet box over the panes, never
  // taking a pointer event from the drag it follows.
  dropPreview: {
    position: "absolute",
    zIndex: 4,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    pointerEvents: "none",
    borderWidth: 2,
    borderStyle: "dashed",
    borderColor: tokens.colorAccent,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorAccentSoft,
    transitionProperty: "left, top, width, height, opacity",
    transitionDuration: {
      default: "140ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    transitionTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
  },
  dropPreviewRoot: { borderStyle: "solid" },
  dropLabel: {
    paddingBlock: 2,
    paddingInline: tokens.space2,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorAccent,
    color: tokens.colorOnAccent,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    whiteSpace: "nowrap",
  },
  // Inset, so the outline sits on the pane and never on its neighbour; drawn
  // on an overlay because the pane's own background would cover the cell's.
  cellFlowHighlighted: {
    "::after": {
      content: '""',
      position: "absolute",
      inset: 0,
      boxShadow: `inset 0 0 0 2px ${tokens.colorAccent}`,
      pointerEvents: "none",
      zIndex: 2,
    },
  },
  divider: {
    position: "absolute",
    zIndex: 1,
    touchAction: "none",
    outline: "none",
    backgroundColor: "transparent",
    backgroundImage: `linear-gradient(${tokens.colorAccent}, ${tokens.colorAccent})`,
    backgroundRepeat: "no-repeat",
    backgroundPosition: "center",
    // The accent grows out of the hairline only while the divider is aimed at.
    // The short delay on hover keeps a pointer crossing the seam from flashing it.
    transitionProperty: "background-size",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    transitionDelay: {
      default: "0ms",
      ":hover": "120ms",
    },
  },
  dividerRow: {
    width: { default: "12px", "@media (pointer: coarse)": "24px" },
    cursor: "col-resize",
    backgroundSize: {
      default: "0px 100%",
      ":hover": "3px 100%",
      ":focus-visible": "3px 100%",
    },
  },
  dividerCol: {
    height: { default: "12px", "@media (pointer: coarse)": "24px" },
    cursor: "row-resize",
    backgroundSize: {
      default: "100% 0px",
      ":hover": "100% 3px",
      ":focus-visible": "100% 3px",
    },
  },
  dividerDraggingRow: { backgroundSize: "3px 100%", transitionDelay: "0ms" },
  dividerDraggingCol: { backgroundSize: "100% 3px", transitionDelay: "0ms" },
  // A collapsed pane's rail: the thin strip that keeps saying a pane is
  // there while a sibling fills the Stage.
  rail: {
    position: "absolute",
    display: "flex",
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
    backgroundColor: tokens.colorSurface,
  },
  railColumn: { flexDirection: "column" },
  railRow: { flexDirection: "row" },
  railSegment: {
    flexGrow: 1,
    flexBasis: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: tokens.space1,
    minWidth: 0,
    minHeight: 0,
    margin: 0,
    padding: tokens.space1,
    borderWidth: 0,
    overflow: "hidden",
    backgroundColor: "transparent",
    fontFamily: "inherit",
    fontSize: tokens.fontSizeXs,
    color: {
      default: tokens.colorSubtle,
      ":hover": tokens.colorText,
      ":focus-visible": tokens.colorText,
    },
    cursor: { default: "pointer", ":focus-visible": "pointer" },
  },
  railSegmentColumn: { flexDirection: "column" },
  railLabel: {
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  railLabelVertical: { writingMode: "vertical-rl" },
});

interface DragState {
  readonly splitId: string;
  readonly axis: SplitAxis;
}

/**
 * The Stage's panes laid out from its split tree. On a desktop every split is
 * a draggable, keyboard-operable divider; on compact the panes stack behind a
 * switcher (and "Both" for two). Every pane stays mounted in one keyed list,
 * hidden with `display: none` when it is not shown, so switching, maximizing
 * and splitting never throw away a pane's zoom or scroll. While a pane is
 * maximized, its siblings stay mounted but give their place to a thin rail
 * that names them, so a collapsed pane is still visible where it was.
 */
export function SplitTreeRenderer({
  view,
  compact,
  paneLabel,
  compactEditing = false,
  onActivatePane,
  onResizeSplit,
  onRestoreSplit,
  highlightedPaneId = null,
  onMovePane: movePane,
  renderPane,
}: SplitTreeRendererProps) {
  const allowLayout = useStageMode() === "edit";
  const onMovePane = allowLayout ? movePane : undefined;
  const areaRef = React.useRef<HTMLDivElement>(null);
  const [drag, setDrag] = React.useState<DragState | null>(null);
  const [paneDrag, setPaneDrag] = React.useState<PaneDragState>(IDLE_PANE_DRAG);
  const [announcement, setAnnouncement] = React.useState("");
  const [compactBoth, setCompactBoth] = React.useState(true);

  const layout = React.useMemo(() => layoutSplitTree(view.root), [view.root]);
  const leafIds = React.useMemo(() => listLeafPaneIds(view.root), [view.root]);
  const paneCount = leafIds.length;
  const maximized =
    allowLayout &&
    view.maximizedPaneId !== null &&
    leafIds.includes(view.maximizedPaneId)
      ? view.maximizedPaneId
      : null;
  const collapse = React.useMemo(
    () =>
      maximized !== null ? layoutMaximizedCollapse(view.root, maximized) : null,
    [maximized, view.root],
  );
  const activeId = leafIds.includes(view.activePaneId)
    ? view.activePaneId
    : (leafIds[0] ?? null);

  const paneDragEnabled =
    onMovePane !== undefined && !compact && maximized === null && paneCount > 1;
  const paneDragRef = React.useRef(paneDrag);
  const paneElementsRef = React.useRef(new Map<string, HTMLDivElement>());
  const prevBoxesRef = React.useRef(new Map<string, PanePixelBox>());
  const animationsRef = React.useRef(new Map<string, Animation>());
  const lastDroppedPaneIdRef = React.useRef<string | null>(null);
  const hasCommittedLayoutRef = React.useRef(false);
  const prevLayoutKeyRef = React.useRef<string | null>(null);

  const rootRef = React.useRef(view.root);
  const layoutRef = React.useRef(layout);
  const onMovePaneRef = React.useRef(onMovePane);
  React.useLayoutEffect(() => {
    rootRef.current = view.root;
    layoutRef.current = layout;
    onMovePaneRef.current = onMovePane;
    paneDragRef.current = paneDrag;
  }, [layout, onMovePane, paneDrag, view.root]);
  const dispatchPaneDrag = React.useCallback((action: PaneDragAction) => {
    const effects: PaneDragEffect[] = [];
    const prev = paneDragRef.current;
    const next = reducePaneDrag(prev, action, (effect) => effects.push(effect));
    paneDragRef.current = next;
    if (
      next.kind === "idle" &&
      prev.kind === "dragging" &&
      areaRef.current?.hasPointerCapture?.(prev.pointerId)
    ) {
      areaRef.current.releasePointerCapture(prev.pointerId);
    }
    if (next !== prev) setPaneDrag(next);
    for (const effect of effects) {
      lastDroppedPaneIdRef.current = effect.paneId;
      onMovePaneRef.current?.(effect.paneId, effect.target);
    }
  }, []);
  const paneDragActive = paneDrag.kind !== "idle";
  // The gesture outlives the header it started on, so it listens on the
  // window: a move over another pane's map still reaches it.
  React.useEffect(() => {
    if (!paneDragActive) return;
    const onMove = (event: PointerEvent) => {
      const current = paneDragRef.current;
      if (current.kind === "idle" || event.pointerId !== current.pointerId) {
        return;
      }
      const area = areaRef.current?.getBoundingClientRect();
      // Always hit-test against the frozen pre-drag layout so moving panes into
      // their live preview slots never causes target oscillation.
      const rawPreview = area
        ? resolveStageDropTarget({
            containerWidth: area.width,
            containerHeight: area.height,
            panes: layoutRef.current.panes,
            draggedPaneId: current.paneId,
            pointerX: event.clientX - area.left,
            pointerY: event.clientY - area.top,
          })
        : null;
      let preview = rawPreview;
      if (rawPreview !== null) {
        const nextRoot = previewMovePaneRoot(
          rootRef.current,
          current.paneId,
          rawPreview.target,
          "__drag_preview__",
        );
        if (nextRoot === null) {
          preview = null;
        } else {
          const nextRect = layoutSplitTree(nextRoot).panes.find(
            (entry) => entry.paneId === current.paneId,
          )?.rect;
          if (nextRect) {
            preview = { ...rawPreview, previewRect: nextRect };
          }
        }
      }
      // Past the press, the drag owns the pointer: no text selection, no pan.
      if (current.kind === "dragging") event.preventDefault();
      dispatchPaneDrag({
        kind: "move",
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        preview,
      });
      if (
        current.kind === "pressed" &&
        paneDragRef.current.kind === "dragging"
      ) {
        areaRef.current?.setPointerCapture?.(event.pointerId);
      }
    };
    const onUp = (event: PointerEvent) =>
      dispatchPaneDrag({ kind: "release", pointerId: event.pointerId });
    const onCancel = () => dispatchPaneDrag({ kind: "cancel" });
    const cancelPointer = (event: PointerEvent) => {
      const current = paneDragRef.current;
      if (event.type === "lostpointercapture" && event.target !== area) return;
      if (current.kind !== "idle" && current.pointerId === event.pointerId)
        onCancel();
    };
    const area = areaRef.current;
    area?.addEventListener("lostpointercapture", cancelPointer);
    // Capture, so Escape ends the drag before the Stage reads it as Close.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dispatchPaneDrag({ kind: "cancel" });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", cancelPointer);
    window.addEventListener("blur", onCancel);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", cancelPointer);
      area?.removeEventListener("lostpointercapture", cancelPointer);
      window.removeEventListener("blur", onCancel);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [dispatchPaneDrag, paneDragActive]);
  // A layout that stops allowing drags (compact, maximize) ends one in flight.
  React.useEffect(() => {
    if (!paneDragEnabled) dispatchPaneDrag({ kind: "cancel" });
  }, [dispatchPaneDrag, paneDragEnabled]);
  const beginPaneDrag = React.useCallback(
    (event: React.PointerEvent<HTMLElement>, paneId: string) => {
      if (event.button !== 0 || !startsPaneDrag(event.target)) return;
      if (drag) return;
      const press: PaneDragAction = {
        kind: "press",
        paneId,
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
      };
      setPaneDrag((current) => reducePaneDrag(current, press, () => {}));
    },
    [drag],
  );
  const draggedPaneId = paneDrag.kind === "dragging" ? paneDrag.paneId : null;
  const dropPreview = paneDrag.kind === "dragging" ? paneDrag.preview : null;
  const previewRoot = React.useMemo(
    () =>
      draggedPaneId !== null && dropPreview !== null
        ? previewMovePaneRoot(
            view.root,
            draggedPaneId,
            dropPreview.target,
            "__drag_preview__",
          )
        : null,
    [draggedPaneId, dropPreview, view.root],
  );
  const displayLayout = React.useMemo(
    () => (previewRoot ? layoutSplitTree(previewRoot) : layout),
    [layout, previewRoot],
  );
  const displayRectByPaneId = React.useMemo(
    () =>
      new Map(displayLayout.panes.map((entry) => [entry.paneId, entry.rect])),
    [displayLayout],
  );
  const previewBox = stylex.props(
    s.dropPreview,
    dropPreview?.target.kind === "root" && s.dropPreviewRoot,
  );

  // While another participant's View session is followed, each pane carries its
  // session data (selection, filters, candidates) to the viewers below.
  const observation = React.useContext(StageObservation);
  const sessionPanes = React.useMemo(() => {
    if (!observation) return null;
    const byPaneId = new Map<string, ViewSessionPane>();
    for (const pane of observation.snapshot.panes) {
      byPaneId.set(pane.pane_id, {
        ...pane,
        session_id: observation.snapshot.session_id,
        revision: observation.snapshot.revision,
      });
    }
    return byPaneId;
  }, [observation]);

  const showBar = compact && maximized === null && paneCount >= 2;
  const canBoth = paneCount === 2;
  const switcherValue = canBoth && compactBoth ? BOTH : (activeId ?? BOTH);

  const layoutKey = `${compact ? (compactBoth ? "cb" : `c:${activeId ?? ""}`) : "d"}|${maximized ?? ""}|${[
    ...displayLayout.panes,
  ]
    .sort((left, right) => left.paneId.localeCompare(right.paneId))
    .map(
      ({ paneId, rect }) =>
        `${paneId}:${rect.x.toFixed(4)},${rect.y.toFixed(4)},${rect.w.toFixed(4)},${rect.h.toFixed(4)}`,
    )
    .join(";")}`;

  // GPU-composited FLIP transitions when panes swap, dock, split, close, or
  // maximize. Skipped while dragging a split divider so resizing tracks 1:1
  // without lag, and skipped under `prefers-reduced-motion: reduce`.
  React.useLayoutEffect(() => {
    const elements = paneElementsRef.current;
    const animations = animationsRef.current;
    // React has already placed the new boxes. The transform still belongs
    // to the preceding destination, so apply it to that box before canceling.
    if (!drag && typeof DOMMatrixReadOnly !== "undefined") {
      for (const paneId of animations.keys()) {
        const el = elements.get(paneId);
        const box = prevBoxesRef.current.get(paneId);
        if (!el || !box || !el.style.transformOrigin) continue;
        const transform = getComputedStyle(el).transform;
        if (!transform || transform === "none") continue;
        const matrix = new DOMMatrixReadOnly(transform);
        prevBoxesRef.current.set(paneId, {
          left: box.left + matrix.e,
          top: box.top + matrix.f,
          width: box.width * matrix.a,
          height: box.height * matrix.d,
        });
      }
    }
    for (const [paneId, animation] of animations) {
      animation.cancel();
      animations.delete(paneId);
      const el = elements.get(paneId);
      if (el) {
        el.style.transformOrigin = "";
        el.style.zIndex = "";
        el.style.boxShadow = "";
      }
    }

    if (drag) {
      hasCommittedLayoutRef.current = false;
      lastDroppedPaneIdRef.current = null;
      return;
    }
    const nextBoxes = new Map<string, PanePixelBox>();
    for (const [paneId, el] of elements) {
      if (el.getAttribute("aria-hidden") === "true") continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        nextBoxes.set(paneId, {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
        });
      }
    }

    const shouldAnimate =
      hasCommittedLayoutRef.current &&
      prevLayoutKeyRef.current !== layoutKey &&
      !prefersReducedMotion();

    if (shouldAnimate) {
      const droppedPaneId = lastDroppedPaneIdRef.current;
      lastDroppedPaneIdRef.current = null;
      for (const [paneId, nextBox] of nextBoxes) {
        const el = elements.get(paneId);
        if (!el || typeof el.animate !== "function") continue;
        const prevBox = prevBoxesRef.current.get(paneId);
        if (prevBox) {
          const fromTransform = computePaneFlipTransform(prevBox, nextBox);
          if (fromTransform === null) continue;
          const elevated = paneId === droppedPaneId;
          el.style.transformOrigin = "0 0";
          if (elevated) {
            el.style.zIndex = "3";
            el.style.boxShadow = "0 12px 32px rgba(0, 0, 0, 0.18)";
          }
          const toTransform = fromTransform.includes("scale(")
            ? "translate3d(0, 0, 0) scale(1, 1)"
            : "translate3d(0, 0, 0)";
          const animation = el.animate(
            [{ transform: fromTransform }, { transform: toTransform }],
            {
              duration: PANE_FLIP_DURATION_MS,
              easing: PANE_FLIP_EASING,
            },
          );
          animations.set(paneId, animation);
          const cleanup = () => {
            if (animations.get(paneId) !== animation) return;
            animations.delete(paneId);
            el.style.transformOrigin = "";
            if (elevated) {
              el.style.zIndex = "";
              el.style.boxShadow = "";
            }
          };
          animation.onfinish = cleanup;
          animation.oncancel = cleanup;
        } else {
          const animation = el.animate(
            [
              { opacity: 0, transform: "scale(0.97)" },
              { opacity: 1, transform: "scale(1)" },
            ],
            {
              duration: PANE_ENTER_DURATION_MS,
              easing: PANE_FLIP_EASING,
            },
          );
          animations.set(paneId, animation);
          const cleanup = () => {
            if (animations.get(paneId) === animation) {
              animations.delete(paneId);
            }
          };
          animation.onfinish = cleanup;
          animation.oncancel = cleanup;
        }
      }
    }

    prevBoxesRef.current = nextBoxes;
    prevLayoutKeyRef.current = layoutKey;
    hasCommittedLayoutRef.current = true;
  }, [drag, layoutKey]);

  React.useEffect(() => {
    const animations = animationsRef.current;
    return () => {
      for (const animation of animations.values()) animation.cancel();
      animations.clear();
    };
  }, []);

  /** Where each pane sits right now, or null when it is hidden. */
  const boxFor = (
    paneId: string,
    rect: SplitRect,
  ): React.CSSProperties | null => {
    if (maximized !== null) {
      if (paneId !== maximized) return null;
      return collapse !== null ? maximizedBox(collapse.insets) : FULL;
    }
    if (!compact) return paneBox(rect);
    if (paneCount === 1) return FULL;
    if (switcherValue !== BOTH) return paneId === activeId ? FULL : null;
    const first = leafIds[0] === paneId;
    const split = compactEditing ? "96px" : "45%";
    return first
      ? { left: 0, top: 0, width: "100%", height: split }
      : {
          left: 0,
          top: `calc(${split} + 1px)`,
          width: "100%",
          height: `calc(100% - ${split} - 1px)`,
        };
  };

  const onSwitch = (value: string) => {
    if (value === BOTH) {
      setCompactBoth(true);
      return;
    }
    setCompactBoth(false);
    if (value !== activeId) onActivatePane(value);
  };

  const startResize = useResizeGesture();
  const beginDrag = (
    event: React.PointerEvent<HTMLDivElement>,
    splitId: string,
    axis: SplitAxis,
    rect: SplitRect,
    ratio: number,
  ) =>
    startResize(event, () => {
      const area = areaRef.current;
      if (!area || paneDragRef.current.kind !== "idle") return null;
      const horizontal = axis === "row";
      function measure(element: HTMLElement) {
        const box = element.getBoundingClientRect();
        return horizontal
          ? { start: box.left + rect.x * box.width, size: rect.w * box.width }
          : { start: box.top + rect.y * box.height, size: rect.h * box.height };
      }
      let bounds = measure(area);
      if (bounds.size <= 0) return null;
      const offset =
        (horizontal ? event.clientX : event.clientY) -
        bounds.start -
        ratio * bounds.size;
      const observer =
        typeof ResizeObserver === "undefined"
          ? null
          : new ResizeObserver(() => {
              bounds = measure(area);
            });
      observer?.observe(area);
      setDrag({ splitId, axis });
      let last = ratio;
      function preview(pointer: PointerEvent) {
        if (bounds.size <= 0) return;
        const position = horizontal ? pointer.clientX : pointer.clientY;
        const next = clampRatio(
          (position - bounds.start - offset) / bounds.size,
        );
        if (next === last) return;
        last = next;
        onResizeSplit(splitId, next);
      }
      return {
        preview,
        finish(release) {
          observer?.disconnect();
          if (release) preview(release);
          else if (last !== ratio) onResizeSplit(splitId, ratio);
          setDrag(null);
        },
      };
    });

  function moveMenu(source: string) {
    if (!paneDragEnabled || !onMovePane) return null;
    const move = (target: StageDropTarget, label: string) => {
      onMovePane(source, target);
      setAnnouncement(t("stage.moved", { label }));
    };
    return (
      <MenuSubmenu>
        <MenuSubmenuTrigger>{t("stage.movePane")}</MenuSubmenuTrigger>
        <MenuContent side="inline-end">
          {leafIds.map((id, index) => {
            if (id === source) return null;
            const label =
              paneLabel?.(view.panes[id]!, index) ??
              t("stage.paneNumber", { number: index + 1 });
            return (
              <MenuSubmenu key={id}>
                <MenuSubmenuTrigger>{label}</MenuSubmenuTrigger>
                <MenuContent side="inline-end">
                  {(["center", "left", "right", "top", "bottom"] as const).map(
                    (zone) => {
                      const action = t(`stage.move.${zone}`, { label });
                      return (
                        <MenuItem
                          key={zone}
                          onClick={() =>
                            move({ kind: "pane", paneId: id, zone }, action)
                          }
                        >
                          {action}
                        </MenuItem>
                      );
                    },
                  )}
                </MenuContent>
              </MenuSubmenu>
            );
          })}
          {(["left", "right", "top", "bottom"] as const).map((side) => {
            const target = { kind: "root", side } as const;
            if (!previewMovePaneRoot(view.root, source, target, "__menu__"))
              return null;
            const action = t(`stage.dock.${side}`);
            return (
              <MenuItem key={side} onClick={() => move(target, action)}>
                {action}
              </MenuItem>
            );
          })}
        </MenuContent>
      </MenuSubmenu>
    );
  }

  const showDividers =
    allowLayout && !compact && maximized === null && draggedPaneId === null;

  return (
    <div
      data-stage-split-tree=""
      data-compact={compact ? "" : undefined}
      {...stylex.props(s.root, showBar && s.rootWithBar)}
    >
      {showBar ? (
        <div data-stage-switcher="" {...stylex.props(s.bar)}>
          <SegmentedControl<string>
            aria-label={t("stage.shownPane")}
            size="sm"
            value={switcherValue}
            onValueChange={onSwitch}
            xstyle={s.switcher}
            options={[
              ...leafIds.map((paneId, index) => {
                const pane = view.panes[paneId];
                const label =
                  pane && paneLabel
                    ? paneLabel(pane, index)
                    : t("stage.paneNumber", { number: index + 1 });
                return {
                  value: paneId,
                  label: (
                    <span {...stylex.props(s.switcherLabel)}>{label}</span>
                  ),
                };
              }),
              ...(canBoth
                ? [{ value: BOTH, label: t("review.toggle.both") }]
                : []),
            ]}
          />
        </div>
      ) : null}
      <div
        ref={areaRef}
        data-stage-split-area=""
        {...stylex.props(
          s.area,
          drag !== null && s.areaDragging,
          draggedPaneId !== null && s.areaPaneDragging,
          drag?.axis === "row" && s.areaDraggingRow,
          drag?.axis === "col" && s.areaDraggingCol,
        )}
      >
        <span role="status" {...stylex.props(s.announcement)}>
          {announcement}
        </span>
        {layout.panes.map(({ paneId, rect }) => {
          const pane = view.panes[paneId];
          if (!pane) return null;
          const shownRect = displayRectByPaneId.get(paneId) ?? rect;
          const box = boxFor(paneId, shownRect);
          const isActive = paneId === activeId;
          const flowHighlighted = paneId === highlightedPaneId && box !== null;
          const dragging = paneId === draggedPaneId;
          const landing = dragging && previewRoot !== null;
          const cell = stylex.props(
            s.cell,
            box === null && s.hidden,
            flowHighlighted && s.cellFlowHighlighted,
            dragging && !landing && s.cellDragging,
            landing && s.cellDraggingLanding,
          );
          return (
            <div
              key={paneId}
              ref={(el) => {
                if (el) paneElementsRef.current.set(paneId, el);
                else paneElementsRef.current.delete(paneId);
              }}
              data-stage-pane-id={paneId}
              data-stage-pane-active={isActive ? "true" : undefined}
              data-stage-pane-flow-highlighted={
                flowHighlighted ? "true" : undefined
              }
              data-stage-pane-dragging={dragging ? "true" : undefined}
              data-view-session-focus={
                observation?.snapshot.active_pane_id === paneId
                  ? "true"
                  : undefined
              }
              aria-hidden={box === null ? true : undefined}
              onPointerDownCapture={() => {
                if (!isActive) onActivatePane(paneId);
              }}
              className={cell.className}
              style={{ ...cell.style, ...box }}
            >
              <ViewSessionPaneProvider
                value={sessionPanes?.get(paneId) ?? null}
              >
                <PaneMoveMenu.Provider
                  value={paneDragEnabled ? () => moveMenu(paneId) : null}
                >
                  {renderPane(pane, {
                    isActive,
                    isMaximized: paneId === maximized,
                    paneCount,
                    canSplit: allowLayout && paneCount < MAX_STAGE_PANES,
                    canClose: allowLayout && paneCount > 1,
                    onHeaderDragStart: paneDragEnabled
                      ? (event) => beginPaneDrag(event, paneId)
                      : undefined,
                  })}
                </PaneMoveMenu.Provider>
              </ViewSessionPaneProvider>
            </div>
          );
        })}
        {dropPreview !== null ? (
          <div
            data-stage-drop-preview=""
            data-stage-drop-kind={dropPreview.target.kind}
            aria-hidden="true"
            className={previewBox.className}
            style={{
              ...previewBox.style,
              left: pct(dropPreview.previewRect.x),
              top: pct(dropPreview.previewRect.y),
              width: pct(dropPreview.previewRect.w),
              height: pct(dropPreview.previewRect.h),
            }}
          >
            <span {...stylex.props(s.dropLabel)}>{dropPreview.label}</span>
          </div>
        ) : null}
        {collapse !== null && collapse.rails.length > 0
          ? collapse.rails.map((rail) => {
              const vertical = rail.side === "left" || rail.side === "right";
              const shell = stylex.props(
                s.rail,
                vertical ? s.railColumn : s.railRow,
              );
              const icon =
                rail.side === "left" ? (
                  <ChevronsRight size={14} aria-hidden="true" />
                ) : rail.side === "right" ? (
                  <ChevronsLeft size={14} aria-hidden="true" />
                ) : rail.side === "top" ? (
                  <ChevronsDown size={14} aria-hidden="true" />
                ) : (
                  <ChevronsUp size={14} aria-hidden="true" />
                );
              return (
                <div
                  key={`${rail.side}-${rail.offset}`}
                  data-stage-collapsed-rail={rail.side}
                  className={shell.className}
                  style={{
                    ...shell.style,
                    ...railBox(rail, COLLAPSED_RAIL_SIZE),
                  }}
                >
                  {rail.paneIds.map((paneId) => {
                    const pane = view.panes[paneId];
                    const leafIndex = leafIds.indexOf(paneId);
                    const label =
                      pane && paneLabel
                        ? paneLabel(pane, leafIndex)
                        : t("stage.paneNumber", { number: leafIndex + 1 });
                    const segment = stylex.props(
                      s.railSegment,
                      vertical && s.railSegmentColumn,
                    );
                    const content = (
                      <>
                        {icon}
                        <span
                          {...stylex.props(
                            s.railLabel,
                            vertical && s.railLabelVertical,
                          )}
                        >
                          {label}
                        </span>
                      </>
                    );
                    return onRestoreSplit ? (
                      <button
                        key={paneId}
                        type="button"
                        data-stage-collapsed-pane={paneId}
                        aria-label={t("stage.showPane", { label })}
                        onClick={onRestoreSplit}
                        className={segment.className}
                        style={segment.style}
                      >
                        {content}
                      </button>
                    ) : (
                      <div
                        key={paneId}
                        data-stage-collapsed-pane={paneId}
                        className={segment.className}
                        style={segment.style}
                      >
                        {content}
                      </div>
                    );
                  })}
                </div>
              );
            })
          : null}
        {showDividers
          ? layout.dividers.map(({ splitId, axis, ratio, rect }) => {
              const divider = stylex.props(
                s.divider,
                axis === "row" ? s.dividerRow : s.dividerCol,
                drag?.splitId === splitId &&
                  (axis === "row"
                    ? s.dividerDraggingRow
                    : s.dividerDraggingCol),
              );
              return (
                <div
                  key={splitId}
                  role="separator"
                  tabIndex={0}
                  data-stage-split-id={splitId}
                  data-dragging={drag?.splitId === splitId ? "" : undefined}
                  aria-label={t("stage.resize")}
                  aria-orientation={axis === "row" ? "vertical" : "horizontal"}
                  aria-valuemin={Math.round(MIN_SPLIT_RATIO * 100)}
                  aria-valuemax={Math.round(MAX_SPLIT_RATIO * 100)}
                  aria-valuenow={Math.round(ratio * 100)}
                  onPointerDown={(event) =>
                    beginDrag(event, splitId, axis, rect, ratio)
                  }
                  onDoubleClick={() =>
                    onResizeSplit(splitId, DEFAULT_SPLIT_RATIO)
                  }
                  onKeyDown={(event) => {
                    const modified =
                      event.altKey || event.metaKey || event.ctrlKey;
                    // The decision queue binds R to reject and V to select.
                    if (
                      !modified &&
                      view.coordinator?.kind === "decision-queue" &&
                      ["r", "v"].includes(event.key.toLowerCase())
                    )
                      return;
                    stopCanvasShortcut(event);
                    if (modified) return;
                    const next = ratioForSplitKey(event.key, ratio);
                    if (next === null) return;
                    event.stopPropagation();
                    event.preventDefault();
                    onResizeSplit(splitId, next);
                  }}
                  className={divider.className}
                  style={{ ...divider.style, ...dividerBox(axis, ratio, rect) }}
                />
              );
            })
          : null}
      </div>
    </div>
  );
}
