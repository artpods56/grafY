"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Bot, Layers, X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Surface } from "@/components/ui/surface";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { useCellPipeState } from "./CellCanvasContext";
import type { ArtifactMergeSuggestion } from "./cell-artifact-stacking";
import type {
  CellDockedJoin,
  CellMarqueeRect,
  CellPipeAttachment,
  CellRemotePeerState,
} from "./cell-contracts";
import {
  CARD_PLATE_BOTTOM_INSET,
  CARD_PLATE_INSET_X,
  CARD_PLATE_TOP,
  CELL_SIZE,
  STANDARD_CARD_WIDTH_CELLS,
  type CellCardModel,
} from "./cell-model";

/**
 * What the glass stage draws over the glass, in world units: the bridges of
 * docked pipes, the pipe selector pills, the marquee and other people's
 * cursors and drags. Render them inside a `CellViewportLayer`; each places
 * itself by world coordinates and takes the pointer only where it is drawn.
 */

/** The hit target around a docked seam. */
const JOIN_HIT_SIZE = 30;
/** Half the gap between two parallel strands of a list bridge. */
const SEQUENCE_STRAND_OFFSET = 2.65;
/** How far a bridge reaches past each plate edge, onto the card it joins. */
const BRIDGE_OVERHANG = 2;
const LIST_STRAND_WIDTH = 2.1;
const SINGLE_STRAND_WIDTH = 3;

const DEFAULT_PILL_WIDTH_CELLS = 6;
const DEFAULT_PILL_HEIGHT_CELLS = 1;
const DEFAULT_CARD_HEIGHT_CELLS = 6;

const NO_PIPE_IDS: ReadonlySet<string> = new Set();

const OUTLINE_FADE_MS = 140;
const outlineFadeIn = stylex.keyframes({
  from: { opacity: 0 },
  to: { opacity: 1 },
});

const s = stylex.create({
  // A zero-size plane at the world origin; each overlay is placed inside it.
  plane: {
    position: "absolute",
    top: 0,
    left: 0,
    width: 0,
    height: 0,
    overflow: "visible",
    pointerEvents: "none",
  },

  join: {
    position: "absolute",
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 0,
    margin: 0,
    borderWidth: 0,
    borderRadius: "9999px",
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)":
        "color-mix(in srgb, var(--cell-join) 16%, transparent)",
    },
    cursor: "pointer",
    pointerEvents: "auto",
    touchAction: "none",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
  },
  joinArt: {
    display: "block",
    overflow: "visible",
    pointerEvents: "none",
  },
  joinDisabled: { opacity: 0.55 },

  pillBox: {
    position: "absolute",
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    pointerEvents: "auto",
    touchAction: "none",
    cursor: "pointer",
    userSelect: "none",
  },
  capsule: {
    boxSizing: "border-box",
    height: "24px",
    maxWidth: "100%",
    display: "flex",
    alignItems: "center",
    gap: "5px",
    paddingInlineStart: "8px",
    paddingInlineEnd: "3px",
    backgroundColor: tokens.colorChrome,
    borderColor: {
      default: tokens.colorBorder,
      ":hover:not(:disabled)": tokens.colorBorderStrong,
    },
    boxShadow: tokens.shadowNode,
    color: tokens.colorText,
    fontSize: "10px",
    whiteSpace: "nowrap",
    transitionProperty: "border-color",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  // Hovered or selected, the capsule takes the same very light accent edge a
  // card plate wears (plateActive), not the ink-filled accent itself.
  capsuleActive: {
    borderColor: {
      default: `color-mix(in srgb, ${tokens.colorAccent} 20%, transparent)`,
      ":hover:not(:disabled)": `color-mix(in srgb, ${tokens.colorAccent} 20%, transparent)`,
    },
  },
  capsuleDisabled: { color: tokens.colorSubtle },
  capsuleNoActions: { paddingInlineEnd: "8px" },
  pillLabel: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    fontWeight: 500,
  },
  conversion: {
    flexShrink: 0,
    height: "14px",
    display: "inline-flex",
    alignItems: "center",
    paddingInline: "5px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorMuted,
    fontSize: "9px",
  },
  actions: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
  },

  marquee: {
    position: "absolute",
    boxSizing: "border-box",
    backgroundColor: tokens.colorAccentSoft,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorAccent,
    pointerEvents: "none",
  },

  // A merge's frame stands just off the plates' outer edge.
  mergeFrame: {
    position: "absolute",
    boxSizing: "border-box",
    borderWidth: "1.5px",
    borderStyle: "dashed",
    borderRadius: "14px",
    pointerEvents: "none",
  },
  mergeFrameTarget: {
    borderColor: tokens.colorAccent,
    backgroundColor: tokens.colorAccentSoft,
  },
  mergeFrameSuggestion: {
    borderColor: tokens.colorBorderStrong,
  },
  mergeAnchor: {
    position: "absolute",
    width: 0,
    height: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    overflow: "visible",
  },
  mergePill: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    height: "22px",
    paddingInline: "8px",
    whiteSpace: "nowrap",
    fontSize: "10.5px",
    fontWeight: 600,
    color: tokens.colorText,
    backgroundColor: tokens.colorChrome,
    boxShadow: tokens.shadowNodeRaised,
    pointerEvents: "none",
  },
  mergeButton: {
    flexShrink: 0,
    pointerEvents: "auto",
    whiteSpace: "nowrap",
    borderStyle: "dashed",
    backgroundColor: tokens.colorChrome,
    boxShadow: tokens.shadowNodeRaised,
  },

  ghost: {
    position: "absolute",
    top: 0,
    left: 0,
    transitionProperty: "transform, opacity",
    transitionTimingFunction: "ease-out",
    transitionDuration: {
      default: `110ms, ${OUTLINE_FADE_MS}ms`,
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    animationName: outlineFadeIn,
    animationDuration: {
      default: `${OUTLINE_FADE_MS}ms`,
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    boxSizing: "border-box",
    borderWidth: "1.5px",
    borderStyle: "dashed",
    borderRadius: "12px",
    pointerEvents: "none",
  },
  ghostExiting: {
    animationName: "none",
    opacity: 0,
  },
  cursor: {
    position: "absolute",
    top: 0,
    left: 0,
    display: "grid",
    justifyItems: "start",
    gap: "2px",
    pointerEvents: "none",
    willChange: "transform",
    transitionProperty: "transform",
    transitionTimingFunction: "linear",
    transitionDuration: {
      default: "90ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  focus: {
    position: "absolute",
    top: 0,
    left: 0,
    boxSizing: "border-box",
    borderWidth: "2px",
    borderStyle: "solid",
    borderRadius: "12px",
    animationName: outlineFadeIn,
    animationDuration: {
      default: `${OUTLINE_FADE_MS}ms`,
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  focusNames: {
    position: "absolute",
    bottom: "calc(100% + 3px)",
    left: 0,
    display: "flex",
    gap: "3px",
    transformOrigin: "0 100%",
  },
  focusName: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    minWidth: 0,
    height: "20px",
    boxSizing: "border-box",
    paddingInline: "6px",
    borderRadius: tokens.radiusSm,
    color: "white",
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    lineHeight: 1,
    whiteSpace: "nowrap",
  },
  focusIcon: { flexShrink: 0 },
  focusText: { overflow: "hidden", textOverflow: "ellipsis" },
  pointer: {
    display: "block",
    width: "16px",
    height: "19px",
    overflow: "visible",
  },
  peerName: {
    maxWidth: "120px",
    marginTop: "-3px",
    marginLeft: "10px",
    paddingBlock: "1px",
    paddingInline: "5px",
    borderRadius: tokens.radiusSm,
    color: "white",
    fontSize: "10px",
    fontWeight: 600,
    lineHeight: 1.3,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

/** StyleX classes plus per-overlay world geometry. */
function placed(
  inline: React.CSSProperties,
  ...styles: (stylex.StyleXStyles | false)[]
): { className?: string; style: React.CSSProperties } {
  const props = stylex.props(...styles);
  return { className: props.className, style: { ...props.style, ...inline } };
}

// --- Docked bridges --------------------------------------------------------

export interface CellDockedBridgeLayerProps {
  joins: readonly CellDockedJoin[];
  selectedPipeIds?: ReadonlySet<string>;
  hoveredPipeId?: string | null;
  /** Ports are punched holes: a bridge runs from one hole's mouth to the other's. */
  punched?: boolean;
  onJoinHover?: (pipeId: string | null) => void;
  onJoinSelect?: (
    pipeId: string,
    event: React.MouseEvent<HTMLButtonElement>,
  ) => void;
}

/**
 * The pipes of cards that sit edge to edge. Their ports face each other
 * across the 8px seam between the two plates, so the pipe is a short bridge
 * over the seam rather than a route through the gutter.
 */
export function CellDockedBridgeLayer({
  joins,
  selectedPipeIds = NO_PIPE_IDS,
  hoveredPipeId = null,
  punched = false,
  onJoinHover,
  onJoinSelect,
}: CellDockedBridgeLayerProps) {
  if (joins.length === 0) return null;
  return (
    <div data-cell-docked-bridges="true" {...stylex.props(s.plane)}>
      {joins.map((join) => (
        <DockedBridge
          key={join.pipeId}
          join={join}
          selected={selectedPipeIds.has(join.pipeId)}
          hovered={hoveredPipeId === join.pipeId}
          punched={punched}
          onJoinHover={onJoinHover}
          onJoinSelect={onJoinSelect}
        />
      ))}
    </div>
  );
}

function DockedBridge({
  join,
  selected,
  hovered,
  punched,
  onJoinHover,
  onJoinSelect,
}: {
  join: CellDockedJoin;
  selected: boolean;
  hovered: boolean;
  punched: boolean;
  onJoinHover: CellDockedBridgeLayerProps["onJoinHover"];
  onJoinSelect: CellDockedBridgeLayerProps["onJoinSelect"];
}) {
  const pipeState = useCellPipeState(join.pipeId);
  const isSelected = selected || pipeState.selected;
  const active = isSelected || hovered || pipeState.hovered;
  // The gutter bridge overlaps each plate. Punched pipes cross the seam on
  // the glass stage underneath the cards.
  const reach = CARD_PLATE_INSET_X + BRIDGE_OVERHANG;
  const half = JOIN_HIT_SIZE / 2;
  const strands = dockedStrands(join.sourceSequence, join.targetSequence);
  const label = join.projectionLabel ?? join.conversionLabel ?? null;
  return (
    <button
      type="button"
      data-docked-join={join.pipeId}
      data-docked-sequence={join.sequence ? "true" : "false"}
      data-docked-enabled={join.enabled ? "true" : "false"}
      data-docked-active={active ? "true" : "false"}
      aria-pressed={isSelected}
      aria-label={`Docked pipe ${join.sourcePortId} to ${join.targetPortId}${label ? ` (${label})` : ""}`}
      onPointerEnter={() => onJoinHover?.(join.pipeId)}
      onPointerLeave={() => onJoinHover?.(null)}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => onJoinSelect?.(join.pipeId, event)}
      {...placed(
        {
          left: join.seamPoint.x - half,
          top: join.seamPoint.y - half,
          width: JOIN_HIT_SIZE,
          height: JOIN_HIT_SIZE,
          "--cell-join": join.color,
        } as React.CSSProperties,
        s.join,
      )}
    >
      <svg
        aria-hidden="true"
        width={JOIN_HIT_SIZE}
        height={JOIN_HIT_SIZE}
        viewBox={`${-half} ${-half} ${JOIN_HIT_SIZE} ${JOIN_HIT_SIZE}`}
        {...stylex.props(s.joinArt, !join.enabled && s.joinDisabled)}
      >
        {punched ? null : (
          <g
            data-docked-strands={strands.length}
            fill="none"
            strokeLinecap="round"
            strokeWidth={
              join.sequence ? LIST_STRAND_WIDTH : SINGLE_STRAND_WIDTH
            }
            strokeDasharray={join.enabled ? undefined : "2.5 2"}
            style={{ stroke: join.color }}
          >
            {strands.map((strand) =>
              strand.kind === "line" ? (
                <line
                  key={strand.y}
                  x1={-reach}
                  y1={strand.y}
                  x2={reach}
                  y2={strand.y}
                />
              ) : (
                <path
                  key={strand.key}
                  d={taperPath(reach, strand.y0, strand.y1)}
                />
              ),
            )}
          </g>
        )}
        {active ? (
          // The coupler: a collar over the seam, the pipe's colour on chrome.
          <rect
            data-docked-coupler="true"
            x={-2.5}
            y={join.sequence ? -6.5 : -5.5}
            width={5}
            height={join.sequence ? 13 : 11}
            rx={2}
            strokeWidth={isSelected ? 1.6 : 1.2}
            style={{ fill: tokens.colorChrome, stroke: join.color }}
          />
        ) : null}
      </svg>
    </button>
  );
}

type DockedStrand =
  | { kind: "line"; y: number }
  | { kind: "taper"; key: string; y0: number; y1: number };

/**
 * Two parallel strands when both ends are lists, one centred strand when
 * both are single, and a pair that leaves the list end apart and arrives
 * together on the single end.
 */
function dockedStrands(
  sourceSequence: boolean,
  targetSequence: boolean,
): readonly DockedStrand[] {
  if (sourceSequence && targetSequence) {
    return [
      { kind: "line", y: -SEQUENCE_STRAND_OFFSET },
      { kind: "line", y: SEQUENCE_STRAND_OFFSET },
    ];
  }
  if (!sourceSequence && !targetSequence) {
    return [{ kind: "line", y: 0 }];
  }
  const manyOnSource = sourceSequence;
  return [-SEQUENCE_STRAND_OFFSET, SEQUENCE_STRAND_OFFSET].map((offset) => ({
    kind: "taper" as const,
    key: `${manyOnSource ? "source" : "target"}:${offset}`,
    y0: manyOnSource ? offset : 0,
    y1: manyOnSource ? 0 : offset,
  }));
}

/** A strand with a horizontal tangent at each mouth, so it leaves and arrives straight. */
function taperPath(reach: number, y0: number, y1: number): string {
  const lead = reach / 3;
  return `M${axis(-reach)},${axis(y0)} C${axis(-reach + lead)},${axis(y0)} ${axis(reach - lead)},${axis(y1)} ${axis(reach)},${axis(y1)}`;
}

function axis(value: number): string {
  const rounded = Number(value.toFixed(2));
  if (Object.is(rounded, -0)) return "0";
  return String(rounded);
}

// --- Pipe selector pill ----------------------------------------------------

export interface CellEdgeSelectorPillProps {
  attachment: CellPipeAttachment;
  selected?: boolean;
  hovered?: boolean;
  onHover?: (pipeId: string | null) => void;
  onSelect?: (pipeId: string, event?: React.MouseEvent<HTMLElement>) => void;
  onRemove?: (pipeId: string) => void;
  /** More actions after the label, e.g. a menu trigger. */
  children?: React.ReactNode;
}

/**
 * A pipe's label above the glass: a 24px capsule in the middle of a whole-cell
 * grab box (3 × 1 cells unless the attachment says otherwise), centred on the
 * pipe segment it names. Hovering or selecting it lights the pipe under it.
 */
export function CellEdgeSelectorPill({
  attachment,
  selected,
  hovered,
  onHover,
  onSelect,
  onRemove,
  children,
}: CellEdgeSelectorPillProps) {
  const pipeState = useCellPipeState(attachment.pipeId);
  const isSelected = selected ?? pipeState.selected;
  const isHovered = hovered ?? pipeState.hovered;
  const width = (attachment.widthCells || DEFAULT_PILL_WIDTH_CELLS) * CELL_SIZE;
  const height =
    (attachment.heightCells || DEFAULT_PILL_HEIGHT_CELLS) * CELL_SIZE;
  const hasActions = children != null || onRemove != null;

  return (
    <div
      data-edge-pill={attachment.pipeId}
      data-edge-selector-pill={attachment.pipeId}
      data-edge-selector-orientation={attachment.segmentOrientation}
      data-edge-selector-docked={attachment.isDocked ? "true" : "false"}
      data-selected={isSelected ? "true" : "false"}
      data-hovered={isHovered ? "true" : "false"}
      onPointerEnter={() => onHover?.(attachment.pipeId)}
      onPointerLeave={() => onHover?.(null)}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => onSelect?.(attachment.pipeId, event)}
      {...placed(
        {
          left: attachment.anchor.x - width / 2,
          top: attachment.anchor.y - height / 2,
          width,
          height,
        },
        s.pillBox,
      )}
    >
      <Surface
        tone="raised"
        padding="none"
        shape="pill"
        xstyle={[
          s.capsule,
          (isSelected || isHovered) && s.capsuleActive,
          !attachment.enabled && s.capsuleDisabled,
          !hasActions && s.capsuleNoActions,
        ]}
      >
        <span
          data-edge-selector-label="true"
          title={attachment.label}
          {...stylex.props(s.pillLabel)}
        >
          {attachment.label}
        </span>
        {attachment.conversionLabel &&
        attachment.conversionLabel !== attachment.label ? (
          <span
            data-edge-selector-conversion="true"
            {...stylex.props(s.conversion)}
          >
            {attachment.conversionLabel}
          </span>
        ) : null}
        {hasActions ? (
          <span {...stylex.props(s.actions)}>
            {children}
            {onRemove ? (
              <IconButton
                size="2xs"
                variant="ghost"
                shape="round"
                label={attachment.removeLabel ?? "Remove connection"}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  onRemove(attachment.pipeId);
                }}
              >
                <X size={11} />
              </IconButton>
            ) : null}
          </span>
        ) : null}
      </Surface>
    </div>
  );
}

// --- Marquee ---------------------------------------------------------------

/** The rubber-band selection box, from wherever the drag started. */
export function CellMarqueeOverlay({
  marquee,
  zoom,
}: {
  marquee: CellMarqueeRect | null;
  zoom: number;
}) {
  if (marquee === null) return null;
  const left = Math.min(marquee.start.x, marquee.current.x);
  const top = Math.min(marquee.start.y, marquee.current.y);
  const width = Math.abs(marquee.current.x - marquee.start.x);
  const height = Math.abs(marquee.current.y - marquee.start.y);
  return (
    <div
      aria-hidden="true"
      data-cell-marquee="true"
      {...placed(
        {
          left,
          top,
          width: width * zoom,
          height: height * zoom,
          transform: `scale(${1 / zoom})`,
          transformOrigin: "0 0",
        },
        s.marquee,
      )}
    />
  );
}

const LANDING_OUTLINE_OUTSET = 4;

interface LandingOutline {
  cardId: string;
  bounds: Pick<CellCardModel, "col" | "row" | "widthCells" | "heightCells">;
  peer?: Pick<CellRemotePeerState, "actorId" | "sessionId" | "color">;
}

function outlineKey({ cardId, peer }: LandingOutline) {
  return JSON.stringify([peer?.sessionId ?? peer?.actorId ?? null, cardId]);
}

const EMPTY_LANDING_OUTLINES: ReadonlyMap<string, LandingOutline> = new Map();

export function CellLandingOutlines({
  outlines,
}: {
  outlines: readonly LandingOutline[];
}) {
  const active = React.useMemo(
    () =>
      outlines.length === 0
        ? EMPTY_LANDING_OUTLINES
        : new Map(outlines.map((outline) => [outlineKey(outline), outline])),
    [outlines],
  );
  const [previous, setPrevious] = React.useState(active);
  const timers = React.useRef(new Map<string, number>());
  const [exiting, setExiting] = React.useState<
    ReadonlyMap<string, LandingOutline>
  >(() => new Map());

  React.useLayoutEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) window.clearTimeout(timer);
      pending.clear();
    };
  }, []);

  if (previous !== active) {
    setPrevious(active);
    const next = new Map(exiting);
    let changed = false;
    for (const key of active.keys()) {
      if (next.delete(key)) changed = true;
    }
    for (const [key, outline] of previous) {
      if (!active.has(key)) {
        next.set(key, outline);
        changed = true;
      }
    }
    if (changed) setExiting(next);
  }

  React.useEffect(() => {
    const pending = timers.current;
    for (const key of pending.keys()) {
      if (!exiting.has(key)) {
        window.clearTimeout(pending.get(key));
        pending.delete(key);
      }
    }
    for (const key of exiting.keys()) {
      if (pending.has(key)) continue;
      pending.set(
        key,
        window.setTimeout(() => {
          pending.delete(key);
          setExiting((current) => {
            if (!current.has(key)) return current;
            const next = new Map(current);
            next.delete(key);
            return next;
          });
        }, OUTLINE_FADE_MS),
      );
    }
  }, [exiting]);

  const visible = new Map([...exiting, ...active]);
  return [...visible].map(([key, outline]) => (
    <CellLandingOutline key={key} {...outline} exiting={!active.has(key)} />
  ));
}

function CellLandingOutline({
  cardId,
  bounds,
  peer,
  exiting,
}: LandingOutline & { exiting: boolean }) {
  const color = peer?.color ?? tokens.colorAccent;
  return (
    <div
      aria-hidden="true"
      data-ending-style={exiting ? "" : undefined}
      data-cell-ghost={peer ? undefined : cardId}
      data-remote-drag-ghost={peer ? `${peer.actorId}:${cardId}` : undefined}
      {...placed(
        {
          transform: `translate3d(${bounds.col * CELL_SIZE - LANDING_OUTLINE_OUTSET}px, ${bounds.row * CELL_SIZE - LANDING_OUTLINE_OUTSET}px, 0)`,
          width: bounds.widthCells * CELL_SIZE + 2 * LANDING_OUTLINE_OUTSET,
          height: bounds.heightCells * CELL_SIZE + 2 * LANDING_OUTLINE_OUTSET,
          borderColor: `color-mix(in srgb, ${color} 65%, transparent)`,
          backgroundColor: `color-mix(in srgb, ${color} 6%, transparent)`,
        },
        s.ghost,
        exiting && s.ghostExiting,
      )}
    />
  );
}

// --- Remote presence -------------------------------------------------------

/** Names drawn on one card before the rest are counted. */
const FOCUS_NAMES = 2;
/** Below this zoom a name stops growing to make up for it, and shrinks. */
const FOCUS_NAME_MIN_ZOOM = 0.35;

/** The cards other participants are on, each with the ones who are on it. */
function focusedCards(
  peers: readonly CellRemotePeerState[],
  cardById: ReadonlyMap<string, CellCardModel>,
) {
  const focus = new Map<
    string,
    { card: CellCardModel; peers: CellRemotePeerState[] }
  >();
  for (const peer of peers) {
    for (const cardId of new Set(peer.focusedCardIds)) {
      const card = cardById.get(cardId);
      // A card in the air already has its landing frame in the peer's colour.
      if (!card || cardId in peer.draggingCards) continue;
      const entry = focus.get(cardId);
      if (entry) entry.peers.push(peer);
      else focus.set(cardId, { card, peers: [peer] });
    }
  }
  return [...focus.values()];
}

/** A frame around the card other participants are on, named at its top edge. */
function CellRemoteFocus({
  card,
  peers,
  zoom,
}: {
  card: CellCardModel;
  peers: readonly CellRemotePeerState[];
  zoom: number;
}) {
  const color = peers[0]?.color;
  const nameScale = 1 / Math.max(zoom, FOCUS_NAME_MIN_ZOOM);
  const width = card.widthCells * CELL_SIZE + 2 * LANDING_OUTLINE_OUTSET;
  const extra = peers.length - FOCUS_NAMES;
  return (
    <div
      data-remote-focus={card.id}
      {...placed(
        {
          transform: `translate3d(${card.col * CELL_SIZE - LANDING_OUTLINE_OUTSET}px, ${card.row * CELL_SIZE - LANDING_OUTLINE_OUTSET}px, 0)`,
          width,
          height: card.heightCells * CELL_SIZE + 2 * LANDING_OUTLINE_OUTSET,
          borderColor: color,
        },
        s.focus,
      )}
    >
      <div
        {...placed(
          {
            transform: `scale(${nameScale})`,
            maxWidth: width / nameScale,
          },
          s.focusNames,
        )}
      >
        {peers.slice(0, FOCUS_NAMES).map((peer) => (
          <span
            key={peer.sessionId ?? peer.actorId}
            {...placed({ backgroundColor: peer.color }, s.focusName)}
          >
            {peer.agent ? (
              <Bot size={12} {...stylex.props(s.focusIcon)} />
            ) : null}
            <span {...stylex.props(s.focusText)}>{peer.displayName}</span>
          </span>
        ))}
        {extra > 0 ? (
          <span {...placed({ backgroundColor: color }, s.focusName)}>
            {`+${extra}`}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Other participants on the canvas: a frame around each card they are on, a
 * dashed one where each card they drag will land, and their pointer with their
 * name.
 */
export function CellRemotePresenceLayer({
  peers,
  cards,
  zoom = 1,
}: {
  peers: readonly CellRemotePeerState[];
  cards?: readonly CellCardModel[];
  /** The canvas zoom, which the names on focused cards make up for. */
  zoom?: number;
}) {
  const cardById = React.useMemo(
    () => new Map((cards ?? []).map((card) => [card.id, card])),
    [cards],
  );
  const outlines = peers.flatMap((peer) =>
    Object.entries(peer.draggingCards).map(([cardId, cell]) => {
      const card = cardById.get(cardId);
      return {
        cardId,
        bounds: {
          ...cell,
          widthCells: card?.widthCells ?? STANDARD_CARD_WIDTH_CELLS,
          heightCells: card?.heightCells ?? DEFAULT_CARD_HEIGHT_CELLS,
        },
        peer,
      };
    }),
  );
  return (
    <div
      aria-hidden="true"
      data-cell-remote-presence="true"
      {...stylex.props(s.plane)}
    >
      <CellLandingOutlines outlines={outlines} />
      {focusedCards(peers, cardById).map(({ card, peers: onCard }) => (
        <CellRemoteFocus key={card.id} card={card} peers={onCard} zoom={zoom} />
      ))}
      {peers.map((peer) => (
        <React.Fragment key={peer.sessionId ?? peer.actorId}>
          {peer.cursor !== null ? (
            <div
              data-remote-peer-cursor={peer.actorId}
              data-remote-peer-activity={peer.activity ?? "idle"}
              {...placed(
                {
                  transform: `translate3d(${peer.cursor.x}px, ${peer.cursor.y}px, 0)`,
                },
                s.cursor,
              )}
            >
              <svg viewBox="0 0 24 24" {...stylex.props(s.pointer)}>
                {/* The tip is the hotspot, at (0, 0). */}
                <path
                  d="M0.6 0.6v17.4l4.9-4.7 3.5 8.1 2.9-1.3-3.6-7.9H18z"
                  strokeWidth={1.4}
                  strokeLinejoin="round"
                  paintOrder="stroke fill"
                  style={{ fill: peer.color, stroke: tokens.colorChrome }}
                />
              </svg>
              <span
                data-remote-peer-name="true"
                {...placed({ backgroundColor: peer.color }, s.peerName)}
              >
                {peer.displayName}
              </span>
            </div>
          ) : null}
        </React.Fragment>
      ))}
    </div>
  );
}

// --- Artifact merges -------------------------------------------------------

/** How far a merge frame stands off the plates it surrounds. */
const MERGE_FRAME_OUTSET = 3;

/** The plates' outer box for a run of cells, stood off by the frame's outset. */
function plateFrame(bounds: ArtifactMergeSuggestion["bounds"]) {
  return {
    left: bounds.col * CELL_SIZE + CARD_PLATE_INSET_X - MERGE_FRAME_OUTSET,
    top: bounds.row * CELL_SIZE + CARD_PLATE_TOP - MERGE_FRAME_OUTSET,
    width:
      bounds.widthCells * CELL_SIZE -
      CARD_PLATE_INSET_X * 2 +
      MERGE_FRAME_OUTSET * 2,
    height:
      bounds.heightCells * CELL_SIZE -
      CARD_PLATE_TOP -
      CARD_PLATE_BOTTOM_INSET +
      MERGE_FRAME_OUTSET * 2,
  };
}

/**
 * The card a dragged artifact card will join when released: a dashed frame on
 * its plate and the size of the sequence it becomes.
 */
export function CellArtifactMergeTargetOverlay({
  card,
  itemCount,
}: {
  card: CellCardModel;
  itemCount: number;
}) {
  const frame = plateFrame(card);
  return (
    <div
      data-artifact-merge-target={card.id}
      {...placed(frame, s.mergeFrame, s.mergeFrameTarget)}
    >
      <span
        {...placed(
          { left: frame.width / 2, top: frame.height / 2 },
          s.mergeAnchor,
        )}
      >
        <Surface
          tone="raised"
          padding="none"
          shape="pill"
          data-artifact-merge-pill="true"
          xstyle={s.mergePill}
        >
          <Layers size={11} aria-hidden="true" />
          Merge into sequence ({itemCount})
        </Surface>
      </span>
    </div>
  );
}

/**
 * A flush run of artifact cards, offered as one sequence: a quiet dashed
 * outline round the whole run and one button under its middle, on the
 * plates' bottom edge, that merges every card in it at once.
 */
export function CellArtifactMergeSuggestionOverlay({
  suggestion,
  onMerge,
}: {
  suggestion: ArtifactMergeSuggestion;
  onMerge: (suggestion: ArtifactMergeSuggestion) => void;
}) {
  const frame = plateFrame(suggestion.bounds);
  return (
    <>
      <div
        aria-hidden="true"
        data-artifact-merge-suggestion={suggestion.id}
        data-artifact-merge-axis={suggestion.axis}
        {...placed(frame, s.mergeFrame, s.mergeFrameSuggestion)}
      />
      <span
        {...placed(
          { left: suggestion.anchor.x, top: suggestion.anchor.y },
          s.mergeAnchor,
        )}
      >
        <Button
          size="xs"
          variant="secondary"
          data-cell-canvas-chrome="true"
          data-artifact-merge-button={suggestion.id}
          data-merge-target={suggestion.targetCardId}
          data-merge-count={suggestion.cardIds.length}
          aria-label={`Stack ${suggestion.cardIds.length} cards into one sequence of ${suggestion.itemCount}`}
          title={`Stack into one sequence, ${suggestion.axis === "horizontal" ? "left to right" : "top to bottom"}`}
          xstyle={s.mergeButton}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onMerge(suggestion);
          }}
        >
          <Layers size={11} aria-hidden="true" />
          Stack {suggestion.itemCount}
        </Button>
      </span>
    </>
  );
}
