"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { SegmentedControl } from "@/components/ui/segmented-control";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  clampRatio,
  DEFAULT_SPLIT_RATIO,
  listLeafPaneIds,
} from "./stage-layout-reducer";
import {
  MAX_SPLIT_RATIO,
  MAX_STAGE_PANES,
  MIN_SPLIT_RATIO,
  type SplitAxis,
  type SplitNode,
  type StagePane,
  type StageView,
} from "./stage-types";

export interface SplitPaneRenderMeta {
  readonly isActive: boolean;
  readonly isMaximized: boolean;
  readonly paneCount: number;
  readonly canSplit: boolean;
  readonly canClose: boolean;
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
  readonly renderPane: (
    pane: StagePane,
    meta: SplitPaneRenderMeta,
  ) => React.ReactNode;
}

/** One arrow-key press moves a divider by this share. */
export const SPLIT_KEY_STEP = 0.05;

/** The width of a divider's hit area; its hairline is the 1px gap between panes. */
const DIVIDER_HIT = 7;

/** The compact switcher's value for "both panes stacked". Never a pane id. */
const BOTH = "stage:both";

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
  const lead = Math.floor(DIVIDER_HIT / 2);
  if (axis === "row") {
    const cut = rect.x + rect.w * ratio;
    return {
      left: `calc(${pct(cut)} - ${lead}px)`,
      top: pct(rect.y),
      width: DIVIDER_HIT,
      height: pct(rect.h),
    };
  }
  const cut = rect.y + rect.h * ratio;
  return {
    left: pct(rect.x),
    top: `calc(${pct(cut)} - ${lead}px)`,
    width: pct(rect.w),
    height: DIVIDER_HIT,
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
  },
  hidden: { display: "none" },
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
    cursor: "col-resize",
    backgroundSize: {
      default: "0px 100%",
      ":hover": "3px 100%",
      ":focus-visible": "3px 100%",
    },
  },
  dividerCol: {
    cursor: "row-resize",
    backgroundSize: {
      default: "100% 0px",
      ":hover": "100% 3px",
      ":focus-visible": "100% 3px",
    },
  },
  dividerDraggingRow: { backgroundSize: "3px 100%", transitionDelay: "0ms" },
  dividerDraggingCol: { backgroundSize: "100% 3px", transitionDelay: "0ms" },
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
 * and splitting never throw away a pane's zoom or scroll.
 */
export function SplitTreeRenderer({
  view,
  compact,
  paneLabel,
  compactEditing = false,
  onActivatePane,
  onResizeSplit,
  renderPane,
}: SplitTreeRendererProps) {
  const areaRef = React.useRef<HTMLDivElement>(null);
  const [drag, setDrag] = React.useState<DragState | null>(null);
  const [compactBoth, setCompactBoth] = React.useState(true);

  const layout = React.useMemo(() => layoutSplitTree(view.root), [view.root]);
  const leafIds = React.useMemo(() => listLeafPaneIds(view.root), [view.root]);
  const paneCount = leafIds.length;
  const maximized =
    view.maximizedPaneId !== null && leafIds.includes(view.maximizedPaneId)
      ? view.maximizedPaneId
      : null;
  const activeId = leafIds.includes(view.activePaneId)
    ? view.activePaneId
    : (leafIds[0] ?? null);

  const showBar = compact && maximized === null && paneCount >= 2;
  const canBoth = paneCount === 2;
  const switcherValue = canBoth && compactBoth ? BOTH : (activeId ?? BOTH);

  /** Where each pane sits right now, or null when it is hidden. */
  const boxFor = (
    paneId: string,
    rect: SplitRect,
  ): React.CSSProperties | null => {
    if (maximized !== null) return paneId === maximized ? FULL : null;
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

  const beginDrag = (
    event: React.PointerEvent<HTMLDivElement>,
    splitId: string,
    axis: SplitAxis,
  ) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ splitId, axis });
  };

  const moveDrag = (
    event: React.PointerEvent<HTMLDivElement>,
    splitId: string,
    axis: SplitAxis,
    rect: SplitRect,
  ) => {
    if (drag?.splitId !== splitId) return;
    const area = areaRef.current?.getBoundingClientRect();
    if (!area) return;
    const start =
      axis === "row"
        ? area.left + rect.x * area.width
        : area.top + rect.y * area.height;
    const size = axis === "row" ? rect.w * area.width : rect.h * area.height;
    if (size <= 0) return;
    const pointer = axis === "row" ? event.clientX : event.clientY;
    onResizeSplit(splitId, clampRatio((pointer - start) / size));
  };

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDrag(null);
  };

  const showDividers = !compact && maximized === null;

  return (
    <div
      data-stage-split-tree=""
      data-compact={compact ? "" : undefined}
      {...stylex.props(s.root, showBar && s.rootWithBar)}
    >
      {showBar ? (
        <div data-stage-switcher="" {...stylex.props(s.bar)}>
          <SegmentedControl<string>
            aria-label="Shown pane"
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
                    : `Pane ${index + 1}`;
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
          drag?.axis === "row" && s.areaDraggingRow,
          drag?.axis === "col" && s.areaDraggingCol,
        )}
      >
        {layout.panes.map(({ paneId, rect }) => {
          const pane = view.panes[paneId];
          if (!pane) return null;
          const box = boxFor(paneId, rect);
          const isActive = paneId === activeId;
          const cell = stylex.props(s.cell, box === null && s.hidden);
          return (
            <div
              key={paneId}
              data-stage-pane-id={paneId}
              data-stage-pane-active={isActive ? "true" : undefined}
              aria-hidden={box === null ? true : undefined}
              onPointerDownCapture={() => {
                if (!isActive) onActivatePane(paneId);
              }}
              className={cell.className}
              style={{ ...cell.style, ...box }}
            >
              {renderPane(pane, {
                isActive,
                isMaximized: paneId === maximized,
                paneCount,
                canSplit: paneCount < MAX_STAGE_PANES,
                canClose: paneCount > 1,
              })}
            </div>
          );
        })}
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
                  aria-label="Resize split panes"
                  aria-orientation={axis === "row" ? "vertical" : "horizontal"}
                  aria-valuemin={Math.round(MIN_SPLIT_RATIO * 100)}
                  aria-valuemax={Math.round(MAX_SPLIT_RATIO * 100)}
                  aria-valuenow={Math.round(ratio * 100)}
                  onPointerDown={(event) => beginDrag(event, splitId, axis)}
                  onPointerMove={(event) =>
                    moveDrag(event, splitId, axis, rect)
                  }
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  onLostPointerCapture={() => setDrag(null)}
                  onDoubleClick={() =>
                    onResizeSplit(splitId, DEFAULT_SPLIT_RATIO)
                  }
                  onKeyDown={(event) => {
                    if (event.altKey || event.metaKey || event.ctrlKey) return;
                    const next = ratioForSplitKey(event.key, ratio);
                    if (next === null) return;
                    // Arrows here move the divider, never page a review or pan
                    // the canvas behind the Stage.
                    event.preventDefault();
                    event.stopPropagation();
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
